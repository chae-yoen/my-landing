class SkipVisit(Exception):
    """이 이웃은 건너뛴다(사유 기록).

    kind: 'no_posts'(공개 글 목록이 비어 있음), 'too_old'(최근 글이 오래됨) 처럼
    로그인한 목록으로 한 번 더 확인해 볼 만한 경우에만 붙인다.
    """

    def __init__(self, msg: str = "", kind: str = ""):
        super().__init__(msg)
        self.kind = kind


class BlockedByNaver(Exception):
    """보안 인증(CAPTCHA 등)이나 접근 제한이 감지됨 → 즉시 작업 중단. 우회하지 않는다."""


class LoginRequired(Exception):
    pass


class BrowserUnavailable(Exception):
    pass


def is_closed_error(e: BaseException) -> bool:
    """브라우저 창/탭이 닫혀서 생긴 오류인지(이 경우 '글 없음' 등으로 잘못 판단하면 안 됨)."""
    s = str(e).lower()
    return ("has been closed" in s or "target closed" in s or "browser has been closed" in s
            or "target page, context or browser" in s or "connection closed" in s
            or "inside the asyncio loop" in s)


class StepTooSlow(Exception):
    """이웃 한 명을 분석하는 데 너무 오래 걸림(네이버가 답이 없음) → 이 이웃은 넘어가고 다음으로."""


class UserSkipped(SkipVisit):
    """사용자가 분석 도중 [건너뛰기]를 누름 → 지금 이웃 분석을 바로 끊는다."""


# 이웃 한 명 분석을 끊는 신호들: 중간 단계에서 다른 오류처럼 삼키면 안 된다
class YieldToUser(Exception):
    """사용자가 [승인하고 등록하러 가기]를 눌러서 분석을 잠깐 멈추고 댓글 창부터 연다(그 이웃은 곧 다시 분석)."""


STEP_STOPS = (StepTooSlow, UserSkipped, YieldToUser)
