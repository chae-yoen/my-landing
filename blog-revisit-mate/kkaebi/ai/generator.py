"""Claude API 로 답방 댓글 후보 2개를 만든다.

- 게시글 제목/본문만 전송한다(이웃 닉네임·아이디 등은 보내지 않음).
- 구조화 출력(JSON 스키마)으로 후보 2개를 받는다.
- 생성 후 style_check 로 규칙 위반을 검사하고, 위반 시 1회 자동 재생성한다.
- 토큰 사용량과 예상 비용을 돌려준다.
"""
from __future__ import annotations

import json
import random
import re
import threading
import time
from dataclasses import dataclass, field

from .prompts import COMMENT_SCHEMA, build_system_prompt, build_user_message
from .style_check import check_comment

# 서버 측 대체 모델(거절 시 자동 재시도)을 지원하는 모델
_FALLBACK_MODELS = {"claude-opus-5-5", "claude-sonnet-5-5"}
# 빠른 모드(speed="fast")를 쓸 수 있는 모델 (베타 신청 없이)
FAST_MODELS = {"claude-opus-5-5"}
# 빠른 모드 요청이 거절(400)되면 이 시각까지는 보통 속도로만 (이웃마다 생성기를 새로 만들기 때문에 모듈에 기억)
_fast_off_until = 0.0


def _set_fast_off(sec: float) -> None:
    global _fast_off_until
    _fast_off_until = time.time() + sec


class AIError(Exception):
    pass


class _TryAnother(AIError):
    """이 모델로는 지금 안 됨(한도·서버 오류·시간 초과·거절 등) → 자동 모드면 다른 모델로."""


class _Busy(_TryAnother):
    """모델이 지금 바쁨(한도·서버 오류·연결/시간 초과) → 자동 모드에서 잠깐 뒤로 미룸."""


class _ModelUnavailable(AIError):
    """이 키로 쓸 수 없는 모델 → 자동 모드에서 한동안 빼 둔다."""


# ---------------------------------------------------------------------------
# ⚡ 자동 모드: 쓸 수 있는 Claude 모델 중 '실제로 재어 본' 가장 빠른 모델로 댓글을 만든다.
# 처음엔 일반적인 빠르기 순서(Haiku > Sonnet > Opus)로 시작하고, 매번 걸린 시간을 재서 고친다.
# 느려지거나 막힌 모델은 잠깐 빼고 다음으로 빠른 모델이 바로 이어받는다.
# ---------------------------------------------------------------------------
AUTO_MODEL = "auto"
AUTO_POOL = ("claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5")  # 빠른 순(시작 짐작)
_AUTO_PRIOR = {"claude-haiku-5-5": 3.0, "claude-sonnet-5-5": 6.0, "claude-opus-5-5": 9.0}
_AUTO_TIMEOUT = {"claude-haiku-5-5": 20.0, "claude-sonnet-5-5": 30.0, "claude-opus-5-5": 40.0}
MODEL_SHORT = {"claude-haiku-5-5": "Haiku 5.5", "claude-sonnet-5-5": "Sonnet 5.5", "claude-opus-5-5": "Opus 5.5"}
_speed_lock = threading.Lock()
_speed: dict[str, float] = {}  # 모델별 최근 평균 걸린 시간(초)
_speed_n: dict[str, int] = {}
_off_until: dict[str, float] = {}  # 이 시각까지는 자동 모드에서 빼 둠


def record_speed(model: str, sec: float) -> None:
    with _speed_lock:
        old = _speed.get(model)
        _speed[model] = sec if old is None else old * 0.7 + sec * 0.3
        _speed_n[model] = _speed_n.get(model, 0) + 1


def _rest_model(model: str, sec: float) -> None:
    with _speed_lock:
        _off_until[model] = time.time() + sec


def auto_order() -> list[str]:
    """지금 쓸 순서: 빼 둔 모델은 맨 뒤, 나머지는 잰(또는 짐작한) 걸린 시간이 짧은 순."""
    t = time.time()
    with _speed_lock:
        est = {m: _speed.get(m, _AUTO_PRIOR[m]) for m in AUTO_POOL}
        off = {m for m in AUTO_POOL if _off_until.get(m, 0) > t}
    return sorted(AUTO_POOL, key=lambda m: (m in off, est[m], AUTO_POOL.index(m)))


def speed_summary() -> list[tuple[str, float | None, int]]:
    with _speed_lock:
        return [(MODEL_SHORT[m], _speed.get(m), _speed_n.get(m, 0)) for m in AUTO_POOL]


@dataclass
class Usage:
    model: str = ""
    input_tokens: int = 0
    output_tokens: int = 0
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0
    cost_usd: float = 0.0

    def add(self, other: "Usage") -> None:
        self.model = other.model or self.model
        self.input_tokens += other.input_tokens
        self.output_tokens += other.output_tokens
        self.cache_read_tokens += other.cache_read_tokens
        self.cache_write_tokens += other.cache_write_tokens
        self.cost_usd += other.cost_usd


@dataclass
class Candidate:
    text: str
    warnings: list[str] = field(default_factory=list)


@dataclass
class GenerationResult:
    candidates: list[Candidate]
    usage: list[Usage]
    mock: bool = False
    note: str = ""
    model: str = ""  # 실제로 댓글을 만든 모델
    seconds: float = 0.0  # AI가 댓글을 만드는 데 걸린 시간


def calc_cost(prices: dict | None, u: Usage) -> float:
    if not prices:
        return 0.0
    inp = prices["input"]
    return (
        u.input_tokens * inp
        + u.output_tokens * prices["output"]
        + u.cache_read_tokens * prices.get("cache_read", inp * 0.1)
        + u.cache_write_tokens * inp * 1.25
    ) / 1_000_000


class CommentGenerator:
    def __init__(self, api_key: str, settings):
        self.settings = settings
        self.api_key = api_key
        self._client = None
        self._spent: list[Usage] = []

    def _client_obj(self):
        if self._client is None:
            import anthropic

            self._client = anthropic.Anthropic(api_key=self.api_key, timeout=45.0, max_retries=2)  # 짧은 댓글: 오래 멈춰 있지 않게
        return self._client

    # ------------------------------------------------------------------
    def _call(self, title: str, body: str, recent: list[str], feedback: str,
              model: str | None = None, quick: bool = False) -> tuple[dict, Usage]:
        """quick=True(자동 모드): 오래 기다리지 않고 다시 시도하지도 않는다 → 막히면 바로 다른 모델로."""
        import anthropic

        s = self.settings
        model = model or s.model
        client = self._client_obj()
        if quick:
            client = client.with_options(timeout=_AUTO_TIMEOUT.get(model, 30.0), max_retries=0)
        system = [
            {
                "type": "text",
                "text": build_system_prompt(s.style_rules, s.style_examples),
                "cache_control": {"type": "ephemeral"},
            }
        ]
        messages = [{"role": "user", "content": build_user_message(title, body, recent, feedback)}]
        output_config = {
            "effort": s.effort,
            "format": {"type": "json_schema", "schema": COMMENT_SCHEMA},
        }

        def send(c, **extra):
            if model in _FALLBACK_MODELS:
                return c.beta.messages.create(
                    model=model,
                    max_tokens=8000,
                    system=system,
                    messages=messages,
                    output_config=output_config,
                    betas=["server-side-fallback-2026-07-01"],
                    fallbacks="default",
                    **extra,
                )
            return c.messages.create(
                model=model,
                max_tokens=8000,
                system=system,
                messages=messages,
                output_config=output_config,
                **extra,
            )

        try:
            resp = None
            if getattr(s, "ai_fast_mode", False) and model in FAST_MODELS and time.time() >= _fast_off_until:
                # 빠른 모드는 한도가 따로라서, 막히면 기다리지 않고 바로 보통 속도로 다시 보낸다
                try:
                    resp = send(client.with_options(max_retries=0), speed="fast")
                except (anthropic.BadRequestError, anthropic.PermissionDeniedError):
                    # 이 계정·요청에서 빠른 모드를 받지 않음 → 30분 동안은 보통 속도로만
                    _set_fast_off(1800)
                    resp = None
                except (anthropic.AuthenticationError, anthropic.NotFoundError):
                    raise
                except (anthropic.RateLimitError, anthropic.APIStatusError, anthropic.APIConnectionError):
                    resp = None
            if resp is None:
                resp = send(client)
        except anthropic.AuthenticationError as e:
            raise AIError("API 키가 올바르지 않아요. 설정 > AI API 키를 확인해 주세요.") from e
        except anthropic.PermissionDeniedError as e:
            raise _ModelUnavailable("이 API 키로는 선택한 모델을 쓸 수 없어요. 다른 모델을 골라 주세요.") from e
        except anthropic.NotFoundError as e:
            raise _ModelUnavailable(f"모델을 찾을 수 없어요: {model}") from e
        except anthropic.RateLimitError as e:
            raise _Busy("AI 요청 한도에 걸렸어요. 잠시 후 다시 시도해 주세요.") from e
        except anthropic.BadRequestError as e:
            msg = getattr(e, "message", str(e))
            if "credit" in msg.lower() or "balance" in msg.lower():
                raise AIError("Anthropic 계정 크레딧이 부족해요. 콘솔에서 결제 정보를 확인해 주세요.") from e
            raise _ModelUnavailable(f"AI 요청 형식 오류: {msg}") from e
        except anthropic.APIStatusError as e:
            raise _Busy(f"AI 서버 오류({e.status_code}). 잠시 후 다시 시도해 주세요.") from e
        except anthropic.APIConnectionError as e:
            raise _Busy("AI 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.") from e

        u = resp.usage
        usage = Usage(
            model=getattr(resp, "model", model) or model,
            input_tokens=getattr(u, "input_tokens", 0) or 0,
            output_tokens=getattr(u, "output_tokens", 0) or 0,
            cache_read_tokens=getattr(u, "cache_read_input_tokens", 0) or 0,
            cache_write_tokens=getattr(u, "cache_creation_input_tokens", 0) or 0,
        )
        speed = getattr(u, "speed", None)
        if speed == "fast":
            usage.model = f"{usage.model}:fast"  # 사용량 표에 빠른 모드로 따로 보이고, 2배 가격으로 계산
        usage.cost_usd = calc_cost(s.price_for(usage.model) or s.price_for(model), usage)
        self._spent.append(usage)  # 실패한 응답도 요금은 나가므로 기록

        if resp.stop_reason == "refusal":
            raise _TryAnother("AI가 이 게시글에 대한 댓글 작성을 거절했어요. 건너뛰기를 권장해요.")
        if resp.stop_reason == "max_tokens":
            raise _TryAnother("AI 응답이 길이 제한에 걸렸어요. 다시 생성해 주세요.")
        text = next((b.text for b in resp.content if getattr(b, "type", "") == "text"), "")
        try:
            data = json.loads(text)
        except json.JSONDecodeError as e:
            raise _TryAnother("AI 응답을 해석하지 못했어요. 다시 생성해 주세요.") from e
        return data, usage

    def _call_auto(self, title, body, recent, feedback, order: list[str]) -> tuple[dict, Usage, str, float]:
        """order 순서대로(빠른 모델부터) 보내고, 안 되면 바로 다음 모델로 넘긴다."""
        last: AIError | None = None
        for m in order:
            t0 = time.time()
            try:
                data, u = self._call(title, body, recent, feedback, model=m, quick=True)
            except _ModelUnavailable as e:
                _rest_model(m, 3600)  # 이 키로 못 쓰는 모델: 1시간 동안 빼 둠
                last = e
                continue
            except _Busy as e:
                record_speed(m, (time.time() - t0) + 15.0)  # 막힌 모델은 '느린 모델'로 쳐서 잠깐 뒤로
                _rest_model(m, 120)
                last = e
                continue
            except _TryAnother as e:  # 이 글에서만 생긴 문제(거절 등): 모델 속도 기록은 그대로, 다음 모델로
                last = e
                continue
            sec = time.time() - t0
            record_speed(m, sec)
            return data, u, m, sec
        raise last or AIError("쓸 수 있는 AI 모델이 없어요. 설정에서 API 키를 확인해 주세요.")

    # ------------------------------------------------------------------
    def generate(self, title: str, body: str, recent: list[str]) -> GenerationResult:
        s = self.settings
        body = body[: s.max_body_chars]
        self._spent = []
        auto = s.model == AUTO_MODEL
        t0 = time.time()
        if auto:
            order = auto_order()
            data, _u, used, _sec = self._call_auto(title, body, recent, "", order)
        else:
            used = s.model
            data, _u = self._call(title, body, recent, "")
        cands = _to_candidates(data, recent, s.similarity_threshold)

        if s.auto_regenerate_on_violation and any(_hard(c) for c in cands):
            problems = sorted({w for c in cands for w in c.warnings if not w.startswith("참고:")})
            fb = "\n".join(f"- {p}" for p in problems)
            try:
                if auto:
                    # 다시 쓸 땐 한 단계 더 꼼꼼한 모델부터(규칙을 더 잘 지킴), 안 되면 나머지
                    i = AUTO_POOL.index(used)
                    step = list(AUTO_POOL[i + 1:i + 2]) or [used]
                    data2, _u2, _m2, _s2 = self._call_auto(title, body, recent, fb, step + [m for m in order if m not in step])
                else:
                    data2, _u2 = self._call(title, body, recent, fb)
            except AIError:
                data2 = None  # 다시 쓰기가 안 되면 처음 후보를 그대로(경고는 화면에 표시)
            cands2 = _to_candidates(data2, recent, s.similarity_threshold) if data2 else cands
            # 후보별로 문제가 더 적은 쪽을 채택
            merged = []
            for a, b in zip(cands, cands2):
                merged.append(b if len(_hard(b)) <= len(_hard(a)) else a)
            cands = merged
        return GenerationResult(candidates=cands, usage=list(self._spent), model=used, seconds=time.time() - t0)


def _hard(c: Candidate) -> list[str]:
    return [w for w in c.warnings if not w.startswith("참고:")]


def _to_candidates(data: dict, recent: list[str], th: float) -> list[Candidate]:
    out = []
    seen: list[str] = []
    for key in ("candidate_1", "candidate_2"):
        text = _clean(str(data.get(key, "")))
        res = check_comment(text, recent + seen, th)
        out.append(Candidate(text=text, warnings=res.hard + [f"참고: {m}" for m in res.soft]))
        seen.append(text)
    return out


def _clean(t: str) -> str:
    t = t.strip().strip('"').strip("“”").strip()
    t = re.sub(r"^\s*(후보\s*\d|\d[.)])\s*[:：]?\s*", "", t)
    return re.sub(r"\s+", " ", t)


# ----------------------------------------------------------------------
# 테스트/데모용 모의 생성기 (API 키 없이 동작, 실제 AI 아님)
# ----------------------------------------------------------------------
_MOCK_EMOJI = ["😊", "🥰", "😋", "✨", "🌿", "☕", "📷"]


class MockGenerator:
    """API 키가 없을 때 테스트 모드/데모 모드에서 쓰는 모의 생성기."""

    def __init__(self, settings):
        self.settings = settings

    def generate(self, title: str, body: str, recent: list[str]) -> GenerationResult:
        words = [w for w in re.findall(r"[가-힣A-Za-z0-9]{2,}", title) if len(w) >= 2]
        key = " ".join(words[:3]) or "오늘 글"
        lines = [ln.strip() for ln in body.splitlines() if 8 <= len(ln.strip()) <= 60]
        detail = lines[0] if lines else key
        rnd = random.Random(title)
        e1, e2 = rnd.sample(_MOCK_EMOJI, 2)
        c1 = f"[모의] {key} 이야기 잘 읽었어요ㅎㅎ '{detail[:25]}' 부분이 특히 눈에 들어오네요 {e1}"
        c2 = f"[모의] {detail[:25]} 내용 덕분에 분위기가 그려지네용! 정리해 주셔서 참고하기 좋겠어요 {e2}"
        cands = []
        for t in (c1, c2):
            res = check_comment(t, recent, self.settings.similarity_threshold)
            cands.append(Candidate(t, res.hard + [f"참고: {m}" for m in res.soft]))
        return GenerationResult(candidates=cands, usage=[], mock=True, note="API 키가 없어 모의 댓글을 만들었어요(실제 AI 아님).")
