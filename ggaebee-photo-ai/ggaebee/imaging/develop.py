"""보정값을 실제 픽셀에 적용하는 렌더러.

Lightroom의 보정 항목을 공개된 일반 기법으로 근사한다. Adobe의 렌더링 엔진은
비공개이므로 결과가 완전히 같을 수는 없고, 화면에도 그렇게 안내한다.
"""

from __future__ import annotations

import os
from concurrent.futures import ThreadPoolExecutor

import cv2
import numpy as np

from ..params import COLORS, CURVES, LINEAR_CURVE
from . import fast
from . import whitebalance as wb

LUMA = np.array([0.2126, 0.7152, 0.0722], np.float32)
_HUE_CENTERS = np.array([0, 30, 60, 120, 180, 240, 275, 315, 360], float)
_POOL = ThreadPoolExecutor(max_workers=min(8, os.cpu_count() or 2), thread_name_prefix="develop")

_x = np.linspace(0, 1, 16384)
_TO_LIN = np.where(_x <= 0.04045, _x / 12.92, ((_x + 0.055) / 1.055) ** 2.4).astype(np.float32)
_x = np.linspace(0, 1, 65536)
_TO_GAM = np.where(_x <= 0.0031308, _x * 12.92, 1.055 * _x ** (1 / 2.4) - 0.055).astype(np.float32)
del _x


def _take(lut: np.ndarray, x: np.ndarray) -> np.ndarray:
    return lut.take((np.clip(x, 0, 1) * (len(lut) - 1) + 0.5).astype(np.int32))


def to_linear(img: np.ndarray) -> np.ndarray:
    return _take(_TO_LIN, img)


def to_gamma(lin: np.ndarray) -> np.ndarray:
    return _take(_TO_GAM, lin)


def _strips(fn, h: int) -> None:
    """이웃 픽셀이 필요 없는 계산을 가로 띠로 나눠 병렬 처리한다."""
    n = max(1, min(32, h // 48))
    edges = [h * i // n for i in range(n + 1)]
    list(_POOL.map(lambda i: fn(slice(edges[i], edges[i + 1])), range(n)))


def luma(img: np.ndarray) -> np.ndarray:
    return cv2.transform(img, LUMA.reshape(1, 3))


def smoothstep(a: float, b: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def guided(y: np.ndarray, radius: float, eps: float) -> np.ndarray:
    """경계를 보존하는 흐림. 후광(halo) 없이 넓은 영역의 밝기를 구할 때 쓴다."""
    h, w = y.shape
    s = max(1, int(radius / 4))
    small = cv2.resize(y, (max(1, w // s), max(1, h // s)), interpolation=cv2.INTER_AREA) if s > 1 else y
    k = 2 * max(1, round(radius / s)) + 1
    box = lambda a: cv2.blur(a, (k, k), borderType=cv2.BORDER_REFLECT)  # noqa: E731
    m = box(small)
    var = box(small * small) - m * m
    a = var / (var + eps)
    b = m * (1 - a)
    a, b = box(a), box(b)
    if s > 1:
        a = cv2.resize(a, (w, h), interpolation=cv2.INTER_LINEAR)
        b = cv2.resize(b, (w, h), interpolation=cv2.INTER_LINEAR)
    return a * y + b


def curve_lut(points, n: int = 1024) -> np.ndarray:
    """제어점을 지나는 단조 3차(PCHIP) 곡선."""
    x = np.array([p[0] for p in points], float) / 255
    y = np.array([p[1] for p in points], float) / 255
    q = np.linspace(0, 1, n)
    if len(x) == 2:
        return np.interp(q, x, y).astype(np.float32)
    h = np.diff(x)
    d = np.diff(y) / h
    m = np.zeros_like(x)
    m[0], m[-1] = d[0], d[-1]
    for i in range(1, len(x) - 1):
        if d[i - 1] * d[i] > 0:
            w1, w2 = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
            m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i])
    i = np.clip(np.searchsorted(x, q, side="right") - 1, 0, len(h) - 1)
    t = np.clip((q - x[i]) / h[i], 0, 1)
    out = (
        (1 + 2 * t) * (1 - t) ** 2 * y[i] + t * (1 - t) ** 2 * h[i] * m[i]
        + t * t * (3 - 2 * t) * y[i + 1] + t * t * (t - 1) * h[i] * m[i + 1]
    )
    return np.clip(out, 0, 1).astype(np.float32)


def _shoulder(lin: np.ndarray, peak: float) -> np.ndarray:
    """밝기를 올릴 때 하이라이트가 뚝 끊기지 않고 부드럽게 말리도록 한다."""
    if peak <= 1.0001:
        return lin
    k = 0.6
    mx = lin.max(axis=2)
    t = np.clip((mx - k) / (peak - k), 0, 1)
    p = (peak - k) / (1 - k)
    rolled = k + (1 - k) * (1 - (1 - t) ** p)
    scale = np.where(mx > k, rolled / np.maximum(mx, 1e-6), 1.0).astype(np.float32)
    return lin * scale[..., None]


def _wb_gains(v, is_raw, as_shot):
    if is_raw:
        base = as_shot or (5500.0, 0.0)
        target = (v.get("Temperature", base[0]), v.get("Tint", base[1]))
        if abs(target[0] - base[0]) < 1 and abs(target[1] - base[1]) < 0.5:
            return None
    else:
        t, n = v.get("IncrementalTemperature", 0), v.get("IncrementalTint", 0)
        if not t and not n:
            return None
        base, target = (wb.D65_TEMP, wb.D65_TINT), wb.rendered_to_temp_tint(t, n)
    return wb.gains(base, target)


def _tone(img, b, v):
    hi, sh = v.get("Highlights2012", 0) / 100, v.get("Shadows2012", 0) / 100
    wh, bl = v.get("Whites2012", 0) / 100, v.get("Blacks2012", 0) / 100
    y = luma(img)
    b = np.clip(b, 0, 1)
    d = np.zeros_like(y)
    if hi:
        if hi < 0:  # 순백은 흰색으로 남겨야 접시가 회색으로 죽지 않는다
            shape = smoothstep(0.35, 0.80, b) * (1 - 0.65 * smoothstep(0.82, 1.0, b))
        else:
            shape = b * b * b * (1 - b) / 0.1055
        d += hi * (0.22 if hi < 0 else 0.16) * shape
    q = 1 - b
    if sh:
        d += sh * 0.20 * (b * q * q * q / 0.1055)
    if wh:
        d += wh * 0.14 * (b * b * b)
    if bl:
        q3 = q * q * q
        d += bl * 0.11 * (q3 * q3)
    new = np.clip(y + d, 0, None)
    # 어두운 곳은 비율로만 올리면 색 노이즈가 튀므로 더하기 방식과 섞는다
    ratio = new / np.maximum(y, 0.02)
    return np.clip(img * (0.75 * ratio + 0.25)[..., None] + (0.25 * (new - y))[..., None], 0, 1)


def _presence(img, y, veil, coarse, fine, v):
    tex, cla, deh = v.get("Texture", 0) / 100, v.get("Clarity2012", 0) / 100, v.get("Dehaze", 0) / 100
    if deh:
        a = 0.96
        if deh > 0:
            t = np.clip(1 - 0.75 * deh * np.clip(veil / a, 0, 1), 0.25, 1)[..., None]
            img = np.clip((img - a) / t + a, 0, 1)
        else:
            img = img + (a - img) * (-deh * 0.45)
    if tex or cla:
        d = np.zeros_like(y)
        if cla:
            m = 2 * y - 1
            d += (y - coarse) * cla * 1.1 * (1 - m * m)
        if tex:
            d += fine * tex * 1.3
        img = np.clip(img + d[..., None], 0, 1)
    return img


def _hue_table(v, prefix):
    vals = np.array([v.get(prefix + c, 0) for c in COLORS], float)
    if not vals.any():
        return None
    return np.interp(np.linspace(0, 360, 721), _HUE_CENTERS, np.append(vals, vals[0])).astype(np.float32) / 100


def _look(v, luts):
    """C 계산에 넘길 값 묶음. 뒤의 목록은 계산이 끝날 때까지 붙잡고 있어야 하는 표들이다."""
    k = fast.Look(tex=v.get("Texture", 0) / 100, cla=v.get("Clarity2012", 0) / 100, deh=v.get("Dehaze", 0) / 100,
                  vib=v.get("Vibrance", 0) / 100, sat=v.get("Saturation", 0) / 100)
    tables = [_hue_table(v, p) for p in ("HueAdjustment", "SaturationAdjustment", "LuminanceAdjustment")]
    for name, t in zip(("hue", "hsat", "hlum"), tables):
        if t is not None:
            setattr(k, name, fast.ptr(t))
    k.has_color = bool(k.vib or k.sat or any(t is not None for t in tables))
    for ch, lut in luts:
        k.curve[ch + 1] = fast.ptr(lut)
    k.mid = 0.5 - v.get("SplitToningBalance", 0) / 100 * 0.25
    k.width = 0.15 + 0.35 * v.get("ColorGradeBlending", 50) / 100
    for i, (hue, sat, lum, _) in enumerate(_ZONES):
        s, b = v.get(sat, 0) / 100, v.get(lum, 0) / 100
        if s or b:
            k.has_grade = 1
            k.tint[3 * i:3 * i + 3] = _tint(v.get(hue, 0), s, b).tolist()
    return k, tables, luts


def _color(img, v):
    vib, sat = v.get("Vibrance", 0) / 100, v.get("Saturation", 0) / 100
    h_t, s_t, l_t = (_hue_table(v, p) for p in ("HueAdjustment", "SaturationAdjustment", "LuminanceAdjustment"))
    if h_t is None and s_t is None and l_t is None and not vib and not sat:
        return img
    hsv = cv2.cvtColor(img, cv2.COLOR_RGB2HSV)
    h, s = hsv[..., 0], hsv[..., 1]
    idx = (h * 2 + 0.5).astype(np.int32)
    if h_t is not None:
        turned = hsv.copy()
        turned[..., 0] = np.mod(h + h_t[idx] * 30, 360)
        img = cv2.cvtColor(turned, cv2.COLOR_HSV2RGB)
    y = luma(img)
    k = np.ones_like(y)
    if s_t is not None:
        k *= 1 + s_t[idx]
    if vib:
        # 생동감: 이미 진한 색과 피부톤(주황 근처)은 덜 건드린다
        skin = np.exp(-(((h - 25) / 18) ** 2))
        k *= 1 + vib * (0.75 * (1 - s) if vib > 0 else 0.7) * (1 - 0.5 * skin)
    if sat:
        k *= 1 + sat
    out = y[..., None] + (img - y[..., None]) * np.maximum(k, 0)[..., None]
    if l_t is not None:
        weight = np.minimum(1, s * 1.6)
        amt = l_t[idx] * weight
        gain = np.where(amt > 0, 1 + amt * 0.6 * (1 - y), 1 + amt * 0.5)
        out = out * gain[..., None]
    return np.clip(out, 0, 1).astype(np.float32)


_ZONES = [
    ("SplitToningShadowHue", "SplitToningShadowSaturation", "ColorGradeShadowLum", "s"),
    ("ColorGradeMidtoneHue", "ColorGradeMidtoneSat", "ColorGradeMidtoneLum", "m"),
    ("SplitToningHighlightHue", "SplitToningHighlightSaturation", "ColorGradeHighlightLum", "h"),
    ("ColorGradeGlobalHue", "ColorGradeGlobalSat", "ColorGradeGlobalLum", "g"),
]


def _tint(hue, s, b):
    c = cv2.cvtColor(np.array([[[float(hue) % 360, 1, 1]]], np.float32), cv2.COLOR_HSV2RGB)[0, 0]
    return (c - float(c @ LUMA)) * s * 0.28 + b * 0.18


def _grading(img, v):
    if not any(v.get(s) or v.get(lum) for _, s, lum, _ in _ZONES):
        return img
    y = luma(img)
    mid = 0.5 - v.get("SplitToningBalance", 0) / 100 * 0.25
    width = 0.15 + 0.35 * v.get("ColorGradeBlending", 50) / 100
    hi = smoothstep(mid - width, mid + width, y)
    masks = {"h": hi, "s": 1 - hi, "m": np.clip(1 - np.abs(2 * y - 1), 0, 1), "g": np.ones_like(y)}
    out = img
    for hue, sat, lum, m in _ZONES:
        s, b = v.get(sat, 0) / 100, v.get(lum, 0) / 100
        if not s and not b:
            continue
        tint = _tint(v.get(hue, 0), s, b)
        out = out + masks[m][..., None] * (4 * y * (1 - y))[..., None].clip(0) ** 0.5 * tint
    return np.clip(out, 0, 1).astype(np.float32)


def _detail(img, v, unit):
    ln, cn = v.get("LuminanceSmoothing", 0) / 100, v.get("ColorNoiseReduction", 0) / 100
    sh = v.get("Sharpness", 0) / 150
    if ln or cn:
        ycc = cv2.cvtColor(img, cv2.COLOR_RGB2YCrCb)
        y, cr, cb = cv2.split(ycc)
        if ln:
            y = y + (guided(y, max(1.5, 2.5 * unit), (0.05 * ln) ** 2) - y) * min(1, ln * 1.6)
        if cn:
            r = max(1.5, 5 * unit)
            cr = cr + (guided(cr, r, (0.05 * cn) ** 2) - cr) * min(1, cn * 1.6)
            cb = cb + (guided(cb, r, (0.05 * cn) ** 2) - cb) * min(1, cn * 1.6)
        img = np.clip(cv2.cvtColor(cv2.merge([y, cr, cb]), cv2.COLOR_YCrCb2RGB), 0, 1)
    if sh:
        y = luma(img)
        blur = cv2.GaussianBlur(y, (0, 0), max(0.45, v.get("SharpenRadius", 1) * unit))
        mask, edge = v.get("SharpenEdgeMasking", 0) / 100, None
        if mask:
            g = cv2.magnitude(cv2.Sobel(y, cv2.CV_32F, 1, 0), cv2.Sobel(y, cv2.CV_32F, 0, 1))
            edge = np.float32(1 - mask) + np.float32(mask) * smoothstep(0.03, 0.03 + 0.4 * mask, cv2.GaussianBlur(g, (0, 0), 1.2))
        if fast.C:
            img = np.ascontiguousarray(img)
            _strips(lambda s: fast.C.gg_sharpen(fast.ptr(img[s]), fast.ptr(y[s]), fast.ptr(blur[s]), None if edge is None else fast.ptr(edge[s]), y[s].size, sh * 2.2), len(y))
            return img
        d = y - blur
        if mask:
            d = d * edge
        img = np.clip(img + (np.clip(d, -0.12, 0.12) * sh * 2.2)[..., None], 0, 1)
    return img


def _vignette(img, amount, s, h, w, top=0):
    yy = ((np.arange(s.start + top, s.stop + top, dtype=np.float32) - h / 2) / (h / 2))[:, None]
    xx = ((np.arange(w, dtype=np.float32) - w / 2) / (w / 2))[None]
    m = smoothstep(0.35, 1.0, np.sqrt((yy * yy + xx * xx) / 2)) * amount * 0.8
    return img * (1 + m)[..., None] if amount < 0 else img + (1 - img) * m[..., None]


def develop_large(pixels: np.ndarray, to_float, values: dict, is_raw: bool = False, as_shot=None) -> np.ndarray:
    """큰 사진을 겹치는 가로 띠로 나눠 계산한다. 50MP 사진도 메모리를 적게 쓴다. 8비트로 돌려준다."""
    h, w = pixels.shape[:2]
    unit = max(h, w) / 2000
    # 넓게 보는 계산(명료도 등)이 띠 경계에서 어긋나지 않을 만큼 위아래를 더 읽는다
    pad = int(60 * unit) + 16
    # 띠가 두꺼울수록 겹쳐 읽는 낭비가 적다. 한 번에 약 400만 화소까지만 올린다
    step = max(256, pad, 4_000_000 // w - 2 * pad)
    out = np.empty((h, w, 3), np.uint8)
    for a in range(0, h, step):
        b, a0, b0 = min(h, a + step), max(0, a - pad), min(h, a + step + pad)
        part = develop(to_float(pixels[a0:b0]), values, is_raw, as_shot, frame=(h, a0), keep=(a - a0, b - a0))
        out[a:b] = cv2.convertScaleAbs(part, alpha=255)
    return out


def develop(img: np.ndarray, values: dict, is_raw: bool = False, as_shot=None, frame: tuple[int, int] | None = None,
            keep: tuple[int, int] | None = None) -> np.ndarray:
    """sRGB float32(0~1) 사진에 보정값을 적용해 같은 형식으로 돌려준다.

    img가 큰 사진의 일부면 frame에 (전체 높이, 이 부분이 시작하는 줄)을 넣는다.
    keep=(처음, 끝)이면 그 줄들만 돌려준다. 나머지는 둘레를 볼 때만 쓰므로 뒤쪽 계산을 건너뛴다."""
    v = values
    src = np.ascontiguousarray(img, np.float32)
    h, w = src.shape[:2]
    full_h, top = frame or (h, 0)
    unit = max(full_h, w) / 2000  # 해상도가 달라도 효과의 굵기가 같게 보이도록
    out = src.copy()

    # 1) 화이트밸런스 · 노출 (선형 공간)
    g = _wb_gains(v, is_raw, as_shot)
    ev = 2.0 ** v.get("Exposure2012", 0)
    if g is not None or ev != 1:
        mul = (np.ones(3, np.float32) if g is None else g.astype(np.float32)) * np.float32(ev)

        mul = np.ascontiguousarray(mul, np.float32)

        def expose(s):
            if fast.C:
                return fast.C.gg_expose(fast.ptr(src[s]), fast.ptr(out[s]), out[s].size // 3, fast.ptr(mul), float(mul.max()), fast.ptr(_TO_LIN), fast.ptr(_TO_GAM))
            out[s] = to_gamma(_shoulder(to_linear(src[s]) * mul, float(mul.max())))
        _strips(expose, h)

    # 2) 영역별 톤 · 대비
    con = v.get("Contrast2012", 0) / 100
    zones = any(v.get(k) for k in ("Highlights2012", "Shadows2012", "Whites2012", "Blacks2012"))
    if zones or con:
        base = guided(luma(out), 24 * unit, 0.01) if zones else None
        q = np.linspace(0, 1, 4096)
        con_lut = (q - 0.75 * con * np.sin(2 * np.pi * q) / (2 * np.pi)).astype(np.float32)

        amounts = np.array([v.get(k, 0) / 100 for k in ("Highlights2012", "Shadows2012", "Whites2012", "Blacks2012")], np.float32)

        def tone(s):
            if fast.C:
                return fast.C.gg_tone(fast.ptr(out[s]), fast.ptr(base[s]) if zones else None, out[s].size // 3, fast.ptr(amounts), fast.ptr(con_lut) if con else None)
            part = _tone(out[s], base[s], v) if zones else out[s]
            out[s] = _take(con_lut, part) if con else part
        _strips(tone, h)

    # 3) 텍스처 · 명료도 · 디헤이즈 → 톤 커브 → 색상 → 비네팅
    y = veil = coarse = fine = None
    if v.get("Dehaze", 0) > 0:
        veil = guided(cv2.min(cv2.min(out[..., 0], out[..., 1]), out[..., 2]), 20 * unit, 0.003)
    if v.get("Clarity2012") or v.get("Texture"):
        y = luma(out)
        if v.get("Clarity2012"):
            coarse = guided(y, 40 * unit, 0.04)
        if v.get("Texture"):
            fine = cv2.GaussianBlur(y, (0, 0), max(0.5, 0.8 * unit)) - guided(y, 7 * unit, 0.004)
    luts = []
    for i, key in enumerate(CURVES):
        pts = v.get(key, LINEAR_CURVE)
        if any(a != b for a, b in pts):
            luts.append((i - 1, curve_lut(pts, 4096)))
    vig = v.get("PostCropVignetteAmount", 0) / 100
    at = lambda a, s: None if a is None else a[s]  # noqa: E731
    first = last = None
    if keep:            # 노이즈 감소와 선명도가 둘레를 조금 더 본다
        more = int(24 * unit) + 8
        first, last = max(0, keep[0] - more), min(h, keep[1] + more)
        out, y, veil, coarse, fine = (at(a, slice(first, last)) for a in (out, y, veil, coarse, fine))
        h, top = last - first, top + first
    look = _look(v, luts) if fast.C else None

    def color(s):
        if fast.C:
            fast.C.gg_color(fast.ptr(out[s]), *(fast.ptr(at(a, s)) for a in (y, veil, coarse, fine)), out[s].size // 3, look[0])
            if vig:
                out[s] = _vignette(out[s], vig, s, full_h, w, top)
            return
        part = _presence(out[s], at(y, s), at(veil, s), at(coarse, s), at(fine, s), v)
        for ch, lut in luts:
            if ch < 0:
                part = _take(lut, part)
            else:
                part = part.copy()
                part[..., ch] = _take(lut, part[..., ch])
        part = _grading(_color(part.astype(np.float32), v), v)
        out[s] = _vignette(part, vig, s, full_h, w, top) if vig else part
    _strips(color, h)

    # 4) 노이즈 감소 · 선명도
    out = _detail(out, v, unit)
    if keep:
        out = out[keep[0] - first:keep[1] - first]
    return np.clip(out, 0, 1, out=out) if out.dtype == np.float32 else np.clip(out, 0, 1).astype(np.float32)
