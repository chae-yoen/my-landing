import base64
import io
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import quote

import pytest
from conftest import make_dng, save_jpg, scene
from fastapi.testclient import TestClient
from PIL import Image

from ggaebee.ai import claude_vision
from ggaebee.server import create_app
from ggaebee.studio import hash_file


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    with TestClient(create_app(tmp_path / "home", tmp_path / "exp"), base_url="http://127.0.0.1:8765") as c:
        yield c


def upload(c, path, name=None, project=None):
    project = project or c.post("/api/projects", json={"name": "테스트"}).json()["id"]
    r = c.post(f"/api/projects/{project}/photos", content=path.read_bytes(), headers={"X-Filename": quote(name or path.name)})
    assert r.status_code == 200, r.text
    return project, r.json()


def wait(c, project):
    for _ in range(300):
        ps = c.get(f"/api/projects/{project}/photos").json()
        if all(p["status"] in ("done", "error") for p in ps):
            return ps
        time.sleep(.05)
    raise AssertionError("처리가 끝나지 않았어요")


def test_whole_flow(app, tmp_path):
    j, d = save_jpg(tmp_path / "국밥.jpg", scene(tint=(1.2, .95, .6))), make_dng(tmp_path / "b.dng")
    h = hash_file(j)
    pr, a = upload(app, j, "녹향/국밥.jpg")
    upload(app, d, project=pr)
    assert upload(app, j, project=pr)[1]["duplicate"]
    ps = wait(app, pr)
    assert [p["status"] for p in ps] == ["done", "done"] and ps[0]["folder"] == "녹향"
    x = app.get(f"/api/photos/{a['id']}").json()
    v = x["values"] | {"Exposure2012": 1.23}
    assert app.put(f"/api/photos/{a['id']}/edit", json={"values": v, "strength": 100}).status_code == 200
    assert app.get(f"/api/photos/{a['id']}").json()["values"]["Exposure2012"] == 1.23
    # 직접 고친 사진은 일괄 보정이 덮어쓰지 않는다
    ids = [p["id"] for p in ps]
    assert app.post("/api/auto", json={"ids": ids}).json() == {"queued": 1, "skipped_edited": 1}
    wait(app, pr)
    r = app.post("/api/lightroom/send", json={"ids": ids}).json()
    assert all(i["ok"] for i in r["results"])
    pre = app.post("/api/presets", json={"ids": ids, "scope": "photo"}).json()
    assert len(pre["presets"]) == 2
    assert app.post("/api/presets/cleanup", json={"ids": None}).json()["removed"] == 2
    kit = app.post("/api/lightroom/testkit").json()
    assert kit["folder"]
    assert hash_file(j) == h
    for i in ids:
        assert app.delete(f"/api/photos/{i}").status_code == 200
    assert j.exists() and app.get(f"/api/projects/{pr}/photos").json() == []


def test_bad_files_are_reported_not_fatal(app, tmp_path):
    bad = tmp_path / "x.jpg"; bad.write_bytes(b"hello" * 100)
    pr, _ = upload(app, bad)
    p = wait(app, pr)[0]
    assert p["status"] == "error" and p["error"]
    r = app.post(f"/api/projects/{pr}/photos", content=b"MZ", headers={"X-Filename": "virus.exe"})
    assert r.status_code == 400 and "error" in r.json()


def test_names_cannot_escape_the_library(app, tmp_path):
    j = save_jpg(tmp_path / "a.jpg")
    pr, a = upload(app, j, "../../../../etc/evil.jpg")
    p = wait(app, pr)[0]
    assert ".." not in p["name"] and ".." not in p["folder"].split("/")
    r = app.post("/api/lightroom/send", json={"ids": [a["id"]]}).json()
    files = [f for f in tmp_path.rglob("*evil*")]
    assert files and all(str(f).startswith(str(tmp_path / "exp")) for f in files) and r["results"][0]["ok"]


def test_other_sites_cannot_use_the_server(app):
    assert app.get("/api/config", headers={"Host": "evil.example"}).status_code == 403
    assert app.post("/api/projects", json={"name": "x"}, headers={"Origin": "https://evil.example"}).status_code == 403
    assert app.post("/api/projects", json={"name": "x"}, headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    assert app.post("/api/open-folder", json={"path": "/etc"}).status_code >= 400


@pytest.fixture
def fake_claude(monkeypatch):
    seen = {"bodies": [], "status": 200}

    class H(BaseHTTPRequestHandler):
        def do_POST(self):
            seen["bodies"].append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            text = json.dumps({"category": "cafe", "confidence": .9, "subject": "라떼", "light": "창가 자연광", "moody": .1, "advice": "거품이 날아가지 않게"})
            ok = {"id": "m", "type": "message", "role": "assistant", "model": "x", "stop_reason": "end_turn", "stop_sequence": None,
                  "content": [{"type": "text", "text": text}], "usage": {"input_tokens": 1500, "output_tokens": 100}}
            body = json.dumps(ok if seen["status"] == 200 else {"type": "error", "error": {"type": "authentication_error", "message": "no"}}).encode()
            self.send_response(seen["status"]); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(body))); self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    s = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    for k in ("HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("ANTHROPIC_BASE_URL", f"http://127.0.0.1:{s.server_port}")
    yield seen
    s.shutdown()


def run_claude(app, ids, **kw):
    r = app.post("/api/ai/claude/run", json={"ids": ids, "model": "claude-opus-5-6", **kw})
    for _ in range(200):
        job = app.get("/api/status").json()["claude"]["job"]
        if job["state"] != "running":
            return r, job
        time.sleep(.05)


def test_claude_needs_consent_and_gets_no_location(app, tmp_path, fake_claude, gps_exif, monkeypatch):
    pr, a = upload(app, save_jpg(tmp_path / "비밀장소.jpg", scene(1600, 1000), exif=gps_exif))
    wait(app, pr)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
    r, _ = run_claude(app, [a["id"]], consent=False)
    assert r.status_code >= 400 and not fake_claude["bodies"]
    r, job = run_claude(app, [a["id"]], consent=True)
    assert job["state"] == "done" and not job["error"], job
    body = fake_claude["bodies"][0]
    raw = base64.b64decode(body["messages"][0]["content"][0]["source"]["data"])
    im = Image.open(io.BytesIO(raw))
    assert max(im.size) == 768 and not im.getexif() and "TESTCAM".encode() not in raw
    assert "비밀장소" not in json.dumps(body, ensure_ascii=False)
    wait(app, pr)
    assert app.get(f"/api/photos/{a['id']}").json()["category"] == "cafe"
    c = app.get("/api/status").json()["claude"]
    assert c["calls"] == 1 and c["usd"] == pytest.approx((1500 * 4 + 100 * 20) / 1e6)
    # 같은 사진은 다시 보내지 않는다
    assert app.post("/api/ai/claude/estimate", json={"ids": [a["id"]], "model": "claude-opus-5-6"}).json()["photos"] == 0


def test_claude_bad_key_is_explained(app, tmp_path, fake_claude, monkeypatch):
    fake_claude["status"] = 401
    pr, a = upload(app, save_jpg(tmp_path / "a.jpg"))
    wait(app, pr)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "bad")
    _, job = run_claude(app, [a["id"]], consent=True)
    assert "API 키" in job["error"]


def test_cost_estimate():
    assert claude_vision.image_tokens(4000, 3000) == 28 * 21
    assert claude_vision.estimate("claude-haiku-5-5", [(4000, 3000)])["usd"] < claude_vision.estimate("claude-opus-5-6", [(4000, 3000)])["usd"]


def test_no_opencv_or_libraw_file_paths():
    """윈도우 사용자 이름이 한글이면 이 함수들은 파일을 못 연다. 항상 내용을 넘겨야 한다."""
    import re
    from pathlib import Path
    code = Path(__file__).parents[1] / "ggaebee"
    bad = [f.name for f in code.rglob("*.py") if re.search(r"cv2\.(imread|imwrite)\(|rawpy\.imread\(str|readNetFromONNX\(str", f.read_text(encoding="utf-8"))]
    assert not bad


def test_run_bat_shows_the_current_version():
    from pathlib import Path
    from ggaebee import __version__
    assert f"GGAEBEE PHOTO AI {__version__}\r\n".encode() in (Path(__file__).parents[1] / "run.bat").read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")


def test_packages_are_installed_outside_the_program_folder():
    """바탕 화면·OneDrive처럼 깊은 폴더에 풀면 윈도우의 260자 경로 제한에 걸린다."""
    import importlib.util
    from pathlib import Path
    root = Path(__file__).parents[1]
    spec = importlib.util.spec_from_file_location("launch", root / "launch.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    assert m.ENV == Path.home() / ".ggaebee" / "venv" and root not in m.ENV.parents


def test_deleted_photo_numbers_are_never_used_again(app, tmp_path):
    """번호를 다시 쓰면 브라우저가 기억해 둔 예전 사진의 작은 그림이 새 사진 자리에 나온다."""
    def add(name, gain):
        f = tmp_path / name
        save_jpg(f, scene(gain=gain))
        project, r = upload(app, f)
        wait(app, project)
        return project, app.get(f"/api/projects/{project}/photos").json()[0]
    p1, one = add("a.jpg", 1.0)
    app.delete(f"/api/projects/{p1}")
    p2, two = add("b.jpg", .5)
    app.delete(f"/api/photos/{two['id']}")
    _, three = add("a.jpg", 1.0)
    assert one["id"] < two["id"] < three["id"] and len({one["v"], two["v"], three["v"]}) == 3
