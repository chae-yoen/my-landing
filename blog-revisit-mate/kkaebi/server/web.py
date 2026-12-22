"""서버판 웹 서버: 비밀번호로 들어오는 휴대폰 화면 + 기능 API.

- 비밀번호는 서버 설정(환경 변수 KKAEBI_PASSWORD)에만 있다. 코드나 기록 파일에는 없다.
- 로그인하면 30일 동안 유지되는 쿠키(HttpOnly, Secure, SameSite=Lax)를 준다. 비밀번호를 바꾸면 모두 다시 로그인.
- 비밀번호를 여러 번 틀리면 잠깐 막는다. 다른 사이트가 몰래 요청을 보내지 못하게 전용 헤더도 확인한다.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import secrets
import threading
import time
from collections import deque
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

from ..config import data_dir
from .api import Api, backup_bytes
from .page import APP_CSS, APP_JS, ICON_SVG, LOGIN_HTML, MANIFEST, app_html, msg_page

log = logging.getLogger("kkaebi.server")

COOKIE = "kk_session"
SESSION_DAYS = 30
MAX_BODY = 256 * 1024
MAX_IMPORT = 80 * 1024 * 1024
MAX_SYNC = 60 * 1024 * 1024
MIN_PASSWORD = 8


class Auth:
    def __init__(self, password: str, secret_dir: Path | None = None):
        self.password = password or ""
        d = Path(secret_dir or data_dir())
        f = d / ".session_secret"
        if not f.exists():
            f.write_text(secrets.token_hex(32), encoding="utf-8")
            try:
                os.chmod(f, 0o600)
            except OSError:
                pass
        base = f.read_text(encoding="utf-8").strip()
        # 비밀번호가 바뀌면 열쇠도 바뀌어서 예전 로그인은 모두 풀린다
        self._key = hashlib.sha256((base + "\0" + self.password).encode("utf-8")).digest()
        self._fails: dict[str, deque] = {}
        self._all_fails: deque = deque()
        self._lock = threading.Lock()

    @property
    def configured(self) -> bool:
        return len(self.password) >= MIN_PASSWORD

    def make_cookie_value(self) -> str:
        exp = str(int(time.time()) + SESSION_DAYS * 86400)
        sig = hmac.new(self._key, exp.encode(), hashlib.sha256).hexdigest()
        return f"{exp}.{sig}"

    def valid(self, value: str | None) -> bool:
        if not value or "." not in value or not self.configured:
            return False
        exp, sig = value.split(".", 1)
        if not exp.isdigit() or int(exp) < time.time():
            return False
        good = hmac.new(self._key, exp.encode(), hashlib.sha256).hexdigest()
        return hmac.compare_digest(sig, good)

    def blocked(self, ip: str) -> int:
        """잠깐 막힌 상태면 남은 초, 아니면 0."""
        t = time.time()
        with self._lock:
            while self._all_fails and t - self._all_fails[0] > 600:
                self._all_fails.popleft()
            q = self._fails.get(ip) or deque()
            while q and t - q[0] > 600:
                q.popleft()
            if len(q) >= 5:
                return int(600 - (t - q[0])) + 1
            if len(self._all_fails) >= 40:
                return int(600 - (t - self._all_fails[0])) + 1
        return 0

    def check(self, ip: str, password: str) -> bool:
        ok = self.configured and hmac.compare_digest(
            hashlib.sha256(password.encode("utf-8")).digest(), hashlib.sha256(self.password.encode("utf-8")).digest())
        if not ok:
            with self._lock:
                self._fails.setdefault(ip, deque()).append(time.time())
                self._all_fails.append(time.time())
        return ok


class WebServer:
    def __init__(self, api: Api, auth: Auth, host: str = "0.0.0.0", port: int = 8080, trust_proxy: bool = False):
        self.api = api
        self.auth = auth
        self.host, self.port = host, port
        self.trust_proxy = trust_proxy
        self.httpd: ThreadingHTTPServer | None = None

    def start(self, block: bool = True):
        self.httpd = ThreadingHTTPServer((self.host, self.port), self._handler())
        self.httpd.daemon_threads = True
        self.port = self.httpd.server_address[1]
        if block:
            self.httpd.serve_forever()
        else:
            threading.Thread(target=self.httpd.serve_forever, name="web", daemon=True).start()

    def stop(self):
        if self.httpd:
            self.httpd.shutdown()
            self.httpd.server_close()

    def _handler(self):
        srv = self

        class H(BaseHTTPRequestHandler):
            server_version = "kkaebi"
            sys_version = ""
            protocol_version = "HTTP/1.1"

            def log_message(self, fmt, *args):
                pass

            # ---------- 공통 ----------
            def _ip(self) -> str:
                if srv.trust_proxy:
                    xff = self.headers.get("X-Forwarded-For", "")
                    if xff:
                        return xff.split(",")[0].strip()[:64]
                return self.client_address[0]

            def _https(self) -> bool:
                return srv.trust_proxy and self.headers.get("X-Forwarded-Proto", "") == "https"

            def _send(self, code: int, body: bytes, ctype: str, extra: dict | None = None, cache: bool = False):
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "public, max-age=300" if cache else "no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Referrer-Policy", "no-referrer")
                self.send_header("X-Frame-Options", "DENY")
                self.send_header("Content-Security-Policy",
                                 "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; "
                                 "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
                if self._https():
                    self.send_header("Strict-Transport-Security", "max-age=31536000")
                for k, v in (extra or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                if self.command != "HEAD":
                    self.wfile.write(body)

            def _json(self, code: int, obj, extra: dict | None = None):
                self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                           "application/json; charset=utf-8", extra)

            def _authed(self) -> bool:
                c = cookies.SimpleCookie()
                try:
                    c.load(self.headers.get("Cookie", ""))
                except Exception:
                    return False
                m = c.get(COOKIE)
                return srv.auth.valid(m.value if m else None)

            def _cookie(self, value: str, max_age: int) -> str:
                sec = "; Secure" if self._https() else ""
                # Lax: 네이버 앱에서 돌아오거나 링크로 열어도 로그인이 유지되게(다른 사이트의 몰래 요청은 X-Kkaebi 헤더로 막음)
                return f"{COOKIE}={value}; Path=/; Max-Age={max_age}; HttpOnly; SameSite=Lax{sec}"

            def _redirect_https(self) -> bool:
                if srv.trust_proxy and self.headers.get("X-Forwarded-Proto", "") == "http":
                    host = self.headers.get("Host", "")
                    if host:
                        self._send(301, b"", "text/plain", {"Location": f"https://{host}{self.path}"})
                        return True
                return False

            def _body(self, limit: int) -> bytes | None:
                try:
                    n = int(self.headers.get("Content-Length") or 0)
                except ValueError:
                    n = 0
                if n <= 0 or n > limit:
                    self._json(413 if n > limit else 400, {"ok": False, "error": "요청이 너무 크거나 비어 있어요."})
                    return None
                return self.rfile.read(n)

            # ---------- GET ----------
            def do_HEAD(self):
                self.do_GET()

            def do_GET(self):
                u = urlparse(self.path)
                if u.path == "/healthz":
                    self._send(200, b"ok", "text/plain")
                    return
                if self._redirect_https():
                    return
                static = {
                    "/app.js": (APP_JS, "text/javascript; charset=utf-8"),
                    "/app.css": (APP_CSS, "text/css; charset=utf-8"),
                    "/icon.svg": (ICON_SVG, "image/svg+xml"),
                    "/manifest.webmanifest": (MANIFEST, "application/manifest+json"),
                }
                if u.path in static:
                    body, ct = static[u.path]
                    self._send(200, body.encode("utf-8"), ct, cache=True)
                    return
                if u.path == "/favicon.ico":
                    self._send(204, b"", "image/x-icon")
                    return
                if not srv.auth.configured:
                    self._send(503, msg_page(
                        "서버 비밀번호가 아직 없어요. 서버 설정(Environment)에 KKAEBI_PASSWORD 를 "
                        f"{MIN_PASSWORD}자 이상으로 넣고 다시 시작해 주세요."), "text/html; charset=utf-8")
                    return
                if u.path == "/":
                    if self._authed():
                        self._send(200, app_html().encode("utf-8"), "text/html; charset=utf-8")
                    else:
                        self._send(200, LOGIN_HTML.encode("utf-8"), "text/html; charset=utf-8")
                    return
                if not u.path.startswith("/api/"):
                    self._send(404, b"not found", "text/plain")
                    return
                if not self._authed():
                    self._json(401, {"ok": False, "error": "auth"})
                    return
                q = {k: v[0] for k, v in parse_qs(u.query).items()}
                api = srv.api
                try:
                    if u.path == "/api/state":
                        self._json(200, api.state())
                    elif u.path == "/api/runs":
                        self._json(200, api.runs())
                    elif u.path == "/api/records":
                        self._json(200, api.records(q.get("q", ""), q.get("status", ""), q.get("test", "1") == "1",
                                                    int(q.get("limit", "200") or 200)))
                    elif u.path == "/api/usage":
                        self._json(200, api.usage())
                    elif u.path == "/api/settings":
                        self._json(200, api.settings())
                    elif u.path in ("/api/export", "/api/backup"):
                        if u.path == "/api/backup":
                            body, ct, name = backup_bytes(api.db), "application/octet-stream", "kkaebi_backup.sqlite3"
                        else:
                            body, ct, name = api.export(q.get("fmt", "csv"))
                        disp = f"attachment; filename=\"kkaebi\"; filename*=UTF-8''{quote(name)}"
                        self._send(200, body, ct, {"Content-Disposition": disp})
                    else:
                        self._json(404, {"ok": False, "error": "not found"})
                except Exception as e:  # noqa: BLE001
                    log.exception("api GET failed")
                    self._json(500, {"ok": False, "error": f"서버 오류: {e}"})

            # ---------- POST ----------
            def do_POST(self):
                u = urlparse(self.path)
                if self._redirect_https():
                    return
                # 다른 사이트에서 몰래 보내는 요청을 막는 전용 헤더(브라우저는 다른 사이트가 이 헤더를 못 붙이게 함)
                if self.headers.get("X-Kkaebi") != "1":
                    self._json(403, {"ok": False, "error": "forbidden"})
                    return
                if u.path == "/api/login":
                    ip = self._ip()
                    wait = srv.auth.blocked(ip)
                    if wait:
                        self._json(429, {"ok": False, "error": f"비밀번호를 여러 번 틀려서 잠깐 막았어요. {wait // 60 + 1}분 뒤에 다시 해 주세요."})
                        return
                    raw = self._body(4096)
                    if raw is None:
                        return
                    try:
                        pw = str(json.loads(raw.decode("utf-8")).get("password") or "")
                    except Exception:
                        pw = ""
                    if not srv.auth.check(ip, pw):
                        log.info("login failed from %s", ip)
                        self._json(401, {"ok": False, "error": "비밀번호가 맞지 않아요."})
                        return
                    self._json(200, {"ok": True},
                               {"Set-Cookie": self._cookie(srv.auth.make_cookie_value(), SESSION_DAYS * 86400)})
                    return
                if u.path == "/api/logout":
                    self._json(200, {"ok": True}, {"Set-Cookie": self._cookie("", 0)})
                    return
                if not self._authed():
                    self._json(401, {"ok": False, "error": "auth"})
                    return
                if u.path == "/api/import":
                    raw = self._body(MAX_IMPORT)
                    if raw is None:
                        return
                    try:
                        p = json.loads(raw.decode("utf-8"))
                        db_bytes = base64.b64decode(p.get("db") or "")
                        res = srv.api.import_laptop(db_bytes, str(p.get("settings") or ""), str(p.get("api_key") or ""))
                    except Exception as e:  # noqa: BLE001
                        log.exception("import failed")
                        res = {"ok": False, "error": f"가져오기 실패: {e}"}
                    self._json(200, res)
                    return
                if u.path == "/api/sync":
                    raw = self._body(MAX_SYNC)
                    if raw is None:
                        return
                    try:
                        p = json.loads(raw.decode("utf-8"))
                        if not isinstance(p, dict):
                            raise ValueError
                    except Exception:
                        self._json(400, {"ok": False, "error": "요청 형식이 잘못됐어요."})
                        return
                    try:
                        self._json(200, srv.api.sync(p))
                    except Exception as e:  # noqa: BLE001
                        log.exception("sync failed")
                        self._json(500, {"ok": False, "error": f"연동 실패: {e}"})
                    return
                if u.path != "/api/act":
                    self._json(404, {"ok": False, "error": "not found"})
                    return
                raw = self._body(MAX_BODY)
                if raw is None:
                    return
                try:
                    payload = json.loads(raw.decode("utf-8"))
                    if not isinstance(payload, dict):
                        raise ValueError
                except Exception:
                    self._json(400, {"ok": False, "error": "요청 형식이 잘못됐어요."})
                    return
                try:
                    self._json(200, srv.api.act(payload))
                except Exception as e:  # noqa: BLE001
                    log.exception("api act failed")
                    self._json(500, {"ok": False, "error": f"서버 오류: {e}"})

        return H
