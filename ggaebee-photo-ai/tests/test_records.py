import io
import time
from urllib.parse import unquote

from conftest import save_jpg, scene
from PIL import Image
from test_app import app, upload, wait  # noqa: F401


def records(c, settled=True):
    for _ in range(300):
        r = c.get("/api/records").json()
        if not settled or not any(x.get("drawing") for x in r["items"]):
            return r
        time.sleep(.02)
    raise AssertionError("기록을 다 그리지 못했어요")


def test_records_outlive_their_project(app, tmp_path, gps_exif):  # noqa: F811
    f = save_jpg(tmp_path / "국밥.jpg", scene(900, 600), exif=gps_exif)
    pr, a = upload(app, f)
    p = wait(app, pr)[0]
    r = records(app)["items"]
    assert [(x["id"], x["live"], x["project"], x["project_id"]) for x in r] == [(p["id"], True, "테스트", pr)]
    v = app.get(f"/api/photos/{p['id']}").json()["values"] | {"Exposure2012": 1.0}
    app.put(f"/api/photos/{p['id']}/edit", json={"values": v, "strength": 100})
    want = Image.open(io.BytesIO(app.get(f"/api/photos/{p['id']}/final").content)).convert("L")
    app.delete(f"/api/projects/{pr}")
    got = records(app)
    assert [(x["id"], x["live"], x["name"], x["project"]) for x in got["items"]] == [(p["id"], False, "국밥.jpg", "테스트")] and got["bytes"] > 0
    # 마지막으로 고친 색 그대로이고 위치 정보는 없다
    r = app.get(f"/api/records/{p['id']}/image?name=국밥_보정")
    im = Image.open(io.BytesIO(r.content))
    mean = lambda x: sum(x.resize((1, 1), Image.BOX).tobytes())  # noqa: E731
    assert im.size == (900, 600) and not im.getexif() and abs(mean(im.convert("L")) - mean(want)) < 3
    assert "국밥_보정.jpg" in unquote(r.headers["content-disposition"])
    assert max(Image.open(io.BytesIO(app.get(f"/api/records/{p['id']}/image?small=true").content)).size) == 360
    # 원본은 결과를 그린 뒤에 지워진다
    home = tmp_path / "home"
    assert not list((home / "originals").rglob("*.jpg")) and not list((home / "cache").glob("final_*"))
    app.post("/api/records/delete", json={"ids": [p["id"]]})
    assert records(app) == {"items": [], "bytes": 0} and app.get(f"/api/records/{p['id']}/image").status_code == 404
    assert not list((home / "records").iterdir())


def test_removing_without_a_record(app, tmp_path):  # noqa: F811
    pr, a = upload(app, save_jpg(tmp_path / "a.jpg", scene(seed=1)))
    _, b = upload(app, save_jpg(tmp_path / "b.jpg", scene(seed=2)), project=pr)
    wait(app, pr)
    app.delete(f"/api/photos/{a['id']}?record=false")
    app.delete(f"/api/photos/{b['id']}")
    assert [x["name"] for x in records(app)["items"]] == ["b.jpg"]
    # 지운 사진을 다시 올려도 기록과 새 사진이 섞이지 않는다
    upload(app, tmp_path / "b.jpg", project=pr)
    wait(app, pr)
    assert [x["live"] for x in records(app)["items"]] == [True, False] and app.get(f"/api/photos/{b['id'] + 1}/original").status_code == 200


def test_gallery_download(app, tmp_path, gps_exif):  # noqa: F811
    pr, a = upload(app, save_jpg(tmp_path / "a.jpg", scene(900, 600), exif=gps_exif))
    wait(app, pr)
    u = f"/api/photos/{a['id']}/final"
    size = app.post(u, json={"edge": 600, "no_gps": True}).json()["size"]
    r = app.get(u, params={"edge": 600, "no_gps": True, "name": "녹향/뭉티기_01"})
    im = Image.open(io.BytesIO(r.content))
    assert len(r.content) == size and im.size == (600, 400) and not im.getexif().get_ifd(0x8825) and im.getexif()[271] == "TESTCAM"
    assert unquote(r.headers["content-disposition"]) == "attachment; filename*=UTF-8''뭉티기_01.jpg"
    # 값을 바꾸면 보관해 둔 사진이 아니라 새로 만든 사진이 나온다
    v = app.get(f"/api/photos/{a['id']}").json()["values"] | {"Exposure2012": 2.0}
    app.put(f"/api/photos/{a['id']}/edit", json={"values": v, "strength": 100})
    assert app.get(u, params={"edge": 600, "no_gps": True}).content != r.content
    assert app.post("/api/photos/999/final", json={}).status_code == 404
