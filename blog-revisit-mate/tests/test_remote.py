"""휴대폰 리모컨 서버: 접속 제한(사설망만, 비밀 코드 필요)과 기본 동작."""
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from kkaebi.remote.server import RemoteServer, client_allowed  # noqa: E402


def test_only_home_and_tailscale_addresses_allowed():
    for ip in ("127.0.0.1", "192.168.0.12", "10.0.0.5", "172.20.1.1", "100.101.102.103", "::1",
               "fd7a:115c:a1e0::1", "::ffff:192.168.1.2", "fe80::1%3"):
        assert client_allowed(ip), ip
    for ip in ("8.8.8.8", "1.1.1.1", "203.0.113.9", "2001:4860:4860::8888", "nonsense"):
        assert not client_allowed(ip), ip


class FakeApi:
    def __init__(self):
        self.acts = []

    def state(self):
        return {"ok": True, "items": []}

    def act(self, p):
        self.acts.append(p)
        return {"ok": True}


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def _req(url, data=None, headers=None):
    opener = urllib.request.build_opener(_NoRedirect)
    req = urllib.request.Request(url, data=data, headers=headers or {})
    try:
        r = opener.open(req, timeout=5)
        return r.status, dict(r.headers), r.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()


def test_server_requires_secret_code():
    api = FakeApi()
    srv = RemoteServer(api, 18765, "secret-code-123")
    port = srv.start()
    base = f"http://127.0.0.1:{port}"
    try:
        # 코드 없이: 화면도 상태도 못 봄
        assert _req(base + "/")[0] == 401
        assert _req(base + "/api/state")[0] == 401
        assert _req(base + "/?t=wrong")[0] == 401
        # 맞는 코드: 쿠키를 받고 주소창에서 코드를 지움
        code, headers, _ = _req(base + "/?t=secret-code-123")
        assert code == 303 and headers["Location"] == "/"
        cookie = headers["Set-Cookie"].split(";")[0]
        assert "HttpOnly" in headers["Set-Cookie"]
        code, _, body = _req(base + "/", headers={"Cookie": cookie})
        assert code == 200 and "깨비 답방".encode() in body
        code, _, body = _req(base + "/api/state", headers={"Cookie": cookie})
        assert code == 200 and json.loads(body)["ok"] is True
        # 동작 요청은 쿠키 + 전용 헤더 둘 다 있어야 함(다른 사이트에서 몰래 보내기 방지)
        payload = json.dumps({"action": "pause"}).encode()
        assert _req(base + "/api/act", payload, {"Cookie": cookie, "Content-Type": "application/json"})[0] == 401
        code, _, body = _req(base + "/api/act", payload, {"Cookie": cookie, "Content-Type": "application/json", "X-Kkaebi": "1"})
        assert code == 200 and api.acts == [{"action": "pause"}]
        assert srv.active
    finally:
        srv.stop()


def test_firewall_script_only_opens_remote_ports_for_home_networks():
    from kkaebi.remote import firewall

    exe = r"C:\Users\me\Desktop\깨비의블로그답방메이트\깨비의'블로그.exe"
    sc = firewall.build_script(exe)
    assert "-Direction Inbound -Action Allow -Protocol TCP -LocalPort '8765-8774'" in sc
    assert "'LocalSubnet','100.64.0.0/10'" in sc and "-Profile Any" in sc
    assert "깨비의''블로그.exe'" in sc  # 따옴표가 든 경로도 안전하게
    # 파이썬으로 실행 중일 때는 python.exe 규칙을 지우지 않음
    assert "Get-NetFirewallApplicationFilter" not in firewall.build_script(None)
    assert firewall.program_path() is None


def test_server_records_attempts():
    srv = RemoteServer(FakeApi(), 18780, "code-xyz")
    port = srv.start()
    try:
        _req(f"http://127.0.0.1:{port}/")
        _req(f"http://127.0.0.1:{port}/?t=code-xyz")
        res = [a[2] for a in srv.attempts]
        assert any("코드 없음" in r for r in res) and any("성공" in r for r in res)
    finally:
        srv.stop()
