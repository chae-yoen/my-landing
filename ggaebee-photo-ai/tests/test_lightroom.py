import hashlib
import json
import shutil
import subprocess

import numpy as np
import pytest
from conftest import make_dng, save_jpg, scene, u8
from PIL import Image

from ggaebee import params
from ggaebee.lightroom import embed, xmp

VALUES = {"Exposure2012": .45, "Highlights2012": -38, "Shadows2012": 22, "Vibrance": 14, "SaturationAdjustmentRed": -9,
          "ToneCurvePV2012": [[0, 0], [64, 58], [192, 201], [255, 255]]}


def values(is_raw):
    v = params.defaults(is_raw, (5200, 6)) | VALUES
    return v | ({"Temperature": 4650, "Tint": 11} if is_raw else {"IncrementalTemperature": -17, "IncrementalTint": 5})


def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def exiftool(path):
    if not shutil.which("exiftool"):
        pytest.skip("exiftool이 없어요")
    r = subprocess.run(["exiftool", "-j", "-n", "-G1", "-a", str(path)], capture_output=True, text=True)
    return json.loads(r.stdout)[0]


@pytest.mark.parametrize("name", ["a.jpg", "a.png", "a.dng", "a.nef", "a.webp", "a.heic"])
def test_delivery_never_touches_the_original(tmp_path, name):
    src, out = tmp_path / name, tmp_path / "out"
    out.mkdir()
    raw = name.endswith(("dng", "nef"))
    if raw:
        make_dng(src)
    elif name.endswith("jpg"):
        save_jpg(src)
    else:
        if name.endswith("heic"):
            import pillow_heif
            pillow_heif.register_heif_opener()
        Image.fromarray(u8(scene())).save(src)
    before = sha(src)
    r = embed.deliver(src, out, name, values(raw), raw)
    assert sha(src) == before
    f = out / r["files"][-1]
    data = f.read_bytes()
    packet = {".jpg": embed.read_jpeg_xmp, ".png": embed.read_png_xmp, ".dng": embed.read_tiff_xmp}.get(f.suffix, lambda d: d)(data)
    got = xmp.read_settings(packet)["values"]
    for k, v in values(raw).items():
        if k in VALUES or "Temp" in k or "Tint" in k and "Split" not in k:
            assert got[k] == (v if isinstance(v, list) else pytest.approx(v)), k
    # 다른 프로그램도 같은 값을 읽는지
    meta = exiftool(f)
    assert not any("Warning" in k or "Error" in k for k in meta), meta
    assert float(meta["XMP-crs:Exposure2012"]) == .45 and int(meta["XMP-crs:Shadows2012"]) == 22
    assert meta["XMP-crs:HasSettings"] in (True, "True")
    # 사진 데이터가 그대로인지
    if name.endswith(("jpg", "png")):
        assert np.array_equal(np.asarray(Image.open(src)), np.asarray(Image.open(f)))
    if name.endswith("dng"):
        assert data[8:src.stat().st_size] == src.read_bytes()[8:]
        import rawpy
        with rawpy.imread(str(src)) as a, rawpy.imread(str(f)) as b:
            assert np.array_equal(a.raw_image, b.raw_image)
    if name.endswith("nef"):
        assert sha(out / r["files"][0]) == before and f.suffix == ".xmp"


def test_same_name_is_not_overwritten(tmp_path):
    src = save_jpg(tmp_path / "a.jpg")
    out = tmp_path / "o"; out.mkdir()
    names = [embed.deliver(src, out, "a.jpg", values(False), False)["files"][0] for _ in range(3)]
    assert len(set(names)) == 3


def test_existing_metadata_survives(tmp_path):
    old = xmp.packet_bytes("""<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"
 xmp:Rating="4" crs:Exposure2012="+3.00" crs:Texture="+77"><dc:subject><rdf:Bag><rdf:li>국밥</rdf:li></rdf:Bag></dc:subject></rdf:Description></rdf:RDF></x:xmpmeta>""")
    src = tmp_path / "a.jpg"
    e = Image.Exif(); e[271] = "TESTCAM"
    save_jpg(src, exif=e.tobytes())
    src.write_bytes(embed.write_jpeg_xmp(src.read_bytes(), old))
    out = tmp_path / "o"; out.mkdir()
    m = exiftool(out / embed.deliver(src, out, "a.jpg", values(False), False)["files"][0])
    assert m["XMP-xmp:Rating"] == 4 and m["XMP-dc:Subject"] == "국밥" and m["IFD0:Make"] == "TESTCAM"
    assert float(m["XMP-crs:Exposure2012"]) == .45 and int(m.get("XMP-crs:Texture", 0)) == 0


def test_preset_structure(tmp_path):
    p = xmp.build_preset(values(False), "국밥 & <따뜻한> 색", "GGAEBEE FOOD", is_raw=False, include_wb=False)
    assert xmp.validate(p, kind="preset", is_raw=False) == []
    f = tmp_path / "p.xmp"; f.write_text(p, encoding="utf-8")
    m = exiftool(f)
    assert m["XMP-crs:PresetType"] == "Normal" and m["XMP-crs:Name"] == "국밥 & <따뜻한> 색" and m["XMP-crs:Group"] == "GGAEBEE FOOD"
    assert len(m["XMP-crs:UUID"]) == 32 and "XMP-crs:IncrementalTemperature" not in m


def test_raw_and_jpeg_white_balance_do_not_mix():
    raw, jpg = (xmp.read_settings(xmp.build_edit(values(r), is_raw=r))["values"] for r in (True, False))
    assert "Temperature" in raw and "IncrementalTemperature" not in raw
    assert "IncrementalTemperature" in jpg and "Temperature" not in jpg


def test_validate_catches_damage():
    good = xmp.build_edit(values(False), is_raw=False)
    assert xmp.validate(good, kind="edit", is_raw=False) == []
    assert xmp.validate(good.replace('Exposure2012="+0.45"', 'Exposure2012="+9.45"'), kind="edit", is_raw=False)
    assert xmp.validate(good[:-30], kind="edit", is_raw=False)


def test_unknown_or_unchanged_raw_white_balance_stays_as_shot(tmp_path):
    src = make_dng(tmp_path / "a.dng")
    out = tmp_path / "o"; out.mkdir()
    f = out / embed.deliver(src, out, "a.dng", values(True), True, as_shot_wb=True)["files"][0]
    raw = xmp.read_settings(embed.read_tiff_xmp(f.read_bytes()))["raw"]
    assert raw["WhiteBalance"] == "As Shot" and "Temperature" not in raw and "Tint" not in raw
