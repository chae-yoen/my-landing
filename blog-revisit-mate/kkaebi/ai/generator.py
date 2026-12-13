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

    def _client_obj(self):
        if self._client is None:
            import anthropic

            self._client = anthropic.Anthropic(api_key=self.api_key, timeout=45.0, max_retries=2)  # 짧은 댓글: 오래 멈춰 있지 않게
        return self._client

    # ------------------------------------------------------------------
    def _call(self, title: str, body: str, recent: list[str], feedback: str) -> tuple[dict, Usage]:
        import anthropic

        s = self.settings
        client = self._client_obj()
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
            if s.model in _FALLBACK_MODELS:
                return c.beta.messages.create(
                    model=s.model,
                    max_tokens=8000,
                    system=system,
                    messages=messages,
                    output_config=output_config,
                    betas=["server-side-fallback-2026-07-01"],
                    fallbacks="default",
                    **extra,
                )
            return c.messages.create(
                model=s.model,
                max_tokens=8000,
                system=system,
                messages=messages,
                output_config=output_config,
                **extra,
            )

        try:
            resp = None
            if getattr(s, "ai_fast_mode", False) and s.model in FAST_MODELS and time.time() >= _fast_off_until:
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
            raise AIError("이 API 키로는 선택한 모델을 쓸 수 없어요. 다른 모델을 골라 주세요.") from e
        except anthropic.NotFoundError as e:
            raise AIError(f"모델을 찾을 수 없어요: {s.model}") from e
        except anthropic.RateLimitError as e:
            raise AIError("AI 요청 한도에 걸렸어요. 잠시 후 다시 시도해 주세요.") from e
        except anthropic.BadRequestError as e:
            msg = getattr(e, "message", str(e))
            if "credit" in msg.lower() or "balance" in msg.lower():
                raise AIError("Anthropic 계정 크레딧이 부족해요. 콘솔에서 결제 정보를 확인해 주세요.") from e
            raise AIError(f"AI 요청 형식 오류: {msg}") from e
        except anthropic.APIStatusError as e:
            raise AIError(f"AI 서버 오류({e.status_code}). 잠시 후 다시 시도해 주세요.") from e
        except anthropic.APIConnectionError as e:
            raise AIError("AI 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.") from e

        u = resp.usage
        usage = Usage(
            model=getattr(resp, "model", s.model) or s.model,
            input_tokens=getattr(u, "input_tokens", 0) or 0,
            output_tokens=getattr(u, "output_tokens", 0) or 0,
            cache_read_tokens=getattr(u, "cache_read_input_tokens", 0) or 0,
            cache_write_tokens=getattr(u, "cache_creation_input_tokens", 0) or 0,
        )
        speed = getattr(u, "speed", None)
        if speed == "fast":
            usage.model = f"{usage.model}:fast"  # 사용량 표에 빠른 모드로 따로 보이고, 2배 가격으로 계산
        usage.cost_usd = calc_cost(s.price_for(usage.model) or s.price_for(s.model), usage)

        if resp.stop_reason == "refusal":
            raise AIError("AI가 이 게시글에 대한 댓글 작성을 거절했어요. 건너뛰기를 권장해요.")
        if resp.stop_reason == "max_tokens":
            raise AIError("AI 응답이 길이 제한에 걸렸어요. 다시 생성해 주세요.")
        text = next((b.text for b in resp.content if getattr(b, "type", "") == "text"), "")
        try:
            data = json.loads(text)
        except json.JSONDecodeError as e:
            raise AIError("AI 응답을 해석하지 못했어요. 다시 생성해 주세요.") from e
        return data, usage

    # ------------------------------------------------------------------
    def generate(self, title: str, body: str, recent: list[str]) -> GenerationResult:
        s = self.settings
        body = body[: s.max_body_chars]
        usages: list[Usage] = []
        data, u = self._call(title, body, recent, "")
        usages.append(u)
        cands = _to_candidates(data, recent, s.similarity_threshold)

        if s.auto_regenerate_on_violation and any(_hard(c) for c in cands):
            problems = sorted({w for c in cands for w in c.warnings if not w.startswith("참고:")})
            data2, u2 = self._call(title, body, recent, "\n".join(f"- {p}" for p in problems))
            usages.append(u2)
            cands2 = _to_candidates(data2, recent, s.similarity_threshold)
            # 후보별로 문제가 더 적은 쪽을 채택
            merged = []
            for a, b in zip(cands, cands2):
                merged.append(b if len(_hard(b)) <= len(_hard(a)) else a)
            cands = merged
        return GenerationResult(candidates=cands, usage=usages)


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
