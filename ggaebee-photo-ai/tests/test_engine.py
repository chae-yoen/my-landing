import cv2
import numpy as np
import pytest
from conftest import make_dng, save_jpg, scene, u8

from ggaebee import auto, params
from ggaebee.imaging import loader
from ggaebee.imaging import whitebalance as wb
from ggaebee.imaging.analyze import analyze, tone_stats
from ggaebee.imaging.develop import develop


def test_defaults_are_identity():
    img = scene()
    assert np.abs(develop(img, params.defaults(False)) - img).max() < 1 / 255


@pytest.mark.parametrize("temp,tint", [(2800, 10), (4000, -20), (5500, 0), (7500, 25)])
def test_white_balance_round_trip(temp, tint):
    t, n = wb.uv_to_temp_tint(*wb.temp_tint_to_uv(temp, tint))
    assert abs(t - temp) < temp * .01 and abs(n - tint) < 1


@pytest.mark.parametrize("key,amount", [("Exposure2012", 1), ("Shadows2012", 60), ("Highlights2012", 60), ("Whites2012", 50), ("Blacks2012", 50)])
def test_brightness_sliders_go_the_right_way(key, amount):
    img, d = scene(gain=.5), params.defaults(False)
    lo, mid, hi = (develop(img, {**d, key: s * amount}).mean() for s in (-1, 0, 1))
    assert lo < mid < hi


def test_color_sliders_go_the_right_way():
    img, d = scene(gain=.6), params.defaults(False)
    out = lambda **k: develop(img, {**d, **k})  # noqa: E731
    rb = lambda a: a[..., 0].mean() - a[..., 2].mean()  # noqa: E731
    assert rb(out(IncrementalTemperature=40)) > rb(img) > rb(out(IncrementalTemperature=-40))
    chroma = lambda a: np.ptp(a, axis=2).mean()  # noqa: E731
    assert chroma(out(Saturation=40)) > chroma(img) > chroma(out(Saturation=-40))
    gray = out(Saturation=-100)
    assert np.ptp(gray, axis=2).max() < .02


def test_every_previewed_slider_changes_the_picture():
    img = scene(gain=.6)
    img = np.clip(img + np.random.default_rng(1).normal(0, .03, img.shape), 0, 1).astype(np.float32)
    # 모든 색상대가 들어 있어야 HSL을 확인할 수 있다
    hsv = np.stack([np.tile(np.arange(180, dtype=np.uint8), (40, 1)), np.full((40, 180), 170, np.uint8), np.full((40, 180), 170, np.uint8)], -1)
    img[:40, :180] = cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB) / 255
    dead = []
    grade = {"SplitToningHighlightHue": 200, "ColorGradeMidtoneHue": 100, "SplitToningShadowSaturation": 40, "SplitToningHighlightSaturation": 40, "ColorGradeMidtoneSat": 40, "ColorGradeGlobalSat": 40,
             "Sharpness": 60, "LuminanceSmoothing": 40, "ColorNoiseReduction": 40, "PostCropVignetteAmount": -40}
    for p in params.params_for(False):
        if not p.previewed:
            continue
        base = params.defaults(False)
        base.update({k: v for k, v in grade.items() if k in base and k != p.key})
        lo_hi = [develop(img, {**base, p.key: v}) for v in (p.lo, (p.lo + p.hi) / 2 if p.key.endswith("Hue") else p.hi)]
        if np.abs(lo_hi[0] - lo_hi[1]).max() < 1e-3:
            dead.append(p.key)
    assert not dead


def test_strength_scales_and_clamps():
    v = params.defaults(False) | {"Exposure2012": 1.0, "Contrast2012": 80}
    assert params.apply_strength(v, 0, False) == params.sanitize(params.defaults(False), False)
    half, over = (params.apply_strength(v, s, False) for s in (50, 150))
    assert half["Exposure2012"] == pytest.approx(.5) and over["Exposure2012"] == pytest.approx(1.5) and over["Contrast2012"] == 100


def test_sanitize_drops_garbage():
    v = params.sanitize({"Exposure2012": 99, "evil": 1}, False)
    assert v["Exposure2012"] == 5 and "evil" not in v
    for bad in ("x", float("nan"), None, []):
        with pytest.raises(ValueError, match="숫자가 아니에요"):
            params.sanitize({"Contrast2012": bad}, False)


def suggest(img, **k):
    return auto.suggest(img, analyze(img, {}), "food", **k)["values"]


def test_each_photo_gets_its_own_values():
    warm, cool, dark, bright = (suggest(scene(tint=t, gain=g)) for t, g in [((1.25, .95, .5), .8), ((.75, .95, 1.25), .8), ((1, 1, 1), .25), ((1, 1, 1), 1.25)])
    assert warm["IncrementalTemperature"] < 0 < cool["IncrementalTemperature"]
    assert dark["Exposure2012"] > .5 > bright["Exposure2012"]


def test_auto_neutralises_the_plate_and_does_not_blow_out():
    img = scene(tint=(1.25, .95, .5), gain=.7)
    out = develop(img, suggest(img))
    plate = lambda a: a[250:262, 200:280].reshape(-1, 3).mean(0)  # noqa: E731
    cast = lambda c: abs(c[0] - c[2])  # noqa: E731
    r, g, b = plate(out)
    assert b < r and cast(plate(out)) < cast(plate(img)) * .6      # 노란 조명은 걷되 따뜻함은 조금 남긴다
    assert (out.min(axis=2) > .995).mean() < .02


def test_blur_and_noise_are_detected():
    img = u8(scene(900, 600)).copy()
    cv2.putText(img, "MENU 1234", (60, 330), cv2.FONT_HERSHEY_SIMPLEX, 4, (0, 0, 0), 8)
    img = img.astype(np.float32) / 255
    soft = cv2.GaussianBlur(img, (0, 0), 7)
    noisy = np.clip(img + np.random.default_rng(0).normal(0, .09, img.shape), 0, 1).astype(np.float32)
    a, b, c = (analyze(x, {}) for x in (img, soft, noisy))
    assert a["sharpness"]["score"] > b["sharpness"]["score"] + 20
    assert c["noise"] > a["noise"] + 10


def test_dng_loads_as_raw_with_kelvin(tmp_path):
    p = loader.load(make_dng(tmp_path / "a.dng"))
    # 흰빛에 맞춘 행렬이므로 D65(약 6500K)가 나와야 한다
    assert p.is_raw and p.full_size[0] >= 470 and abs(p.as_shot[0] - 6500) < 150 and not p.meta["as_shot_estimated"]
    base = params.defaults(True, p.as_shot) | {"Sharpness": 0, "ColorNoiseReduction": 0}
    assert np.abs(develop(p.rgb, base, True, p.as_shot) - p.rgb).max() < 1 / 255
    warm = develop(p.rgb, base | {"Temperature": p.as_shot[0] * 1.5}, True, p.as_shot)
    assert warm[..., 2].mean() < p.rgb[..., 2].mean()
    plate = p.rgb[250:262, 200:280].reshape(-1, 3).mean(0)
    assert np.ptp(plate) < .06      # 촬영 화이트밸런스가 적용돼 접시가 중립이어야 한다


def test_orientation_and_broken_files(tmp_path):
    from PIL import Image
    e = Image.Exif(); e[274] = 6
    p = loader.load(save_jpg(tmp_path / "r.jpg", exif=e.tobytes()))
    assert p.full_size == (320, 480) and p.rgb.shape[:2] == (480, 320)
    (tmp_path / "b.jpg").write_bytes(b"not a photo")
    with pytest.raises(loader.UnsupportedImage):
        loader.load(tmp_path / "b.jpg")
    assert tone_stats(p.rgb)["mean"] > 0
    assert u8(p.rgb).dtype == np.uint8


def test_white_background_stays_white():
    """흰 배경 사진을 '너무 밝다'고 보고 회색으로 만들면 안 된다."""
    img = scene(gain=1)
    img[(img.max(axis=2) - img.min(axis=2)) < .3] = .985
    out = develop(img, suggest(img))
    assert np.percentile(out.mean(axis=2), 80) > .94


def test_bright_photos_do_not_get_fighting_sliders():
    v = suggest(scene(gain=1.15))
    assert not (v["Exposure2012"] > .5 and v["Highlights2012"] < -40)


def test_large_photos_are_developed_in_strips_without_seams():
    from ggaebee.imaging.develop import develop, develop_large
    import cv2

    # 띠 하나로 끝나지 않는 세로 사진. 부드러운 면과 무늬, 강한 경계를 함께 둔다
    h, w = 1500, 1000
    rng = np.random.default_rng(1)
    base = cv2.GaussianBlur(rng.random((h, w, 3), np.float32), (0, 0), 25)
    base = (base - base.min()) / (base.max() - base.min())
    base[200:700, 300:600] *= .3
    u8 = (np.clip(base + rng.normal(0, .02, base.shape), 0, 1) * 255).astype(np.uint8)
    v = {"Exposure2012": .4, "Highlights2012": -60, "Shadows2012": 50, "Clarity2012": 40, "Texture": 20, "Dehaze": 15, "Sharpness": 40,
         "LuminanceSmoothing": 20, "PostCropVignetteAmount": -30, "Vibrance": 20}
    f = lambda a: a.astype(np.float32) / 255  # noqa: E731
    whole, strips = develop(f(u8), v), develop_large(u8, f, v)
    diff = np.abs(whole * 255 - strips.astype(np.float32))
    assert diff.max() < 4 and diff.mean() < .6


@pytest.mark.parametrize("light", [dict(), dict(tint=(1.15, 1, .8)), dict(gain=.45), dict(tint=(.9, 1, 1.1), gain=.8)])
@pytest.mark.parametrize("style", ["food", "cafe", "restaurant", "neutral"])
def test_food_never_looks_duller_than_the_original(style, light):
    """보정한 음식이 원본보다 칙칙하거나 밋밋해지지 않고, 붉은색도 과장되지 않는다."""
    img = scene(**light)
    v = auto.suggest(img, analyze(img, {}), style)["values"]
    out, w = develop(img, v), auto._food(img)
    a, b = auto._look(img, w), auto._look(out, w)
    assert b["rich"] > a["rich"] * .96 and b["depth"] > a["depth"] * .95 and b["light"] > a["light"] - 2
    meat = np.zeros(img.shape[:2], np.float32)
    meat[150:170, 205:225] = 1
    r = auto._look(out, meat)["rich"] / auto._look(img, meat)["rich"]
    assert .95 < r < 1.2
    assert v.get("SaturationAdjustmentRed", 0) >= -16 and v["Shadows2012"] <= 20
