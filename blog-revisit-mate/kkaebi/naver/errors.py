class SkipVisit(Exception):
    """이 이웃은 건너뛴다(사유 기록)."""


class BlockedByNaver(Exception):
    """보안 인증(CAPTCHA 등)이나 접근 제한이 감지됨 → 즉시 작업 중단. 우회하지 않는다."""


class LoginRequired(Exception):
    pass


class BrowserUnavailable(Exception):
    pass
