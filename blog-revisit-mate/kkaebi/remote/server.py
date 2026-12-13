"""휴대폰 리모컨: PC 프로그램이 같은 와이파이(또는 Tailscale)로 휴대폰용 화면을 열어 준다.

- 네이버 로그인·브라우저·AI 는 전부 PC 에서만 동작한다. 휴대폰은 검토·승인만 한다.
- 접속은 사설망(같은 와이파이, Tailscale) 주소에서만 받고, QR 에 들어 있는 비밀 코드가 있어야 한다.
- 네이버 로그인 정보나 API 키는 휴대폰으로 절대 보내지 않는다.
"""
from __future__ import annotations

import hmac
import ipaddress
import json
import logging
import os
import socket
import subprocess
import sys
import threading
import time
from collections import deque
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from .page import PAGE_HTML

log = logging.getLogger("kkaebi")

COOKIE = "kkaebi_remote"
_TAILSCALE_V4 = ipaddress.ip_network("100.64.0.0/10")
_TAILSCALE_V6 = ipaddress.ip_network("fd7a:115c:a1e0::/48")
_MAX_BODY = 64 * 1024
# 집 공유기(와이파이)·Tailscale 주소 범위만 (인터넷의 다른 주소는 모두 거절)
_HOME_NETS = [ipaddress.ip_network(n) for n in (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "fc00::/7")]


def client_allowed(ip: str) -> bool:
    """같은 집 와이파이·Tailscale 처럼 '내 기기끼리'의 주소에서 온 접속만 받는다."""
    try:
        a = ipaddress.ip_address(ip.split("%")[0])
    except ValueError:
        return False
    if getattr(a, "ipv4_mapped", None):
        a = a.ipv4_mapped
    if a.is_loopback or a.is_link_local:
        return True
    return any(a in n for n in _HOME_NETS if n.version == a.version)


def _tailscale_ips() -> list[str]:
    exes = ["tailscale"]
    if sys.platform == "win32":
        exes.insert(0, os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"), "Tailscale", "tailscale.exe"))
    elif sys.platform == "darwin":
        exes.append("/Applications/Tailscale.app/Contents/MacOS/Tailscale")
    for exe in exes:
        try:
            kw = {}
            if sys.platform == "win32":
                kw["creationflags"] = 0x08000000  # CREATE_NO_WINDOW: 검은 창이 번쩍이지 않게
            out = subprocess.run([exe, "ip", "-4"], capture_output=True, text=True, timeout=2, **kw)
            ips = [x.strip() for x in out.stdout.split() if x.strip()]
            if ips:
                return ips
        except Exception:
            continue
    return []


def local_addresses() -> list[tuple[str, str]]:
    """휴대폰이 접속할 수 있는 이 PC 의 주소들: [(설명, IP)] — Tailscale 이 먼저."""
    found: list[str] = []
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            found.append(info[4][0])
    except Exception:
        pass
    try:
        # 실제로 패킷을 보내지 않고, 인터넷으로 나가는 쪽 네트워크의 내 주소만 알아낸다
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))
        found.insert(0, s.getsockname()[0])
        s.close()
    except Exception:
        pass
    found += _tailscale_ips()
    out: list[tuple[str, str]] = []
    seen = set()
    for ip in found:
        if ip in seen:
            continue
        seen.add(ip)
        try:
            a = ipaddress.ip_address(ip)
        except ValueError:
            continue
        if a.is_loopback or a.is_link_local:
            continue
        if a in _TAILSCALE_V4:
            out.insert(0, ("Tailscale (밖에서도 접속)", ip))
        elif any(a in n for n in _HOME_NETS if n.version == 4):
            out.append(("같은 와이파이", ip))
    return out


class RemoteServer:
    """휴대폰 리모컨용 작은 웹 서버. api 는 state() 와 act(payload) 를 가진 객체."""

    def __init__(self, api, port: int, token: str):
        self.api = api
        self.port = port
        self.token = token
        self.last_seen = 0.0
        # 최근 접속 시도 (연결 문제 진단용) [(시각, 주소, 결과)]
        self.attempts: deque = deque(maxlen=8)
        self._httpd: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    @property
    def running(self) -> bool:
        return self._httpd is not None

    @property
    def active(self) -> bool:
        """최근 3분 안에 휴대폰이 접속해 있었는지(휴대폰으로 작업 중인지).

        휴대폰은 네이버 앱에서 댓글을 쓰는 동안 리모컨 화면이 멈추므로 넉넉하게 본다."""
        return self.running and time.time() - self.last_seen < 180

    def start(self) -> int:
        if self._httpd:
            return self.port
        handler = self._make_handler()
        last_err = None
        for port in range(self.port, self.port + 10):
            try:
                self._httpd = ThreadingHTTPServer(("0.0.0.0", port), handler)
                self.port = port
                break
            except OSError as e:
                last_err = e
        if self._httpd is None:
            raise OSError(f"휴대폰 연결용 포트를 열지 못했어요: {last_err}")
        self._httpd.daemon_threads = True
        self._thread = threading.Thread(target=self._httpd.serve_forever, name="remote", daemon=True)
        self._thread.start()
        return self.port

    def stop(self):
        h, self._httpd = self._httpd, None
        if h:
            try:
                h.shutdown()
                h.server_close()
            except Exception:
                pass

    def url(self, ip: str) -> str:
        return f"http://{ip}:{self.port}/?t={self.token}"

    # ------------------------------------------------------------------
    def _make_handler(self):
        server = self

        class Handler(BaseHTTPRequestHandler):
            server_version = "kkaebi"
            sys_version = ""

            def log_message(self, fmt, *args):  # 접속 기록을 콘솔에 남기지 않음
                pass

            # ---------- 공통 ----------
            def _send(self, code: int, body: bytes, ctype: str, extra: dict | None = None):
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Referrer-Policy", "no-referrer")
                self.send_header("X-Frame-Options", "DENY")
                for k, v in (extra or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                if self.command != "HEAD":
                    self.wfile.write(body)

            def _json(self, code: int, obj):
                self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

            def _authed(self) -> bool:
                c = cookies.SimpleCookie()
                try:
                    c.load(self.headers.get("Cookie", ""))
                except Exception:
                    return False
                m = c.get(COOKIE)
                return bool(m and server.token and hmac.compare_digest(m.value, server.token))

            def _note(self, result: str):
                server.attempts.append((time.time(), self.client_address[0], result))

            def _allowed(self) -> bool:
                if client_allowed(self.client_address[0]):
                    return True
                self._note("막음(집 와이파이·Tailscale 주소가 아님)")
                self._send(403, "이 주소에서는 접속할 수 없어요.".encode("utf-8"), "text/plain; charset=utf-8")
                return False

            # ---------- GET ----------
            def do_GET(self):
                if not self._allowed():
                    return
                u = urlparse(self.path)
                if u.path == "/":
                    t = (parse_qs(u.query).get("t") or [""])[0]
                    if t:
                        if server.token and hmac.compare_digest(t, server.token):
                            self._note("QR 로 접속 성공")
                            # 비밀 코드는 주소창에서 지우고 쿠키로만 기억(30일)
                            ck = f"{COOKIE}={server.token}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Strict"
                            self._send(303, b"", "text/plain", {"Location": "/", "Set-Cookie": ck})
                        else:
                            self._note("접속 코드가 맞지 않음(예전 QR)")
                            self._send(401, _msg_page("접속 코드가 맞지 않아요. PC 프로그램의 QR 을 다시 찍어 주세요."), "text/html; charset=utf-8")
                        return
                    if not self._authed():
                        self._note("접속 코드 없음(QR 로 다시 열어야 함)")
                        self._send(401, _msg_page("PC 프로그램의 [📱 휴대폰으로 하기]에 있는 QR 을 휴대폰 카메라로 찍어 주세요."), "text/html; charset=utf-8")
                        return
                    server.last_seen = time.time()
                    self._note("리모컨 화면 열림")
                    self._send(200, PAGE_HTML.encode("utf-8"), "text/html; charset=utf-8")
                    return
                if u.path == "/api/state":
                    if not self._authed():
                        self._json(401, {"ok": False, "error": "auth"})
                        return
                    server.last_seen = time.time()
                    try:
                        self._json(200, server.api.state())
                    except Exception as e:
                        log.exception("remote state failed")
                        self._json(500, {"ok": False, "error": str(e)})
                    return
                if u.path == "/favicon.ico":
                    self._send(204, b"", "image/x-icon")
                    return
                self._send(404, b"not found", "text/plain")

            # ---------- POST ----------
            def do_POST(self):
                if not self._allowed():
                    return
                if urlparse(self.path).path != "/api/act":
                    self._send(404, b"not found", "text/plain")
                    return
                # 다른 사이트에서 몰래 보내는 요청을 막기 위해 쿠키 + 전용 헤더 둘 다 필요
                if not self._authed() or self.headers.get("X-Kkaebi") != "1":
                    self._json(401, {"ok": False, "error": "auth"})
                    return
                try:
                    n = int(self.headers.get("Content-Length") or 0)
                except ValueError:
                    n = 0
                if n <= 0 or n > _MAX_BODY:
                    self._json(400, {"ok": False, "error": "요청이 너무 크거나 비어 있어요."})
                    return
                try:
                    payload = json.loads(self.rfile.read(n).decode("utf-8"))
                    if not isinstance(payload, dict):
                        raise ValueError
                except Exception:
                    self._json(400, {"ok": False, "error": "요청 형식이 잘못됐어요."})
                    return
                server.last_seen = time.time()
                try:
                    self._json(200, server.api.act(payload))
                except Exception as e:
                    log.exception("remote act failed")
                    self._json(500, {"ok": False, "error": str(e)})

        return Handler


def _msg_page(msg: str) -> bytes:
    return (
        "<!doctype html><html lang='ko'><head><meta charset='utf-8'>"
        "<meta name='viewport' content='width=device-width,initial-scale=1'><title>깨비 답방 리모컨</title></head>"
        "<body style=\"font-family:sans-serif;padding:40px 24px;text-align:center;color:#222\">"
        "<h2 style='color:#03C75A'>🧡 깨비 답방 리모컨</h2>"
        f"<p style='font-size:17px;line-height:1.6'>{msg}</p></body></html>"
    ).encode("utf-8")
