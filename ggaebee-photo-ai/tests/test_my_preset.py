"""내 음식 프리셋: 고른 유형에는 사용자의 라이트룸 값이 그대로 들어간다."""

from pathlib import Path

import cv2
import pytest
from conftest import make_dng, scene, u8
from fastapi.testclient import TestClient
from test_app import upload, wait

from ggaebee import my_preset
from ggaebee.lightroom import embed, xmp
from ggaebee.server import create_app

MINE = {"Exposure2012": .36, "Contrast2012": 2, "Highlights2012": -19, "Shadows2012": 19, "Whites2012": -14, "Blacks2012": 19,
        "IncrementalTemperature": 2, "Vibrance": 45, "Saturation": 11, "Texture": 9, "Clarity2012": 5,
        "SaturationAdjustmentRed": 5, "LuminanceAdjustmentRed": -5, "LuminanceAdjustmentOrange": -5, "LuminanceAdjustmentYellow": -5,
        "SaturationAdjustmentGreen": 5, "LuminanceAdjustmentGreen": -9,
        "ColorGradeShadowLum": -9, "ColorGradeMidtoneLum": -11, "ColorGradeHighlightLum": 1, "Sharpness": 37}


@pytest.fixture
def app(tmp_path):
    with TestClient(create_app(tmp_path / "home", tmp_path / "exp"), base_url="http://127.0.0.1:8765") as c:
        yield c


def photo(c, tmp_path, category, name="a.jpg", gain=1.0, project=None):
    f = tmp_path / name
    if name.endswith(".dng"):
        make_dng(f)
    else:
        cv2.imwrite(str(f), u8(scene(gain=gain))[..., ::-1])
    project, r = upload(c, f, project=project)
    wait(c, project)
    c.patch(f"/api/photos/{r['id']}", json={"category": category})
    return project, r["id"], c.get(f"/api/photos/{r['id']}").json()


def moved(d):
    # 촬영 당시 색온도는 소수로 저장돼 있고 화면 값은 정수라서 반올림해서 비교한다
    return {k: v for k, v in d["values"].items() if v != (d["base"][k] if isinstance(d["base"][k], list) else round(d["base"][k], 2 if k == "Exposure2012" else 0))}


def test_food_photos_get_exactly_my_values(app, tmp_path):
    project, a, one = photo(app, tmp_path, "korean")
    _, b, two = photo(app, tmp_path, "meat", "b.jpg", .3, project)
    assert moved(one) == moved(two) == MINE and one["style"] == two["style"] == "mine" and one["strength"] == 100
    # 라이트룸으로 가는 파일에도 같은 숫자가 들어간다
    folder = app.post("/api/lightroom/send", json={"ids": [a]}).json()["folder"]
    sent = next(Path(folder).rglob("*.jpg"))
    got = xmp.read_settings(embed.read_jpeg_xmp(sent.read_bytes()))["values"]
    assert {k: v for k, v in got.items() if k in MINE} == MINE
    # 다른 유형은 지금처럼 사진마다 따로 계산한다
    _, _, view = photo(app, tmp_path, "landscape", "c.jpg", .8, project)
    assert view["style"] == "travel" and moved(view) != MINE


def test_raw_keeps_its_own_white_balance(app, tmp_path):
    _, pid, d = photo(app, tmp_path, "korean", "r.dng")
    assert moved(d) == {k: v for k, v in MINE.items() if k != "IncrementalTemperature"}
    s = app.app.state.studio
    assert s._wb_untouched(s.get(pid)) and any("RAW" in r for r in d["reasons"])


def test_can_be_turned_off_and_limited_to_types(app, tmp_path):
    project, a, d = photo(app, tmp_path, "korean")
    app.put("/api/my-preset", json={"on": True, "name": "맛집", "categories": ["meat", "없는유형"]})
    cfg = app.get("/api/config").json()
    style = {c["key"]: c["style"] for c in cfg["categories"]}
    assert style["meat"] == "mine" and style["korean"] == "food" and cfg["styles"][0]["label"] == "맛집"
    app.post(f"/api/photos/{a}/auto", json={})
    assert app.get(f"/api/photos/{a}").json()["style"] == "food"
    app.post(f"/api/photos/{a}/auto", json={"style": "mine"})        # 사진 한 장에만 직접 고르는 것도 된다
    assert moved(app.get(f"/api/photos/{a}").json()) == MINE
    app.put("/api/my-preset", json={"on": False, "name": "맛집", "categories": ["meat"]})
    assert "mine" not in {c["style"] for c in app.get("/api/config").json()["categories"]}


def test_values_can_come_from_a_photo(app, tmp_path):
    _, a, d = photo(app, tmp_path, "korean")
    app.put(f"/api/photos/{a}/edit", json={"values": {**d["values"], "Vibrance": 20, "Exposure2012": 0}, "strength": 100})
    r = app.put("/api/my-preset", json={"on": True, "name": "새 값", "categories": ["korean"], "photo": a}).json()
    shown = {x["label"]: x["value"] for x in r["list"]}
    assert shown["생동감"] == "+20" and "노출" not in shown and "a.jpg" in r["source"]


def test_lightroom_preset_file_is_read_without_its_profile_values(app):
    """프로필(Look) 안에 든 커브가 내 커브로 잘못 들어오지 않아야 하고, 못 옮기는 항목은 알려 준다."""
    text = xmp.build_preset({**MINE, "HueAdjustmentRed": 7, "ToneCurvePV2012": [[0, 5], [255, 250]]}, "맛집 프리셋", "내 것", is_raw=False)
    look = ('<crs:Look><rdf:Description crs:Name="Adobe Color" crs:Amount="1"><crs:Parameters><rdf:Description crs:Vibrance="+99"><crs:ToneCurvePV2012><rdf:Seq>'
            '<rdf:li>0, 0</rdf:li><rdf:li>22, 16</rdf:li><rdf:li>255, 255</rdf:li></rdf:Seq></crs:ToneCurvePV2012></rdf:Description></crs:Parameters></rdf:Description></crs:Look>')
    text = text.replace("</rdf:Description>", look + "</rdf:Description>").replace('crs:Version="13.0"', 'crs:Version="13.0" crs:GrainAmount="20" crs:RedHue="0"')
    got = my_preset.from_xmp(text.encode())
    assert got["name"] == "맛집 프리셋" and got["missing"] == ["그레인"]
    assert got["values"] == {**MINE, "HueAdjustmentRed": 7, "ToneCurvePV2012": [[0, 5], [255, 250]]}
    assert my_preset.from_xmp(text.replace("Adobe Color", "Vintage 01").encode())["missing"] == ["그레인", "프로필"]
    r = app.post("/api/my-preset/xmp", content=text.encode(), headers={"X-Filename": "food.xmp"})
    assert r.status_code == 200 and r.json()["name"] == "맛집 프리셋" and r.json()["categories"]
    for bad in (b"hello", xmp.build_preset({}, "빈 것", "g", is_raw=False).encode()):
        assert app.post("/api/my-preset/xmp", content=bad).status_code == 400


def test_updated_default_reaches_people_who_only_changed_the_types(app, tmp_path, monkeypatch):
    store = app.app.state.studio.store
    app.put("/api/my-preset", json={"on": True, "name": "맛집", "categories": ["meat"]})
    monkeypatch.setitem(my_preset.DEFAULT, "values", {**MINE, "Vibrance": 30})
    now = my_preset.load(store)
    assert now["values"]["Vibrance"] == 30 and now["name"] == "맛집" and now["categories"] == ["meat"]
    my_preset.save(store, values={"Vibrance": 12}, source="food.xmp 파일")      # 직접 바꾼 값은 건드리지 않는다
    assert my_preset.load(store)["values"] == {"Vibrance": 12}


def test_values_can_be_tuned_by_hand(app, tmp_path):
    project, a, before = photo(app, tmp_path, "korean")
    form = {"on": True, "name": "맛집", "categories": ["korean"]}
    p = app.get("/api/my-preset").json()
    assert {k: v for k, v in p["values"].items() if v != p["base"][k]} == MINE and p["values"] == p["first"]
    # 미리보기는 아무것도 저장하지 않는다
    bright = {**p["values"], "Exposure2012": 1.2, "Saturation": 0, "Clarity2012": 500}
    old, new = (app.post("/api/my-preset/preview", json={"photo": a, "values": v}) for v in (p["values"], bright))
    assert old.headers["content-type"] == "image/jpeg" and old.content != new.content
    assert app.get("/api/my-preset").json()["values"] == p["values"]
    # 값을 안 건드리고 저장하면 어디서 온 값인지 그대로다
    assert app.put("/api/my-preset", json={**form, "values": p["values"]}).json()["source"] == p["source"]
    r = app.put("/api/my-preset", json={**form, "values": bright}).json()
    assert r["source"] == "직접 조절한 값" and r["values"]["Exposure2012"] == 1.2 and r["values"]["Clarity2012"] == 100
    assert app.get("/api/my-preset").json() == r
    # 이미 보정한 사진은 그대로고, 다시 보정하면 새 값이 그대로 들어간다
    assert app.get(f"/api/photos/{a}").json()["values"] == before["values"]
    app.post(f"/api/photos/{a}/auto", json={})
    want = {k: v for k, v in MINE.items() if k != "Saturation"} | {"Exposure2012": 1.2, "Clarity2012": 100}
    assert moved(app.get(f"/api/photos/{a}").json()) == want
    assert app.post(f"/api/photos/{a}/render", json={"values": want, "size": 900}).content == new.content
    # 처음 값으로 돌아갈 수 있고, 이상한 값은 받지 않는다
    assert app.put("/api/my-preset", json={**form, "values": r["first"]}).json()["source"] == my_preset.DEFAULT["source"]
    assert app.put("/api/my-preset", json={**form, "values": {"Exposure2012": "x"}}).status_code == 400
    assert app.get("/api/my-preset").json()["values"] == r["first"]
