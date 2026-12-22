"""보정한 사진 저장: 색이 입혀진 JPG를 압축 파일이나 폴더로 받는다."""

import io
import time
import zipfile
from pathlib import Path

import numpy as np
from conftest import make_dng, save_jpg, scene
from PIL import Image
from test_app import app, upload, wait  # noqa: F401
from test_cloud import enter, make, web  # noqa: F401

from ggaebee import finals


def finish(c):
    for _ in range(300):
        j = c.get("/api/export").json()
        if j["state"] != "running":
            return j
        time.sleep(.05)
    raise AssertionError("안 끝남")


def photos(c, tmp_path):
    save_jpg(tmp_path / "가게 간판.jpg", scene(900, 600))
    save_jpg(tmp_path / "b.jpg", scene(480, 320, gain=.6))
    make_dng(tmp_path / "r.dng")
    project, a = upload(c, tmp_path / "가게 간판.jpg")
    ids = [a["id"]] + [upload(c, tmp_path / n, project=project)[1]["id"] for n in ("b.jpg", "r.dng")]
    wait(c, project)
    for i, cat in zip(ids, ("exterior", "korean", "meat")):
        c.patch(f"/api/photos/{i}", json={"category": cat})
    return ids


def test_zip_holds_rendered_photos(web, tmp_path):  # noqa: F811
    enter(web)
    ids = photos(web, tmp_path)
    before = {f: f.read_bytes() for f in (tmp_path / "home" / "originals").rglob("*") if f.is_file()}
    assert web.post("/api/export", json={"ids": ids[::-1]}).status_code == 200
    j = finish(web)
    assert j["state"] == "done" and not j["failed"] and [f["name"] for f in j["files"]] == ["가게 간판.jpg", "b.jpg", "r.jpg"]
    r = web.get(f"/api/deliveries/{j['delivery']}/zip")
    z = zipfile.ZipFile(io.BytesIO(r.content))
    names = sorted(z.namelist())
    assert len(names) == 3 and z.testzip() is None and len({n.split("/")[0] for n in names}) == 1
    out = Image.open(io.BytesIO(z.read(next(n for n in names if n.endswith("b.jpg")))))
    assert out.size == (480, 320) and "icc_profile" in out.info
    # 색이 정말 바뀌었는지: 미리보기와 같고 원본과는 다르다
    shown = Image.open(io.BytesIO(web.post(f"/api/photos/{ids[1]}/render", json={"values": web.get(f"/api/photos/{ids[1]}").json()["values"], "size": 1000}).content))
    px = lambda im: np.asarray(im.convert("RGB"), np.float32)  # noqa: E731
    assert np.abs(px(out) - px(shown)).mean() < 3 < np.abs(px(out) - px(Image.open(tmp_path / "b.jpg"))).mean()
    f = tmp_path / "out.jpg"
    f.write_bytes(web.get(f"/api/deliveries/{j['delivery']}/file", params={"name": "b.jpg"}).content)
    assert not finals.not_rendered(f) and f.read_bytes() == z.read(next(n for n in names if n.endswith("b.jpg")))
    for bad in ("../../home/secrets.bin", "없음.jpg"):
        assert web.get(f"/api/deliveries/{j['delivery']}/file", params={"name": bad}).status_code == 404
    assert before == {f: f.read_bytes() for f in before}


def test_blog_size_and_tidy_names(app, tmp_path):  # noqa: F811
    ids = photos(app, tmp_path)
    for _ in range(2):      # 두 번 만들어도 앞의 폴더를 덮어쓰지 않는다
        app.post("/api/export", json={"ids": ids, "edge": 700, "prefix": "녹향/뭉티기"})
        j = finish(app)
    d = Path(j["folder"])
    assert sorted(f.name for f in d.iterdir()) == [f["name"] for f in j["files"]]
    assert len(list(d.parent.iterdir())) == 2 and all(x.name[0] != "." for x in d.parent.iterdir())
    first = j["files"][0]["name"]
    assert first.endswith("_01_외관.jpg") and max(Image.open(d / first).size) == 700
    assert max(Image.open(d / j["files"][1]["name"]).size) == 480      # 작은 사진을 억지로 키우지 않는다


def test_one_bad_photo_does_not_stop_the_rest(app, tmp_path):  # noqa: F811
    ids = photos(app, tmp_path)
    s = app.app.state.studio
    s.path(s.get(ids[1])).unlink()
    app.post("/api/export", json={"ids": ids})
    j = finish(app)
    assert j["state"] == "done" and len(j["files"]) == 2 and [x["name"] for x in j["failed"]] == ["b.jpg"]


def test_can_be_stopped_and_runs_one_at_a_time(app, tmp_path, monkeypatch):  # noqa: F811
    ids = photos(app, tmp_path)
    s = app.app.state.studio
    real = s.render_final
    monkeypatch.setattr(s, "render_final", lambda *a, **k: (time.sleep(.4), real(*a, **k))[1])
    app.post("/api/export", json={"ids": ids})
    assert app.post("/api/export", json={"ids": ids}).status_code == 400
    app.post("/api/export/stop")
    assert finish(app)["state"] == "stopped"
    time.sleep(.1)
    assert not list((tmp_path / "exp" / "보정한 사진").iterdir())
