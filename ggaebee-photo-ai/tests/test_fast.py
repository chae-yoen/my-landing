"""C로 다시 짠 계산이 원래 계산과 같은 그림을 만드는지 비교한다."""

import shutil

import numpy as np
import pytest
from conftest import scene

from ggaebee import my_preset, params
from ggaebee.imaging import develop as D
from ggaebee.imaging import fast


@pytest.fixture(scope="module")
def lib(tmp_path_factory):
    if not (shutil.which("gcc") or shutil.which("cc")):
        pytest.skip("C 컴파일러가 없음")
    lib = fast.load(fast.build(tmp_path_factory.mktemp("fast") / "f.so"))
    assert lib
    return lib


def picture():
    """회색, 순색, 흰색, 검정이 다 들어 있는 그림."""
    rng = np.random.default_rng(3)
    img = scene(400, 300)
    img[:60] = rng.random((60, 400, 3), np.float32)
    img[60:70], img[70:80] = 0, 1
    img[80:90] = np.eye(3, dtype=np.float32)[rng.integers(0, 3, (10, 400))]
    img[90:100] = rng.random((10, 400, 1), np.float32)
    return img


def random_values(seed, is_raw):
    rng, v = np.random.default_rng(seed), {}
    for p in params.params_for(is_raw):
        if rng.random() < .5:
            v[p.key] = rng.uniform(p.lo, p.hi) if p.key not in ("Exposure2012", "Temperature") else rng.uniform(-2, 2) if p.key == "Exposure2012" else rng.uniform(3000, 9000)
    for c in params.CURVES:
        if rng.random() < .3:
            v[c] = [[0, int(rng.integers(0, 40))], [90, int(rng.integers(60, 120))], [255, int(rng.integers(200, 256))]]
    return params.sanitize(v, is_raw)


CASES = [("preset", my_preset.DEFAULT["values"], False)] + [(s, random_values(s, s % 3 == 0), s % 3 == 0) for s in range(24)]


@pytest.mark.parametrize("name,values,is_raw", CASES, ids=lambda x: str(x) if isinstance(x, int | str) else "")
def test_same_picture(lib, monkeypatch, name, values, is_raw):
    img = picture()
    monkeypatch.setattr(fast, "C", None)
    slow = D.develop(img, values, is_raw)
    monkeypatch.setattr(fast, "C", lib)
    quick = D.develop(img, values, is_raw)
    assert np.isfinite(slow).all() and np.isfinite(quick).all()
    diff = np.abs(slow - quick) * 255
    assert np.percentile(diff, 99.9) < .5 and diff.mean() < .02, (diff.max(), diff.mean())


def test_strips_match_the_whole_picture(monkeypatch):
    """큰 사진을 띠로 나눠 계산해도 이음매가 보이지 않는다."""
    img = (np.clip(np.kron(scene(900, 700), np.ones((3, 3, 1), np.float32)), 0, 1) * 255).astype(np.uint8)
    v = {**my_preset.DEFAULT["values"], "Clarity2012": 40, "PostCropVignetteAmount": -30, "LuminanceSmoothing": 20, "SharpenEdgeMasking": 30}
    whole = D.develop(img.astype(np.float32) / 255, v)
    strips = D.develop_large(img, lambda a: a.astype(np.float32) / 255, v)
    diff = np.abs(whole * 255 - strips)
    assert strips.shape == img.shape and diff.max() < 2.6 and diff.mean() < .4
