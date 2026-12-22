import struct
import sys
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

sys.path.insert(0, str(Path(__file__).parents[1]))


def scene(w=480, h=320, tint=(1, 1, 1), gain=1.0, seed=0):
    """흰 접시 위 붉은 음식과 초록 채소가 있는 가상 장면. 조명색과 밝기를 바꿀 수 있다."""
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    lin = np.ones((h, w, 3), np.float32) * (0.22, 0.15, 0.10)
    r = np.hypot((x - w / 2) / (w * .38), (y - h / 2) / (h * .42))
    lin[r < 1] = (0.78, 0.78, 0.78)
    lin[np.hypot(x - w * .45, y - h * .5) < h * .18] = (0.45, 0.08, 0.04)
    lin[np.hypot(x - w * .62, y - h * .55) < h * .09] = (0.10, 0.28, 0.05)
    lin *= np.random.default_rng(seed).normal(1, .04, (h, w, 1)).astype(np.float32)
    lin = np.clip(lin * np.array(tint, np.float32) * gain, 0, 1)
    return np.where(lin <= .0031308, lin * 12.92, 1.055 * lin ** (1 / 2.4) - .055).astype(np.float32)


def u8(rgb):
    return (np.clip(rgb, 0, 1) * 255 + .5).astype(np.uint8)


def make_dng(path, rgb=None, wb=(0.5, 1.0, 0.65)):
    """RGGB 배열의 최소 DNG. 카메라 없이도 RAW 경로 전체를 확인하기 위한 것."""
    rgb = scene(480, 320) if rgb is None else rgb
    lin = np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055) ** 2.4) * np.array(wb)
    h, w = lin.shape[:2]
    cfa = np.empty((h, w), np.float32)
    cfa[0::2, 0::2], cfa[0::2, 1::2] = lin[0::2, 0::2, 0], lin[0::2, 1::2, 1]
    cfa[1::2, 0::2], cfa[1::2, 1::2] = lin[1::2, 0::2, 1], lin[1::2, 1::2, 2]
    data = (np.clip(cfa, 0, 1) * 16000).astype("<u2").tobytes()
    rat = lambda vals, d=10000: b"".join(struct.pack("<iI", round(v * d), d) for v in vals)  # noqa: E731
    matrix = (3.2406, -1.5372, -.4986, -.9689, 1.8758, .0415, .0557, -.2040, 1.0570)
    matrix = [m * wb[i // 3] for i, m in enumerate(matrix)]     # XYZ -> 이 카메라의 센서값
    tags = [(254, 4, 1, struct.pack("<I", 0)), (256, 4, 1, struct.pack("<I", w)), (257, 4, 1, struct.pack("<I", h)),
            (258, 3, 1, struct.pack("<H", 16)), (259, 3, 1, struct.pack("<H", 1)), (262, 3, 1, struct.pack("<H", 32803)),
            (271, 2, 8, b"GGAEBEE\0"), (272, 2, 5, b"TEST\0"), (273, 4, 1, struct.pack("<I", 8)), (274, 3, 1, struct.pack("<H", 1)),
            (277, 3, 1, struct.pack("<H", 1)), (278, 4, 1, struct.pack("<I", h)), (279, 4, 1, struct.pack("<I", len(data))),
            (33421, 3, 2, struct.pack("<HH", 2, 2)), (33422, 1, 4, bytes((0, 1, 1, 2))), (50706, 1, 4, bytes((1, 4, 0, 0))),
            (50708, 2, 13, b"GGAEBEE TEST\0"), (50717, 4, 1, struct.pack("<I", 16000)), (50721, 10, 9, rat(matrix)),
            (50728, 5, 3, rat(wb)), (50778, 3, 1, struct.pack("<H", 21))]
    at = 8 + len(data)
    extra_at, extra, ifd = at + 2 + 12 * len(tags) + 4, b"", b""
    for tag, typ, n, v in tags:
        if len(v) > 4:
            ifd += struct.pack("<HHII", tag, typ, n, extra_at + len(extra))
            extra += v + b"\0" * (len(v) % 2)
        else:
            ifd += struct.pack("<HHI", tag, typ, n) + v.ljust(4, b"\0")
    Path(path).write_bytes(b"II*\0" + struct.pack("<I", at) + data + struct.pack("<H", len(tags)) + ifd + b"\0\0\0\0" + extra)
    return Path(path)


def save_jpg(path, rgb=None, **kw):
    Image.fromarray(u8(scene() if rgb is None else rgb)).save(path, quality=92, **kw)
    return Path(path)


@pytest.fixture
def gps_exif():
    e = Image.Exif()
    e[271], e[272] = "TESTCAM", "ONE"
    e.get_ifd(0x8825).update({1: "N", 2: (37.0, 33.0, 59.0), 3: "E", 4: (126.0, 58.0, 41.0)})
    return e.tobytes()
