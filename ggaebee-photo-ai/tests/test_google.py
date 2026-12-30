import io
import json
import time
import urllib.request

import pytest
from conftest import save_jpg, scene
from fake_google import CLIENT, SECRET, FakeGoogle, MemorySecrets
from fastapi.testclient import TestClient
from PIL import Image
from test_app import upload, wait

from ggaebee.google.auth import PICK, REFRESH, SAVE
from ggaebee.server import create_app


@pytest.fixture
def g(tmp_path, monkeypatch, gps_exif):
    for k in ("HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
        monkeypatch.delenv(k, raising=False)
    lib = []
    for i in range(3):
        f = save_jpg(tmp_path / f"g{i}.jpg", scene(seed=i, gain=.6 + i * .2))
        lib.append({"id": f"id{i}", "filename": f"2026_{i}.jpg", "data": f.read_bytes(), "width": 480, "height": 320})
    x = FakeGoogle(lib)
    yield x
    x.close()


@pytest.fixture
def make(tmp_path, g):
    secrets = MemorySecrets()

    def app():
        return TestClient(create_app(tmp_path / "home", tmp_path / "exp", secret_store=secrets, endpoints=g.endpoints, retry_scale=.004, watch_every=.05),
                          base_url="http://127.0.0.1:8765")
    app.secrets = secrets
    return app


@pytest.fixture
def app(make):
    with make() as c:
        yield c


def browse(url):
    with urllib.request.urlopen(url) as r:
        return r.read().decode()


def login(c, features=("import", "upload"), **kw):
    c.put("/api/google/client", json={"client_id": CLIENT, "client_secret": SECRET})
    r = c.post("/api/google/login", json={"features": list(features), "consent": True, **kw})
    assert r.status_code == 200, r.text
    page = browse(r.json()["url"])
    for _ in range(100):
        s = c.get("/api/google").json()
        if s["login"]["state"] not in ("waiting", "exchanging"):
            return s, page
        time.sleep(.02)
    raise AssertionError(s)


def job(c, kind):
    for _ in range(1000):
        j = c.get("/api/google").json()[kind]
        if j["state"] not in ("picking", "running"):
            return j
        time.sleep(.02)
    raise AssertionError(j)


def project(c, name="녹향뭉티기"):
    return c.post("/api/projects", json={"name": name}).json()["id"]


def get_photos(c, pr):
    r = c.post("/api/google/import", json={"project_id": pr})
    assert r.status_code == 200, r.text
    return job(c, "import")


# --- 계정 ---------------------------------------------------------------------
def test_login_minimum_scopes_and_disconnect(app, g, make, tmp_path):
    assert app.get("/api/google").json()["state"] == "no_client"
    app.put("/api/google/client", json={"client_id": CLIENT, "client_secret": SECRET})
    assert app.post("/api/google/login", json={"features": ["import"]}).status_code == 400      # 안내에 동의하기 전
    s, page = login(app, ["import"])
    assert s["state"] == "connected" and s["email"] == g.email and s["features"] == {"import": True, "upload": False}
    assert "연결했어요" in page
    assert set(list(g.refresh.values())[0]) == {"openid", "email", PICK}        # 저장 권한은 달라고 하지 않았다
    r = app.post("/api/google/upload", json={"project_id": project(app), "source": "app", "consent": True})
    assert r.status_code == 400 and "권한" in r.json()["error"]
    s, _ = login(app, ["upload"])       # 이미 받은 권한은 유지하면서 더한다
    assert s["features"] == {"import": True, "upload": True}
    # 비밀은 데이터베이스 파일에 남지 않는다
    raw = b"".join(f.read_bytes() for f in (tmp_path / "home").glob("library.db*"))
    assert SECRET.encode() not in raw and make.secrets.get(REFRESH).encode() not in raw and b"access" not in raw
    token = make.secrets.get(REFRESH)
    assert app.post("/api/google/disconnect").json() == {"revoked": True}
    assert g.revoked == [token] and make.secrets.get(REFRESH) is None and app.get("/api/google").json()["state"] == "disconnected"


def test_login_problems(app, g):
    g.deny = True
    s, page = login(app)
    assert s["state"] == "disconnected" and "허용하지 않았어요" in s["login"]["error"] and "연결하지 못했어요" in page
    g.deny, g.withhold = False, {SAVE}
    s, _ = login(app)
    assert s["features"] == {"import": True, "upload": False} and "일부 권한" in s["login"]["error"]
    # 다른 사이트가 만든 가짜 돌아오기 주소는 무시한다
    g.withhold = set()
    url = app.post("/api/google/login", json={"features": ["import"], "consent": True}).json()["url"]
    back = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)["redirect_uri"][0]
    with pytest.raises(urllib.error.HTTPError):
        browse(back + "/?code=evil&state=wrong")
    assert app.get("/api/google").json()["login"]["state"] == "waiting"
    r = app.put("/api/google/client", json={"json_text": json.dumps({"web": {"client_id": CLIENT}})})
    assert r.status_code == 400 and "데스크톱" in r.json()["error"]


def test_change_account_revokes_the_old_one(app, g, make):
    login(app)
    old, g.email = make.secrets.get(REFRESH), "second@example.com"
    s, _ = login(app, change_account=True)
    assert s["email"] == "second@example.com" and g.revoked == [old]


def test_expired_login_asks_to_reconnect(app, g):
    login(app)
    g.refresh.clear()
    g.access.clear()
    r = app.post("/api/google/import", json={"project_id": project(app)})
    assert r.status_code == 400 and "다시 연결" in r.json()["error"]
    assert app.get("/api/google").json()["state"] == "expired"
    s, _ = login(app)
    assert s["state"] == "connected"


# --- 가져오기 ------------------------------------------------------------------
def test_import_registers_corrects_and_skips_duplicates(app, g):
    g.library.append({"id": "v", "filename": "v.mp4", "type": "VIDEO", "mimeType": "video/mp4", "data": b"", "width": 1, "height": 1})
    g.pick_after = 3
    login(app, ["import"])
    pr = project(app)
    j = get_photos(app, pr)
    assert j["state"] == "done" and (j["added"], j["video"], j["done"], j["total"]) == (3, 1, 3, 3)
    ps = wait(app, pr)
    assert [p["status"] for p in ps] == ["done"] * 3 and {p["source"] for p in ps} == {"google"}
    d = app.get(f"/api/photos/{ps[0]['id']}").json()
    assert d["values"] and d["origin"]["size"] == [d["width"], d["height"]]
    assert len({json.dumps(app.get(f"/api/photos/{p['id']}").json()["values"]) for p in ps}) == 3
    assert not g.sessions       # 다 받은 뒤 고른 기록을 지운다
    n = g.count("GET /media")
    j = get_photos(app, pr)
    assert (j["added"], j["dup"], j["done"]) == (0, 3, 3) and g.count("GET /media") == n   # 다시 내려받지 않는다


def test_import_survives_expired_urls_and_server_errors(app, g):
    login(app, ["import"])
    g.fail = [["GET /media", 503, 2], ["GET /picker/v1/mediaItems", 429, 1]]
    real = g.expire_urls
    pr = project(app)
    # 목록을 준 직후 주소가 만료된 상황
    listed = g.count("GET /picker/v1/mediaItems")
    app.post("/api/google/import", json={"project_id": pr})
    while g.count("GET /picker/v1/mediaItems") == listed:
        time.sleep(.001)
    real()
    j = job(app, "import")
    assert j["state"] == "done" and j["added"] == 3, j


def test_failed_items_can_be_retried(app, g):
    login(app, ["import"])
    g.fail = [["/media/0/id1", 404, 99]]
    pr = project(app)
    j = get_photos(app, pr)
    assert j["added"] == 2 and len(j["failed"]) == 1 and j["can_retry"] and g.sessions
    g.fail = []
    assert app.post("/api/google/import/retry").status_code == 200
    j = job(app, "import")
    assert (j["added"], j["failed"], j["done"], j["can_retry"]) == (3, [], 3, False) and not g.sessions


def test_cancel_while_picking(app, g):
    g.pick_after = 10 ** 9
    login(app, ["import"])
    app.post("/api/google/import", json={"project_id": project(app)})
    app.post("/api/google/cancel/import")
    assert job(app, "import")["state"] == "cancelled" and not g.sessions


def test_wrong_extension_is_fixed_and_foreign_url_refused(app, g):
    g.library = [{**g.library[0], "filename": "IMG_1.HEIC"}]
    login(app, ["import"])
    pr = project(app)
    get_photos(app, pr)
    p = wait(app, pr)[0]
    assert p["name"] == "IMG_1.jpg" and p["status"] == "done"
    assert app.get(f"/api/photos/{p['id']}").json()["origin"]["converted"]


def test_google_photos_need_their_own_consent_for_external_ai(app, g, monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test")
    login(app, ["import"])
    pr = project(app)
    get_photos(app, pr)
    ids = [p["id"] for p in wait(app, pr)]
    assert app.post("/api/ai/claude/estimate", json={"ids": ids}).json()["google"] == 3
    r = app.post("/api/ai/claude/run", json={"ids": ids, "consent": True})
    assert r.status_code == 400 and "따로 동의" in r.json()["error"]


# --- 저장 ---------------------------------------------------------------------
def save(c, pr, **kw):
    r = c.post("/api/google/upload", json={"project_id": pr, "source": "app", "consent": True, **kw})
    assert r.status_code == 200, r.text
    return job(c, "upload")


def ready(c, tmp_path, n=3, **kw):
    pr = project(c)
    for i in range(n):
        upload(c, save_jpg(tmp_path / f"p{i}.jpg", scene(seed=i + 10), **kw), project=pr)
    return pr, [p["id"] for p in wait(c, pr)]


def test_upload_creates_album_and_never_duplicates(app, g, tmp_path, gps_exif):
    login(app)
    pr, ids = ready(app, tmp_path, exif=gps_exif)
    assert app.post("/api/google/upload", json={"project_id": pr, "source": "app"}).status_code == 400
    title = "깨비 AI 보정 완료 - 녹향뭉티기"
    j = save(app, pr, album_title=title)
    assert (j["state"], j["added"], j["failed"]) == ("done", 3, []) and j["album"]["title"] == title
    album = next(iter(g.albums.values()))
    assert album["title"] == title and len(album["items"]) == 3
    # 올라간 것은 원본 해상도의 새 파일이고 촬영 정보가 남아 있다
    im = Image.open(io.BytesIO(next(iter(g.items.values()))["data"]))
    assert im.size == (480, 320) and im.getexif()[271] == "TESTCAM" and im.getexif().get_ifd(0x8825) and im.info["icc_profile"]
    j = save(app, pr, album_title=title)
    assert (j["added"], j["dup"]) == (0, 3) and len(g.albums) == 1 and g.count("POST /library/v1/uploads") == 3
    # 다른 앨범에는 다시 올리지 않고 넣기만 한다
    j = save(app, pr, album_title="깨비 AI 보정 완료 - 여행")
    assert j["added"] == 3 and g.count("POST /library/v1/uploads") == 3 and len(g.items) == 3
    # 값을 바꾼 사진만 새 사진으로 올라간다
    v = app.get(f"/api/photos/{ids[0]}").json()["values"] | {"Exposure2012": 1.5}
    app.put(f"/api/photos/{ids[0]}/edit", json={"values": v, "strength": 100})
    j = save(app, pr, album_id=next(iter(g.albums)))
    assert (j["added"], j["dup"]) == (1, 2)
    h = app.get(f"/api/projects/{pr}/uploads").json()
    assert len(h) == 7 and all(x["state"] == "done" and x["url"] for x in h)


def test_upload_without_location_and_selection(app, g, tmp_path, gps_exif):
    login(app, ["upload"])
    pr, ids = ready(app, tmp_path, 2, exif=gps_exif)
    j = save(app, pr, ids=ids[:1], remove_location=True)
    assert j["added"] == 1 and j["album"] is None and not g.albums
    e = Image.open(io.BytesIO(next(iter(g.items.values()))["data"])).getexif()
    assert not e.get_ifd(0x8825) and e[271] == "TESTCAM"


def test_partial_failure_then_retry(app, g, tmp_path):
    login(app)
    pr, _ = ready(app, tmp_path)
    g.refuse = {"p1_보정.jpg"}
    j = save(app, pr, album_title="깨비 AI 보정 완료")
    assert j["added"] == 2 and [f["name"] for f in j["failed"]] == ["p1_보정.jpg"]
    g.refuse, g.fail = (), [["batchCreate", 500, 2], ["/uploads", 429, 1]]
    assert app.post("/api/google/upload/retry", json={"project_id": pr}).status_code == 200
    j = job(app, "upload")
    assert (j["added"], j["failed"]) == (1, []) and len(next(iter(g.albums.values()))["items"]) == 3


def test_google_accepting_only_some_is_sent_again(app, g, tmp_path):
    """30장 중 16장만 저장된 채로 끝나지 않는다: 빠진 사진만 저절로 다시 보낸다."""
    login(app)
    pr, _ = ready(app, tmp_path, 5)
    g.flaky = {f"p{i}_보정.jpg": 1 for i in (1, 3)} | {"p4_보정.jpg": 2}
    j = save(app, pr, album_title="깨비 AI 보정 완료")
    assert (j["added"], j["failed"], j["sent"]) == (5, [], 5) and len(next(iter(g.albums.values()))["items"]) == 5
    # Google 포토에서 지운 사진은 건너뛴 뒤에 다시 올릴 수 있다
    g.items.clear()
    j = save(app, pr, album_title="깨비 AI 보정 완료")
    assert (j["added"], j["dup"]) == (0, 5) and not g.items
    assert app.post("/api/google/upload", json={**j["redo"], "again": True, "consent": True}).status_code == 200
    j = job(app, "upload")
    assert (j["added"], j["dup"]) == (5, 0) and len(g.items) == 5


def test_full_storage_is_explained(app, g, tmp_path):
    login(app)
    pr, _ = ready(app, tmp_path, 2)
    g.refuse, g.why = {"p1_보정.jpg"}, "The remaining storage in the user's account is not enough to perform this operation."
    j = save(app, pr)
    assert j["added"] == 1 and "저장 공간이 모자라요" in j["failed"][0]["error"] and g.count("batchCreate") == 1


def test_server_restart_continues_by_itself(g, tmp_path):
    from ggaebee.cloud import Cloud
    secrets, web = MemorySecrets(), "https://x.example.com"

    def boot():
        return TestClient(create_app(tmp_path / "home", tmp_path / "exp", secret_store=secrets, endpoints=g.endpoints, retry_scale=.004, cloud=Cloud(web, "correct-horse-battery", "k")), base_url=web)
    with boot() as c:
        c.post("/login", json={"password": "correct-horse-battery"})
        a = c.app.state.google.auth
        a.set_client(CLIENT, SECRET)
        g.refresh["r1"] = [SAVE]
        secrets.set(REFRESH, "r1")
        a.store.set_setting("google_account", {"email": "me@example.com", "scopes": [SAVE]})
        pr, _ = ready(c, tmp_path, 8)
        g.lag = .3
        r = c.post("/api/google/upload", json={"project_id": pr, "source": "app", "consent": True})
        assert r.status_code == 200, r.text
        time.sleep(.2)
    assert not g.items
    g.lag = 0
    with boot() as c:
        c.post("/login", json={"password": "correct-horse-battery"})
        assert job(c, "upload")["added"] == 8 and len(g.items) == 8


def test_interrupted_upload_continues_after_restart(make, g, tmp_path):
    with make() as c:
        login(c)
        pr, _ = ready(c, tmp_path)
        g.fail = [["batchCreate", 400, 99]]
        assert save(c, pr)["state"] == "error"
    g.fail = []
    with make() as c:
        assert {x["state"] for x in c.get(f"/api/projects/{pr}/uploads").json()} == {"error"}
        c.post("/api/google/upload/retry", json={"project_id": pr})
        assert job(c, "upload")["added"] == 3 and g.count("POST /library/v1/uploads") == 3     # 보낸 파일은 다시 보내지 않는다


def test_deleted_album_is_explained(app, g, tmp_path):
    login(app)
    pr, _ = ready(app, tmp_path, 1)
    save(app, pr, album_title="깨비 AI 보정 완료")
    g.albums.clear()
    app.post("/api/auto", json={"ids": [p["id"] for p in wait(app, pr)]})
    upload(app, save_jpg(tmp_path / "z.jpg", scene(seed=99)), project=pr)
    wait(app, pr)
    j = save(app, pr, album_title="깨비 AI 보정 완료")
    assert j["state"] == "error" and "앨범을 찾을 수 없어요" in j["error"] and app.get("/api/google").json()["albums"] == []
    j = save(app, pr, album_title="깨비 AI 보정 완료")
    assert j["state"] == "done" and j["added"] >= 1 and len(g.albums) == 1


def test_many_items_go_in_small_groups_one_at_a_time(app, g, tmp_path):
    login(app)
    pr = project(app)
    for i in range(53):
        r = app.post(f"/api/projects/{pr}/finals", content=save_jpg(tmp_path / "f.jpg", scene(60, 40, seed=i)).read_bytes(), headers={"X-Filename": f"f{i}.jpg"})
        assert r.status_code == 200, r.text
    j = save(app, pr, source="lightroom", album_title="깨비 AI 보정 완료")
    assert j["added"] == j["sent"] == 53 and g.count("batchCreate") == 6 and g.clashes == 0
    assert [g.items[i]["name"] for i in next(iter(g.albums.values()))["items"]] == [f"f{i}.jpg" for i in range(53)]


def test_photos_are_sent_together_in_order(app, g, tmp_path):
    """보내기는 여러 장을 함께, 앨범에는 고른 차례대로."""
    login(app)
    pr, _ = ready(app, tmp_path, 8)
    g.lag = .15
    j = save(app, pr, album_title="깨비 AI 보정 완료", edge=600)
    assert (j["added"], j["failed"]) == (8, []) and 3 <= g.most <= 6 and g.clashes == 0
    assert [g.items[i]["name"] for i in next(iter(g.albums.values()))["items"]] == [f"p{i}_보정.jpg" for i in range(8)]


def test_stopping_and_size_survive_a_retry(app, g, tmp_path):
    login(app)
    pr = project(app)
    for i in range(9):
        upload(app, save_jpg(tmp_path / f"b{i}.jpg", scene(900, 600, seed=i)), project=pr)
    wait(app, pr)
    g.lag = .3
    assert app.post("/api/google/upload", json={"project_id": pr, "source": "app", "consent": True, "edge": 600}).status_code == 200
    for _ in range(200):
        if g.sending:
            break
        time.sleep(.01)
    app.post("/api/google/cancel/upload")
    j = job(app, "upload")
    assert j["state"] == "cancelled" and len(j["failed"]) == 9 and not g.items
    before = g.count("/uploads")
    assert before < 9
    g.lag = 0
    app.post("/api/google/upload/retry", json={"project_id": pr})
    j = job(app, "upload")
    assert j["added"] == 9 and g.count("/uploads") == 9         # 이미 간 사진은 다시 보내지 않는다
    assert {max(Image.open(io.BytesIO(x["data"])).size) for x in g.items.values()} == {600}


# --- 라이트룸에서 내보낸 사진 ------------------------------------------------------
def test_lightroom_results_must_be_rendered_files(app, g, tmp_path):
    login(app)
    pr, ids = ready(app, tmp_path, 1)
    put = lambda f, name=None: app.post(f"/api/projects/{pr}/finals", content=f.read_bytes(), headers={"X-Filename": name or f.name})  # noqa: E731
    sent = app.post("/api/lightroom/send", json={"ids": ids}).json()
    from pathlib import Path
    r = put(Path(sent["folder"]) / "p0.jpg")            # 보정값만 붙은 전달 사본
    assert r.status_code == 400 and "색이 입혀지지 않은" in r.json()["error"]
    assert put(tmp_path / "p0.jpg").status_code == 400  # 원본 그대로
    x = tmp_path / "a.xmp"
    x.write_text("<x/>")
    assert put(x).status_code == 400
    f = save_jpg(tmp_path / "out.jpg", scene(seed=5, gain=.9))
    assert put(f, "p0-2.jpg").status_code == 200 and put(f, "p0-2.jpg").json()["duplicate"]
    row = app.get(f"/api/projects/{pr}/finals").json()[0]
    assert row["photo_id"] == ids[0]
    j = save(app, pr, source="lightroom")
    assert j["added"] == 1 and next(iter(g.items.values()))["data"] == f.read_bytes()     # 다시 압축하지 않고 그대로
    steps = {s["title"]: s["state"] for s in app.get(f"/api/projects/{pr}/flow").json()}
    assert len(steps) == 11 and steps["Google 포토에 저장"] == "done" and steps["스마트폰으로 촬영"] == "outside" and steps["블로그 메이트로 전달"] == "later"


# --- 폴더 지켜보기 ---------------------------------------------------------------
def until(fn):
    for _ in range(300):
        if x := fn():
            return x
        time.sleep(.03)
    raise AssertionError("시간 초과")


def test_watch_folder_takes_only_new_complete_files(app, tmp_path):
    d = tmp_path / "동기화 폴더"
    d.mkdir()
    save_jpg(d / "old.jpg", scene(seed=1))
    pr = project(app)
    add = lambda f, role="new": app.post("/api/watch", json={"folder": str(f), "role": role, "project_id": pr})  # noqa: E731
    assert add(d).status_code == 200 and add(d).status_code == 400
    assert add(tmp_path / "없음").status_code == 400 and add(tmp_path / "home").status_code == 400 and add(tmp_path).status_code == 400
    (d / "sub").mkdir()
    save_jpg(d / "sub" / "new.jpg", scene(seed=2))
    (d / "메모.txt").write_text("x")
    until(lambda: app.get(f"/api/projects/{pr}/photos").json())
    ps = wait(app, pr)
    assert [(p["name"], p["source"], p["status"]) for p in ps] == [("new.jpg", "watch", "done")]
    assert (d / "sub" / "new.jpg").exists() and (d / "old.jpg").exists()
    w = app.get("/api/watch").json()
    assert w["folders"][0]["added"] == 1
    app.patch(f"/api/watch/{w['folders'][0]['id']}", json={"on": False})
    save_jpg(d / "later.jpg", scene(seed=3))
    time.sleep(.4)
    assert len(app.get(f"/api/projects/{pr}/photos").json()) == 1
    app.delete(f"/api/watch/{w['folders'][0]['id']}")
    e = tmp_path / "라이트룸 내보내기"
    e.mkdir()
    assert add(e, "final").status_code == 200
    save_jpg(e / "new.jpg", scene(seed=2, gain=1.1))
    f = until(lambda: app.get(f"/api/projects/{pr}/finals").json())
    assert f[0]["photo_id"] == ps[0]["id"]


def test_removed_photo_is_not_replaced_by_another_on_retry(app, g, tmp_path):
    login(app)
    pr, ids = ready(app, tmp_path, 1)
    g.fail = [["/uploads", 400, 1]]
    assert len(save(app, pr)["failed"]) == 1
    app.delete(f"/api/photos/{ids[0]}")
    upload(app, save_jpg(tmp_path / "other.jpg", scene(seed=50)), project=pr)
    wait(app, pr)
    assert app.post("/api/google/upload/retry", json={"project_id": pr}).status_code == 400 and not g.items


def test_old_library_is_upgraded(tmp_path):
    import sqlite3

    from ggaebee import store
    home = tmp_path / "h"
    home.mkdir()
    db = sqlite3.connect(home / "library.db")
    db.executescript(store.SCHEMA.split("CREATE INDEX")[0])
    db.execute("INSERT INTO projects VALUES(1,'옛것',0)")
    db.commit()
    db.close()
    s = store.Store(home)
    assert s.one("SELECT name FROM projects")["name"] == "옛것" and s.all("SELECT origin FROM photos") == []
    s.close()


def test_watch_reports_files_it_already_has(app, tmp_path):
    d = tmp_path / "w"
    d.mkdir()
    pr = project(app)
    upload(app, save_jpg(tmp_path / "a.jpg", scene(seed=1)), project=pr)
    app.post("/api/watch", json={"folder": str(d), "role": "new", "project_id": pr})
    save_jpg(d / "b.jpg", scene(seed=1))
    r = until(lambda: app.get("/api/watch").json()["recent"])
    assert r[0]["dup"] and len(app.get(f"/api/projects/{pr}/photos").json()) == 1


def test_plan_suggests_the_shooting_date(app, g, tmp_path):
    login(app, ["import"])
    pr = project(app)
    get_photos(app, pr)
    wait(app, pr)
    assert app.post("/api/google/plan", json={"project_id": pr, "source": "app"}).json()["date"] == "2026-12-20"
