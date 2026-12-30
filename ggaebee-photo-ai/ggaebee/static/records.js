// 보정 기록: 모든 프로젝트에서 보정한 사진을 날짜별로 다시 본다
import { api, dialog, h, toast } from "./util.js";

const day = (t) => new Date(t * 1000).toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric", weekday: "short" });
const small = (r) => (r.live ? `/api/photos/${r.id}/thumb/e?v=${r.v}&r=${r.rev}` : `/api/records/${r.id}/image?small=true`);
const saveName = (r) => `${r.name.replace(/\.[^.]+$/, "")}_보정`;
const big = (r, save) => {
  const q = save ? { name: saveName(r) } : {};
  return r.live ? `/api/photos/${r.id}/final?${new URLSearchParams({ edge: 2048, no_gps: true, ...q })}` : `/api/records/${r.id}/image?${new URLSearchParams(q)}`;
};

/** open(프로젝트, 사진)은 그 사진이 있는 프로젝트로 옮겨 간다. */
export async function recordsDialog(A, open) {
  let word = "";
  for (;;) {
    const { items, bytes } = await api("/records"), gone = items.filter((r) => !r.live).length;
    let picked = null;
    const box = h("div", { className: "records" }), find = h("input", { type: "search", value: word, placeholder: "가게나 파일 이름으로 찾기", "aria-label": "기록 찾기" });
    const draw = () => {
      word = find.value;
      const w = word.trim().toLowerCase(), hit = items.filter((r) => !w || `${r.project} ${r.name}`.toLowerCase().includes(w)), groups = new Map();
      for (const r of hit) { const k = `${day(r.created)} · ${r.project || "이름 없는 프로젝트"}`; groups.set(k, [...(groups.get(k) || []), r]); }
      box.replaceChildren(...(hit.length ? [...groups].map(([k, rows]) => h("section", {}, h("h3", {}, `${k} (${rows.length}장)`), h("div", { className: "rec-grid" }, rows.map((r) =>
        h("button", { type: "button", className: "rec", title: r.name, onclick: () => { picked = r; document.querySelector("#dialog").close(); } }, h("img", { src: small(r), alt: `${r.name} 보정본`, loading: "lazy" }), r.live ? null : h("span", {}, "지운 사진")))))) : [h("p", { className: "hint" }, items.length ? "찾는 기록이 없어요." : "아직 보정한 사진이 없어요.")]));
    };
    find.oninput = draw; draw();
    const shown = dialog("보정 기록", [h("p", {}, `지금까지 보정한 사진 ${items.length}장이에요. 보정하면 저절로 기록돼요.`), items.length ? find : null, box,
      gone ? h("p", { className: "hint" }, `지운 사진 ${gone}장의 보정본이 ${Math.max(0.1, bytes / 1e6).toFixed(1)}MB를 쓰고 있어요. 사진을 누르면 기록에서 지울 수 있어요.`) : null]);
    if (matchMedia("(pointer:coarse)").matches) find.blur();       // 폰에서 자판이 먼저 올라오지 않게
    await shown;
    if (!picked || await one(A, picked, open)) return;
  }
}

/** 한 장 크게 보기. 목록으로 돌아가면 false. */
async function one(A, r, open) {
  const img = h("img", { className: "rec-big", src: small(r), alt: `${r.name} 보정본` }), full = new Image();
  full.onload = () => { img.src = full.src; };
  full.src = big(r);
  const label = A.config.categories.find((c) => c.key === r.category)?.label;
  const got = await dialog(r.project || "보정 기록", [img, h("p", {}, [r.name, label, day(r.created)].filter(Boolean).join(" · ")),
    h("div", { className: "row" }, h("a", { className: "btn", href: big(r, true), download: `${saveName(r)}.jpg` }, "이 사진 저장")),
    h("p", { className: "hint" }, r.live ? "프로젝트에서 열면 보정값을 고치거나 원본 크기로 저장할 수 있어요." : r.drawing ? "큰 그림을 아직 만드는 중이에요. 잠시 뒤에 다시 열면 크게 보여요." : "프로젝트에서 지운 사진이라 보정한 결과만 블로그용 크기로 남아 있어요.")],
  [["목록으로", "back"], r.live ? ["프로젝트에서 열기", "open", "primary"] : ["기록에서 지우기", "del", "danger"]]);
  if (got === "open") { await open(r.project_id, r.id); return true; }
  if (got === "del") {
    if (await dialog("이 기록을 지울까요?", h("p", {}, "남아 있던 보정본이 완전히 지워져요. 되돌릴 수 없어요."), [["취소", null], ["지우기", "ok", "danger"]])) {
      await api("/records/delete", { method: "POST", json: { ids: [r.id] } });
      toast("기록에서 지웠어요.");
    }
  }
  return got === null;
}
