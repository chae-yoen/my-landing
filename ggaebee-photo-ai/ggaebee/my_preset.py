"""내 음식 프리셋. 고른 사진 유형에는 자동으로 계산한 값 대신 사용자가 라이트룸에서 쓰는 값을 그대로 넣는다."""

from __future__ import annotations

from .categories import CATEGORIES, FOOD
from .lightroom import xmp
from .params import BY_KEY, CURVES, LINEAR_CURVE, defaults, sanitize

STYLE = "mine"
_SETTING = "food_preset"
_RAW_WB = {"Temperature", "Tint"}
_JPG_WB = {"IncrementalTemperature", "IncrementalTint"}

DEFAULT = {
    "on": True,
    "name": "내 음식 프리셋",
    "source": "라이트룸 화면에서 옮긴 값",
    "categories": sorted(FOOD),
    "missing": [],
    "values": {
        "Exposure2012": 0.36, "Contrast2012": 2, "Highlights2012": -19, "Shadows2012": 19, "Whites2012": -14, "Blacks2012": 19,
        "IncrementalTemperature": 2, "Vibrance": 45, "Saturation": 11, "Texture": 9, "Clarity2012": 5,
        "SaturationAdjustmentRed": 5, "LuminanceAdjustmentRed": -5, "LuminanceAdjustmentOrange": -5, "LuminanceAdjustmentYellow": -5,
        "SaturationAdjustmentGreen": 5, "LuminanceAdjustmentGreen": -9,
        "ColorGradeShadowLum": -9, "ColorGradeMidtoneLum": -11, "ColorGradeHighlightLum": 1, "Sharpness": 37,
    },
}


def blank() -> dict:
    """아무 일도 하지 않는 값. RAW의 색온도는 사진마다 달라서 뺀다."""
    return {**defaults(False), **{k: v for k, v in defaults(True).items() if k not in _RAW_WB}, "Sharpness": 0, "ColorNoiseReduction": 0}


def clean(values: dict) -> dict:
    """RAW와 JPG의 색온도는 단위가 다르므로 둘 다 따로 남기고, 아무 일도 하지 않는 값은 뺀다."""
    raw, jpg = sanitize(values, True), sanitize(values, False)
    base = blank()
    return {k: v for k, v in {**raw, **jpg}.items() if v != base.get(k)}


def load(store) -> dict:
    kept = store.setting(_SETTING) or {}
    if kept.get("source") == DEFAULT["source"]:     # 이름이나 유형만 바꿔 저장했으면, 값은 업데이트된 기본값을 따라간다
        kept.pop("values", None)
    return {**DEFAULT, **kept}


def save(store, **change) -> dict:
    now = {**load(store), **change}
    now["categories"] = [c for c in CATEGORIES if c in now["categories"]]
    now["values"] = clean(now["values"])
    store.set_setting(_SETTING, now)
    return now


def tuned(preset: dict, values: dict) -> dict:
    """화면에서 조절한 값을 저장할 모양으로. 바꾸지 않았으면 어디서 온 값인지도 그대로 둔다."""
    values = clean(values)
    if values == clean(preset["values"]):
        return {}
    if values == clean(DEFAULT["values"]):      # 처음 값으로 되돌렸으면 기본 상태로 본다
        return {"values": values, "source": DEFAULT["source"], "missing": []}
    return {"values": values, "source": "직접 조절한 값"}


def covers(preset: dict, category: str | None) -> bool:
    return preset["on"] and category in preset["categories"]


def result(preset: dict, is_raw: bool) -> dict:
    """auto.suggest와 같은 모양의 결과."""
    values = sanitize(preset["values"], is_raw)
    why = [f"'{preset['name']}' 값을 그대로 넣었어요"]
    if is_raw:
        # 라이트룸은 RAW에 이 두 값을 기본으로 넣는다. 프리셋에 없으면 그 상태를 지킨다
        values = {**{k: defaults(True)[k] for k in ("Sharpness", "ColorNoiseReduction")}, **values}
        if preset["values"].keys() & _JPG_WB and not preset["values"].keys() & _RAW_WB:
            why.append("색온도는 JPG용 값이라 RAW 사진에는 촬영 당시 색온도를 썼어요")
    elif preset["values"].keys() & _RAW_WB and not preset["values"].keys() & _JPG_WB:
        why.append("색온도는 RAW용 값이라 JPG 사진에는 넣지 않았어요")
    return {"version": 1, "style": STYLE, "values": values, "reasons": why, "check": None}


# 프리셋에 들어 있어도 이 프로그램이 옮기지 못하는 것들
_UNSUPPORTED = {
    "PointColors": "포인트 색상", "MaskGroupBasedCorrections": "마스크", "GrainAmount": "그레인", "ConvertToGrayscale": "흑백", "LensBlur": "렌즈 흐림 효과",
    "ShadowTint": "색 보정(기본 색상)", "RedHue": "색 보정(기본 색상)", "RedSaturation": "색 보정(기본 색상)",
    "GreenHue": "색 보정(기본 색상)", "GreenSaturation": "색 보정(기본 색상)", "BlueHue": "색 보정(기본 색상)", "BlueSaturation": "색 보정(기본 색상)",
    "ParametricShadows": "매개변수 곡선", "ParametricDarks": "매개변수 곡선", "ParametricLights": "매개변수 곡선", "ParametricHighlights": "매개변수 곡선",
}
_PLAIN_PROFILES = {"", "Adobe Color", "Adobe Standard", "Embedded", "Default Color"}


def _filled(v) -> bool:
    if isinstance(v, list):
        return any(set(x.replace(" ", "").split(",")) - {"", "-1", "-1.000000"} for x in v)
    try:
        return float(v) != 0
    except ValueError:
        return v.strip() not in ("", "False")


def from_xmp(data: bytes) -> dict:
    """라이트룸 프리셋이나 보정이 들어 있는 XMP에서 값과 이름, 옮기지 못한 항목을 읽는다."""
    got = xmp.read_settings(data)
    values = clean(got["values"])
    if not values:
        raise ValueError("이 파일에는 가져올 보정값이 없어요")
    raw = got["raw"]
    # 마스크와 렌즈 흐림은 여러 겹으로 된 값이라, 들어 있기만 하면 못 옮겼다고 알린다
    missing = {label for k, label in _UNSUPPORTED.items() if k in raw and (raw[k] != [] if k in ("MaskGroupBasedCorrections", "LensBlur") else _filled(raw[k]))}
    if got["look"] not in _PLAIN_PROFILES or str(raw.get("CameraProfile", "")).strip() not in _PLAIN_PROFILES:
        missing.add("프로필")
    return {"name": (str(raw.get("Name") or "").strip() or DEFAULT["name"])[:80], "values": values, "missing": sorted(missing)}


def describe(values: dict) -> list[dict]:
    """화면에 보여 줄 이름과 값."""
    out = [{"label": p.label, "value": f"{values[k]:+.{p.decimals}f}" if p.signed else f"{values[k]:g}"} for k, p in BY_KEY.items() if k in values]
    return out + [{"label": f"톤 커브 ({n})", "value": "사용"} for k, n in CURVES.items() if values.get(k, LINEAR_CURVE) != LINEAR_CURVE]
