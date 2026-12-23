// 오른쪽 보정 패널: 분석 결과, 강도, 슬라이더, 톤 커브, HSL, 색상 그레이딩
import { $, h } from "./util.js";
import { controls } from "./controls.js";

const root = $("#right");
let C, cb, S = null, canvas = null;
const ui = { open: new Set(["ai", "wb", "light", "color"]), hsl: "hue", zone: 0, ch: "ToneCurvePV2012" };

export function init(config, callbacks) { C = config; cb = callbacks; }

// --- 분석 결과 ---
function analysisView(d) {
  const a = d.analysis;
  if (!a) return [h("p", { className: "hint" }, "분석이 끝나면 여기에 보여줄게요.")];
  const f = [], add = (k, ...v) => f.push(h("dt", {}, k), h("dd", {}, ...v)), wb = a.white_balance, pct = (x) => `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`;
  const est = () => h("span", { className: "badge" }, "추정");
  if (d.ai?.subject) add("내용", d.ai.subject);
  add("밝기", `${a.brightness} / 100 · ${a.exposure.state}`);
  add("광원", `${a.light_source.name} `, est());
  add("색온도", `약 ${wb.kelvin.toLocaleString()}K `, est());
  add("색 쏠림", Math.abs(wb.temp_shift) < 8 ? "거의 없음" : wb.temp_shift > 0 ? `노란빛 ${Math.round(wb.temp_shift)}` : `푸른빛 ${Math.round(-wb.temp_shift)}`);
  add("색조", Math.abs(wb.tint_shift) < 6 ? "거의 없음" : wb.tint_shift > 0 ? "자홍빛" : "초록빛");
  add("대비 · 채도", `${a.contrast} · ${a.saturation}`);
  add("날아간 밝은 부분", pct(a.exposure.clipped_highlights));
  add("묻힌 어두운 부분", pct(a.shadows));
  add("초점", `${a.sharpness.state} (${a.sharpness.score})`);
  add("노이즈", `${Math.round(a.noise)} / 100`);
  add("기울기", a.tilt.confidence < 0.25 || Math.abs(a.tilt.angle) < 0.3 ? "수평에 가까움" : `${Math.abs(a.tilt.angle)}° ${a.tilt.angle > 0 ? "오른쪽" : "왼쪽"}으로 기욺`);
  const m = d.meta || {}, cam = [m.camera, m.lens, m.iso && `ISO ${m.iso}`, m.f_number && `f/${+m.f_number.toFixed(1)}`].filter(Boolean).join(" · ");
  if (cam) add("촬영 정보", cam);
  add("크기", `${d.width} × ${d.height}${d.is_raw ? " · RAW" : ""}`);
  const o = d.origin;
  if (o) add("가져온 곳", o.type === "google" ? "Google 포토" : "지켜보는 폴더");
  if (o?.size) {
    const same = Math.max(...o.size) === Math.max(d.width, d.height) && Math.min(...o.size) === Math.min(d.width, d.height);
    add("받은 크기", same ? "Google 포토와 같음" : `Google 포토에는 ${o.size[0]} × ${o.size[1]}`);
  }
  if (o?.converted) add("받은 형식", "Google이 바꿔서 보냄");
  return [
    d.reasons.length ? h("ul", { className: "why" }, d.reasons.map((r) => h("li", {}, r))) : null,
    d.ai?.advice ? h("p", { className: "hint" }, `Claude 조언: ${d.ai.advice}`) : null,
    h("div", { className: "pal", title: "사진의 주요 색" }, a.palette.map((c) => h("span", { title: `${c.name} ${Math.round(c.share * 100)}%`, style: { background: c.hex, flex: Math.max(c.share, 0.04) } }))),
    h("dl", { className: "facts" }, f)];
}

export function drawHistogram(img) {
  if (!canvas?.isConnected || !img.naturalWidth) return;
  const w = 256, t = new OffscreenCanvas(240, Math.max(1, Math.round((240 * img.naturalHeight) / img.naturalWidth))), x = t.getContext("2d", { willReadFrequently: true });
  x.drawImage(img, 0, 0, t.width, t.height);
  const px = x.getImageData(0, 0, t.width, t.height).data, H = [0, 1, 2].map(() => new Float32Array(w));
  for (let i = 0; i < px.length; i += 4) for (let c = 0; c < 3; c++) H[c][px[i + c]]++;
  const g = canvas.getContext("2d"), sorted = H.flatMap((a) => [...a.slice(2, 254)]).sort((a, b) => a - b), top = sorted[Math.floor(sorted.length * 0.995)] || 1;
  canvas.width = w; canvas.height = 84;
  g.globalCompositeOperation = document.documentElement.dataset.theme === "light" ? "multiply" : "lighter";
  H.forEach((a, c) => {
    g.fillStyle = g.globalCompositeOperation === "multiply" ? ["#ff9a94", "#9ddfa9", "#9dbcff"][c] : ["#b8443c", "#3d9450", "#3f63c0"][c];
    g.beginPath(); g.moveTo(0, 84);
    for (let i = 0; i < w; i++) g.lineTo(i, 84 - Math.min(1, a[i] / top) * 80);
    g.lineTo(w, 84); g.fill();
  });
}

// --- 전체 그리기 ---
export function show(state) {
  S = state; refresh = () => {};
  if (!S) { root.replaceChildren(h("p", {}, "사진을 고르면 분석 결과와 보정 슬라이더가 나와요.")); return; }
  const d = S.detail, scroll = root.scrollTop;
  if (d.status === "error") { root.replaceChildren(h("p", { className: "bad-t" }, d.error)); return; }
  if (!S.values) { root.replaceChildren(h("p", {}, "분석하고 보정하는 중이에요.")); return; }
  const P = C.spec.params.filter((p) => p.kind === "any" || p.kind === (d.is_raw ? "raw" : "rendered"));
  canvas = h("canvas", { className: "histo", width: 256, height: 84, role: "img", "aria-label": "보정한 사진의 히스토그램" });
  const cat = h("select", { id: "sel-cat", onchange: () => cb.category(cat.value) }, d.category ? null : h("option", { value: "" }, "미분류"), C.categories.map((c) => h("option", { value: c.key }, c.label)));
  cat.value = d.category || "";
  const auto = C.categories.find((c) => c.key === d.category)?.style || "neutral", label = (k) => C.styles.find((s) => s.key === k)?.label;
  const sty = h("select", { id: "sel-style", onchange: () => cb.style(sty.value) }, h("option", { value: "" }, `유형에 맞게 (${label(auto)})`), C.styles.map((s) => h("option", { value: s.key }, s.label)));
  sty.value = d.style_user || "";
  const by = { user: "직접 고름", local: "내 컴퓨터 AI", claude: "Claude" }[d.category_by];
  const st = h("input", { type: "range", id: "strength", min: 0, max: 150, step: 1 }), stn = h("output", { htmlFor: "strength" });
  const sync = () => { st.value = S.strength; stn.textContent = `${Math.round(S.strength)}%`; };
  st.oninput = () => { S.strength = +st.value; stn.textContent = `${st.value}%`; cb.change(false); };
  st.onchange = () => { S.strength = +st.value; cb.change(true); };

  const k = controls({
    spec: C.spec, params: P, S, ui, change: (done) => cb.change(done),
    notes: { wb: d.is_raw && d.meta?.as_shot_estimated ? "이 카메라는 촬영 당시 색온도를 읽지 못했어요. 그래서 자동 보정은 색온도를 건드리지 않아요. 여기 숫자는 5500K를 기준으로 한 값이라, 직접 바꾸면 라이트룸에서는 색이 다르게 보일 수 있어요." : null },
  });
  refresh = k.refresh;
  k.refreshers.push(sync);

  root.replaceChildren(
    h("div", { className: "block" }, canvas),
    h("div", { className: "block" },
      h("div", { className: "fields" }, h("label", {}, "사진 유형", cat), h("label", {}, "스타일", sty)),
      by ? h("p", { className: "hint" }, `분류: ${by}${d.ai && d.category_by !== "user" ? ` · 확신도 ${Math.round(d.ai.confidence * 100)}%` : ""}`) : h("p", { className: "hint" }, "AI 설정에서 분류 모델을 받으면 유형을 자동으로 나눠요."),
      h("div", { className: "sl strength" }, h("label", { htmlFor: "strength" }, "전체 보정 강도"), stn, st),
      h("div", { className: "row" },
        h("button", { id: "undo", title: "Ctrl+Z", onclick: cb.undo }, "되돌리기"), h("button", { id: "redo", title: "Ctrl+Shift+Z", onclick: cb.redo }, "다시 하기")),
      h("div", { className: "row" }, h("button", { onclick: cb.reset }, "원본으로 초기화"), h("button", { onclick: cb.regenerate }, "AI 보정 다시"))),
    k.section("ai", "AI 분석 결과", ...analysisView(d)),
    ...k.sections);
  refresh();
  root.scrollTop = scroll;
}

/** 화면의 숫자와 슬라이더를 지금 값에 맞춘다. */
export let refresh = () => {};
