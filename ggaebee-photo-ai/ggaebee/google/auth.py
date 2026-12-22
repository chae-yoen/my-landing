"""Google 계정 연결: OAuth 2.0 (PKCE). 내 컴퓨터에서는 데스크톱 앱, 서버에서는 웹 애플리케이션 방식.

비밀번호는 Google 화면에서만 입력하고 이 프로그램은 볼 수 없다. 오래 쓰는 토큰과 클라이언트
비밀번호는 운영체제 보안 저장소에만 두고, 1시간짜리 접근 토큰은 메모리에만 둔다.
"""

from __future__ import annotations

import base64
import hashlib
import json
import re
import secrets
import threading
import time
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlsplit

from ..store import Store
from .http import GoogleError, Http

PICK = "https://www.googleapis.com/auth/photospicker.mediaitems.readonly"
SAVE = "https://www.googleapis.com/auth/photoslibrary.appendonly"
IDENTITY = ["openid", "email"]      # 어느 계정이 연결됐는지 보여 주는 용도로만 쓴다
FEATURES = {"import": PICK, "upload": SAVE}
LOGIN_TIMEOUT = 600
SERVICE = "GGAEBEE PHOTO AI"
REFRESH, SECRET = "google-refresh-token", "google-client-secret"


@dataclass(frozen=True)
class Endpoints:
    auth: str = "https://accounts.google.com/o/oauth2/v2/auth"
    token: str = "https://oauth2.googleapis.com/token"
    revoke: str = "https://oauth2.googleapis.com/revoke"
    picker: str = "https://photospicker.googleapis.com/v1"
    library: str = "https://photoslibrary.googleapis.com/v1"
    media_hosts: tuple[str, ...] = ("googleusercontent.com", "google.com")
    media_scheme: str = "https"


class KeyringSecrets:
    """운영체제 보안 저장소. 쓸 수 없는 컴퓨터에서는 프로그램이 켜져 있는 동안만 기억한다."""

    def __init__(self):
        self._memory: dict[str, str] = {}
        self.persistent = True

    def get(self, name: str) -> str | None:
        if name in self._memory:
            return self._memory[name]
        try:
            import keyring

            return keyring.get_password(SERVICE, name)
        except Exception:
            self.persistent = False
            return None

    def set(self, name: str, value: str) -> None:
        try:
            import keyring

            keyring.set_password(SERVICE, name, value)
            self._memory.pop(name, None)
        except Exception:
            self.persistent = False
            self._memory[name] = value

    def delete(self, name: str) -> None:
        self._memory.pop(name, None)
        try:
            import keyring

            keyring.delete_password(SERVICE, name)
        except Exception:
            pass


def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _email(id_token: str | None) -> str | None:
    """토큰은 Google 서버에서 HTTPS로 직접 받았으므로 내용만 읽는다."""
    try:
        part = id_token.split(".")[1]
        return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))).get("email")
    except Exception:
        return None


class Auth:
    def __init__(self, store: Store, secret_store=None, endpoints: Endpoints = Endpoints(), http: Http | None = None, redirect: str | None = None):
        self.redirect = redirect        # 서버로 쓸 때 Google에서 돌아올 주소. 없으면 내 컴퓨터에서 잠깐 받는다
        self.store, self.secrets, self.ep = store, secret_store or KeyringSecrets(), endpoints
        self.http = http or Http()
        self._lock = threading.RLock()
        self._access: tuple[str, float] | None = None
        self._pending: dict | None = None

    # --- 클라이언트 정보 ---------------------------------------------------------
    @property
    def client_id(self) -> str | None:
        return self.store.setting("google_client_id")

    def set_client(self, client_id: str, client_secret: str) -> None:
        client_id, client_secret = client_id.strip(), client_secret.strip()
        if not re.fullmatch(r"[\w-]+\.apps\.googleusercontent\.com", client_id):
            raise GoogleError("클라이언트 ID 모양이 달라요. '...apps.googleusercontent.com'으로 끝나는 값을 넣어 주세요.")
        if not client_secret:
            raise GoogleError("클라이언트 보안 비밀번호도 넣어 주세요.")
        if self.client_id and self.client_id != client_id:
            self.disconnect()
        self.store.set_setting("google_client_id", client_id)
        self.secrets.set(SECRET, client_secret)

    def set_client_json(self, text: str) -> None:
        try:
            data = json.loads(text)
        except ValueError:
            raise GoogleError("JSON 파일을 읽을 수 없어요.") from None
        want, other = (("web", "웹 애플리케이션"), ("installed", "데스크톱 앱"))[::1 if self.redirect else -1]
        d = data.get(want[0]) if isinstance(data, dict) else None
        if not isinstance(d, dict):
            hint = f" 지금 파일은 '{other[1]}'용이에요." if isinstance(data, dict) and other[0] in data else ""
            raise GoogleError(f"'{want[1]}' 유형으로 만든 OAuth 클라이언트의 JSON 파일이 필요해요." + hint)
        if self.redirect and self.redirect not in (d.get("redirect_uris") or []):
            raise GoogleError(f"클라이언트의 '승인된 리디렉션 URI'에 {self.redirect} 를 추가한 뒤 JSON 파일을 다시 받아 주세요.")
        self.set_client(str(d.get("client_id", "")), str(d.get("client_secret", "")))

    def forget_client(self) -> None:
        self.disconnect()
        self.secrets.delete(SECRET)
        self.store.set_setting("google_client_id", None)

    # --- 상태 -------------------------------------------------------------------
    def account(self) -> dict | None:
        return self.store.setting("google_account")

    def status(self) -> dict:
        a, p = self.account(), self._pending
        if p and p["state"] == "waiting" and time.time() > p["deadline"]:
            self._finish_login(p, error="로그인을 기다리는 시간이 지났어요. 다시 시도해 주세요.")
        state = "no_client" if not self.client_id else "disconnected" if not a else "expired" if a.get("expired") else "connected"
        scopes = (a or {}).get("scopes", [])
        return {
            "state": state, "client_id": self.client_id, "email": (a or {}).get("email"),
            "features": {k: v in scopes for k, v in FEATURES.items()},
            "secure_storage": self.secrets.persistent, "redirect": self.redirect,
            "login": {"state": p["state"], "error": p.get("error")} if p else None,
        }

    def require(self, feature: str) -> None:
        a = self.account()
        if not a:
            raise GoogleError("먼저 Google 계정을 연결해 주세요.", "disconnected")
        if a.get("expired"):
            raise GoogleError("Google 로그인이 만료됐어요. 다시 연결해 주세요.", "expired")
        if FEATURES[feature] not in a["scopes"]:
            what = "사진 가져오기" if feature == "import" else "사진 저장"
            raise GoogleError(f"{what} 권한이 아직 없어요. 권한을 추가해 주세요.", "scope")

    # --- 로그인 -----------------------------------------------------------------
    def start_login(self, features: list[str], change_account: bool = False) -> str:
        """브라우저에서 열 Google 로그인 주소를 돌려준다."""
        if not self.client_id or not self.secrets.get(SECRET):
            raise GoogleError("먼저 Google Cloud에서 만든 클라이언트 정보를 넣어 주세요.")
        a = self.account()
        # 데스크톱 앱은 권한을 나중에 덧붙일 수 없어서, 이미 받은 것까지 함께 요청한다
        keep = [k for k, v in FEATURES.items() if a and not change_account and v in a["scopes"]]
        wanted = [FEATURES[k] for k in FEATURES if k in features or k in keep]
        if not wanted:
            raise GoogleError("쓸 기능을 하나 이상 골라 주세요.")
        self.cancel_login()
        verifier, state = _b64(secrets.token_bytes(64)), _b64(secrets.token_bytes(32))
        p = {"state": "waiting", "verifier": verifier, "nonce": state, "wanted": wanted, "deadline": time.time() + LOGIN_TIMEOUT}
        p["redirect"], server = self.redirect, None
        if not self.redirect:
            server = p["server"] = ThreadingHTTPServer(("127.0.0.1", 0), self._listener())
            server.daemon_threads = True
            p["redirect"] = f"http://127.0.0.1:{server.server_port}"
        with self._lock:
            self._pending = p
        if server:
            threading.Thread(target=server.serve_forever, daemon=True, name="google-login").start()
        q = {
            "client_id": self.client_id, "redirect_uri": p["redirect"], "response_type": "code",
            "scope": " ".join(IDENTITY + wanted), "state": state,
            "code_challenge": _b64(hashlib.sha256(verifier.encode()).digest()), "code_challenge_method": "S256",
            "access_type": "offline", "prompt": "select_account consent" if change_account or not a else "consent",
        }
        if a and a.get("email") and not change_account:
            q["login_hint"] = a["email"]
        return f"{self.ep.auth}?{urlencode(q)}"

    def cancel_login(self) -> None:
        p = self._pending
        if p and p["state"] == "waiting":
            self._finish_login(p, error="로그인을 취소했어요.")
        self._pending = None

    def _finish_login(self, p: dict, error: str | None = None) -> None:
        p.update(state="error" if error else "done", error=error)
        if p.get("server"):
            threading.Thread(target=lambda: (p["server"].shutdown(), p["server"].server_close()), daemon=True).start()

    def finish(self, q: dict) -> tuple[int, str, str]:
        """Google에서 돌아온 요청을 처리한다. (상태 코드, 제목, 안내)"""
        p = self._pending
        if not p or not secrets.compare_digest(q.get("state", "").encode(), p["nonce"].encode()):
            return 404, "잘못된 요청이에요", "이 창을 닫아 주세요."
        with self._lock:
            fresh = p["state"] == "waiting" and time.time() < p["deadline"]
            if fresh:
                p["state"] = "exchanging"
        if not fresh:
            return 200, "이미 처리했어요", "이 창을 닫고 깨비 AI 포토 스튜디오로 돌아가세요."
        try:
            if q.get("error"):
                raise GoogleError("Google 화면에서 허용하지 않았어요." if q["error"] == "access_denied" else f"Google이 로그인을 거절했어요 ({q['error'][:60]}).")
            self._exchange(q.get("code", ""), p)
        except Exception as e:
            self._finish_login(p, error=str(e) if isinstance(e, GoogleError) else "연결하는 중에 문제가 생겼어요.")
            return 200, "연결하지 못했어요", "이 창을 닫고 프로그램에서 이유를 확인해 주세요."
        self._finish_login(p)
        return 200, "연결했어요", "이 창을 닫고 깨비 AI 포토 스튜디오로 돌아가세요."

    @staticmethod
    def page(title: str, text: str) -> bytes:
        return (f"<!doctype html><html lang=ko><meta charset=utf-8><meta name=viewport content='width=device-width'><title>{title}</title>"
                f"<body style='font:16px/1.6 sans-serif;display:grid;place-content:center;min-height:90vh;text-align:center'><h1>{title}</h1><p>{text}</p>").encode()

    def _listener(self):
        auth = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):      # 주소에 인증 코드가 들어 있으므로 기록하지 않는다
                pass

            def do_GET(self):
                u = urlsplit(self.path)
                code, title, text = auth.finish({k: v[0] for k, v in parse_qs(u.query).items()}) if u.path == "/" else (404, "잘못된 요청이에요", "이 창을 닫아 주세요.")
                body = auth.page(title, text)
                self.send_response(code)
                for k, v in (("Content-Type", "text/html; charset=utf-8"), ("Content-Length", str(len(body))), ("Cache-Control", "no-store"),
                             ("Referrer-Policy", "no-referrer"), ("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")):
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(body)

        return Handler

    def _exchange(self, code: str, p: dict) -> None:
        d = self._token({"grant_type": "authorization_code", "code": code, "code_verifier": p["verifier"], "redirect_uri": p["redirect"]})
        if not d.get("refresh_token"):
            raise GoogleError("Google이 연결 정보를 다 주지 않았어요. 다시 시도해 주세요.")
        granted = d.get("scope", "").split()
        old, old_token, email = self.account(), self.secrets.get(REFRESH), _email(d.get("id_token"))
        with self._lock:
            self.secrets.set(REFRESH, d["refresh_token"])
            self._access = (d["access_token"], time.time() + float(d.get("expires_in", 3600)))
            self.store.set_setting("google_account", {"email": email, "scopes": granted, "connected": time.time()})
        if old and old_token and old.get("email") != email:
            self._revoke(old_token)     # 계정을 바꾸면 이전 계정의 연결은 끊는다
        if any(s not in granted for s in p["wanted"]):
            raise GoogleError("연결은 됐지만 일부 권한이 빠졌어요. Google 화면에서 사진 관련 항목을 모두 체크해 주세요.")

    # --- 토큰 -------------------------------------------------------------------
    def _token(self, fields: dict) -> dict:
        body = {"client_id": self.client_id, "client_secret": self.secrets.get(SECRET) or "", **fields}
        return self.http.json("POST", self.ep.token, form=body)

    def access_token(self, force: bool = False) -> str:
        with self._lock:
            if not force and self._access and self._access[1] > time.time() + 90:
                return self._access[0]
            a, refresh = self.account(), self.secrets.get(REFRESH)
            if not a:
                raise GoogleError("먼저 Google 계정을 연결해 주세요.", "disconnected")
            if not refresh:
                self._expire(a)
                raise GoogleError("Google 로그인이 만료됐어요. 다시 연결해 주세요.", "expired")
            try:
                d = self._token({"grant_type": "refresh_token", "refresh_token": refresh})
            except GoogleError as e:
                if e.code in ("invalid_grant", "invalid_client", "deleted_client", "unauthorized_client"):
                    self._expire(a)
                    raise GoogleError("Google 로그인이 만료됐어요. 다시 연결해 주세요.", "expired") from e
                raise
            self._access = (d["access_token"], time.time() + float(d.get("expires_in", 3600)))
            if d.get("refresh_token"):
                self.secrets.set(REFRESH, d["refresh_token"])
            return self._access[0]

    def _expire(self, a: dict) -> None:
        self._access = None
        self.store.set_setting("google_account", {**a, "expired": True})

    def _revoke(self, token: str) -> bool:
        try:
            self.http.request("POST", self.ep.revoke, form={"token": token}).close()
            return True
        except GoogleError:
            return False

    def disconnect(self) -> bool:
        """Google 쪽 권한까지 취소한다. 취소 요청이 실패하면 False."""
        self.cancel_login()
        with self._lock:
            token, had = self.secrets.get(REFRESH), self.account()
            self._access = None
            self.secrets.delete(REFRESH)
            self.store.set_setting("google_account", None)
        return self._revoke(token) if token and had else True
