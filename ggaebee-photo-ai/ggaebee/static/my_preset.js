// 내 음식 프리셋: 사진을 보면서 값 조절, XMP로 등록, 지금 사진 값으로 바꾸기, 쓸 유형 고르기
import { $, $$, act, api, dialog, h, toast } from "./util.js";
import { controls } from "./controls.js";

const ui = { open: new Set(["wb", "light", "color"]), hsl: "saturation", zone: 0, ch: "ToneCurvePV2012" };
const same = (a, b) => Object.keys({ ...a, ...b }).every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

/** 미리보기 사진. 바뀔 때마다 다시 계산하되, 계산 중에 또 바뀌면 마지막 것만 이어서 한다. */
function look(photos, start, S) {
  let at = Math.max(0, photos.findIndex((p) => p.id === start)), busy = false, next = null, url = null, orig = false;
  const img = h("img", { id: "mine-look", alt: "이 프리셋을 넣은 사진", draggable: false, oncontextmenu: (e) => e.preventDefault() }), name = h("p", { className: "hint" });
  const show = (src) => { if (!orig) img.src = src; };
  async function draw(done = true) {
    if (busy) { next = { done }; return; }
    busy = true;
    const id = photos[at].id;
    try {
      const b = await api("/my-preset/preview", { method: "POST", json: { photo: id, values: S.values, size: done ? 900 : 480 }, blob: true });
      if (id === photos[at].id && img.isConnected) { const old = url; url = URL.createObjectURL(b); show(url); if (old) URL.revokeObjectURL(old); }
    } catch (e) { if (img.isConnected) toast(e.message, true); }
    busy = false;
    if (next && img.isConnected) { const n = next; next = null; draw(n.done); }
  }
  const label = () => { name.textContent = `${photos[at].name}${photos.length > 1 ? ` (${at + 1} / ${photos.length})` : ""}`; };
  const go = (d) => { at = (at + d + photos.length) % photos.length; label(); draw(); };
  const hold = (on) => { orig = on; const src = on ? `/api/photos/${photos[at].id}/original?size=900` : url; if (src) img.src = src; };
  const cmp = h("button", { type: "button", id: "mine-orig", onpointerdown: () => hold(true), onpointerup: () => hold(false), onpointerleave: () => orig && hold(false), onpointercancel: () => hold(false),
    onkeydown: (e) => { if (e.key === " " && !e.repeat) hold(true); }, onkeyup: (e) => { if (e.key === " ") hold(false); }, oncontextmenu: (e) => e.preventDefault() }, "꾹 눌러 원본");
  label();
  return { draw, stop: () => { if (url) URL.revokeObjectURL(url); }, el: h("div", { className: "look" }, h("figure", {}, img), name,
    h("div", { className: "row" }, cmp, photos.length > 1 ? [h("button", { type: "button", onclick: () => go(-1) }, "이전 사진"), h("button", { type: "button", onclick: () => go(1) }, "다음 사진")] : null)) };
}

/** 저장한 뒤 지금 사진들에도 넣기로 했으면 유형 목록을 돌려준다. */
export async function myPresetDialog(A) {
  let p = await api("/my-preset");
  const cur = A.E?.values ? A.photos.find((x) => x.id === A.cur) : null;
  for (;;) {
    let again = false;
    const reopen = () => { again = true; $("#dialog").close(); };
    const on = h("input", { type: "checkbox", checked: p.on, id: "mine-on" });
    const name = h("input", { type: "text", maxLength: 80, id: "mine-name", value: p.name });
    const cats = h("div", { className: "row", id: "mine-cats" }, A.config.categories.map((c) => h("label", { className: "check" }, h("input", { type: "checkbox", value: c.key, checked: p.categories.includes(c.key) }), c.label)));

    const S = { values: structuredClone(p.values), base: p.base };
    // 색온도(K)는 RAW 프리셋에서 가져왔을 때만 들어 있다
    const params = A.config.spec.params.filter((x) => x.kind !== "raw" || x.group === "lens" || x.key in S.values).map((x) => (x.kind === "raw" && x.group === "wb" ? { ...x, label: `RAW ${x.label}` } : x));
    for (const x of params) if (!(x.key in S.base)) S.base = { ...S.base, [x.key]: S.values[x.key] };
    const mineFirst = (x) => (p.categories.includes(x.category) ? 0 : 1);
    const photos = A.photos.filter((x) => x.status === "done").sort((a, b) => mineFirst(a) - mineFirst(b));
    const view = photos.length ? look(photos, cur && !mineFirst(cur) ? cur.id : null, S) : null;
    const k = controls({
      spec: A.config.spec, params, S, ui, id: "mine-", change: (done) => view?.draw(done),
      notes: { wb: "Temperature" in S.values ? null : "JPG에 넣는 값이에요. RAW 사진은 촬영 당시 색온도를 그대로 써요.", detail: "'선명하게 하기'와 '노이즈 감소 (색상)'을 0으로 두면 RAW 사진에는 라이트룸 기본값 40과 25가 들어가요." },
    });
    const put = (values) => { S.values = structuredClone({ ...S.values, ...values }); k.refresh(); view?.draw(); };

    const form = () => ({ on: on.checked, name: name.value.trim() || "내 음식 프리셋", categories: $$("input:checked", cats).map((x) => x.value) });
    const file = h("input", { type: "file", accept: ".xmp", hidden: true, id: "mine-file", onchange: act(async () => {
      const f = file.files[0];
      if (!f) return;
      p = await api("/my-preset/xmp", { method: "POST", body: f, headers: { "X-Filename": encodeURIComponent(f.name) } });
      toast("프리셋 파일의 값을 넣고 저장했어요.");
      reopen();
    }) });
    const tune = h("div", { className: `tune ctl${view ? "" : " solo"}`, id: "mine-tune",
      // 숫자를 넣고 엔터를 치면 창이 저장되고 닫히는 대신 그 값만 반영한다
      onkeydown: (e) => { if (e.key === "Enter" && e.target.type === "number") { e.preventDefault(); e.target.blur(); } } },
      view?.el, h("div", {}, k.sections));
    const asking = dialog("내 음식 프리셋", [
      h("p", {}, "고른 유형의 사진에는 AI가 계산한 값 대신 이 값을 그대로 넣어요. 사진마다 밝기를 따로 맞추지는 않아요."),
      h("label", { className: "check" }, on, "자동 보정할 때 내 프리셋 쓰기"),
      h("div", {}, h("h3", {}, "값 조절하기"), h("p", { className: "hint" }, `지금 저장된 값: ${p.source}. 굵은 글씨는 쓰고 있는 항목이고, 이름을 두 번 누르면 0으로 돌아가요.`)),
      view ? null : h("p", { className: "hint" }, "사진을 먼저 올리면 색이 바뀌는 모습을 보면서 조절할 수 있어요."),
      p.missing.length ? h("p", { className: "bad-t" }, `이 프리셋의 ${p.missing.join(", ")} 설정은 옮기지 못했어요. 라이트룸에서 보던 색과 다를 수 있어요.`) : null,
      tune,
      h("div", { className: "row" },
        h("button", { type: "button", id: "mine-undo", onclick: () => put(p.values) }, "저장된 값으로 되돌리기"),
        h("button", { type: "button", id: "mine-first", onclick: () => put(p.first) }, "맨 처음 값 불러오기")),
      h("h3", {}, "쓸 사진 유형"), cats,
      h("label", { className: "fields" }, "이름", name),
      h("h3", {}, "다른 데서 값 가져오기"),
      h("div", { className: "row" },
        h("button", { type: "button", onclick: () => file.click() }, "프리셋 파일(.xmp) 넣기"),
        cur ? h("button", { type: "button", onclick: act(async () => {
          p = await api("/my-preset", { method: "PUT", json: { ...form(), photo: cur.id } });
          toast("지금 보는 사진의 값으로 바꾸고 저장했어요.");
          reopen();
        }) }, "지금 보는 사진의 값으로 바꾸기") : null, file),
      h("p", { className: "hint" }, "가져온 값은 바로 저장돼요."),
    ], [["닫기", null], ["저장", "save"], ...(A.photos.length ? [["저장하고 지금 사진들에 넣기", "apply", "primary"]] : [])]);
    k.refresh(); view?.draw();
    let r = await asking;
    view?.stop();
    if (again) continue;
    if (!r && !same(S.values, p.values)) r = await dialog("조절한 값을 저장할까요?", h("p", {}, "저장하지 않으면 방금 조절한 값이 사라져요."), [["저장하지 않기", null], ["저장", "save", "primary"]]);
    if (!r) return null;
    const body = form();
    await api("/my-preset", { method: "PUT", json: { ...body, values: S.values } });
    if (r === "apply" && body.on) return body.categories;
    toast("저장했어요. 앞으로 보정하는 사진부터 적용돼요.");
    return null;
  }
}
