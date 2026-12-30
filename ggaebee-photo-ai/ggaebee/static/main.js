import { $, $$, act, api, dialog, h, toast } from "./util.js";
import * as viewer from "./viewer.js";
import * as panel from "./panel.js";
import { aiDialog, lightroomDialog, presetDialog, sendDialog, statusDialog } from "./dialogs.js";
import { pcDialog } from "./cloud.js";
import { exportDialog, galleryDialog } from "./export.js";
import { myPresetDialog } from "./my_preset.js";
import * as google from "./google.js";
import { recordsDialog } from "./records.js";
import * as share from "./share.js";

const A = { config: null, projects: [], pid: null, photos: [], sel: new Set(), picking: false, cur: null, anchor: null, filter: { folder: null, type: null }, E: null, up: null, hist: new Map() };
const photo = (id) => A.photos.find((p) => p.id === id);
const visible = () => A.photos.filter((p) => (A.filter.folder == null || p.folder === A.filter.folder) && (A.filter.type == null || (p.category || "") === A.filter.type));
const catLabel = (k) => A.config.categories.find((c) => c.key === k)?.label || "미분류";
const targets = () => A.photos.filter((p) => (A.sel.size ? A.sel.has(p.id) : p.id === A.cur)).map((p) => p.id);      // 고른 차례가 아니라 목록 차례로

// --- 테마 ---
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  $("#btn-theme").textContent = t === "dark" ? "밝은 테마" : "어두운 테마";
  localStorage.setItem("theme", t);
}
setTheme(localStorage.getItem("theme") === "light" ? "light" : "dark");
$("#btn-theme").onclick = () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");

// --- 편집 상태와 저장 ---
let saveTimer = null, saving = Promise.resolve();
const snap = (e) => ({ values: structuredClone(e.values), strength: e.strength });
function flush() {
  if (!saveTimer) return saving;
  clearTimeout(saveTimer); saveTimer = null;
  const e = A.E, body = snap(e);
  saving = saving.then(async () => {
    A.saving = true;
    try { merge([await api(`/photos/${e.id}/edit`, { method: "PUT", json: body })]); }
    catch (err) { toast(`수정한 내용을 저장하지 못했어요. ${err.message}`, true); }
    finally { A.saving = false; }
  });
  return saving;
}
function changed(done) {
  const e = A.E;
  viewer.render(e.values, e.strength, !done);
  if (done) {
    // 키보드로 같은 슬라이더를 이어서 움직이면 되돌리기 한 번으로 묶는다
    const now = snap(e), diff = Object.keys(now.values).filter((k) => JSON.stringify(now.values[k]) !== JSON.stringify(e.last.values[k])).join() || "strength";
    const t = Date.now(), same = e.diff === diff && t - e.at < 700 && e.undo.length;
    e.diff = diff; e.at = t;
    if (!same) e.undo.push(e.last);
    if (e.undo.length > 60) e.undo.shift();
    e.redo.length = 0; e.last = now;
    clearTimeout(saveTimer); saveTimer = setTimeout(flush, 500);
    undoButtons();
  }
}
function restore(from, to) {
  const e = A.E;
  if (!e?.values || !from.length) return;
  to.push(snap(e));
  Object.assign(e, structuredClone(from.pop())); e.last = snap(e); e.diff = null;
  panel.refresh(); viewer.render(e.values, e.strength);
  clearTimeout(saveTimer); saveTimer = setTimeout(flush, 500);
  undoButtons();
}
function undoButtons() {
  if ($("#undo")) { $("#undo").disabled = !A.E?.undo.length; $("#redo").disabled = !A.E?.redo.length; }
}
async function serverChange(fn) {       // 서버가 값을 새로 계산하는 동작도 되돌릴 수 있게
  await flush();
  const e = A.E, before = e.values ? snap(e) : null;
  await fn(e.id);
  if (before && A.E === e) { e.undo.push(before); e.redo.length = 0; }
  await loadDetail(e.id);
  await refreshPhotos();
}

async function loadDetail(id) {
  const d = await api(`/photos/${id}`);
  if (A.cur !== id) return;
  const old = A.hist.get(id) || { undo: [], redo: [] };
  A.E = { id, detail: d, values: d.values, base: d.base, strength: d.strength, undo: old.undo, redo: old.redo };
  A.E.last = d.values ? snap(A.E) : null;
  A.hist.set(id, A.E);
  viewer.open(photo(id) || d);
  panel.show(A.E);
  if (d.values) viewer.render(d.values, d.strength);
  undoButtons();
  if (viewer.mode() === "styles") styleCards();
}

/** 체크 동그라미로 하나씩 고르기. 고르는 중(picking)에는 사진을 눌러 봐도 고른 것이 풀리지 않는다. */
function pick(id) {
  if (!A.picking) { A.sel = new Set(); A.picking = true; }
  A.sel.has(id) ? A.sel.delete(id) : A.sel.add(id);
  A.anchor = id;
  if (!A.sel.size) unpick(); else paintSelection();
}
function unpick() { A.picking = false; A.sel = new Set(A.cur ? [A.cur] : []); paintSelection(); }
const tick = () => h("i", { className: "ck", title: "눌러서 고르기" });
/** 동그라미 둘레까지 눌러도 되게 해서 손가락으로도 잘 눌린다. */
function onTick(e) {
  const c = $(".ck", e.currentTarget), r = c.getBoundingClientRect(), m = 9;
  return e.detail > 0 && e.clientX >= r.left - m && e.clientX <= r.right + m && e.clientY >= r.top - m && e.clientY <= r.bottom + m;
}

async function select(id, ev) {
  const list = visible().map((p) => p.id);
  if (ev?.shiftKey && A.anchor) {
    const [a, b] = [list.indexOf(A.anchor), list.indexOf(id)].sort((x, y) => x - y);
    A.sel = new Set(list.slice(Math.max(0, a), b + 1)); A.picking = true;
  } else if (ev?.ctrlKey || ev?.metaKey) {
    A.sel.has(id) && A.sel.size > 1 ? A.sel.delete(id) : A.sel.add(id);
    A.anchor = id; A.picking = true;
  } else if (A.picking && id) A.anchor = id;
  else { A.picking = false; A.sel = new Set(id ? [id] : []); A.anchor = id; }
  const next = A.sel.has(id) || (A.picking && !ev?.ctrlKey && !ev?.metaKey) ? id : [...A.sel][0] ?? null;
  if (next !== A.cur) {
    flush();
    A.cur = next; A.E = null;
    viewer.open(photo(next));
    if (next) await loadDetail(next); else panel.show(null);
  }
  paintSelection();
}

// --- 목록 그리기 ---
const thumbs = $("#thumbs"), nodes = new Map();
const src = (p, k) => `/api/photos/${p.id}/thumb/${k}?v=${p.v}&r=${k === "e" ? p.rev : 0}`;
function thumbNode(p) {
  let n = nodes.get(p.id);
  if (!n) {
    n = h("button", { className: "th", role: "option", onclick: (e) => (onTick(e) && !e.shiftKey ? pick(p.id) : act(() => select(p.id, e))()), ondragstart: (e) => e.preventDefault(),
      onkeydown: (e) => { if (e.key === " ") { e.preventDefault(); pick(p.id); } }, onkeyup: (e) => { if (e.key === " ") e.preventDefault(); } }, h("img", { alt: "", loading: "lazy", draggable: false }), h("b"), h("span"), tick());
    nodes.set(p.id, n);
  }
  const key = `${p.v}|${p.rev}|${p.status}|${p.category}`;
  if (n.dataset.k !== key) {
    n.dataset.k = key;
    const [img, b, s] = n.children;
    if (p.status === "done") img.src = src(p, "e"); 
    b.textContent = { queued: "대기", working: "분석 중", error: "오류", done: p.edited ? "수정함" : "" }[p.status];
    b.hidden = !b.textContent;
    s.textContent = p.status === "error" ? p.name : p.category ? catLabel(p.category) : p.name;
    n.title = p.error ? `${p.name}\n${p.error}` : p.name;
    n.setAttribute("aria-label", `${p.name}, ${b.textContent || "보정 완료"}`);
    n.classList.toggle("error", p.status === "error");
  }
  return n;
}
let shown = null;
function paintSelection() {
  if (A.picking && !A.sel.size) return unpick();
  thumbs.classList.toggle("picking", A.picking);
  for (const c of $("#cards").children) if (c.dataset.id) c.classList.toggle("picked", A.picking && A.sel.has(+c.dataset.id));
  $("#btn-unselect").hidden = !A.picking;
  for (const [id, n] of nodes) { n.classList.toggle("sel", A.sel.has(id)); n.classList.toggle("cur", id === A.cur); n.setAttribute("aria-selected", A.sel.has(id)); }
  // 보는 사진이 바뀔 때만 따라간다. 매번 하면 뒤쪽 사진을 고르는 동안 목록이 되돌아간다
  if (A.cur !== shown) { shown = A.cur; nodes.get(A.cur)?.scrollIntoView({ block: "nearest", inline: "nearest" }); }
  const v = visible();
  $("#strip-info").textContent = !A.photos.length ? "" : A.picking ? `${A.sel.size}장 선택` : `${v.length}장${v.length < A.photos.length ? ` (전체 ${A.photos.length}장)` : ""} · 동그라미를 눌러 골라요`;
  buttons();
}
function paintList() {
  const v = visible(), want = v.map(thumbNode);
  if (want.length !== thumbs.children.length || want.some((n, i) => thumbs.children[i] !== n)) thumbs.replaceChildren(...want);
  $("#empty").hidden = A.photos.length > 0;
  sidebar(); paintSelection(); progress();
  if (viewer.mode() === "grid") gridCards();
}
function sidebar() {
  const row = (on, text, n, click, more) => h("li", { className: on ? "on" : "" }, h("button", { onclick: click }, h("span", {}, text), h("em", {}, String(n))), more);
  $("#projects").replaceChildren(...A.projects.map((p) => row(p.id === A.pid, p.name, p.id === A.pid ? A.photos.length : p.photos, act(() => openProject(p.id)),
    h("button", { className: "more", "aria-label": `${p.name} 관리`, onclick: act(() => manageProject(p)) }, "관리"))));
  const box = (key, id, all, label) => {
    const count = new Map(); A.photos.forEach((p) => { const k = key === "folder" ? p.folder : p.category || ""; count.set(k, (count.get(k) || 0) + 1); });
    $(`#${id}-box`).hidden = key === "folder" ? count.size < 2 : !A.photos.length;
    const pick = (v) => () => { A.filter[key] = v; paintList(); };
    $(`#${id}`).replaceChildren(row(A.filter[key] == null, all, A.photos.length, pick(null)), ...[...count].sort((a, b) => b[1] - a[1]).map(([k, n]) => row(A.filter[key] === k, label(k), n, pick(k))));
  };
  box("folder", "folders", "모든 폴더", (k) => k || "폴더 없음");
  box("type", "types", "모든 유형", catLabel);
}
function buttons() {
  for (const b of $$("[data-need]")) b.disabled = b.dataset.need === "sel" ? !A.sel.size : !A.photos.length;
  undoButtons();
}
document.addEventListener("refresh-buttons", buttons);
function progress() {
  const box = $("#progress"), busy = A.photos.filter((p) => ["queued", "working"].includes(p.status)).length;
  let text, pct;
  if (A.up) { pct = A.up.done / A.up.total; text = `업로드 ${A.up.done} / ${A.up.total}`; }
  else if (busy) { pct = 1 - busy / A.photos.length; text = `분석·보정 ${A.photos.length - busy} / ${A.photos.length}`; }
  box.hidden = !text;
  if (text) { box.children[0].style.setProperty("--p", `${Math.round(pct * 100)}%`); box.children[1].textContent = text; }
}

// --- 카드 보기: 전체 전후 비교 · 스타일 비교 ---
let gridKey = "";
function gridCards() {
  const key = visible().map((p) => `${p.id}:${p.rev}:${p.status}:${p.category}`).join() + A.cur;
  if (key === gridKey && $("#cards").children.length) return;
  gridKey = key;
  $("#cards").replaceChildren(...visible().filter((p) => p.status === "done").map((p) => h("button", { className: "card" + (p.id === A.cur ? " on" : "") + (A.picking && A.sel.has(p.id) ? " picked" : ""), onclick: (e) => (onTick(e) ? pick(p.id) : act(async () => { await select(p.id); setMode("split"); })()) }, tick(),
    h("div", { className: "pics two" }, h("img", { src: src(p, "o"), alt: "원본", loading: "lazy" }), h("img", { src: src(p, "e"), alt: "보정본", loading: "lazy" })),
    h("div", {}, p.name, h("small", {}, `${catLabel(p.category)} · 왼쪽 원본, 오른쪽 보정본`)))));
  visible().filter((p) => p.status === "done").forEach((p, i) => { $("#cards").children[i].dataset.id = p.id; });
}
let styleRun = 0;
async function styleCards() {
  const run = ++styleRun, e = A.E, box = $("#cards");
  gridKey = "";
  if (!e?.values) { box.replaceChildren(); return; }
  box.replaceChildren(h("p", {}, "스타일마다 이 사진에 맞는 값을 계산하는 중이에요."));
  const cards = [];
  for (const s of A.config.styles) {
    let r; try { r = await api(`/photos/${e.id}/style/${s.key}`); } catch (err) { toast(err.message, true); return; }
    if (run !== styleRun || A.E !== e || viewer.mode() !== "styles") return;
    cards.push(h("button", { className: "card" + (e.detail.style === s.key ? " on" : ""), onclick: act(async () => { await serverChange((id) => api(`/photos/${id}/auto`, { method: "POST", json: { style: s.key } })); setMode("split"); }) },
      h("div", { className: "pics" }, h("img", { src: r.image, alt: s.label })), h("div", {}, s.label, h("small", {}, s.note))));
    box.replaceChildren(...cards);
  }
}
function setMode(m) {
  viewer.setMode(m);
  if (m === "grid") gridCards();
  if (m === "styles") styleCards();
}
$$("#modes button").forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));

// --- 서버와 맞추기 ---
function merge(list) { for (const p of list) { const i = A.photos.findIndex((q) => q.id === p.id); if (i >= 0) A.photos[i] = p; } paintList(); }
async function refreshPhotos() {
  if (!A.pid) return;
  const pid = A.pid, list = await api(`/projects/${pid}/photos`);
  if (pid !== A.pid) return;
  const was = A.cur && photo(A.cur);
  A.photos = list;
  for (const id of nodes.keys()) if (!photo(id)) nodes.delete(id);
  for (const id of [...A.sel]) if (!photo(id)) A.sel.delete(id);
  paintList();
  const now = A.cur && photo(A.cur);
  if (A.cur && !now) await select(null);
  if (!A.cur) { const first = visible().find((p) => p.status === "done"); if (first) await select(first.id); }
  else if (now && was && ["done", "error"].includes(now.status) && !saveTimer && !A.saving &&
    (now.status !== was.status || now.rev !== was.rev || now.category !== was.category)) await loadDetail(A.cur);
}
let ticking = false;
setInterval(async () => {
  const busy = A.up || A.photos.some((p) => ["queued", "working"].includes(p.status));
  if (ticking || !busy || document.hidden) return;
  ticking = true;
  try { await refreshPhotos(); } catch { /* 다음 차례에 다시 시도 */ } finally { ticking = false; }
}, 900);

/** 아직 올리거나 보정하는 사진이 말없이 빠지지 않게, 저장하기 전에 기다린다. */
async function settled() {
  const busy = () => A.photos.filter((p) => ["queued", "working"].includes(p.status)).length;
  if (busy() || A.up) {
    let over = false;
    const text = h("p"), look = () => {
      const n = busy();
      text.textContent = A.up ? "사진을 올리는 중이에요." : `${n}장을 보정하는 중이에요.`;
      if (!n && !A.up) { over = true; $("#dialog").close(); }
    };
    look();
    const timer = setInterval(look, 400);
    const r = await dialog("보정이 끝나기를 기다리고 있어요", [text, h("p", { className: "hint" }, "지금 저장하면 이 사진들이 빠져요. 끝나면 저절로 다음으로 넘어가요.")], [["취소", null], ["지금 된 사진만 저장", "now"]]);
    clearInterval(timer);
    if (!over && r !== "now") return false;
  }
  const bad = targets().filter((id) => photo(id)?.status === "error").length;
  if (bad) toast(`고른 사진 중 ${bad}장은 보정하지 못한 사진이라 빠져요.`, true);
  return true;
}

// --- 프로젝트 ---
async function loadProjects() { A.projects = await api("/projects"); }
async function openProject(id) {
  await flush();
  Object.assign(A, { pid: id, photos: [], sel: new Set(), picking: false, cur: null, E: null, filter: { folder: null, type: null } });
  nodes.clear(); viewer.open(null); panel.show(null);
  if (id) localStorage.setItem("project", id);
  await refreshPhotos(); paintList();
}
async function askName(title, value, ok) {
  const i = h("input", { type: "text", id: "ask-name", maxLength: 80, value, autofocus: true, placeholder: "예: 녹향뭉티기" });
  const r = await dialog(title, h("label", { className: "fields" }, "이름", i), [["취소", null], [ok, "ok", "primary"]]);
  return r && i.value.trim();
}
async function newProject() {
  const name = await askName("새 프로젝트", "", "만들기");
  if (!name) return false;
  const { id } = await api("/projects", { method: "POST", json: { name } });
  await loadProjects(); await openProject(id);
  return true;
}
/** 지울 때 보정한 결과를 '보정 기록'에 남길지 묻는 칸 */
function keepRecord() {
  const c = h("input", { type: "checkbox", checked: true });
  return [h("label", { className: "check" }, c, "보정한 결과는 '보정 기록'에 남겨 두기"), () => `?record=${c.checked}`];
}
async function manageProject(p) {
  const i = h("input", { type: "text", maxLength: 80, value: p.name });
  const r = await dialog("프로젝트 관리", h("label", { className: "fields" }, "이름", i), [["프로젝트 삭제", "del", "danger"], ["취소", null], ["이름 저장", "ok", "primary"]]);
  if (r === "ok" && i.value.trim()) await api(`/projects/${p.id}`, { method: "PATCH", json: { name: i.value.trim() } });
  else if (r === "del") {
    const n = p.id === A.pid ? A.photos.length : p.photos;
    const [rec, query] = keepRecord();
    if (!(await dialog(`'${p.name}' 프로젝트를 삭제할까요?`, [h("p", {}, `이 프로그램에 복사해 둔 사진 ${n}장과 보정값이 지워져요. 폰이나 컴퓨터의 원본 사진과 이미 저장한 파일은 그대로예요.`), rec], [["취소", null], ["삭제", "ok", "danger"]]))) return;
    if (p.id === A.pid) { clearTimeout(saveTimer); saveTimer = null; }
    await api(`/projects/${p.id}${query()}`, { method: "DELETE" });
    if (p.id === A.pid) { await loadProjects(); await openProject(A.projects[0]?.id ?? null); return; }
  } else return;
  await loadProjects(); sidebar();
}
$("#btn-new-project").onclick = act(newProject);

// --- 업로드 ---
async function ensureProject(name) {
  if (!A.pid) {
    const { id } = await api("/projects", { method: "POST", json: { name: name || `${new Date().toLocaleDateString("ko-KR")} 사진` } });
    await loadProjects(); await openProject(id);
  }
  return A.pid;
}
async function upload(items) {
  const ok = items.filter(({ name }) => A.config.extensions.includes(name.slice(name.lastIndexOf(".")).toLowerCase()));
  const skipped = items.filter((i) => !ok.includes(i) && !/(^|\/)(\.|Thumbs\.db|desktop\.ini)/.test(i.path)).length;
  if (!ok.length) throw new Error("올릴 수 있는 사진이 없어요. JPG, PNG, HEIC, WebP, DNG, 카메라 RAW를 골라 주세요.");
  await ensureProject(ok[0].path.includes("/") ? ok[0].path.split("/")[0] : "");
  if (A.up) { A.up.queue.push(...ok); A.up.total += ok.length; return; }
  const up = (A.up = { queue: [...ok], total: ok.length, done: 0, dup: 0, bad: [], pid: A.pid });
  const worker = async () => {
    for (let it; (it = up.queue.shift()); ) {
      try {
        const file = it.file || (await new Promise((y, n) => it.entry.file(y, n)));
        await file.slice(0, 1).arrayBuffer().catch(() => { throw new Error("파일을 읽을 수 없어요. 옮겨졌거나 클라우드에만 있는 사진일 수 있어요."); });
        const r = await api(`/projects/${up.pid}/photos`, { method: "POST", body: file, headers: { "X-Filename": encodeURIComponent(it.path), "Content-Type": "application/octet-stream" } });
        if (r.duplicate) up.dup++;
      } catch (e) { up.bad.push(`${it.name}: ${e.message}`); }
      up.done++; progress();
    }
  };
  progress();
  await Promise.all([worker(), worker(), worker()]);
  A.up = null;
  await loadProjects(); await refreshPhotos();
  const extra = [up.dup && `중복 ${up.dup}장은 건너뛰었어요`, skipped && `지원하지 않는 파일 ${skipped}개는 뺐어요`].filter(Boolean).join(", ");
  toast(`${up.done - up.dup - up.bad.length}장을 올렸어요.${extra ? ` ${extra}.` : ""}`);
  if (up.bad.length) dialog(`${up.bad.length}장을 올리지 못했어요`, h("ul", { className: "scroll" }, up.bad.map((b) => h("li", {}, b))));
}
const fromInput = (e) => { const l = [...e.target.files].map((file) => ({ file, name: file.name, path: file.webkitRelativePath || file.name })); e.target.value = ""; if (l.length) act(() => upload(l))(); };
$("#in-files").onchange = $("#in-folder").onchange = fromInput;
const phone = matchMedia("(pointer:coarse)").matches;
const pickFiles = () => { $("#in-files").accept = [...(phone ? ["image/*"] : []), ...A.config.extensions].join(","); $("#in-files").click(); };
const pickFolder = () => $("#in-folder").click();
$("#empty-upload").onclick = pickFiles;
$("#btn-upload").onclick = $("#empty-more").onclick = act(() => google.importDialog());
$("#btn-folder").onclick = pickFolder;
async function walk(entry, path = "") {
  const full = path + entry.name;
  if (entry.isFile) return [{ entry, name: entry.name, path: full }];
  const rd = entry.createReader(), out = [];
  for (;;) {      // readEntries는 한 번에 100개까지만 준다
    const batch = await new Promise((y, n) => rd.readEntries(y, n));
    if (!batch.length) break;
    for (const e of batch) out.push(...(await walk(e, full + "/")));
  }
  return out;
}
let depth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
addEventListener("dragenter", (e) => { if (hasFiles(e)) { depth++; $("#drop").hidden = false; } });
addEventListener("dragleave", (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; $("#drop").hidden = true; } });
addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault(); depth = 0; $("#drop").hidden = true;
  const entries = [...e.dataTransfer.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean), files = [...e.dataTransfer.files];
  act(async () => upload(entries.length ? (await Promise.all(entries.map((x) => walk(x)))).flat() : files.map((file) => ({ file, name: file.name, path: file.name }))))();
});

// --- 주요 버튼 ---
async function batchAuto(ids) {
  await flush();
  const edited = ids.filter((i) => photo(i)?.edited).length;
  let overwrite = false;
  if (edited) {
    const r = await dialog("직접 수정한 사진이 있어요", h("p", {}, `${edited}장은 직접 값을 고친 사진이에요. 이 사진들도 AI 보정값으로 바꿀까요?`), [["취소", null], ["모두 바꾸기", "all"], ["수정한 사진은 그대로", "keep", "primary"]]);
    if (!r) return;
    overwrite = r === "all";
  }
  const r = await api("/auto", { method: "POST", json: { ids, overwrite_edits: overwrite } });
  toast(r.queued ? `${r.queued}장을 보정할게요.` : "새로 보정할 사진이 없어요.");
  await refreshPhotos();
}
$("#btn-auto").onclick = act(() => batchAuto(targets()));
$("#btn-auto-all").onclick = act(() => batchAuto(A.photos.map((p) => p.id)));
$("#btn-records").onclick = act(async () => {
  await flush();
  await recordsDialog(A, async (project, id) => { if (project !== A.pid) { await openProject(project); await loadProjects(); sidebar(); } if (photo(id)) await select(id); });
});
$("#btn-gallery").onclick = act(async () => { await flush(); if (await settled()) await galleryDialog(A, targets()); });
$("#btn-export").onclick = act(async () => { await flush(); if (await settled()) await exportDialog(A, targets()); });
$("#btn-lightroom").onclick = act(async () => { await flush(); await sendDialog(A, targets()); });
$("#btn-mine").onclick = act(async () => {
  await flush();
  const apply = await myPresetDialog(A);
  Object.assign(A.config, await api("/config"));      // 유형별 기본 스타일과 이름이 바뀌었을 수 있다
  if (A.E) panel.show(A.E);
  if (apply) await batchAuto(A.photos.filter((p) => apply.includes(p.category)).map((p) => p.id));
});
$("#btn-preset").onclick = act(async () => { await flush(); await presetDialog(A, targets()); });
$("#btn-lr-help").onclick = act(() => lightroomDialog(A.config.cloud));
$("#btn-pc").onclick = act(pcDialog);
$("#btn-logout").onclick = act(async () => { await flush(); await api("/logout", { method: "POST" }); location.reload(); });
$("#btn-ai").onclick = act(() => aiDialog(A, targets(), refreshPhotos));
$("#btn-google").onclick = act(() => google.googleDialog());
$("#btn-gsave").onclick = act(() => google.saveDialog());
$("#btn-flow").onclick = act(async () => { await flush(); await google.flowDialog(); });
$("#btn-status").onclick = act(() => statusDialog(A.config.cloud));
$("#btn-select-all").onclick = () => { A.sel = new Set(visible().map((p) => p.id)); A.picking = true; paintSelection(); };
$("#btn-unselect").onclick = unpick;
$("#btn-remove").onclick = act(async () => {
  const ids = targets(), [rec, query] = keepRecord();
  if (!(await dialog(`${ids.length}장을 목록에서 뺄까요?`, [h("p", {}, "이 프로그램의 복사본과 보정값만 지워져요. 폰이나 컴퓨터의 원본 사진은 그대로예요."), rec], [["취소", null], ["목록에서 빼기", "ok", "danger"]]))) return;
  clearTimeout(saveTimer); saveTimer = null;
  for (const id of ids) await api(`/photos/${id}${query()}`, { method: "DELETE" });
  A.cur = null; A.E = null; A.sel.clear(); A.picking = false;
  await refreshPhotos();
  if (!A.photos.length) { viewer.open(null); panel.show(null); }
});
$("#zoom-full").onclick = act(async () => { if (A.E?.values) await viewer.zoomFull(A.E.values, A.E.strength); });

addEventListener("keydown", (e) => {
  if ($("#dialog").open || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== "range") return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); const x = A.E; if (x) e.shiftKey ? restore(x.redo, x.undo) : restore(x.undo, x.redo); return; }
  if (e.target.type === "range" || e.ctrlKey || e.metaKey || e.altKey) return;
  const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (step) { const v = visible(), n = v[v.findIndex((p) => p.id === A.cur) + step]; if (n) { e.preventDefault(); act(() => select(n.id))(); } }
});
addEventListener("beforeunload", (e) => { if (A.up || saveTimer) { flush(); e.preventDefault(); } });

// --- 시작 ---
act(async () => {
  viewer.open(null); setMode("edit");
  A.config = await api("/config");
  $("#btn-pc").hidden = $("#btn-logout").hidden = !A.config.cloud;
  $("#btn-folder").hidden = phone;
  if (phone) { $("#empty-title").textContent = "사진을 골라 주세요"; $("#empty-upload").textContent = "사진 고르기"; }
  viewer.setOnImage(panel.drawHistogram);
  panel.init(A.config, {
    change: changed,
    undo: () => restore(A.E.undo, A.E.redo), redo: () => restore(A.E.redo, A.E.undo),
    reset: () => { const e = A.E; e.values = structuredClone(e.base); e.strength = 100; changed(true); panel.refresh(); },
    regenerate: act(() => serverChange((id) => api(`/photos/${id}/auto`, { method: "POST", json: {} }))),
    style: (s) => act(() => serverChange((id) => api(`/photos/${id}/auto`, { method: "POST", json: { style: s } })))(),
    category: (c) => act(async () => {
      const keep = A.E.detail.edited;
      await serverChange((id) => api(`/photos/${id}`, { method: "PATCH", json: { category: c } }));
      if (keep) toast("직접 수정한 값은 그대로 뒀어요. 새 유형에 맞추려면 'AI 보정 다시'를 눌러 주세요.");
    })(),
  });
  panel.show(null);
  google.init({ A, refresh: async () => { await loadProjects(); await refreshPhotos(); sidebar(); }, ensureProject, pickFiles, pickFolder, flush, targets, phone, settled });
  await loadProjects();
  const last = Number(localStorage.getItem("project"));
  await openProject(A.projects.find((p) => p.id === last)?.id ?? A.projects[0]?.id ?? null);
  if (!A.config.cloud) return;
  share.listen();
  $("#btn-gallery").hidden = !share.android;
  await share.receive(A.config.extensions, A.projects.find((p) => p.id === A.pid)?.name, async (items, where) => {
    if (where === "new" && !(await newProject())) return false;
    await upload(items);
    return true;
  });
})();
