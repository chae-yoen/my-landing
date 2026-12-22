// 보정한 사진 저장: 색이 입혀진 JPG를 만들어 압축 파일이나 폴더로 받는다
import { $, api, dialog, h } from "./util.js";
import { deliveryBox } from "./cloud.js";
import { openBtn, scopeRadio } from "./dialogs.js";

const mb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}GB` : `${Math.max(0.1, n / 1e6).toFixed(1)}MB`);
const pick = (name, value, text, on) => h("label", { className: "check" }, h("input", { type: "radio", name, value, checked: on }), text);

export async function exportDialog(A, ids) {
  const last = await api("/export");
  if (last.state === "running") return progress();
  const [box, who] = scopeRadio(A, ids), project = A.projects.find((p) => p.id === A.pid)?.name || "";
  // 여러 장을 직접 고르지 않았으면 전체가 기본이다 (지금 보는 한 장만 나가면 놀란다)
  const all = $("input[value=all]", box);
  if (ids.length < 2 && !all.disabled) all.checked = true;
  const prefix = h("input", { type: "text", maxLength: 60, id: "ex-prefix", value: project, "aria-label": "가게 이름", onfocus: () => { $("input[value=tidy]", names).checked = true; } });
  const size = h("div", {}, pick("ex-size", "", "원본 크기 그대로", true), pick("ex-size", "2048", "블로그용 (긴 변 2048px, 용량이 작아요)"));
  const names = h("div", {}, pick("ex-name", "keep", "원래 파일 이름 그대로", true), pick("ex-name", "tidy", "가게 이름으로 정리 (이름_01_한식.jpg)"), prefix);
  const gps = h("input", { type: "checkbox", id: "ex-gps" });
  let again = false;
  const ok = await dialog("보정한 사진 저장", [
    h("p", {}, "보정한 색을 입힌 새 JPG를 만들어요. 라이트룸 없이 바로 쓸 수 있고, 원본은 그대로 있어요."),
    last.state === "done" ? h("div", { className: "row" }, h("button", { type: "button", onclick: () => { again = true; $("#dialog").close(); } }, `방금 만든 ${last.files.length}장 받기`)) : null, box,
    h("h3", {}, "크기"), size, h("h3", {}, "파일 이름"), names,
    h("label", { className: "check" }, gps, "위치 정보 빼기"),
    h("p", { className: "hint" }, "색은 이 화면의 미리보기와 같아요. Adobe의 렌더링은 공개돼 있지 않아서 라이트룸에서 내보낸 사진과는 조금 다를 수 있어요."),
  ], [["취소", null], ["사진 만들기", "ok", "primary"]]);
  if (again) return result(last);
  if (!ok) return;
  const tidy = $("input:checked", names).value === "tidy";
  if (tidy && !prefix.value.trim()) throw new Error("가게 이름을 넣어 주세요.");
  const edge = Number($("input:checked", size).value) || null;
  await api("/export", { method: "POST", json: { ids: who(), edge, no_gps: gps.checked, prefix: tidy ? prefix.value.trim() : null } });
  await progress();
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
