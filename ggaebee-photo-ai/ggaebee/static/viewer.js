// 가운데 사진 보기: 확대·이동, 원본 비교, 실제 렌더링 결과 불러오기
import { $, $$, api, toast } from "./util.js";

const stage = $("#stage"), imgE = $("#img-e"), imgO = $("#img-o"), busy = $("#busy");
const V = { mode: "edit", zoom: 1, x: 0, y: 0, w: 3, h: 2, id: null, full: false };
let urlE = null, inflight = false, pending = null, onImage = () => {};

export const mode = () => V.mode;
export const setOnImage = (f) => { onImage = f; };

function layout() {
  let real = 0;
  for (const pane of $$(".pane")) {
    const pw = pane.clientWidth, ph = pane.clientHeight, img = $("img", pane);
    if (!pw || !ph) continue;
    const fit = Math.min(pw / V.w, ph / V.h), s = fit * V.zoom, w = V.w * s, hh = V.h * s;
    real = s * devicePixelRatio;      // 사진 1픽셀이 화면 몇 픽셀인지
    const lx = Math.max(0, (w - pw) / 2), ly = Math.max(0, (hh - ph) / 2);
    V.x = Math.min(lx, Math.max(-lx, V.x)); V.y = Math.min(ly, Math.max(-ly, V.y));
    Object.assign(img.style, { width: w + "px", height: hh + "px", left: (pw - w) / 2 + V.x + "px", top: (ph - hh) / 2 + V.y + "px" });
  }
  stage.style.touchAction = V.zoom === 1 ? "pan-y" : "none";     // 확대하지 않았을 때는 손가락으로 화면을 내릴 수 있게
  $("#zoom-val").textContent = V.zoom === 1 ? "맞춤" : `${Math.round(real * 100)}%`;
}

export function setMode(m) {
  V.mode = m;
  stage.dataset.mode = m;
  for (const b of $$("#modes button")) b.setAttribute("aria-pressed", b.dataset.mode === m);
  $("#zoom-box").style.visibility = ["grid", "styles"].includes(m) ? "hidden" : "";
  layout();
}

export function setZoom(z, cx, cy) {
  z = Math.min(12, Math.max(Math.min(1, V.min || 1), z));
  const pane = $$(".pane").find((p) => p.clientWidth);
  if (pane && cx != null) {
    const r = pane.getBoundingClientRect(), k = z / V.zoom;
    const px = ((cx - r.left) % (r.width + 4)) - r.width / 2, py = cy - r.top - r.height / 2;
    V.x = px - (px - V.x) * k; V.y = py - (py - V.y) * k;
  }
  V.zoom = z;
  if (z === 1) V.x = V.y = 0;
  layout();
}

/** 원본 해상도로 다시 계산해서, 화면 1픽셀 = 사진 1픽셀로 보여준다. */
export async function zoomFull(values, strength) {
  const id = V.id, pane = $$(".pane").find((p) => p.clientWidth);
  if (!id || !pane) return;
  busy.hidden = false; busy.textContent = "원본 해상도로 계산하는 중";
  try {
    const [e, o] = await Promise.all([
      api(`/photos/${id}/render`, { method: "POST", json: { values, strength, full: true }, blob: true }),
      api(`/photos/${id}/original?full=true`, { blob: true })]);
    if (V.id !== id) return;
    V.full = true;
    show(e); imgO.src = URL.createObjectURL(o);
    const fit = Math.min(pane.clientWidth / V.w, pane.clientHeight / V.h);
    V.min = 1 / fit / devicePixelRatio;      // 작은 사진은 화면 맞춤보다 작아질 수 있다
    setZoom(V.min);
  } finally { busy.hidden = true; }
}

function show(blob) {
  const u = URL.createObjectURL(blob);
  imgE.onload = () => { if (urlE && urlE !== u) URL.revokeObjectURL(urlE); urlE = u; onImage(imgE); };
  imgE.src = u;
}

export function open(photo) {
  const changed = V.id !== photo?.id;
  V.id = photo?.id ?? null;
  V.full = false;
  stage.classList.toggle("none", !photo);
  if (!photo) { imgE.removeAttribute("src"); imgO.removeAttribute("src"); return; }
  if (changed) { V.zoom = V.min = 1; V.x = V.y = 0; imgE.src = imgO.src = `/api/photos/${photo.id}/thumb/o?v=${photo.v || ""}`; }
  V.w = photo.width || 3; V.h = photo.height || 2;
  imgO.src = `/api/photos/${photo.id}/original?size=2048`;
  layout();
}

/** 가장 최근 요청만 계산한다. 끄는 동안은 작게, 손을 떼면 크게. */
export function render(values, strength, draft = false) {
  pending = { id: V.id, values, strength, size: draft ? 1000 : 2048 };
  if (!inflight) pump();
}
async function pump() {
  inflight = true;
  while (pending) {
    const job = pending;
    pending = null;
    try {
      const b = await api(`/photos/${job.id}/render`, { method: "POST", json: job, blob: true });
      if (job.id === V.id) { V.full = false; show(b); }
    } catch (e) { if (!pending && job.id === V.id) toast(e.message, true); }
  }
  inflight = false;
}

// --- 마우스·터치 ---
stage.addEventListener("wheel", (e) => {
  if (!V.id || !e.target.closest(".pane,.divider")) return;
  e.preventDefault();
  setZoom(V.zoom * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
}, { passive: false });
const fingers = new Map();
let far = 0;
for (const p of $$(".pane")) {
  p.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    p.setPointerCapture(e.pointerId);
    fingers.set(e.pointerId, e);
    if (fingers.size === 1) far = 0;
    p.onpointermove = (m) => {
      const was = fingers.get(m.pointerId);
      if (!was) return;
      if (fingers.size === 1) { V.x += m.clientX - was.clientX; V.y += m.clientY - was.clientY; layout(); }
      fingers.set(m.pointerId, m);
      if (fingers.size === 2) {       // 두 손가락 확대
        const [a, b] = [...fingers.values()], d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        if (far && d) setZoom(Math.abs(V.zoom * d / far - 1) < 0.02 ? 1 : V.zoom * d / far, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
        far = d;
      }
    };
    p.onpointerup = p.onpointercancel = (u) => { fingers.delete(u.pointerId); far = 0; };
  });
  p.addEventListener("dblclick", (e) => setZoom(V.zoom > 1 ? 1 : 3, e.clientX, e.clientY));
}
const div = $("#divider");
function setX(pct) {
  pct = Math.min(100, Math.max(0, pct));
  stage.style.setProperty("--x", pct + "%");
  div.setAttribute("aria-valuenow", Math.round(pct));
}
div.addEventListener("pointerdown", (e) => {
  div.setPointerCapture(e.pointerId);
  div.onpointermove = (m) => { const r = stage.getBoundingClientRect(); setX(((m.clientX - r.left) / r.width) * 100); };
  div.onpointerup = div.onpointercancel = () => { div.onpointermove = null; };
});
div.addEventListener("keydown", (e) => {
  const d = { ArrowLeft: -2, ArrowRight: 2 }[e.key];
  if (d) { e.preventDefault(); e.stopPropagation(); setX(+div.getAttribute("aria-valuenow") + d); }
});
$("#zoom-in").onclick = () => setZoom(V.zoom * 1.4);
$("#zoom-out").onclick = () => setZoom(V.zoom / 1.4);
$("#zoom-fit").onclick = () => setZoom(1);
new ResizeObserver(layout).observe(stage);
