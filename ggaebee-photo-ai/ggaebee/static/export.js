// 보정한 사진 저장: 색이 입혀진 JPG를 만들어 압축 파일이나 폴더로 받는다
import { $, api, dialog, h } from "./util.js";
import { deliveryBox } from "./cloud.js";
import { openBtn, scopeRadio } from "./dialogs.js";

const mb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}GB` : `${Math.max(0.1, n / 1e6).toFixed(1)}MB`);
const pick = (name, value, text, on) => h("label", { className: "check" }, h("input", { type: "radio", name, value, checked: on }), text);

/** 크기, 이름, 위치 정보를 고르는 칸. 압축 파일과 갤러리 저장이 같이 쓴다. */
function options(A, ids) {
  const [box, who] = scopeRadio(A, ids), project = A.projects.find((p) => p.id === A.pid)?.name || "";
  // 여러 장을 직접 고르지 않았으면 전체가 기본이다 (지금 보는 한 장만 나가면 놀란다)
  const all = $("input[value=all]", box);
  if (!A.picking && !all.disabled) all.checked = true;
  const prefix = h("input", { type: "text", maxLength: 60, id: "ex-prefix", value: project, "aria-label": "가게 이름", onfocus: () => { $("input[value=tidy]", names).checked = true; } });
  const size = h("div", {}, pick("ex-size", "", "원본 크기 그대로", true), pick("ex-size", "2048", "블로그용 (긴 변 2048px, 용량이 작고 빨라요)"));
  const names = h("div", {}, pick("ex-name", "keep", "원래 파일 이름 그대로", true), pick("ex-name", "tidy", "가게 이름으로 정리 (이름_01_한식.jpg)"), prefix);
  const gps = h("input", { type: "checkbox", id: "ex-gps" });
  const nodes = [box, h("h3", {}, "크기"), size, h("h3", {}, "파일 이름"), names, h("label", { className: "check" }, gps, "위치 정보 빼기"),
    h("p", { className: "hint" }, "색은 이 화면의 미리보기와 같아요. Adobe의 렌더링은 공개돼 있지 않아서 라이트룸에서 내보낸 사진과는 조금 다를 수 있어요.")];
  const read = () => {
    const tidy = $("input:checked", names).value === "tidy";
    if (tidy && !prefix.value.trim()) throw new Error("가게 이름을 넣어 주세요.");
    return { ids: who(), edge: Number($("input:checked", size).value) || null, no_gps: gps.checked, prefix: tidy ? prefix.value.trim() : null };
  };
  return [nodes, read];
}

export async function exportDialog(A, ids) {
  const last = await api("/export");
  if (last.state === "running") return progress();
  const [nodes, read] = options(A, ids);
  let again = false;
  const ok = await dialog("보정한 사진 저장", [
    h("p", {}, "보정한 색을 입힌 새 JPG를 만들어요. 라이트룸 없이 바로 쓸 수 있고, 원본은 그대로 있어요."),
    last.state === "done" ? h("div", { className: "row" }, h("button", { type: "button", onclick: () => { again = true; $("#dialog").close(); } }, `방금 만든 ${last.files.length}장 받기`)) : null, ...nodes,
  ], [["취소", null], ["사진 만들기", "ok", "primary"]]);
  if (again) return result(last);
  if (!ok) return;
  await api("/export", { method: "POST", json: read() });
  await progress();
}

// --- 휴대폰 갤러리 ---------------------------------------------------------------
export async function galleryDialog(A, ids) {
  const [nodes, read] = options(A, ids);
  const ok = await dialog("휴대폰 갤러리에 저장", [
    h("p", {}, "보정한 사진을 압축하지 않고 한 장씩 바로 휴대폰에 저장해요. 원본은 그대로 있어요."), ...nodes,
  ], [["취소", null], ["갤러리에 저장", "ok", "primary"]]);
  if (!ok) return;
  const o = read(), used = new Set();
  const items = o.ids.map((id) => A.photos.find((p) => p.id === id)).filter((p) => p?.status === "done").map((p, i) => {
    const label = (A.config.categories.find((c) => c.key === p.category)?.label || "미분류").replace(/^매장 /, "");
    const stem = o.prefix ? `${o.prefix}_${String(i + 1).padStart(2, "0")}_${label}` : `${p.name.replace(/\.[^.]+$/, "")}_보정`;
    let name = stem;
    for (let n = 2; used.has(name); n++) name = `${stem}_${n}`;
    used.add(name);
    return { id: p.id, name, url: `/api/photos/${p.id}/final?${new URLSearchParams({ ...(o.edge ? { edge: o.edge } : {}), no_gps: o.no_gps, name })}` };
  });
  if (!items.length) throw new Error("보정이 끝난 사진이 없어요.");
  await toGallery(items, o);
}

async function toGallery(items, o) {
  const bar = h("progress", { max: items.length, value: 0 }), text = h("p", {}, `${items.length}장 중 0장을 저장했어요.`), failed = [], saved = [];
  let stop = false, closed = false, lock = null;
  const awake = async () => { try { lock = await navigator.wakeLock?.request("screen"); } catch { /* 안 되면 화면이 꺼질 수 있을 뿐이다 */ } };
  const back = () => { if (document.visibilityState === "visible") awake(); };
  awake(); document.addEventListener("visibilitychange", back);
  const make = (it) => api(`/photos/${it.id}/final`, { method: "POST", json: { edge: o.edge, no_gps: o.no_gps } }).then(() => null, (e) => e);
  const run = (async () => {
    let next = make(items[0]);
    for (const [i, it] of items.entries()) {
      const bad = await next;
      if (stop) return;
      next = items[i + 1] && make(items[i + 1]);      // 저장하는 동안 다음 사진을 만든다
      if (bad) failed.push({ name: it.name, error: bad.message });
      else {
        const a = h("a", { href: it.url, download: `${it.name}.jpg`, hidden: true });
        document.body.append(a); a.click(); a.remove();
        saved.push(it);
        await new Promise((r) => setTimeout(r, 350));     // 너무 붙여서 누르면 브라우저가 앞의 것을 취소한다
      }
      bar.value = i + 1; text.textContent = `${items.length}장 중 ${i + 1}장을 저장했어요.`;
    }
  })().finally(() => { document.removeEventListener("visibilitychange", back); lock?.release().catch(() => {}); if (!closed) $("#dialog").close(); });
  await dialog("갤러리에 저장하는 중이에요", [bar, text,
    items.length > 1 ? h("p", { className: "warn" }, "'여러 파일을 다운로드하려고 합니다' 같은 물음이 나오면 [허용]을 눌러 주세요.") : null,
    h("p", { className: "hint" }, "끝날 때까지 이 화면을 켜 두세요. 다른 앱으로 가면 멈출 수 있어요.")], [["멈추기", null]]);
  closed = stop = true;
  await run;
  await dialog(saved.length ? `${saved.length}장을 휴대폰에 저장했어요` : "저장하지 못했어요", [
    saved.length ? h("p", {}, "갤러리 앱의 [앨범 > Download(다운로드)]에서 볼 수 있어요. 마지막 몇 장은 받는 데 조금 더 걸릴 수 있어요.") : null,
    failed.length ? h("div", { className: "bad-t" }, `${failed.length}장은 만들지 못했어요`, h("ul", {}, failed.map((b) => h("li", {}, `${b.name}: ${b.error}`)))) : null,
    saved.length ? h("details", { className: "more-info" }, h("summary", {}, "안 보이는 사진이 있어요"),
      h("p", { className: "hint" }, "브라우저가 여러 파일 받기를 막았을 수 있어요. 주소창 왼쪽의 사이트 설정에서 '자동 다운로드'를 허용하거나, 여기서 한 장씩 받아 주세요."),
      h("div", { className: "scroll" }, h("table", {}, h("tbody", {}, saved.map((f) => h("tr", {}, h("td", { className: "break" }, f.name), h("td", { className: "nowrap" }, h("a", { href: f.url, download: `${f.name}.jpg` }, "받기")))))))) : null,
  ]);
}

async function progress() {
  const bar = h("progress", { max: 1, value: 0 }), text = h("p", {}, "준비하는 중이에요.");
  let open = true, job = null;
  const watch = (async () => {
    while (open) {
      try {
        job = await api("/export");
        bar.max = job.total || 1; bar.value = job.done;
        text.textContent = `${job.total}장 중 ${job.done}장을 만들었어요.`;
        if (job.state !== "running") { if (open) $("#dialog").close(); return; }
      } catch (e) { text.textContent = e.message; }      // 잠깐 끊겨도 서버는 계속 만든다
      await new Promise((r) => setTimeout(r, 1000));
    }
  })();
  const r = await dialog("사진을 만드는 중이에요", [bar, text, h("p", { className: "hint" }, "창을 닫거나 폰을 꺼도 계속 만들어요. '보정한 사진 저장'을 다시 누르면 이어서 볼 수 있어요.")], [["그만 만들기", "stop"], ["닫아 두기", "hide"]]);
  open = false;
  if (r === "stop") { await api("/export/stop", { method: "POST" }); return; }
  if (!job || job.state === "running" || r === "hide") return;
  await watch;
  if (job.state === "idle") throw new Error("서버가 다시 켜지면서 멈췄어요. 한 번 더 눌러 주세요.");
  if (job.state === "error") throw new Error(job.error);
  if (job.state === "done") await result(job);
}

async function result(job) {
  const total = job.files.reduce((a, f) => a + f.size, 0), link = (f) => h("a", { href: `/api/deliveries/${job.delivery}/file?name=${encodeURIComponent(f.name)}`, download: f.name }, "받기");
  await dialog(`${job.files.length}장을 저장할 준비가 됐어요`, [
    h("p", {}, `모두 ${mb(total)}예요.`),
    ...(job.delivery ? [deliveryBox(job)] : [h("div", { className: "path" }, job.folder), openBtn(job.folder)]),
    job.failed.length ? h("div", { className: "bad-t" }, `${job.failed.length}장은 만들지 못했어요`, h("ul", {}, job.failed.map((b) => h("li", {}, `${b.name}: ${b.error}`)))) : null,
    job.delivery ? h("h3", {}, "한 장씩 받기") : null,
    job.delivery ? h("div", { className: "scroll" }, h("table", {}, h("tbody", {}, job.files.map((f) => h("tr", {}, h("td", { className: "break" }, f.name), h("td", { className: "nowrap" }, mb(f.size)), h("td", { className: "nowrap" }, link(f))))))) : null,
  ]);
}
