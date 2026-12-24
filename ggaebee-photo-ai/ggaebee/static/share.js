// 폰의 구글 포토 앱이나 갤러리에서 [공유]로 보낸 사진 받기
import { $, act, dialog, h, toast } from "./util.js";

export const android = /Android/i.test(navigator.userAgent);
const installed = () => matchMedia("(display-mode: standalone)").matches;
const EXT = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/heic": ".heic", "image/heif": ".heif", "image/avif": ".avif", "image/tiff": ".tiff", "image/x-adobe-dng": ".dng" };

export function listen() {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});       // 없어도 나머지 기능은 다 된다
}

/** 맡아 둔 사진이 있으면 어디에 넣을지 물어보고 올린다. add(items, where)가 실제로 올린다. */
export async function receive(extensions, here, add) {
  const why = new URLSearchParams(location.search).get("shared");
  if (why) history.replaceState(null, "", "/");
  if (why === "fail" || why === "again") toast("공유한 사진을 받지 못했어요. 한 번만 다시 공유해 주세요. 사진이 아주 많으면 나눠서 보내 주세요.", true);
  if (why === "none") toast("공유한 것 중에 사진이 없어요.", true);
  if (!("caches" in window) || !(await caches.has("shared"))) return;
  const usable = (n) => extensions.includes(n.slice(n.lastIndexOf(".")).toLowerCase());
  const box = await caches.open("shared"), keys = [...(await box.keys())].sort((a, b) => a.url.localeCompare(b.url));
  if (!keys.length) return;
  const items = [];
  for (const k of keys) {
    const r = await box.match(k), type = r.headers.get("Content-Type").split(";")[0];
    let name = decodeURIComponent(r.headers.get("X-Name") || "") || "사진";
    // 앱에 따라 확장자 없이 보내기도 한다
    if (!usable(name) && EXT[type]) name += EXT[type];
    items.push({ file: new File([await r.blob()], name, { type }), name, path: name });
  }
  const clear = () => Promise.all(keys.map((k) => box.delete(k)));
  if (!items.some((i) => usable(i.name))) { await clear(); toast("공유한 파일은 이 앱에서 열 수 없는 형식이에요.", true); return; }
  let where = null;
  const to = (value, title, note) => h("button", { type: "button", className: "choice", onclick: () => { where = value; $("#dialog").close(); } }, h("b", {}, title), h("small", {}, note));
  await dialog(`공유한 사진 ${items.length}장을 받았어요`, h("div", { className: "choices" },
    to("new", "새 프로젝트에 넣기", "가게나 장소 이름을 정하고 새로 시작해요"),
    here ? to("here", "지금 프로젝트에 넣기", here) : null), [["받지 않기", null]]);
  if (where && !(await add(items, where))) return;       // 이름을 묻는 창에서 그만두면 다음에 다시 물어본다
  await clear();
}

export const guide = act(() => dialog("Google 포토 앱에서 가져오기", [
  h("p", {}, "Google 포토 앱에서 사진을 골라 이 앱으로 바로 보낼 수 있어요. Google 로그인이나 연결 설정은 필요 없어요."),
  installed() ? null : h("p", { className: "warn" }, "먼저 브라우저 메뉴에서 '홈 화면에 추가' 또는 '앱 설치'를 누르고, 홈 화면에 생긴 아이콘으로 열어 주세요. 설치한 앱만 공유 목록에 나와요."),
  h("ol", {}, h("li", {}, "Google 포토 앱을 열고 사진을 길게 눌러 여러 장 골라요."), h("li", {}, "[공유]를 누르고 앱 목록에서 '깨비 포토'를 골라요. 안 보이면 [더보기]를 눌러 보세요."), h("li", {}, "어느 프로젝트에 넣을지 고르면 바로 올라가요.")),
  h("p", { className: "hint" }, "삼성 갤러리나 내 파일에서도 똑같이 할 수 있어요."),
  h("p", { className: "hint" }, "공유 목록에 '깨비 포토'가 없으면 홈 화면의 아이콘을 지우고 브라우저에서 다시 설치해 주세요. 예전에 설치한 앱은 이 기능을 모를 수 있어요. 사진과 보정은 서버에 있어서 지워지지 않아요."),
]));
