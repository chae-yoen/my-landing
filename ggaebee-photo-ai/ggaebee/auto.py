"""사진별 자동 보정값 계산.

스타일은 '값'이 아니라 '목표'다. 사진마다 실제로 작은 크기로 렌더링해 보면서
그 목표에 닿는 노출·대비·생동감을 찾기 때문에, 같은 스타일이라도 조명이 다르면
다른 값이 나온다.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np

from .imaging.analyze import tone_stats
from .imaging.develop import develop
from .imaging.loader import shrink
from .params import sanitize

VERSION = 4


@dataclass(frozen=True)
class Style:
    key: str
    label: str
    note: str
    bright: tuple[float, float]           # 목표 평균 밝기(L*) 범위
    pull: float                           # 목표까지 얼마나 당길지 (낮을수록 원래 분위기 유지)
    wb: float                             # 조명 색을 얼마나 걷어낼지
    warmth: float = 0                     # 보정 후 남길 따뜻함 (JPG 색온도 단위)
    contrast: tuple[float, float] = (55, 78)
    chroma: tuple[float, float] = (16, 34)
    red_limit: float = 1.12               # 붉은색이 원본보다 진해질 수 있는 최대 배율
    fixed: dict = field(default_factory=dict)
    curve: tuple = ((0, 0), (255, 255))


STYLES: dict[str, Style] = {s.key: s for s in [
    Style("food", "음식", "음식 본연의 색을 살려 먹음직스럽고 선명하게",
          (52, 64), 0.75, 0.78, 3, (58, 80), (20, 36), 1.10,
          {"Texture": 12, "Clarity2012": 8, "SaturationAdjustmentYellow": -6, "LuminanceAdjustmentOrange": 4}),
    Style("cafe", "카페·디저트", "밝고 부드러운 화이트·크림톤",
          (62, 73), 0.85, 0.85, 2, (48, 68), (12, 26), 1.05,
          {"Texture": 4, "Clarity2012": -4, "SaturationAdjustmentYellow": -12, "LuminanceAdjustmentYellow": 8,
           "LuminanceAdjustmentOrange": 6}, ((0, 8), (64, 68), (190, 198), (255, 253))),
    Style("restaurant", "레스토랑·와인바", "분위기 있는 조명은 남기고 음식 디테일만 살리기",
          (38, 52), 0.55, 0.55, 6, (55, 80), (16, 32), 1.06,
          {"Texture": 10, "Clarity2012": 6, "PostCropVignetteAmount": -8}),
    Style("travel", "여행·풍경", "맑은 하늘과 풍경의 디테일",
          (50, 62), 0.6, 0.35, 0, (62, 86), (22, 42), 1.2,
          {"Texture": 10, "Clarity2012": 10, "LuminanceAdjustmentBlue": -8, "SaturationAdjustmentBlue": 6,
           "HueAdjustmentAqua": 6}),
    Style("portrait", "인물", "자연스러운 피부톤",
          (54, 65), 0.65, 0.6, 3, (52, 74), (14, 28), 1.04,
          {"Texture": -4, "Clarity2012": -3, "LuminanceAdjustmentOrange": 6, "SaturationAdjustmentOrange": -3}),
    Style("product", "제품·메뉴판", "실제 색을 지키며 밝고 깔끔하게",
          (60, 74), 0.8, 0.95, 0, (56, 80), (0, 60), 1.03,
          {"Texture": 8, "Clarity2012": 5}),
    Style("space", "매장 외관·내부", "공간의 분위기와 수평·디테일",
          (50, 63), 0.6, 0.6, 3, (58, 82), (14, 32), 1.12,
          {"Texture": 8, "Clarity2012": 8}),
    Style("night", "야경", "어둠은 어둡게, 불빛은 번지지 않게",
          (24, 38), 0.45, 0.35, 0, (60, 90), (16, 38), 1.15,
          {"Clarity2012": 8, "Dehaze": 6}),
    Style("neutral", "자연스럽게", "유형을 모를 때 쓰는 무난한 보정",
          (50, 63), 0.6, 0.6, 2, (55, 80), (14, 34), 1.1, {"Texture": 5, "Clarity2012": 4}),
]}


def _red_chroma(rgb: np.ndarray, mask: np.ndarray) -> float:
    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB)
    return float(np.hypot(lab[..., 1], lab[..., 2])[mask].mean())


def _wanted(value: float, rng: tuple[float, float], pull: float) -> float:
    """범위 안이면 그대로 두고, 벗어났으면 가장 가까운 경계로 당긴다."""
    lo, hi = rng
    goal = min(hi, max(lo, value))
    return value + (goal - value) * pull


def suggest(rgb: np.ndarray, analysis: dict, style_key: str = "neutral", *, is_raw: bool = False,
            as_shot: tuple[float, float] | None = None, moody: float = 0.0, wb_known: bool = True) -> dict:
    """보정값과, 왜 그렇게 정했는지에 대한 설명을 돌려준다."""
    st = STYLES.get(style_key, STYLES["neutral"])
    small = shrink(rgb, 300)
    before = tone_stats(small)
    v: dict = dict(st.fixed)
    why: list[str] = []
    render = lambda **kw: tone_stats(develop(small, {**v, **kw}, is_raw, as_shot))  # noqa: E731

    # --- 화이트밸런스 -------------------------------------------------------
    wb = analysis["white_balance"]
    # 촬영 색온도를 모르는 RAW에 절대 온도(K)를 쓰면 라이트룸에서 색이 틀어지므로 건드리지 않는다
    trust = min(1.0, wb["confidence"] * 1.25) if wb_known else 0.0
    shift, tint = wb["temp_shift"], wb["tint_shift"]
    d_temp = d_tint = 0.0
    if abs(shift - st.warmth) > 5:
        d_temp = -(shift - st.warmth) * st.wb * trust
        if d_temp > 0:
            d_temp *= 0.7   # 푸른 사진을 덥히는 쪽은 덜 세게 (하늘이 탁해지기 쉽다)
    if abs(tint) > 4:
        d_tint = -tint * st.wb * trust * 0.8
    if is_raw:
        t0, n0 = as_shot or (5500.0, 0.0)
        v["Temperature"] = 1e6 / min(480.0, max(25.0, 1e6 / t0 - d_temp))
        v["Tint"] = n0 + d_tint
    else:
        v["IncrementalTemperature"], v["IncrementalTint"] = d_temp, d_tint
    if d_temp < -5:
        why.append(f"조명 때문에 {'많이 ' if shift > 55 else ''}노랗게 찍혀서 색온도를 낮췄어요")
    elif d_temp > 5:
        why.append("푸른빛이 돌아서 색온도를 살짝 높였어요")
    if abs(d_tint) > 5:
        why.append("초록빛이 돌아서 색조를 자홍 쪽으로 옮겼어요" if d_tint > 0 else "붉은 보랏빛이 돌아서 색조를 초록 쪽으로 옮겼어요")

    # --- 밝기: 하이라이트/그림자를 먼저 정하고 노출을 이분 탐색 --------------
    bright, pull = st.bright, st.pull
    if moody > 0.6 and st.key in ("food", "cafe", "space", "neutral", "portrait"):
        k = (moody - 0.6) / 0.4
        bright = (bright[0] - 6 * k, bright[1] - 3 * k)
        pull *= 1 - 0.15 * k
        if before["mean"] < 45:
            why.append("어두운 분위기가 매력인 사진이라 밝기를 덜 올렸어요")
    goal = _wanted(before["mean"], bright, pull)
    clipped = analysis["exposure"]["clipped_highlights"]
    # 흰 접시·흰 벽(L* 92 이상)은 정상이다. 실제로 색 정보가 날아간 만큼만 강하게 내린다
    white_ok = st.key in ("food", "cafe", "product", "portrait")
    if white_ok and goal < before["mean"]:      # 흰 배경 때문에 평균이 높은 사진을 어둡게 만들지 않는다
        goal = before["mean"] + (goal - before["mean"]) * max(0.0, 1 - before["high_frac"] * 3)
    v["Highlights2012"] = -min(55.0 if white_ok else 80.0,
                               420 * min(clipped, 0.12) + (40 if white_ok else 150) * before["high_frac"])
    v["Shadows2012"] = min(48.0, 110 * before["low_frac"] + max(0.0, 14 - before["p5"]) * 1.2)
    if st.key == "night":
        v["Shadows2012"] *= 0.4
    limit = 3.0 if is_raw else 1.6
    # 이미 충분히 밝은 사진에 '노출은 크게 올리고 하이라이트는 크게 내리는' 조합을 만들지 않는다.
    # 미리보기에서는 상쇄돼도 라이트룸에서는 하얗게 날아갈 수 있다.
    up = limit if before["mean"] < bright[0] else 0.35
    lo, hi = -limit, up
    for _ in range(8):
        ev = (lo + hi) / 2
        if render(Exposure2012=ev)["mean"] < goal:
            lo = ev
        else:
            hi = ev
    ev = (lo + hi) / 2
    v["Exposure2012"] = 0.0 if abs(ev) < 0.04 else ev

    # 밝히면서 새로 날아간 하이라이트가 있으면 되돌린다
    now = render()
    grown = now["high_frac"] - before["high_frac"]
    if grown > 0.02:
        v["Highlights2012"] = max(-70.0 if white_ok else -90.0, v["Highlights2012"] - (90 if white_ok else 200) * grown)
        now = render()

    # --- 대비와 양 끝점 ------------------------------------------------------
    spread = now["p95"] - now["p5"]
    v["Contrast2012"] = float(np.clip((_wanted(spread, st.contrast, 0.7) - spread) * 1.1, -8, 32))
    white = min(95.0, max(before["p99"], 91.0 if moody < 0.7 else 0.0))   # 원래 하얗던 곳은 하얗게
    if now["p99"] < white - 1 and st.key != "night":
        v["Whites2012"] = min(40.0, (white - now["p99"]) * 3)
    elif now["p99"] > 98.5:
        v["Whites2012"] = -10.0
    if now["p1"] > 6 and st.key != "cafe":
        v["Blacks2012"] = -min(28.0, (now["p1"] - 4) * 1.8)
    elif now["p1"] < 1.0 and now["low_frac"] > 0.12 and st.key != "night":
        v["Blacks2012"] = 12.0
    if st.key in ("travel", "space") and analysis["haze"] > 0.28:
        v["Dehaze"] = v.get("Dehaze", 0) + min(22.0, (analysis["haze"] - 0.28) * 70)
        why.append("뿌연 느낌이 있어서 디헤이즈를 더했어요")
    if any(a != b for a, b in st.curve):
        v["ToneCurvePV2012"] = [list(p) for p in st.curve]

    # --- 색의 진하기 ---------------------------------------------------------
    now = render()
    want = _wanted(now["chroma"], st.chroma, 0.7)
    if want > now["chroma"] + 0.5:
        v["Vibrance"] = float(np.clip((want / max(now["chroma"], 3) - 1) * 95, 0, 38))
        why.append("색이 옅어서 생동감을 올렸어요")
    elif want < now["chroma"] - 0.5:
        v["Saturation"] = float(np.clip((want / now["chroma"] - 1) * 80, -6 if st.key in ("food", "cafe") else -18, 0))    # 진한 음식색은 매력이라 조금만
        why.append("색이 너무 진해서 채도를 낮췄어요")

    # 붉은색 보호: 고기·딸기·입술이 원본보다 과하게 빨개지지 않게 렌더링으로 확인한다
    hsv = cv2.cvtColor(small, cv2.COLOR_RGB2HSV)
    red = ((hsv[..., 0] < 20) | (hsv[..., 0] > 340)) & (hsv[..., 1] > 0.35) & (hsv[..., 2] > 0.12)
    if red.mean() > 0.01:
        base = _red_chroma(small, red)
        for _ in range(5):
            ratio = _red_chroma(develop(small, v, is_raw, as_shot), red) / base
            if ratio <= st.red_limit:
                break
            v["SaturationAdjustmentRed"] = max(-30.0, v.get("SaturationAdjustmentRed", 0) - min(18.0, (ratio - st.red_limit) * 90 + 2))
            v["SaturationAdjustmentOrange"] = v.get("SaturationAdjustmentOrange", 0) - 2
        if v.get("SaturationAdjustmentRed", 0) < -3:
            why.append("붉은색이 과장되지 않도록 빨강 채도를 눌렀어요")

    # --- 디테일 --------------------------------------------------------------
    noise = analysis["noise"] * (1 + max(0.0, v["Exposure2012"]) * 0.4)
    if noise > 14:
        v["LuminanceSmoothing"] = min(45.0, (noise - 10) * 0.9)
        v["ColorNoiseReduction"] = min(50.0, 20 + noise * 0.5)
        why.append("노이즈가 보여서 노이즈 감소를 넣었어요")
    elif is_raw:
        v["ColorNoiseReduction"] = 25
    sharp = analysis["sharpness"]["score"]
    v["Sharpness"] = float(np.clip(48 - sharp * 0.2 - noise * 0.35, 12, 50)) + (12 if is_raw else 0)
    v["SharpenEdgeMasking"] = float(np.clip(20 + noise * 1.2, 20, 80))
    if is_raw:
        v["LensProfileEnable"] = v["AutoLateralCA"] = 1

    # 뒤 단계(대비·색)가 밝기를 바꿨을 수 있으니 마지막에 한 번 더 맞춘다
    now = render()
    slope = (render(Exposure2012=v["Exposure2012"] + 0.15)["mean"] - now["mean"]) / 0.15
    if slope > 1:
        v["Exposure2012"] = float(np.clip(v["Exposure2012"] + np.clip((goal - now["mean"]) / slope, -0.4, 0.4), -limit, up))
    for _ in range(3):      # 노출로 못 채운 밝기는 하이라이트를 덜 내려서 맞춘다
        if up == limit or v["Highlights2012"] > -5 or render()["mean"] > goal - 2:
            break
        v["Highlights2012"] *= 0.5
    if white_ok and before["p95"] > 93:         # 하얗던 접시·배경이 회색으로 가라앉지 않았는지 확인
        for _ in range(5):
            if render()["p95"] >= min(before["p95"], 96.0) - 1:
                break
            v["Highlights2012"] *= 0.5
            v["Exposure2012"] = max(v["Exposure2012"], v["Exposure2012"] * 0.5)
            v["Whites2012"] = min(40.0, max(0.0, v.get("Whites2012", 0)) + 8)
    e = v["Exposure2012"]
    if e > 0.12:
        why.insert(0, f"{'어둡게 찍혀서' if e > 0.5 else '조금 더 화사하게'} 노출을 {e:+.2f} 올렸어요")
    elif e < -0.12:
        why.insert(0, f"밝게 찍혀서 노출을 {e:+.2f} 내렸어요")
    if v["Highlights2012"] < -25:
        why.append("밝은 부분이 날아가지 않게 하이라이트를 내렸어요")
    if v["Shadows2012"] > 20:
        why.append("어두운 부분이 묻혀서 그림자를 올렸어요")

    values = sanitize(v, is_raw)
    after = tone_stats(develop(small, values, is_raw, as_shot))
    return {
        "version": VERSION,
        "style": st.key,
        "values": values,
        "reasons": why or ["이미 상태가 좋아서 아주 조금만 다듬었어요"],
        "check": {
            "goal_brightness": round(goal, 1),
            "before": {k: round(before[k], 1) for k in ("mean", "chroma")},
            "after": {k: round(after[k], 1) for k in ("mean", "chroma")},
        },
    }
