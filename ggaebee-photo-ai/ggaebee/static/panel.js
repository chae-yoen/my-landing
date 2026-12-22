// 오른쪽 보정 패널: 분석 결과, 강도, 슬라이더, 톤 커브, HSL, 색상 그레이딩
import { $, $$, h } from "./util.js";

const root = $("#right");
let C, cb, S = null, canvas = null, refreshers = [];
const ui = { open: new Set(["ai", "wb", "light", "color"]), hsl: "hue", zone: 0, ch: "ToneCurvePV2012" };
const HUES = { Red: 0, Orange: 30, Yellow: 58, Green: 120, Aqua: 180, Blue: 225, Purple: 272, Magenta: 315 };

export function init(config, callbacks) { C = config; cb = callbacks; }

/** 값 하나를 바꾼다. done=false면 끄는 중(작은 미리보기), true면 확정(기록에 남김). */
function change(key, value, done) {
  S.values[key] = value;
  cb.change(done);
}
const clone = (o) => structuredClone(o);

function track(key) {
  if (/Temperature$/.test(key)) return "linear-gradient(90deg,#4d86e0,#999,#e8b93c)";
  if (/Tint$/.test(key)) return "linear-gradient(90deg,#4fae57,#999,#c85bb4)";
  if (/Hue$/.test(key)) return "linear-gradient(90deg,red,#ff0,#0f0,#0ff,#00f,#f0f,red)";
  const m = key.match(/^(Hue|Saturation|Luminance)Adjustment(\w+)$/);
  if (!m) return null;
  const c = HUES[m[2]], hs = (a, s, l) => `hsl(${a} ${s}% ${l}%)`;
  if (m[1] === "Hue") return `linear-gradient(90deg,${hs(c - 30, 75, 50)},${hs(c, 75, 50)},${hs(c + 30, 75, 50)})`;
  if (m[1] === "Saturation") return `linear-gradient(90deg,${hs(c, 0, 50)},${hs(c, 85, 50)})`;
  return `linear-gradient(90deg,${hs(c, 60, 18)},${hs(c, 70, 78)})`;
}

function slider(p, label = p.label) {
  const id = "p-" + p.key, log = p.key === "Temperature";   // 색온도(K)는 체감에 맞게 로그 눈금
  const toPos = (v) => (log ? Math.log(v / p.lo) / Math.log(p.hi / p.lo) * 1000 : v);
  const fromPos = (x) => (log ? Math.round(p.lo * (p.hi / p.lo) ** (x / 1000) / 50) * 50 : +x);
  const show = (v) => (p.signed && v > 0 ? "+" : "") + (+v).toFixed(p.decimals);
  const range = h("input", { type: "range", id, min: log ? 0 : p.lo, max: log ? 1000 : p.hi, step: log ? 1 : p.step, style: { "--track": track(p.key) || "" } });
  const num = h("input", { type: "number", min: p.lo, max: p.hi, step: p.step, "aria-label": label + " 숫자 입력" });
  const lab = h("label", { htmlFor: id, title: "두 번 누르면 처음 값으로 돌아가요" }, label, p.previewed ? null : " ", p.previewed ? null : h("span", { className: "badge" }, "라이트룸에서만 적용"));
  const box = h("div", { className: "sl" }, lab, num, range);
  const paint = () => { const v = S.values[p.key]; box.classList.toggle("changed", v !== S.base[p.key]); num.value = (+v).toFixed(p.decimals); num.title = show(v); };
  const sync = () => { range.value = toPos(S.values[p.key]); paint(); };
  range.oninput = () => { change(p.key, fromPos(range.value), false); paint(); };
  range.onchange = () => { change(p.key, fromPos(range.value), true); paint(); };
  num.onchange = () => {
    const v = Number(num.value);
    if (Number.isFinite(v) && num.value !== "") change(p.key, Math.min(p.hi, Math.max(p.lo, v)), true);
    sync();
  };
  lab.ondblclick = () => { change(p.key, S.base[p.key], true); sync(); };
  refreshers.push(sync);
  return box;
}

function toggle(p) {
  const i = h("input", { type: "checkbox", onchange: () => change(p.key, i.checked ? 1 : 0, true) });
  refreshers.push(() => { i.checked = !!S.values[p.key]; });
  return h("label", { className: "check" }, i, p.label, h("span", { className: "badge" }, "라이트룸에서만 적용"));
}

function section(key, title, ...kids) {
  return h("details", { open: ui.open.has(key), ontoggle: (e) => ui.open[e.target.open ? "add" : "delete"](key) }, h("summary", {}, title), ...kids);
}
function seg(items, current, pick) {
  const box = h("div", { className: "seg wide", role: "group" });
  items.forEach(([k, t]) => box.append(h("button", { type: "button", "aria-pressed": k === current, onclick: () => {
    $$("button", box).forEach((b, i) => b.setAttribute("aria-pressed", items[i][0] === k)); pick(k);
  } }, t)));
  return box;
}

// --- 톤 커브: 서버 렌더러와 같은 단조 3차 곡선으로 그린다 ---
function curveAt(pts, q) {
  const n = pts.length, x = pts.map((p) => p[0]), y = pts.map((p) => p[1]);
  if (q <= x[0]) return y[0];
  if (q >= x[n - 1]) return y[n - 1];
  const dx = [], d = [], m = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = x[i + 1] - x[i]; d[i] = (y[i + 1] - y[i]) / dx[i]; }
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) m[i] = 0;
    else { const a = 2 * dx[i] + dx[i - 1], b = dx[i] + 2 * dx[i - 1]; m[i] = (a + b) / (a / d[i - 1] + b / d[i]); }
  }
  let i = 0; while (q > x[i + 1]) i++;
  const t = (q - x[i]) / dx[i], u = 1 - t;
  if (n === 2) return y[0] + d[0] * (q - x[0]);
  return (1 + 2 * t) * u * u * y[i] + t * u * u * dx[i] * m[i] + t * t * (3 - 2 * t) * y[i + 1] - t * t * u * dx[i] * m[i + 1];
}
function curveEditor() {
  const ns = "http://www.w3.org/2000/svg", s = (t, a) => { const e = document.createElementNS(ns, t); for (const k in a) e.setAttribute(k, a[k]); return e; };
  const svg = s("svg", { viewBox: "0 0 255 255", class: "curve", role: "img", "aria-label": "톤 커브" });
  const color = { ToneCurvePV2012: "var(--ink)", ToneCurvePV2012Red: "#ff6b61", ToneCurvePV2012Green: "#58c46c", ToneCurvePV2012Blue: "#6b9dff" };
  const draw = () => {
    const pts = S.values[ui.ch];
    svg.replaceChildren();
    for (const g of [64, 128, 191]) svg.append(s("path", { d: `M${g} 0V255M0 ${g}H255`, stroke: "var(--line)", "stroke-width": 1 }));
    let d = "";
    for (let q = 0; q <= 255; q += 3) d += `${q ? "L" : "M"}${q} ${255 - Math.min(255, Math.max(0, curveAt(pts, q)))}`;
    svg.append(s("path", { d, fill: "none", stroke: color[ui.ch], "stroke-width": 2 }));
    pts.forEach((p) => svg.append(s("circle", { cx: p[0], cy: 255 - p[1], r: 5, fill: "var(--accent)", stroke: "var(--panel)" })));
  };
  const at = (e) => { const r = svg.getBoundingClientRect(), k = (v) => Math.round(Math.min(255, Math.max(0, v))); return [k(((e.clientX - r.left) / r.width) * 255), k(255 - ((e.clientY - r.top) / r.height) * 255)]; };
  const nearest = (p) => S.values[ui.ch].findIndex((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 14);
  svg.onpointerdown = (e) => {
    const p = at(e);
    let pts = clone(S.values[ui.ch]), i = nearest(p);
    if (i < 0) { if (pts.length >= 12 || pts.some((q) => q[0] === p[0])) return; pts.push(p); pts.sort((a, b) => a[0] - b[0]); i = pts.findIndex((q) => q[0] === p[0]); }
    svg.setPointerCapture(e.pointerId);
    svg.onpointermove = (m) => {
      const [x, y] = at(m), lo = i ? pts[i - 1][0] + 4 : 0, hi = i < pts.length - 1 ? pts[i + 1][0] - 4 : 255;
      pts[i] = [Math.min(hi, Math.max(lo, x)), y];
      change(ui.ch, clone(pts), false); draw();
    };
    svg.onpointerup = svg.onpointercancel = () => { svg.onpointermove = svg.onpointerup = svg.onpointercancel = null; change(ui.ch, clone(pts), true); draw(); };
    draw();
  };
  svg.ondblclick = (e) => {
    const pts = clone(S.values[ui.ch]), i = nearest(at(e));
    if (i > 0 && i < pts.length - 1) { pts.splice(i, 1); change(ui.ch, pts, true); draw(); }
  };
  refreshers.push(draw);
  const names = Object.entries(C.spec.curves);
  return [seg(names, ui.ch, (k) => { ui.ch = k; draw(); }), svg, h("p", { className: "hint" }, "누르면 점이 생기고, 점을 두 번 누르면 지워져요."),
    h("div", { className: "row" }, h("button", { type: "button", onclick: () => { change(ui.ch, [[0, 0], [255, 255]], true); draw(); } }, "이 곡선 초기화"))];
}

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
  S = state; refreshers = [];
  if (!S) { root.replaceChildren(h("p", {}, "사진을 고르면 분석 결과와 보정 슬라이더가 나와요.")); return; }
  const d = S.detail, scroll = root.scrollTop;
  if (d.status === "error") { root.replaceChildren(h("p", { className: "bad-t" }, d.error)); return; }
  if (!S.values) { root.replaceChildren(h("p", {}, "분석하고 보정하는 중이에요.")); return; }
  const P = C.spec.params.filter((p) => p.kind === "any" || p.kind === (d.is_raw ? "raw" : "rendered")), group = (g) => P.filter((p) => p.group === g);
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
  refreshers.push(sync);

  const hslBox = h("div"), hslShow = (k) => { ui.hsl = k; hslBox.replaceChildren(...group("hsl_" + k).map((p) => slider(p, C.spec.colorLabels[p.key.replace(/^\w+Adjustment/, "")]))); refresh(); };
  const gr = group("grading"), zones = [["어두운", 0], ["중간", 3], ["밝은", 6], ["전체", 9]], grBox = h("div"), grShow = (i) => { ui.zone = i; grBox.replaceChildren(...gr.slice(i, i + 3).map((p) => slider(p))); refresh(); };

  root.replaceChildren(
    h("div", { className: "block" }, canvas),
    h("div", { className: "block" },
      h("div", { className: "fields" }, h("label", {}, "사진 유형", cat), h("label", {}, "스타일", sty)),
      by ? h("p", { className: "hint" }, `분류: ${by}${d.ai && d.category_by !== "user" ? ` · 확신도 ${Math.round(d.ai.confidence * 100)}%` : ""}`) : h("p", { className: "hint" }, "AI 설정에서 분류 모델을 받으면 유형을 자동으로 나눠요."),
      h("div", { className: "sl strength" }, h("label", { htmlFor: "strength" }, "전체 보정 강도"), stn, st),
      h("div", { className: "row" },
        h("button", { id: "undo", title: "Ctrl+Z", onclick: cb.undo }, "되돌리기"), h("button", { id: "redo", title: "Ctrl+Shift+Z", onclick: cb.redo }, "다시 하기")),
      h("div", { className: "row" }, h("button", { onclick: cb.reset }, "원본으로 초기화"), h("button", { onclick: cb.regenerate }, "AI 보정 다시"))),
    section("ai", "AI 분석 결과", ...analysisView(d)),
    section("wb", "화이트밸런스", ...group("wb").map((p) => slider(p)), d.is_raw && d.meta?.as_shot_estimated ? h("p", { className: "hint" }, "이 카메라는 촬영 당시 색온도를 읽지 못했어요. 그래서 자동 보정은 색온도를 건드리지 않아요. 여기 숫자는 5500K를 기준으로 한 값이라, 직접 바꾸면 라이트룸에서는 색이 다르게 보일 수 있어요.") : null),
    section("light", "밝기", ...group("light").map((p) => slider(p))),
    section("color", "색상", ...group("color").map((p) => slider(p))),
    section("effects", "효과", ...group("effects").map((p) => slider(p))),
    section("curve", "톤 커브", ...curveEditor()),
    section("hsl", "색상별 HSL", seg([["hue", "색조"], ["saturation", "채도"], ["luminance", "휘도"]], ui.hsl, hslShow), hslBox),
    section("grading", "색상 그레이딩", seg(zones.map(([t, i]) => [i, t]), ui.zone, grShow), grBox, ...gr.slice(12).map((p) => slider(p))),
    section("detail", "선명도와 노이즈", ...group("detail").map((p) => slider(p))),
    section("lens", "렌즈 보정", ...group("lens").map(toggle)));
  hslShow(ui.hsl); grShow(ui.zone);
  refresh();
  root.scrollTop = scroll;
}

export function refresh() { refreshers.forEach((f) => f()); }
