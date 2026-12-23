// 보정값을 바꾸는 부품: 슬라이더, 톤 커브, HSL, 색상 그레이딩. 오른쪽 패널과 내 음식 프리셋 창이 같이 쓴다.
import { $$, h } from "./util.js";

const HUES = { Red: 0, Orange: 30, Yellow: 58, Green: 120, Aqua: 180, Blue: 225, Purple: 272, Magenta: 315 };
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

const clone = (o) => structuredClone(o);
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
/** S = { values, base }를 바꾸는 조절 부품 묶음. ui에는 펼친 칸과 고른 탭을 기억한다.
 *  change(done): done=false면 끄는 중(작은 미리보기), true면 확정. */
export function controls({ spec, params, S, ui, change: changed, id: prefix = "p-", notes = {} }) {
  const refreshers = [], refresh = () => refreshers.forEach((f) => f());
  const change = (key, value, done) => { S.values[key] = value; changed(done); };
  const group = (g) => params.filter((p) => p.group === g);

  function slider(p, label = p.label) {
    const id = prefix + p.key, log = p.key === "Temperature";   // 색온도(K)는 체감에 맞게 로그 눈금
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
    const names = Object.entries(spec.curves);
    return [seg(names, ui.ch, (k) => { ui.ch = k; draw(); }), svg, h("p", { className: "hint" }, "누르면 점이 생기고, 점을 두 번 누르면 지워져요."),
      h("div", { className: "row" }, h("button", { type: "button", onclick: () => { change(ui.ch, [[0, 0], [255, 255]], true); draw(); } }, "이 곡선 초기화"))];
  }

  const hslBox = h("div"), hslShow = (k) => { ui.hsl = k; hslBox.replaceChildren(...group("hsl_" + k).map((p) => slider(p, spec.colorLabels[p.key.replace(/^\w+Adjustment/, "")]))); refresh(); };
  const gr = group("grading"), zones = [["어두운", 0], ["중간", 3], ["밝은", 6], ["전체", 9]], grBox = h("div"), grShow = (i) => { ui.zone = i; grBox.replaceChildren(...gr.slice(i, i + 3).map((p) => slider(p))); refresh(); };
  const note = (k) => (notes[k] ? h("p", { className: "hint" }, notes[k]) : null);
  const plain = (key, title) => section(key, title, ...group(key).map((p) => slider(p)), note(key));
  const sections = [
    plain("wb", "화이트밸런스"), plain("light", "밝기"), plain("color", "색상"), plain("effects", "효과"),
    section("curve", "톤 커브", ...curveEditor()),
    section("hsl", "색상별 HSL", seg([["hue", "색조"], ["saturation", "채도"], ["luminance", "휘도"]], ui.hsl, hslShow), hslBox),
    section("grading", "색상 그레이딩", seg(zones.map(([t, i]) => [i, t]), ui.zone, grShow), grBox, ...gr.slice(12).map((p) => slider(p))),
    plain("detail", "선명도와 노이즈"), section("lens", "렌즈 보정", ...group("lens").map(toggle))];
  hslShow(ui.hsl); grShow(ui.zone);
  return { sections, section, refreshers, refresh };
}
