// 내 음식 프리셋: 값 확인, XMP로 등록, 지금 사진 값으로 바꾸기, 쓸 유형 고르기
import { $, $$, act, api, dialog, h, toast } from "./util.js";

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
    const form = () => ({ on: on.checked, name: name.value.trim() || "내 음식 프리셋", categories: $$("input:checked", cats).map((x) => x.value) });
    const file = h("input", { type: "file", accept: ".xmp", hidden: true, id: "mine-file", onchange: act(async () => {
      const f = file.files[0];
      if (!f) return;
      p = await api("/my-preset/xmp", { method: "POST", body: f, headers: { "X-Filename": encodeURIComponent(f.name) } });
      toast("프리셋 파일의 값을 넣었어요.");
      reopen();
    }) });
    const r = await dialog("내 음식 프리셋", [
      h("p", {}, "고른 유형의 사진에는 AI가 계산한 값 대신 이 값을 그대로 넣어요. 사진마다 밝기를 따로 맞추지는 않아요."),
      h("label", { className: "check" }, on, "자동 보정할 때 내 프리셋 쓰기"),
      h("label", { className: "fields" }, "이름", name),
      h("h3", {}, "쓸 사진 유형"), cats,
      h("h3", {}, "지금 값"), h("p", { className: "hint" }, p.source),
      h("dl", { className: "facts", id: "mine-values" }, p.list.flatMap((x) => [h("dt", {}, x.label), h("dd", {}, x.value)])),
      p.missing.length ? h("p", { className: "bad-t" }, `이 프리셋의 ${p.missing.join(", ")} 설정은 옮기지 못했어요. 라이트룸에서 보던 색과 다를 수 있어요.`) : null,
      h("h3", {}, "값 바꾸기"),
      h("div", { className: "row" },
        h("button", { type: "button", onclick: () => file.click() }, "프리셋 파일(.xmp) 넣기"),
        cur ? h("button", { type: "button", onclick: act(async () => {
          p = await api("/my-preset", { method: "PUT", json: { ...form(), photo: cur.id } });
          toast("지금 보는 사진의 값으로 바꿨어요.");
          reopen();
        }) }, "지금 보는 사진의 값으로 바꾸기") : null, file),
    ], [["닫기", null], ["저장", "save"], ...(A.photos.length ? [["저장하고 지금 사진들에 넣기", "apply", "primary"]] : [])]);
    if (again) continue;
    if (!r) return null;
    const body = form();
    await api("/my-preset", { method: "PUT", json: body });
    if (r === "apply" && body.on) return body.categories;
    toast("저장했어요. 앞으로 보정하는 사진부터 적용돼요.");
    return null;
  }
}
