"""Lightroom(Camera Raw) 보정 항목 정의.

키 이름은 XMP의 crs: 속성 이름을 그대로 쓴다. 그래야 화면의 슬라이더, 렌더러,
XMP 내보내기가 같은 값을 공유하고 중간 변환에서 어긋나지 않는다.
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass

COLORS = ["Red", "Orange", "Yellow", "Green", "Aqua", "Blue", "Purple", "Magenta"]
COLOR_LABELS = {
    "Red": "빨강", "Orange": "주황", "Yellow": "노랑", "Green": "초록",
    "Aqua": "청록", "Blue": "파랑", "Purple": "보라", "Magenta": "자홍",
}


@dataclass(frozen=True)
class Param:
    key: str
    label: str
    group: str
    lo: float
    hi: float
    default: float = 0
    step: float = 1
    decimals: int = 0
    signed: bool = False      # XMP에 "+12"처럼 부호를 붙이는 항목
    scale: bool = True        # 전체 보정 강도(0~150%)의 영향을 받는지
    previewed: bool = True    # 프로그램 미리보기에 반영되는지
    kind: str = "any"         # any | raw | rendered(JPG 등)


def _build() -> list[Param]:
    s = dict(signed=True)
    out = [
        Param("Temperature", "색온도 (K)", "wb", 2000, 50000, 5500, 50, kind="raw"),
        Param("Tint", "색조", "wb", -150, 150, 0, kind="raw", **s),
        Param("IncrementalTemperature", "색온도", "wb", -100, 100, kind="rendered", **s),
        Param("IncrementalTint", "색조", "wb", -100, 100, kind="rendered", **s),
        Param("Exposure2012", "노출", "light", -5, 5, 0, 0.05, 2, **s),
        Param("Contrast2012", "대비", "light", -100, 100, **s),
        Param("Highlights2012", "하이라이트", "light", -100, 100, **s),
        Param("Shadows2012", "그림자", "light", -100, 100, **s),
        Param("Whites2012", "흰색 계열", "light", -100, 100, **s),
        Param("Blacks2012", "검정 계열", "light", -100, 100, **s),
        Param("Vibrance", "생동감", "color", -100, 100, **s),
        Param("Saturation", "채도", "color", -100, 100, **s),
        Param("Texture", "텍스처", "effects", -100, 100, **s),
        Param("Clarity2012", "명료도", "effects", -100, 100, **s),
        Param("Dehaze", "디헤이즈", "effects", -100, 100, **s),
        Param("PostCropVignetteAmount", "비네팅", "effects", -100, 100, **s),
        Param("Sharpness", "선명하게 하기", "detail", 0, 150),
        Param("SharpenRadius", "선명 반경", "detail", 0.5, 3, 1, 0.1, 1, signed=True, scale=False),
        Param("SharpenDetail", "선명 세부", "detail", 0, 100, 25, scale=False, previewed=False),
        Param("SharpenEdgeMasking", "선명 마스킹", "detail", 0, 100, 0, scale=False),
        Param("LuminanceSmoothing", "노이즈 감소 (밝기)", "detail", 0, 100),
        Param("ColorNoiseReduction", "노이즈 감소 (색상)", "detail", 0, 100),
        Param("LensProfileEnable", "렌즈 프로필 보정", "lens", 0, 1, scale=False, previewed=False, kind="raw"),
        Param("AutoLateralCA", "색수차 제거", "lens", 0, 1, scale=False, previewed=False),
    ]
    for kind, label in (("Hue", "색조"), ("Saturation", "채도"), ("Luminance", "휘도")):
        out += [
            Param(f"{kind}Adjustment{c}", f"{COLOR_LABELS[c]} {label}", f"hsl_{kind.lower()}", -100, 100, **s)
            for c in COLORS
        ]
    for zone, label in (("Shadow", "어두운 영역"), ("Midtone", "중간 영역"), ("Highlight", "밝은 영역"), ("Global", "전체")):
        # 어두운/밝은 영역은 예전 '명암별 색보정' 속성 이름을 그대로 이어 쓴다.
        old = zone in ("Shadow", "Highlight")
        hue = f"SplitToning{zone}Hue" if old else f"ColorGrade{zone}Hue"
        sat = f"SplitToning{zone}Saturation" if old else f"ColorGrade{zone}Sat"
        out += [
            Param(hue, f"{label} 색조", "grading", 0, 360, scale=False),
            Param(sat, f"{label} 채도", "grading", 0, 100),
            Param(f"ColorGrade{zone}Lum", f"{label} 휘도", "grading", -100, 100, **s),
        ]
    out.append(Param("ColorGradeBlending", "혼합", "grading", 0, 100, 50, scale=False))
    out.append(Param("SplitToningBalance", "균형", "grading", -100, 100, scale=False, **s))
    return out


PARAMS: list[Param] = _build()
BY_KEY: dict[str, Param] = {p.key: p for p in PARAMS}
CURVES = {
    "ToneCurvePV2012": "RGB", "ToneCurvePV2012Red": "빨강",
    "ToneCurvePV2012Green": "초록", "ToneCurvePV2012Blue": "파랑",
}
LINEAR_CURVE = [[0, 0], [255, 255]]


def params_for(is_raw: bool) -> list[Param]:
    skip = "rendered" if is_raw else "raw"
    return [p for p in PARAMS if p.kind != skip]


def defaults(is_raw: bool, as_shot: tuple[float, float] | None = None) -> dict:
    """아무 보정도 하지 않은 상태. RAW의 색온도 기준은 촬영 시 값이다."""
    d = {p.key: p.default for p in params_for(is_raw)}
    if is_raw:
        d["Temperature"], d["Tint"] = as_shot or (5500, 0)
        # Lightroom이 RAW에 기본으로 넣는 선명도/색상 노이즈 값과 같은 출발점
        d.update(Sharpness=40, ColorNoiseReduction=25)
    d.update({c: [list(p) for p in LINEAR_CURVE] for c in CURVES})
    return d


def _clean_curve(points) -> list[list[int]]:
    pts: dict[int, int] = {}
    for x, y in points:
        x, y = float(x), float(y)
        if not (math.isfinite(x) and math.isfinite(y)):
            raise ValueError("톤 커브 좌표가 숫자가 아니에요")
        pts[int(min(255, max(0, round(x))))] = int(min(255, max(0, round(y))))
    if len(pts) < 2:
        return [list(p) for p in LINEAR_CURVE]
    return [[x, pts[x]] for x in sorted(pts)][:16]


def sanitize(values: dict, is_raw: bool) -> dict:
    """알 수 없는 키를 버리고, 모든 값을 Lightroom의 유효 범위 안으로 맞춘다."""
    allowed = {p.key: p for p in params_for(is_raw)}
    out: dict = {}
    for k, v in values.items():
        if k in CURVES:
            out[k] = _clean_curve(v)
        elif k in allowed:
            p = allowed[k]
            try:
                v = float(v)
            except (TypeError, ValueError):
                v = math.nan
            if not math.isfinite(v):
                raise ValueError(f"{p.label} 값이 숫자가 아니에요")
            v = min(p.hi, max(p.lo, v))
            out[k] = round(v, p.decimals) if p.decimals else int(round(v))
    return out


def apply_strength(values: dict, strength: float, is_raw: bool, as_shot=None) -> dict:
    """보정 강도(0~150%)를 적용한다.

    기본값에서 떨어진 거리에 강도를 곱하고 유효 범위에서 자른다. RAW 색온도는
    체감이 균일한 mired(1/K) 축에서 계산한다.
    """
    k = min(1.5, max(0.0, strength / 100))
    base = defaults(is_raw, as_shot)
    out = {}
    for key, b in base.items():
        v = values.get(key, b)
        if key in CURVES:
            out[key] = [[x, x + (y - x) * k] for x, y in v]
        elif key == "Temperature":
            m0, m1 = 1e6 / b, 1e6 / v
            out[key] = 1e6 / max(20.0, m0 + (m1 - m0) * k)
        elif BY_KEY[key].scale:
            out[key] = b + (v - b) * k
        else:
            out[key] = v
    return sanitize(out, is_raw)


def spec_json() -> dict:
    return {
        "params": [asdict(p) for p in PARAMS],
        "curves": CURVES,
        "colors": COLORS,
        "colorLabels": COLOR_LABELS,
    }
