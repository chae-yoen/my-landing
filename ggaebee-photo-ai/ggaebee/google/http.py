"""Google API용 작은 HTTP 도구: 오류를 한국어로 바꾸고, 정해진 규칙대로만 다시 시도한다."""

from __future__ import annotations

import json
import random
import ssl
import threading
import urllib.error
import urllib.request
from urllib.parse import urlencode, urlsplit


STORAGE = "Google 계정의 저장 공간이 모자라요. 공간을 비운 뒤 '실패한 사진 다시 저장'을 눌러 주세요."


class GoogleError(RuntimeError):
    """사용자에게 그대로 보여줄 수 있는 오류."""

    def __init__(self, message: str, code: str = "", status: int = 0):
        super().__init__(message)
        self.code, self.status = code, status

    @property
    def retryable(self) -> bool:
        return self.status == 429 or self.status >= 500 or self.code == "network"


class Cancelled(Exception):
    pass


def _tls() -> ssl.SSLContext:
    """운영체제 인증서에 certifi를 더한다. macOS용 Python은 인증서가 비어 있을 수 있다."""
    ctx = ssl.create_default_context()
    try:
        import certifi

        ctx.load_verify_locations(certifi.where())
    except (ImportError, OSError):
        pass
    return ctx


class _SameHostRedirect(urllib.request.HTTPRedirectHandler):
    """인증 정보가 다른 서버로 따라가지 않게 한다."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is not None and urlsplit(newurl)[:2] != urlsplit(req.full_url)[:2]:
            new.headers.pop("Authorization", None)
            if urlsplit(newurl).scheme != "https":
                raise GoogleError("안전하지 않은 주소로 연결하려고 해서 멈췄어요.")
        return new


def _describe(status: int, body: bytes) -> GoogleError:
    code, detail = "", ""
    try:
        d = json.loads(body)
        e = d.get("error")
        if isinstance(e, dict):
            code, detail = str(e.get("status", "")), str(e.get("message", ""))
        elif e:
            code, detail = str(e), str(d.get("error_description", ""))
    except (ValueError, AttributeError):
        pass
    low = detail.lower()
    if status == 429:
        m = "Google 요청 한도에 닿았어요. 잠시 뒤에 다시 시도해 주세요. 하루 한도를 넘었다면 내일 다시 할 수 있어요."
    elif status >= 500:
        m = "Google 서버가 잠시 응답하지 않아요. 잠시 뒤에 다시 시도해 주세요."
    elif "has not been used in project" in low or "is disabled" in low:
        code, m = "api_disabled", "Google Cloud에서 Photos API가 꺼져 있어요. 설정 안내의 'API 켜기'를 확인하고 몇 분 뒤에 다시 시도해 주세요."
    elif code == "invalid_client":
        m = "클라이언트 ID나 보안 비밀번호가 맞지 않아요."
    elif code == "invalid_grant":
        m = "Google 로그인이 만료됐어요. 다시 연결해 주세요."
    elif "storage" in low and ("enough" in low or "full" in low):
        code, m = "storage", STORAGE
    elif status == 401:
        m = "Google 로그인이 만료됐어요. 다시 연결해 주세요."
    elif status == 403:
        m = "Google이 이 작업을 허용하지 않았어요. 권한을 다시 확인해 주세요."
    elif code == "FAILED_PRECONDITION":
        m = "Google이 지금은 이 작업을 할 수 없다고 답했어요. 이 계정에서 Google 포토를 쓰고 있는지 확인해 주세요."
    else:
        m = f"Google이 요청을 처리하지 못했어요 ({status})."
    return GoogleError(m + (f" [{detail[:160]}]" if detail and status not in (401, 429) and status < 500 and code != "api_disabled" else ""), code, status)


class Http:
    def __init__(self, timeout: float = 60):
        self.timeout = timeout
        self._open = urllib.request.build_opener(_SameHostRedirect(), urllib.request.HTTPSHandler(context=_tls())).open

    def request(self, method: str, url: str, *, token: str | None = None, data=None, body: dict | None = None,
                form: dict | None = None, headers: dict | None = None, timeout: float | None = None):
        h = {"User-Agent": "ggaebee-photo-ai", **(headers or {})}
        if body is not None:
            data, h["Content-Type"] = json.dumps(body).encode(), "application/json"
        elif form is not None:
            data, h["Content-Type"] = urlencode(form).encode(), "application/x-www-form-urlencoded"
        if token:
            h["Authorization"] = f"Bearer {token}"
        try:
            return self._open(urllib.request.Request(url, data, h, method=method), timeout=timeout or self.timeout)
        except urllib.error.HTTPError as e:
            with e:
                raise _describe(e.code, e.read(20000)) from None
        except OSError as e:        # URLError, 시간 초과, 연결 끊김
            raise GoogleError("Google에 연결할 수 없어요. 인터넷 연결을 확인해 주세요.", "network") from e

    def json(self, method: str, url: str, **kw) -> dict:
        with self.request(method, url, **kw) as r:
            try:
                return json.loads(r.read() or b"{}")
            except ValueError:
                raise GoogleError("Google의 답을 읽을 수 없었어요.") from None
            except OSError as e:
                raise GoogleError("Google에 연결할 수 없어요. 인터넷 연결을 확인해 주세요.", "network") from e


def with_retry(fn, cancel: threading.Event, notify=lambda text: None, tries: int = 5, scale: float = 1.0):
    """공식 권장대로: 5xx와 연결 끊김은 1초부터 두 배씩, 429는 30초 이상 기다린다."""
    for n in range(tries):
        if cancel.is_set():
            raise Cancelled
        try:
            return fn()
        except GoogleError as e:
            if not e.retryable or n == tries - 1:
                raise
            wait = 2 ** n + random.random()
            if e.status == 429:
                wait += 30 * 2 ** min(n, 2)
            notify(f"{'요청 한도 때문에' if e.status == 429 else '연결이 고르지 않아'} {round(wait)}초 뒤에 다시 시도해요")
            if cancel.wait(wait * scale):
                raise Cancelled from None
            notify("")
