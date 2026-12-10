"""생성된 댓글이 작성 규칙을 지키는지 코드로 한 번 더 검사한다."""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from difflib import SequenceMatcher

FORBIDDEN_PATTERNS = [
    (re.compile(r"(습니다|습니까|습니당|입니다|입니당|읍니다)"), "'~습니다/~입니다' 문체 사용"),
    (re.compile(r"ㅋ{3,}"), "'ㅋㅋㅋ' 사용"),
    (re.compile(r"https?://|www\.", re.I), "링크 포함"),
]
EXAGGERATION = ["역대급", "미쳤", "대박대박", "최고최고", "완전 최고", "인생 최고", "세상에서 제일", "레전드"]
FABRICATION = re.compile(r"(저도 (가 ?봤|먹어 ?봤|써 ?봤|가 ?본|먹어 ?본|다녀왔)|제가 (갔을|먹었을|써봤을)|저번에 (가|먹|써))")

_EMOJI_RE = re.compile(
    "["
    "\U0001F300-\U0001FAFF"
    "\U00002600-\U000027BF"
    "\U0001F000-\U0001F02F"
    "\U0001F0A0-\U0001F0FF"
    "\U0001F100-\U0001F1FF"
    "\U0001F200-\U0001F2FF"
    "⭐⭕❤✨‼⁉"
    "]"
)
_SENT_END = re.compile(r"(?:[요용네죠까다]|ㅎㅎ+)(?:[!?~.]+|\s|$)|[.!?]+(?:\s|$)")


def count_emoji(text: str) -> int:
    # 피부색/결합 문자로 1개가 여러 코드포인트가 되는 경우를 대략 묶는다
    cleaned = re.sub("[‍️\U0001F3FB-\U0001F3FF]", "", text)
    return len(_EMOJI_RE.findall(cleaned))


def count_sentences(text: str) -> int:
    t = _EMOJI_RE.sub(" ", text).strip()
    n = len(_SENT_END.findall(t))
    return max(1, n)


def similarity(a: str, b: str) -> float:
    def norm(s: str) -> str:
        return re.sub(r"[\s\W_]+", "", _EMOJI_RE.sub("", s))

    a2, b2 = norm(a), norm(b)
    if not a2 or not b2:
        return 0.0
    return SequenceMatcher(None, a2, b2).ratio()


@dataclass
class CheckResult:
    hard: list[str] = field(default_factory=list)  # 자동 재생성 사유
    soft: list[str] = field(default_factory=list)  # 화면에 경고로만 표시

    @property
    def ok(self) -> bool:
        return not self.hard

    def all_messages(self) -> list[str]:
        return self.hard + self.soft


def check_comment(text: str, recent: list[str], sim_threshold: float = 0.55) -> CheckResult:
    r = CheckResult()
    t = text.strip()
    if not t:
        r.hard.append("빈 댓글")
        return r
    for pat, msg in FORBIDDEN_PATTERNS:
        if pat.search(t):
            r.hard.append(msg)
    n_emoji = count_emoji(t)
    if n_emoji == 0:
        r.hard.append("이모지 없음(1~2개 권장)")
    elif n_emoji > 2:
        r.hard.append(f"이모지 {n_emoji}개(1~2개 권장)")
    n_sent = count_sentences(t)
    if n_sent > 3:
        r.hard.append(f"문장이 {n_sent}개로 너무 김(1~3문장)")
    if len(t) > 230:
        r.hard.append(f"글자 수 {len(t)}자로 너무 김")
    elif len(t) < 15:
        r.soft.append("너무 짧아서 성의 없어 보일 수 있음")
    for w in EXAGGERATION:
        if w in t:
            r.soft.append(f"과장 표현 '{w}'")
    if FABRICATION.search(t):
        r.hard.append("직접 경험한 것처럼 지어낸 표현")
    best, best_c = 0.0, ""
    for c in recent:
        s = similarity(t, c)
        if s > best:
            best, best_c = s, c
    if best >= sim_threshold:
        r.hard.append(f"최근 댓글과 {int(best * 100)}% 비슷함: \"{best_c[:30]}…\"")
    return r
