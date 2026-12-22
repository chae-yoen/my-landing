"""색온도/색조 ↔ 색도 변환.

Robertson(1968) 등온선 표를 쓰는 공개된 방식이다. 색조(Tint) 눈금은 Adobe DNG
SDK와 같은 축척(uv 거리 1 = -3000)을 쓴다.
"""

from __future__ import annotations

import numpy as np

# (mired, u, v, 등온선 기울기)
_T = np.array([
    (0, .18006, .26352, -.24341), (10, .18066, .26589, -.25479), (20, .18133, .26846, -.26876),
    (30, .18208, .27119, -.28539), (40, .18293, .27407, -.30470), (50, .18388, .27709, -.32675),
    (60, .18494, .28021, -.35156), (70, .18611, .28342, -.37915), (80, .18740, .28668, -.40955),
    (90, .18880, .28997, -.44278), (100, .19032, .29326, -.47888), (125, .19462, .30141, -.58204),
    (150, .19962, .30921, -.70471), (175, .20525, .31647, -.84901), (200, .21142, .32312, -1.0182),
    (225, .21807, .32909, -1.2168), (250, .22511, .33439, -1.4512), (275, .23247, .33904, -1.7298),
    (300, .24010, .34308, -2.0637), (325, .24792, .34655, -2.4681), (350, .25591, .34951, -2.9641),
    (375, .26400, .35200, -3.5814), (400, .27218, .35407, -4.3633), (425, .28039, .35577, -5.3762),
    (450, .28863, .35714, -6.7262), (475, .29685, .35823, -8.5955), (500, .30505, .35907, -11.324),
    (525, .31320, .35968, -15.628), (550, .32129, .36011, -23.325), (575, .32931, .36038, -40.770),
    (600, .33724, .36051, -116.45),
])
_M, _U, _V = _T[:, 0], _T[:, 1], _T[:, 2]
_DIR = np.stack([np.ones(len(_T)), _T[:, 3]], 1)
_DIR /= np.linalg.norm(_DIR, axis=1, keepdims=True)
TINT_SCALE = -3000.0

_XYZ_TO_RGB = np.array([
    [3.2404542, -1.5371385, -0.4985314],
    [-0.9692660, 1.8760108, 0.0415560],
    [0.0556434, -0.2040259, 1.0572252],
])
_RGB_TO_XYZ = np.linalg.inv(_XYZ_TO_RGB)


def temp_tint_to_uv(temp: float, tint: float) -> tuple[float, float]:
    m = float(np.clip(1e6 / temp, 0, 600))
    u, v = np.interp(m, _M, _U), np.interp(m, _M, _V)
    d = np.array([np.interp(m, _M, _DIR[:, 0]), np.interp(m, _M, _DIR[:, 1])])
    d /= np.linalg.norm(d)
    off = tint / TINT_SCALE
    return float(u + d[0] * off), float(v + d[1] * off)


def uv_to_temp_tint(u: float, v: float) -> tuple[float, float]:
    du, dv = u - _U, v - _V
    # 각 등온선까지의 부호 있는 거리. 부호가 바뀌는 구간이 정답 구간이다.
    dist = dv * _DIR[:, 0] - du * _DIR[:, 1]
    i = int(np.argmax(dist <= 0)) if (dist <= 0).any() else len(_T) - 1
    i = max(1, i)
    a, b = dist[i - 1], -dist[i]
    f = float(np.clip(a / (a + b), 0, 1)) if a + b else 0.0
    m = _M[i - 1] + (_M[i] - _M[i - 1]) * f
    d = _DIR[i - 1] * (1 - f) + _DIR[i] * f
    d /= np.linalg.norm(d)
    u0, v0 = np.interp(m, _M, _U), np.interp(m, _M, _V)
    tint = ((u - u0) * d[0] + (v - v0) * d[1]) * TINT_SCALE
    return float(1e6 / max(m, 1e-3)), float(tint)


def uv_to_rgb(u: float, v: float) -> np.ndarray:
    """1960 uv 색도를 휘도 1인 선형 sRGB로."""
    k = 2 * u - 8 * v + 4
    x, y = 3 * u / k, 2 * v / k
    return np.maximum(_XYZ_TO_RGB @ np.array([x / y, 1.0, (1 - x - y) / y]), 1e-3)


def rgb_to_uv(rgb) -> tuple[float, float]:
    X, Y, Z = _RGB_TO_XYZ @ np.asarray(rgb, float)
    s = X + 15 * Y + 3 * Z
    return float(4 * X / s), float(6 * Y / s)


D65_TEMP, D65_TINT = uv_to_temp_tint(*rgb_to_uv([1, 1, 1]))
_D65_MIRED = 1e6 / D65_TEMP


def rendered_to_temp_tint(inc_temp: float, inc_tint: float) -> tuple[float, float]:
    """JPG용 상대 색온도(-100~100)를 절대값으로. 1단계를 1 mired로 본다.

    Adobe는 이 눈금의 정확한 식을 공개하지 않으므로 근사다.
    """
    return 1e6 / max(20.0, _D65_MIRED - inc_temp), D65_TINT + inc_tint


def gains(base: tuple[float, float], target: tuple[float, float]) -> np.ndarray:
    """base 광원에 맞춰진 사진을 target 설정으로 바꿀 때의 선형 RGB 배율."""
    g = uv_to_rgb(*temp_tint_to_uv(*base)) / uv_to_rgb(*temp_tint_to_uv(*target))
    return g / float(g @ np.array([0.2126, 0.7152, 0.0722]))


def as_shot_from_camera(cam_mul, xyz_to_cam) -> tuple[float, float] | None:
    """카메라 화이트밸런스 배율에서 촬영 당시 색온도/색조를 계산한다."""
    mul = np.asarray(cam_mul[:3], float)
    m = np.asarray(xyz_to_cam, float)[:3, :3]
    if (mul <= 0).any() or abs(np.linalg.det(m)) < 1e-6:
        return None
    X, Y, Z = np.linalg.solve(m, 1 / mul)
    s = X + 15 * Y + 3 * Z
    if s <= 0 or Y <= 0:
        return None
    t, tint = uv_to_temp_tint(4 * X / s, 6 * Y / s)
    return float(np.clip(t, 2000, 50000)), float(np.clip(tint, -150, 150))
