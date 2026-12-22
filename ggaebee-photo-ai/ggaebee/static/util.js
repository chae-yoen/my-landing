export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

/** 요소 만들기. 문자열은 항상 텍스트로 들어가므로 파일 이름에 태그가 있어도 안전하다. */
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style" && typeof v === "object") for (const [a, b] of Object.entries(v)) el.style.setProperty(a, b);
    else if (k in el && !k.startsWith("aria") && k !== "list" && k !== "role") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}

export async function api(path, { method = "GET", json, body, headers = {}, signal, blob } = {}) {
  if (json !== undefined) { body = JSON.stringify(json); headers = { ...headers, "Content-Type": "application/json" }; }
  let r;
  try { r = await fetch("/api" + path, { method, body, headers, signal }); }
  catch (e) {
    if (e.name === "AbortError") throw e;
    throw new Error("프로그램에 연결할 수 없어요. 실행 창이 켜져 있는지 확인해 주세요.");
  }
  if (r.status === 401) { location.reload(); throw new Error("다시 로그인해 주세요."); }
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error(e.error || (r.status === 422 ? "입력한 내용을 다시 확인해 주세요." : `문제가 생겼어요 (${r.status})`));
  }
  return blob ? r.blob() : r.json();
}

export function toast(text, bad = false) {
  const t = h("div", { className: bad ? "bad" : "" }, text);
  $("#toasts").append(t);
  setTimeout(() => t.remove(), bad ? 9000 : 4500);
}

/** 버튼 동작을 감싸 오류를 화면에 알리고, 두 번 눌리지 않게 한다. */
export const act = (fn) => async (ev) => {
  const b = ev?.currentTarget instanceof HTMLButtonElement ? ev.currentTarget : null;
  if (b) b.disabled = true;
  try { await fn(ev); } catch (e) { if (e.name !== "AbortError") toast(e.message, true); }
  finally { if (b) b.disabled = false; document.dispatchEvent(new Event("refresh-buttons")); }
};

let finish = null;
/** 대화상자. 누른 버튼의 value를 돌려주고, 닫으면 null. */
export function dialog(title, body, buttons = [["닫기", null]]) {
  const d = $("#dialog");
  if (d.open) { d.close(); finish?.(null); }
  $("#dlg-title").textContent = title;
  $("#dlg-body").replaceChildren(...[body].flat().filter(Boolean));
  return new Promise((done) => {
    let result = null;
    $("#dlg-actions").replaceChildren(...buttons.map(([text, value, cls]) =>
      h("button", { type: "button", className: cls || "", onclick: () => { result = value; d.close(); } }, text)));
    finish = done;
    // 앞 창의 닫힘 신호는 늦게 도착하므로, 새 창이 열려 있으면 무시한다
    d.onclose = () => { if (!d.open) done(result); };
    $("form", d).onsubmit = (e) => { e.preventDefault(); $(".primary", d)?.click(); };
    d.showModal();
  });
}

export const usd = (v) => (v === 0 ? "$0" : v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`);

/** 받은 파일을 브라우저의 내려받기 폴더에 저장한다. */
export function saveBlob(blob, name) {
  const a = h("a", { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
