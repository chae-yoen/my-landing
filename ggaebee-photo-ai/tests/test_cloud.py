import io
import json
import re
import socket
import threading
import time
import urllib.parse
import zipfile
from pathlib import Path

import pytest
import uvicorn
from conftest import save_jpg, scene
from fake_google import CLIENT, SECRET, FakeGoogle
from fastapi.testclient import TestClient
from test_app import upload, wait

from ggaebee.cloud import COOKIE, Cloud, FileSecrets
from ggaebee.google.auth import REFRESH
from ggaebee.helper import ggaebee_helper as helper
from ggaebee.imaging import loader
from ggaebee.server import create_app

URL, PW = "https://ggaebee.onrender.com", "correct-horse-battery"


@pytest.fixture
def make(tmp_path):
    def app(url=URL, password=PW, **kw):
        return TestClient(create_app(tmp_path / "home", tmp_path / "exp", cloud=Cloud(url, password, "server-secret"), **kw), base_url=url)
    return app


@pytest.fixture
def web(make):
    with make() as c:
        yield c


def enter(c, pw=PW):
    return c.post("/login", json={"password": pw})


def test_everything_is_closed_until_login(web):
    assert "비밀번호" in web.get("/").text and "btn-upload" not in web.get("/").text
    for m, path in (("GET", "/api/projects"), ("GET", "/api/config"), ("GET", "/api/cloud"), ("GET", "/api/google"), ("GET", "/api/photos/1/original"),
                    ("POST", "/api/devices"), ("GET", "/api/deliveries/1/zip"), ("GET", "/api/device/deliveries"), ("GET", "/api/google/callback?state=x")):
        assert web.request(m, path).status_code == 401, path
    assert web.get("/healthz").json() == {"ok": True}
    r = enter(web)
    c = r.headers["set-cookie"]
    assert r.status_code == 200 and all(x in c for x in ("Secure", "HttpOnly", "SameSite=lax", "Path=/"))
    assert "btn-upload" in web.get("/").text and web.get("/api/config").json()["cloud"] is True
    web.post("/api/logout")
    assert web.get("/api/projects").status_code == 401


def test_every_route_needs_a_login(web):
    """주소를 새로 만들어도 문이 열린 채로 남지 않는지 전부 훑어본다."""
    free = {"/login", "/healthz", "/", "/sw.js", "/share"}
    for r in web.app.routes:
        for m in getattr(r, "methods", None) or ():
            if r.path not in free and m != "HEAD":
                assert web.request(m, re.sub(r"\{\w+\}", "1", r.path)).status_code == 401, (m, r.path)


def test_requests_from_other_sites_are_refused(web):
    enter(web)
    assert web.post("/api/projects", json={"name": "x"}, headers={"Origin": "https://evil.com"}).status_code == 403
    assert web.post("/api/projects", json={"name": "x"}, headers={"Origin": "http://ggaebee.onrender.com"}).status_code == 403
    assert web.get("/api/projects", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    assert web.get("/api/projects", headers={"Host": "evil.com"}).status_code == 403
    assert web.post("/api/projects", json={"name": "x"}, headers={"Origin": URL}).status_code == 200


def test_wrong_passwords_are_slowed_down(web, monkeypatch):
    monkeypatch.setattr("ggaebee.cloud_routes.time.sleep", lambda s: None)
    assert [enter(web, "nope").status_code for _ in range(8)] == [401] * 8
    assert enter(web).status_code == 429


def test_short_password_never_opens(make):
    with make(password="1234") as c:
        assert enter(c, "1234").status_code == 403
    with make(password="") as c:
        assert enter(c, "").status_code == 403


def test_changing_the_password_logs_everyone_out(make):
    with make() as c:
        enter(c)
        cookie = c.cookies.get(COOKIE)
    with make() as c:       # 서버가 다시 켜져도 로그인은 남는다
        assert c.get("/api/projects", headers={"Cookie": f"{COOKIE}={cookie}"}).status_code == 200
    with make(password="another-long-password") as c:
        assert c.get("/api/projects", headers={"Cookie": f"{COOKIE}={cookie}"}).status_code == 401


def test_secrets_are_encrypted_on_disk(tmp_path):
    a = FileSecrets(tmp_path / "s", "key")
    a.set("token", "very-secret")
    assert b"very-secret" not in (tmp_path / "s").read_bytes()
    assert FileSecrets(tmp_path / "s", "key").get("token") == "very-secret" and FileSecrets(tmp_path / "s", "other").get("token") is None
    b = FileSecrets(tmp_path / "t", "")
    b.set("token", "x")
    assert not b.persistent and not (tmp_path / "t").exists()


def test_local_only_features_are_off(web, tmp_path):
    enter(web)
    pr = web.post("/api/projects", json={"name": "a"}).json()["id"]
    assert web.post("/api/watch", json={"folder": str(tmp_path), "role": "new", "project_id": pr}).status_code == 400
    assert web.post("/api/pick-folder").status_code == 400 and web.post("/api/open-folder", json={}).status_code == 400


def test_google_login_returns_to_the_server(make, tmp_path, monkeypatch):
    for k in ("HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
        monkeypatch.delenv(k, raising=False)
    g = FakeGoogle()
    try:
        with make(endpoints=g.endpoints, retry_scale=.004) as c:
            enter(c)
            back = URL + "/api/google/callback"
            assert c.get("/api/google").json()["redirect"] == back
            js = lambda kind, uris: json.dumps({kind: {"client_id": CLIENT, "client_secret": SECRET, "redirect_uris": uris}})  # noqa: E731
            assert "웹 애플리케이션" in c.put("/api/google/client", json={"json_text": js("installed", [])}).json()["error"]
            assert back in c.put("/api/google/client", json={"json_text": js("web", ["https://x"])}).json()["error"]
            assert c.put("/api/google/client", json={"json_text": js("web", [back])}).status_code == 200
            url = c.post("/api/google/login", json={"features": ["import"], "consent": True}).json()["url"]
            q = {k: v[0] for k, v in urllib.parse.parse_qs(urllib.parse.urlsplit(url).query).items()}
            assert q["redirect_uri"] == back
            g.codes["C"] = {**q, "scopes": q["scope"].split()}
            nav = {"Sec-Fetch-Site": "cross-site"}
            assert c.get("/api/google/callback", params={"code": "C", "state": "wrong"}, headers=nav).status_code == 404
            r = c.get("/api/google/callback", params={"code": "C", "state": q["state"]}, headers=nav)
            assert "연결했어요" in r.text and c.get("/api/google").json()["state"] == "connected"
        raw = b"".join(f.read_bytes() for f in (tmp_path / "home").iterdir() if f.is_file())
        token = next(iter(g.refresh))
        assert token.encode() not in raw and SECRET.encode() not in raw
        assert FileSecrets(tmp_path / "home" / "secrets.bin", "server-secret").get(REFRESH) == token
    finally:
        g.close()


def test_phone_can_download_the_lightroom_folder(web, tmp_path):
    enter(web)
    pr = web.post("/api/projects", json={"name": "녹향뭉티기"}).json()["id"]
    upload(web, save_jpg(tmp_path / "고기.jpg", scene(seed=1)), project=pr)
    ids = [p["id"] for p in wait(web, pr)]
    r = web.post("/api/lightroom/send", json={"ids": ids}).json()
    assert str(tmp_path) not in r["folder"]
    z = web.get(f"/api/deliveries/{r['delivery']}/zip")
    names = zipfile.ZipFile(io.BytesIO(z.content)).namelist()
    assert len(names) == 1 and names[0].endswith("/고기.jpg") and not list((tmp_path / "home" / "cache").glob("*.zip"))
    assert web.post("/api/presets", json={"ids": ids, "scope": "personal"}).json()["delivery"]


def serve(app, port):
    s = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
    t = threading.Thread(target=s.run, daemon=True)
    t.start()
    while not s.started:
        time.sleep(.02)
    return s, t


def test_helper_brings_the_folder_to_the_pc(tmp_path, monkeypatch):
    monkeypatch.setenv("no_proxy", "127.0.0.1")
    monkeypatch.setattr(helper, "HOME", tmp_path / "helper-home")
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    app = create_app(tmp_path / "home", tmp_path / "exp", cloud=Cloud(url, PW, "k"))
    server, thread = serve(app, port)
    try:
        import httpx

        c = httpx.Client(base_url=url, trust_env=False, timeout=30)
        token = re.search(COOKIE + "=([^;]+)", enter(c).headers["set-cookie"])[1]
        c.headers["Cookie"] = f"{COOKIE}={token}"
        z = zipfile.ZipFile(io.BytesIO(c.post("/api/devices", json={"name": "집 PC"}).content))
        z.extractall(tmp_path / "unzipped")
        assert b"\r\n" in z.read("ggaebee-helper/install.bat")
        cfg, pc = helper.load_config(tmp_path / "unzipped" / "ggaebee-helper"), tmp_path / "사진"
        assert helper.step(cfg, pc) == 0
        pr = c.post("/api/projects", json={"name": "녹향 뭉티기"}).json()["id"]
        upload(c, save_jpg(tmp_path / "고기 #1.jpg", scene(seed=1)), project=pr)
        r = c.post("/api/lightroom/send", json={"ids": [p["id"] for p in wait(c, pr)]}).json()
        assert helper.step(cfg, pc) == 1 and helper.step(cfg, pc) == 0
        got = pc / r["folder"] / "고기 #1.jpg"
        assert got.read_bytes() == (tmp_path / "exp" / r["folder"] / "고기 #1.jpg").read_bytes()
        assert not list(pc.glob(".*"))
        i = c.get("/api/cloud").json()
        assert i["deliveries"][0]["taken"] and i["deliveries"][0]["place"] == str(got.parent) and i["devices"][0]["name"] == "집 PC" and i["devices"][0]["seen"]
        # 도우미의 열쇠로는 사진이나 설정을 볼 수 없다
        assert httpx.get(url + "/api/projects", headers={"Authorization": "Bearer " + cfg["token"]}, trust_env=False).status_code == 401
        c.delete(f"/api/devices/{i['devices'][0]['id']}")
        with pytest.raises(helper.Stop):
            helper.step(cfg, pc)
    finally:
        server.should_exit = True
        thread.join(20)


def test_helper_never_writes_outside_its_folder():
    for bad in ("../x.jpg", "/etc/x.jpg", "a/../../x.jpg", "C:\\x.jpg", "a\\..\\x.jpg", "", "con.jpg", "x.jpg.", "a/ /x.jpg"):
        with pytest.raises(ValueError):
            helper.safe_parts(bad)
    assert helper.safe_parts("라이트룸 전달/녹향_2026/고기.jpg") == ["라이트룸 전달", "녹향_2026", "고기.jpg"]
    assert loader.RAW_EXTS | {".jpg", ".jpeg", ".png", ".xmp"} <= helper.ALLOWED and ".exe" not in helper.ALLOWED


def test_old_deliveries_are_cleaned(web, tmp_path, monkeypatch):
    enter(web)
    r = web.post("/api/lightroom/testkit").json()
    d = tmp_path / "exp" / r["folder"]
    assert d.is_dir()
    web.app.state.studio.store.run("UPDATE deliveries SET taken=1")
    web.post("/api/lightroom/testkit")
    assert not d.exists() and web.get(f"/api/deliveries/{r['delivery']}/zip").status_code == 404
    assert Path(tmp_path / "exp").is_dir()


def test_phone_share_sheet(web):
    """공유로 온 사진은 화면 쪽(sw.js)이 맡는다. 서버까지 오면 아무것도 저장하지 않고 다시 공유해 달라고 돌려보낸다."""
    t = web.get("/static/app.webmanifest").json()["share_target"]
    assert (t["action"], t["method"], t["enctype"]) == ("/share", "POST", "multipart/form-data") and "image/*" in t["params"]["files"][0]["accept"]
    js = web.get("/sw.js")
    assert js.status_code == 200 and "javascript" in js.headers["content-type"] and f'getAll("{t["params"]["files"][0]["name"]}")' in js.text
    r = web.post("/share", files={"photos": ("a.jpg", b"x")}, headers={"Origin": "null"}, follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == "/?shared=again"
    assert "비밀번호" in web.get("/?shared=again").text and web.post("/share", headers={"Host": "evil.com"}).status_code == 403
