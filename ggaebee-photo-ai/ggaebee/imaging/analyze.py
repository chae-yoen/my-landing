"""픽셀 데이터로 사진 상태를 측정한다. 여기에는 AI 추측이 들어가지 않는다."""

from __future__ import annotations

import cv2
import numpy as np

from . import whitebalance as wb
from .develop import luma, to_linear

VERSION = 1  # 측정 방식을 바꾸면 올린다. 캐시가 자동으로 새로 계산된다.


def lab(rgb: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(rgb.astype(np.float32), cv2.COLOR_RGB2LAB)


def center_weight(h: int, w: int) -> np.ndarray:
    yy, xx = np.mgrid[0:h, 0:w]
    r2 = ((xx - w / 2) / (w / 2)) ** 2 + ((yy - h / 2) / (h / 2)) ** 2
    return (0.4 + 0.6 * np.exp(-r2 * 1.2)).astype(np.float32)


def tone_stats(rgb: np.ndarray) -> dict:
    """자동 보정이 목표값과 비교할 때 쓰는 가벼운 통계."""
    L = lab(rgb)
    l_, chroma = L[..., 0], np.hypot(L[..., 1], L[..., 2])
    w = center_weight(*l_.shape)
    p = np.percentile(l_, [1, 5, 50, 95, 99])
    return {
        "mean": float((l_ * w).sum() / w.sum()),
        "p1": float(p[0]), "p5": float(p[1]), "median": float(p[2]), "p95": float(p[3]), "p99": float(p[4]),
        "chroma": float((chroma * w).sum() / w.sum()),
        "chroma_p95": float(np.percentile(chroma, 95)),
        "high_frac": float((l_ > 92).mean()),
        "low_frac": float((l_ < 12).mean()),
    }


# 광원 후보(색온도 선 위의 색)를 미리 계산해 둔다: mired 이동량 → log(R/B), log(G/√RB)
_SHIFT = np.arange(-100, 281, 5, dtype=float)
_LOCUS = np.log(np.array([wb.uv_to_rgb(*wb.temp_tint_to_uv(1e6 / (1e6 / wb.D65_TEMP + m), wb.D65_TINT)) for m in _SHIFT]))
_LOCUS_RB = _LOCUS[:, 0] - _LOCUS[:, 2]
_LOCUS_G = _LOCUS[:, 1] - (_LOCUS[:, 0] + _LOCUS[:, 2]) / 2
_t = np.log(wb.uv_to_rgb(*wb.temp_tint_to_uv(wb.D65_TEMP, wb.D65_TINT + 10)))
_G_PER_TINT = (_t[1] - (_t[0] + _t[2]) / 2) / 10   # 색조 1단계당 초록 변화량


def estimate_illuminant(rgb: np.ndarray) -> dict:
    """광원 색 추정.

    음식·나무·피부는 대부분 광원보다 더 노랗고, 접시·밥·종이는 광원 색을 그대로
    띤다. 그래서 밝고 '조명 색일 법한' 픽셀 중 덜 노란 무리를 광원으로 본다.
    그런 무리가 뚜렷하지 않으면 신뢰도를 낮춰 과한 보정을 막는다.
    """
    lin = to_linear(rgb).reshape(-1, 3)
    mx = lin.max(1)
    ok = (rgb.reshape(-1, 3).max(1) < 0.988) & (lin.min(1) > 0.0015)
    y = lin @ np.array([0.2126, 0.7152, 0.0722], np.float32)
    none = {"temp_shift": 0.0, "tint_shift": 0.0, "kelvin": 6500, "confidence": 0.0}
    if ok.mean() < 0.05:
        return none
    ok &= y >= np.percentile(y[ok], 50)
    lg = np.log(np.maximum(lin[ok], 1e-5))
    rb = lg[:, 0] - lg[:, 2]
    shift = np.interp(rb, _LOCUS_RB, _SHIFT)
    dev = lg[:, 1] - (lg[:, 0] + lg[:, 2]) / 2 - np.interp(rb, _LOCUS_RB, _LOCUS_G)
    near = (np.abs(dev) < 0.22) & (rb > _LOCUS_RB[0]) & (rb < _LOCUS_RB[-1])
    if near.sum() < 0.01 * len(mx):
        return none
    shift, dev, yy = shift[near], dev[near], y[ok][near]
    m = float(np.percentile(shift, 22))
    group = np.abs(shift - m) < 18
    tint = float(np.median(dev[group])) / _G_PER_TINT
    mass = float(group.sum() / len(mx))
    # 광원을 비추는 물체는 보통 화면에서 밝은 편이다
    bright = float(np.median(yy[group]) / (np.percentile(yy, 90) + 1e-6))
    conf = min(1.0, mass / 0.10) * float(np.clip(0.35 + bright, 0.35, 1))
    if m > 60:   # 아주 노란 값은 음식 자체의 색일 수도 있어 조금 덜 믿는다
        conf *= 0.85
    elif m < -25:  # 강한 푸른빛은 조명보다 하늘·바다일 때가 많다
        conf *= 0.35
    return {
        # 중립에서 벗어난 양. temp_shift > 0이면 사진이 노랗고, tint_shift < 0이면 초록빛이다.
        "temp_shift": round(m, 1),
        "tint_shift": round(float(np.clip(tint, -60, 60)), 1),
        "kelvin": int(np.clip(round(1e6 / max(40.0, 1e6 / wb.D65_TEMP + m), -1), 1700, 20000)),
        "confidence": round(conf, 2),
    }


def _sharpness(gray: np.ndarray) -> dict:
    h, w = gray.shape
    lap = cv2.Laplacian(gray, cv2.CV_32F)
    gx, gy = cv2.Sobel(gray, cv2.CV_32F, 1, 0), cv2.Sobel(gray, cv2.CV_32F, 0, 1)
    n = 8
    tiles, motion = [], []
    for i in range(n):
        for j in range(n):
            s = np.s_[i * h // n:(i + 1) * h // n, j * w // n:(j + 1) * w // n]
            contrast = gray[s].std()
            if contrast < 0.02:
                continue
            tiles.append(float(lap[s].std() / contrast))  # 대비로 나눠 피사체 차이를 줄인다
            a, b, c = (gx[s] ** 2).mean(), (gy[s] ** 2).mean(), (gx[s] * gy[s]).mean()
            motion.append((np.hypot(a - b, 2 * c) / (a + b + 1e-9), 0.5 * np.arctan2(2 * c, a - b)))
    if not tiles:
        return {"score": 0, "state": "판단 불가", "sharp_area": 0.0}
    t = np.array(tiles)
    best = float(np.percentile(t, 92))
    score = float(np.clip((best - 0.15) / 1.1, 0, 1) * 100)
    m = np.array(motion)
    coherent = float(np.abs((m[:, 0] * np.exp(2j * m[:, 1])).mean()))
    if score >= 38:
        state = "초점 양호"
    elif coherent > 0.45:
        state = "흔들림 의심"
    elif score >= 20:
        state = "약간 부드러움"
    else:
        state = "초점 흐림 의심"
    return {"score": round(score), "state": state, "sharp_area": round(float((t > 0.42).mean()), 2)}


def _noise(gray: np.ndarray) -> float:
    """평평한 영역의 고주파 성분(MAD)으로 추정한 노이즈. 0~100 눈금."""
    k = np.array([[1, -2, 1], [-2, 4, -2], [1, -2, 1]], np.float32)
    r = np.abs(cv2.filter2D(gray, cv2.CV_32F, k)) / 6
    act = cv2.blur(cv2.magnitude(cv2.Sobel(gray, cv2.CV_32F, 1, 0), cv2.Sobel(gray, cv2.CV_32F, 0, 1)), (9, 9))
    flat = (act <= np.percentile(act, 25)) & (gray > 0.03) & (gray < 0.95)
    if flat.sum() < 500:
        return 0.0
    return round(float(np.clip(r[flat].mean() * 1.2533 / 0.04, 0, 1) * 100), 1)


def _tilt(gray: np.ndarray) -> dict:
    g8 = (np.clip(gray, 0, 1) * 255).astype(np.uint8)
    diag = float(np.hypot(*g8.shape))
    lines = cv2.HoughLinesP(cv2.Canny(g8, 60, 160), 1, np.pi / 720, 80, minLineLength=diag * 0.12, maxLineGap=diag * 0.01)
    if lines is None:
        return {"angle": 0.0, "confidence": 0.0}
    p = np.asarray(lines, float).reshape(-1, 4)
    length = np.hypot(p[:, 2] - p[:, 0], p[:, 3] - p[:, 1])
    ang = np.degrees(np.arctan2(p[:, 3] - p[:, 1], p[:, 2] - p[:, 0]))
    dev = (ang + 45) % 90 - 45          # 가장 가까운 수평/수직에서 벗어난 각도
    near = np.abs(dev) < 12
    if length[near].sum() < diag * 0.5:
        return {"angle": 0.0, "confidence": 0.0}
    d, w = dev[near], length[near]
    order = np.argsort(d)
    med = float(d[order][np.searchsorted(np.cumsum(w[order]), w.sum() / 2)])
    agree = float(w[np.abs(d - med) < 1.0].sum() / length.sum())
    return {"angle": round(med, 1), "confidence": round(min(1.0, agree * min(1.0, w.sum() / (diag * 2))), 2)}


_NAMES = [(15, "빨강"), (45, "주황"), (70, "노랑"), (165, "초록"), (200, "청록"), (260, "파랑"), (295, "보라"), (345, "자홍"), (361, "빨강")]


def _palette(rgb: np.ndarray) -> list[dict]:
    px = lab(rgb).reshape(-1, 3)
    cv2.setRNGSeed(1)
    crit = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 20, 0.5)
    _, labels, centers = cv2.kmeans(px, 5, None, crit, 2, cv2.KMEANS_PP_CENTERS)
    share = np.bincount(labels.ravel(), minlength=5) / len(px)
    out = []
    for i in np.argsort(-share):
        c = np.clip(cv2.cvtColor(centers[i].reshape(1, 1, 3), cv2.COLOR_LAB2RGB)[0, 0], 0, 1)
        h, s, val = cv2.cvtColor(c.reshape(1, 1, 3), cv2.COLOR_RGB2HSV)[0, 0]
        if s < 0.12:
            name = "흰색" if val > 0.8 else "검정" if val < 0.2 else "회색"
        else:
            name = next(n for lim, n in _NAMES if h < lim)
            if name == "주황" and val < 0.6:
                name = "갈색"
        out.append({"hex": "#%02x%02x%02x" % tuple(int(round(x * 255)) for x in c), "name": name, "share": round(float(share[i]), 2)})
    return out


def light_source(ill: dict, stats: dict, meta: dict) -> dict:
    """측정값으로 추정한 광원 종류. 확정이 아니므로 화면에 '추정'으로 표시한다."""
    t, n, dark = ill["temp_shift"], ill["tint_shift"], stats["mean"] < 32
    if meta.get("flash"):
        name = "플래시"
    elif t > 110:
        name = "전구색 조명 (매우 노란빛)"
    elif t > 55:
        name = "따뜻한 실내 조명"
    elif n < -14:
        name = "형광등 (초록빛)"
    elif t < -18:
        name = "그늘 또는 흐린 날 (푸른빛)"
    elif dark:
        name = "어두운 혼합 조명"
    else:
        name = "자연광 또는 중성 조명"
    return {"name": name, "confidence": ill["confidence"], "estimated": True}


def histogram(rgb: np.ndarray, bins: int = 128) -> dict:
    h = lambda a: (np.histogram(a, bins, (0, 1))[0] / a.size).round(5).tolist()  # noqa: E731
    return {"r": h(rgb[..., 0]), "g": h(rgb[..., 1]), "b": h(rgb[..., 2]), "l": h(luma(rgb))}


def _judge_exposure(s: dict, clip_hi: float) -> str:
    if s["mean"] < 25:
        return "노출 부족"
    if s["mean"] < 38:
        return "약간 어두움"
    if clip_hi > 0.12 or s["mean"] > 82:
        return "과다 노출"
    if clip_hi > 0.04 or s["mean"] > 74:
        return "약간 밝음"
    return "적정"


def analyze(rgb: np.ndarray, meta: dict | None = None) -> dict:
    """rgb: 긴 변 1024px 안팎으로 줄인 sRGB float32 사진."""
    meta = meta or {}
    h, w = rgb.shape[:2]
    small = cv2.resize(rgb, (max(1, w * 320 // max(h, w)), max(1, h * 320 // max(h, w))), interpolation=cv2.INTER_AREA)
    gray = luma(rgb)
    s = tone_stats(small)
    clip_hi = float((rgb.max(axis=2) >= 0.995).mean())
    clip_lo = float((rgb.max(axis=2) <= 0.012).mean())
    ill = estimate_illuminant(small)
    hsv = cv2.cvtColor(small, cv2.COLOR_RGB2HSV)
    haze = float(np.percentile(cv2.erode(small.min(axis=2), np.ones((9, 9))), 50))
    return {
        "version": VERSION,
        "tone": {k: round(v, 3) for k, v in s.items()},
        "brightness": round(s["mean"]),
        "exposure": {"state": _judge_exposure(s, clip_hi), "clipped_highlights": round(clip_hi, 4), "clipped_shadows": round(clip_lo, 4)},
        "white_balance": ill,
        "light_source": light_source(ill, s, meta),
        "saturation": round(float(hsv[..., 1].mean()) * 100),
        "contrast": round(s["p95"] - s["p5"]),
        "shadows": round(s["low_frac"], 3),
        "highlights": round(s["high_frac"], 3),
        "haze": round(haze, 3),
        "noise": _noise(gray),
        "sharpness": _sharpness(gray),
        "tilt": _tilt(gray),
        "palette": _palette(small),
        "histogram": histogram(small),
    }
