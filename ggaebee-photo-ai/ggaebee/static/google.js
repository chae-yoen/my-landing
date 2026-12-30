// 사진 가져오기 선택, Google 포토 연결 · 가져오기 · 저장, 폴더 지켜보기, 진행 단계
import { android, guide as shareGuide } from "./share.js";
import { $, act, api, dialog, h, toast } from "./util.js";

const mb = (n) => `${(n / 1048576).toFixed(n < 1e7 ? 1 : 0)}MB`;
const link = (href, text) => h("a", { href, target: "_blank", rel: "noopener noreferrer" }, text);
const btn = (text, fn, cls) => h("button", { type: "button", className: cls || "", onclick: act(fn) }, text);
const list = (tag, items) => h(tag, {}, items.map((i) => h("li", {}, i)));
const more = (title, ...body) => h("details", { className: "more-info" }, h("summary", {}, title), ...body);
let hooks = null;       // main.js가 넘겨 주는 { A, refresh, ensureProject, openProject, pickFiles, pickFolder, flush, targets }

const cloud = () => hooks.A.config.cloud;

/** 창은 버튼을 누른 순간에 열어야 브라우저가 막지 않는다. 주소는 받은 뒤에 넣는다. */
async function openWith(getUrl) {
  const w = window.open("about:blank", "_blank");
  if (w) w.opener = null;
  try {
    const { url } = await getUrl();
    if (w && !w.closed) w.location.replace(url);
    return { url, blocked: !w };
  } catch (e) { w?.close(); throw e; }
}

/** 열려 있는 동안 상태를 다시 물어보는 창. end가 true면 그만 묻는다.
 *  입력칸을 다시 쓰는 창은 fresh(sig)가 거짓일 때 요소를 만들지 말아야 한다. 새 요소에 붙이는 순간 화면의 입력칸이 빠져나간다. */
async function live(title, draw, every = 1000) {
  const box = h("div", { className: "live" });
  let stop = false, last = "", timer;
  const tick = async (force) => {
    clearTimeout(timer);
    if (stop) return;
    try {
      const { sig, nodes, end } = await draw(() => tick(true), (s) => force || s !== last);
      if (stop) return;
      if (nodes && (force || sig !== last)) { last = sig; box.replaceChildren(...nodes.flat().filter(Boolean)); }
      if (end) return;
    } catch (e) { if (!box.children.length) throw e; }
    if (!stop) timer = setTimeout(() => tick(false).catch(() => {}), every);
  };
  await tick(true);
  const r = await dialog(title, box);
  stop = true; clearTimeout(timer);
  return r;
}

// --- 가져오기 선택 ---------------------------------------------------------------
export async function importDialog() {
  let next = null;
  const choice = (title, note, fn) => h("button", { type: "button", className: "choice", onclick: () => { next = fn; $("#dialog").close(); } }, h("b", {}, title), h("small", {}, note));
  await dialog("어디에서 가져올까요?", h("div", { className: "choices" },
    choice(hooks.phone ? "폰에서 사진 고르기" : "PC에서 사진 가져오기", "사진 파일을 여러 장 골라요. JPG, PNG, HEIC, WebP, DNG, 카메라 RAW", hooks.pickFiles),
    hooks.phone ? null : choice("폴더 단위 가져오기", "폴더 안의 사진을 한꺼번에 올려요", hooks.pickFolder),
    android && cloud() ? choice("Google 포토 앱에서 가져오기", "앱에서 [공유]를 눌러 바로 보내요. 연결 설정이 필요 없어요", shareGuide) : null,
    choice(android ? "Google 포토 웹에서 가져오기" : "Google 포토에서 가져오기", "Google 화면에서 내가 고른 사진만 받아요", importFromGoogle),
    choice("Lightroom에서 내보낸 사진 가져오기", "보정이 끝난 완성본을 등록해서 Google 포토에 저장할 수 있게 해요", finalsDialog),
    cloud() ? null : choice("새 사진 자동으로 받기", "내 컴퓨터의 폴더를 지켜보다가 새 사진이 생기면 보정 대기에 넣어요", watchDialog)));
  if (next) await next();
}

// --- Google 계정 ----------------------------------------------------------------
const POLICY = "Photos API에서 받은 정보는 제한적 사용 요건을 포함한 Google 사용자 데이터 정책에 따라서만 사용해요.";
const disclosure = () => [
  h("h3", {}, "연결하기 전에 읽어 주세요"),
  list("ul", [
    "가져오기: Google 화면에서 직접 고른 사진과 그 파일 이름, 크기, 만든 날짜만 받아요. 나머지 사진은 볼 수 없어요.",
    "저장하기: 이 프로그램이 만든 앨범과 새 사진을 추가할 수만 있어요. 원래 있던 사진을 보거나 바꾸거나 지울 수 없어요.",
    "계정 이메일: 어느 계정이 연결됐는지 보여 주는 데만 써요.",
    `받은 사진은 ${cloud() ? "내 서버" : "이 컴퓨터"}에만 저장하고 여기에서 보정해요. AI 학습에는 쓰지 않아요. 외부 AI로 보낼 때는 그때마다 따로 물어봐요.`,
    "비밀번호는 Google 화면에서만 입력해요. 이 프로그램은 볼 수 없어요."]),
  h("p", { className: "hint" }, POLICY, " ", link("https://developers.google.com/terms/api-services-user-data-policy", "정책 보기"))];

const guide = (open, redirect) => {
  const d = more("Google Cloud 설정 방법 (처음 한 번, 무료)",
    h("p", {}, "Google 포토는 개인이 만든 프로그램에도 각자의 '클라이언트'를 요구해요. Google 포토를 쓰는 계정으로 아래 순서대로 만들어 주세요."),
    list("ol", [
      h("span", {}, link("https://console.cloud.google.com/projectcreate", "Google Cloud 콘솔"), "에서 프로젝트를 만들어요. 이름은 '깨비 AI 포토'처럼 자유롭게 정하면 돼요."),
      h("span", {}, "위쪽에서 그 프로젝트가 골라졌는지 보고, ", link("https://console.cloud.google.com/apis/library/photospicker.googleapis.com", "Google Photos Picker API"), "와 ", link("https://console.cloud.google.com/apis/library/photoslibrary.googleapis.com", "Photos Library API"), "에서 각각 [사용]을 눌러요. 'Google Picker API'는 이름만 비슷한 다른 기능이에요."),
      h("span", {}, link("https://console.cloud.google.com/auth/overview", "Google 인증 플랫폼"), "에서 [시작하기]를 누르고 앱 이름과 이메일을 넣어요. 대상은 [외부]를 골라요."),
      h("span", {}, link("https://console.cloud.google.com/auth/audience", "잠재고객"), " 메뉴의 테스트 사용자에서 [사용자 추가]를 누르고, Google 포토를 쓰는 내 Gmail 주소를 넣어요."),
      h("span", {}, link("https://console.cloud.google.com/auth/clients", "클라이언트"), " 메뉴에서 [클라이언트 만들기]를 누르고 애플리케이션 유형은 ", redirect ? "[웹 애플리케이션]을 골라요. '승인된 리디렉션 URI'에는 아래 주소를 그대로 붙여 넣어요." : "[데스크톱 앱]을 골라요.", redirect ? h("div", { className: "path" }, redirect) : null),
      "만든 뒤 나오는 창에서 JSON 파일을 내려받아요. 비밀번호는 이 창을 닫으면 다시 볼 수 없으니 바로 받아 주세요.",
      "그 JSON 파일을 아래에 넣으면 끝이에요. 파일은 다른 사람에게 보내지 마세요."]),
    h("p", { className: "hint" }, "로그인할 때 'Google에서 확인하지 않은 앱'이라고 나와요. 내가 만든 클라이언트라서 나오는 안내이고, 앱 이름이 내가 정한 이름인지 확인한 뒤 [계속]을 누르면 돼요. 테스트 상태에서는 7일마다 다시 로그인해야 해요."));
  d.open = open;
  return d;
};
const trouble = () => more("잘 안 될 때",
  list("ul", [
    "액세스 차단됨 (403 access_denied): 테스트 사용자에 지금 로그인한 Gmail 주소가 들어 있는지 확인해 주세요.",
    "Photos API가 꺼져 있다고 나와요: 두 API를 모두 [사용]으로 바꾸고 몇 분 기다려 주세요.",
    "로그인이 며칠 만에 풀려요: 테스트 상태의 정상 동작이에요. 7일이 지나면 [다시 연결]을 눌러 주세요.",
    "권한이 빠졌다고 나와요: Google 동의 화면의 체크 상자를 모두 켜야 해요.",
    "요청 한도: 하루에 저장 관련 요청 10,000번까지예요. 사진 한 장을 올릴 때 한 번 조금 넘게 써요. 넘으면 다음 날 다시 할 수 있어요."]));
const privacy = () => more("데이터 관리와 삭제",
  list("ul", [
    "[연결 끊기]를 누르면 Google 쪽 권한을 취소하고 저장된 로그인 정보를 지워요.",
    "가져온 사진은 [목록에서 빼기]나 프로젝트 삭제로 지울 수 있어요. Google 포토의 사진은 그대로예요.",
    "Google 포토에 저장한 사진은 Google 포토 앱에서 지워 주세요. 이 프로그램에는 지우는 기능이 없어요.",
    h("span", {}, "Google 계정에서도 ", link("https://myaccount.google.com/connections", "연결된 앱"), "을 확인하고 끊을 수 있어요.")]));

async function login(features, change = false) {
  const r = await openWith(() => api("/google/login", { method: "POST", json: { features, change_account: change, consent: true } }));
  loginUrl = r.url;
  if (r.blocked) toast("브라우저가 새 창을 막았어요. 창에 있는 '로그인 화면 열기'를 눌러 주세요.", true);
}
let loginUrl = "";

/** 연결 상태 창. want가 있으면 그 기능을 쓸 수 있게 됐는지 돌려준다. */
export async function googleDialog(want = null) {
  const id = h("input", { type: "text", id: "g-id", autocomplete: "off", placeholder: "....apps.googleusercontent.com" });
  const secret = h("input", { type: "password", id: "g-secret", autocomplete: "off" });
  const file = h("input", { type: "file", id: "g-json", accept: ".json,application/json" });
  const pick = h("input", { type: "checkbox", checked: want !== "upload" }), save = h("input", { type: "checkbox", checked: want === "upload" });
  let ready = false;
  await live("Google 포토 연결", async (redraw, fresh) => {
    const s = await api("/google"), waiting = ["waiting", "exchanging"].includes(s.login?.state);
    if (want && s.state === "connected" && s.features[want] && !waiting) { ready = true; $("#dialog").open && $("#dialog").close(); return { sig: "end", nodes: [], end: true }; }
    const sig = JSON.stringify([s.state, s.email, s.features, s.login, s.albums.length]);
    if (!fresh(sig)) return { sig };
    const go = (text, features, change) => btn(text, async () => { if (!features().length) throw new Error("쓸 기능을 하나 이상 골라 주세요."); await login(features(), change); await redraw(); }, "primary");
    const chosen = () => [pick.checked && "import", save.checked && "upload"].filter(Boolean);
    const err = s.login?.error ? h("p", { className: "bad-t" }, s.login.error) : null;
    const forget = btn("클라이언트 정보 지우기", async () => { await api("/google/client", { method: "DELETE" }); await redraw(); }, "danger");
    const nodes = [];
    if (waiting) nodes.push(h("p", {}, "새로 열린 Google 창에서 로그인해 주세요. 끝나면 여기가 저절로 바뀌어요."),
      h("div", { className: "row" }, loginUrl ? link(loginUrl, "로그인 화면 열기") : null, btn("로그인 취소", async () => { await api("/google/login", { method: "DELETE" }); await redraw(); })));
    else if (s.state === "no_client") nodes.push(guide(true, s.redirect),
      h("div", { className: "fields wide" }, h("label", {}, "JSON 파일", file)), more("파일 대신 직접 입력하기", h("div", { className: "fields wide" }, h("label", {}, "클라이언트 ID", id), h("label", {}, "보안 비밀번호", secret))),
      h("div", { className: "row" }, btn("클라이언트 저장", async () => {
        const f = file.files[0];
        await api("/google/client", { method: "PUT", json: f ? { json_text: await f.text() } : { client_id: id.value, client_secret: secret.value } });
        file.value = secret.value = ""; await redraw();
      }, "primary")));
    else if (s.state === "disconnected") nodes.push(err, ...disclosure(), h("h3", {}, "쓸 기능"),
      h("div", {}, h("label", { className: "check" }, pick, "사진 가져오기"), h("label", { className: "check" }, save, "완성 사진 저장하기")),
      h("div", { className: "row" }, go("동의하고 Google로 로그인", chosen)), guide(false, s.redirect), h("div", { className: "row" }, forget));
    else {
      const have = Object.keys(s.features).filter((k) => s.features[k]), lack = Object.keys(s.features).filter((k) => !s.features[k]);
      const names = { import: "사진 가져오기", upload: "완성 사진 저장" };
      nodes.push(h("p", { className: s.state === "expired" ? "warn" : "ok-t" }, s.state === "expired" ? "로그인이 만료됐어요. 다시 연결해 주세요." : "연결돼 있어요."), err,
        h("dl", { className: "facts left-facts" }, h("dt", {}, "계정"), h("dd", {}, s.email || "이메일을 확인하지 못했어요"), h("dt", {}, "허용한 기능"), h("dd", {}, have.map((k) => names[k]).join(", ") || "없음")),
        s.secure_storage ? null : h("p", { className: "warn" }, cloud() ? "서버에 GGAEBEE_SECRET 환경변수가 없어서, 서버가 다시 켜지면 Google에 다시 로그인해야 해요." : "이 컴퓨터의 보안 저장소를 쓸 수 없어서, 프로그램을 끄면 다시 로그인해야 해요."),
        lack.length ? h("div", {}, h("p", {}, lack.map((k) => (k === "import" ? "사진 가져오기 권한을 더하면 Google 화면에서 고른 사진을 받을 수 있어요." : "저장 권한을 더하면 이 프로그램이 만든 앨범에 새 사진을 추가할 수 있어요. 원래 있던 사진은 보거나 바꾸지 못해요.")).join(" "))) : null,
        h("div", { className: "row" },
          s.state === "expired" ? go("다시 연결", () => [...new Set([...have, ...(want ? [want] : [])])].concat(have.length || want ? [] : ["import"])) : lack.length ? go(`${names[lack[0]]} 권한 추가`, () => lack) : null,
          btn("다른 계정으로 바꾸기", async () => { await login(have.length ? have : ["import"], true); await redraw(); }),
          btn("연결 끊기", async () => {
            const r = await api("/google/disconnect", { method: "POST" });
            toast(r.revoked ? "Google 권한을 취소하고 로그인 정보를 지웠어요." : "로그인 정보는 지웠지만 Google에 취소를 알리지 못했어요. Google 계정의 '연결된 앱'에서 끊어 주세요.", !r.revoked); await redraw();
          }, "danger")),
        s.albums.length ? h("div", {}, h("h3", {}, "이 프로그램이 만든 앨범"), h("ul", { className: "scroll" }, s.albums.map((a) => h("li", {}, a.url ? link(a.url, a.title) : a.title)))) : null,
        privacy(), h("p", { className: "hint" }, POLICY));
    }
    if (!waiting) nodes.push(trouble());
    return { sig, nodes };
  });
  return ready;
}
async function connected(feature) {
  const s = await api("/google");
  return s.state === "connected" && s.features[feature] ? true : googleDialog(feature);
}

// --- 가져오기와 저장의 진행 창 -----------------------------------------------------
const bar = (done, total) => h("progress", { max: Math.max(1, total), value: done, "aria-label": "진행률" });
const failed = (j) => h("div", { className: "bad-t" }, `${j.failed.length}장은 끝내지 못했어요`, h("ul", { className: "scroll" }, j.failed.map((f) => h("li", {}, `${f.name}: ${f.error}`))));
let pickUrl = "";

async function importProgress() {
  await live("Google 포토에서 가져오기", async (redraw) => {
    const j = (await api("/google")).import;
    if (!j) return { sig: "none", nodes: [h("p", {}, "가져오는 작업이 없어요.")], end: true };
    const stop = btn("멈추기", async () => { await api("/google/cancel/import", { method: "POST" }); });
    const nodes = [];
    if (j.state === "picking") nodes.push(h("p", {}, "새로 열린 Google 포토 창에서 사진을 고르고 [완료]를 눌러 주세요."),
      list("ul", ["최근 사진이 먼저 나와요. 앨범 이름이나 장소로 검색할 수도 있어요.", "한 번에 2,000장까지 고를 수 있고, 영상은 건너뛰어요."]), h("div", { className: "row" }, link(pickUrl || j.url, "고르는 창 다시 열기"), stop));
    else if (j.state === "running") nodes.push(h("p", {}, j.total ? `${j.done} / ${j.total}장 받는 중` : "고른 사진을 확인하는 중"), bar(j.done, j.total), h("div", { className: "row" }, stop), h("p", { className: "hint" }, "이 창을 닫아도 계속 받아요."));
    else {
      const extra = [j.dup && `이미 있던 ${j.dup}장은 건너뛰었어요`, j.video && `영상 ${j.video}개는 뺐어요`].filter(Boolean).join(", ");
      nodes.push(h("p", { className: j.state === "done" ? "ok-t" : "warn" }, j.state === "cancelled" ? "가져오기를 멈췄어요. 받은 사진은 남아 있어요." : j.state === "error" ? j.error : `${j.added}장을 가져왔어요.`), extra ? h("p", {}, `${extra}.`) : null,
        j.added ? h("p", { className: "hint" }, "크기를 줄이지 않은 파일로 받아요. 다만 Google이 위치 정보는 빼고 보내고, 휴대폰에서 '저장용량 절약' 화질로 백업했다면 이미 줄어든 사진이에요. 실제 크기는 사진마다 오른쪽 '사진 분석'에서 볼 수 있어요.") : null,
        j.failed.length ? failed(j) : null,
        h("div", { className: "row" }, j.can_retry ? btn(`실패한 ${j.failed.length}장 다시 받기`, async () => { await api("/google/import/retry", { method: "POST" }); await redraw(); }, "primary") : null));
    }
    if (j.note) nodes.push(h("p", { className: "hint" }, j.note));
    return { sig: JSON.stringify(j), nodes };
  });
}
export async function importFromGoogle() {
  const s = await api("/google");
  if (["picking", "running"].includes(s.import?.state)) return importProgress();
  if (!(await connected("import"))) return;
  if (!(await dialog("Google 포토에서 가져오기", [h("p", {}, "Google 포토 창이 새로 열려요. 거기서 고른 사진만 받아서 보정해요."),
    h("p", { className: "hint" }, "Google 포토에 있는 원래 사진은 바뀌지 않아요.")], [["취소", null], ["Google 포토 열기", "ok", "primary"]]))) return;
  const r = await openWith(async () => api("/google/import", { method: "POST", json: { project_id: await hooks.ensureProject() } }));
  pickUrl = r.url;
  if (r.blocked) toast("브라우저가 새 창을 막았어요. '고르는 창 다시 열기'를 눌러 주세요.", true);
  await importProgress();
}

async function uploadProgress() {
  await live("Google 포토에 저장", async (redraw) => {
    const j = (await api("/google")).upload;
    if (!j) return { sig: "none", nodes: [h("p", {}, "저장하는 작업이 없어요.")], end: true };
    const nodes = [], run = j.state === "running";
    const where = j.album ? h("p", {}, "앨범: ", j.album.url ? link(j.album.url, j.album.title) : j.album.title) : null;
    if (run) nodes.push(h("p", {}, `${j.sent} / ${j.total}장 보냄 · ${mb(j.bytes)}${j.sent === j.total ? " · 앨범에 넣는 중" : ""}`), bar(j.sent, j.total), where, h("p", { className: "hint" }, "여러 장을 한꺼번에 보내고 있어요. 이 창을 닫아도 계속 진행돼요."),
      h("div", { className: "row" }, btn("멈추기", async () => { await api("/google/cancel/upload", { method: "POST" }); })));
    else nodes.push(h("p", { className: j.state === "done" && !j.failed.length ? "ok-t" : "warn" }, j.state === "error" ? j.error : j.state === "cancelled" ? "저장을 멈췄어요." : `${j.total}장 중 ${j.added}장을 ${j.dup ? "새로 " : ""}저장했어요.`),
      j.dup ? h("div", {}, h("p", {}, `${j.dup}장은 전에 저장한 적이 있어서 다시 올리지 않았어요. Google 포토에서 지운 사진이라면 다시 올려 주세요.`),
        h("div", { className: "row" }, btn(`건너뛴 ${j.dup}장 다시 올리기`, async () => { await api("/google/upload", { method: "POST", json: { ...j.redo, again: true, consent: true } }); await redraw(); }))) : null, where, j.added ? h("p", {}, "안드로이드 Google 포토 앱의 [컬렉션 > 앨범]에서도 보이는지 한 번 확인해 주세요.") : null, j.failed.length ? failed(j) : null,
      h("div", { className: "row" }, j.failed.length ? btn("실패한 사진 다시 저장", async () => { await api("/google/upload/retry", { method: "POST", json: { project_id: j.project_id } }); await redraw(); }, "primary") : null,
        btn("저장 내역 보기", () => historyDialog(j.project_id))));
    if (j.note) nodes.push(h("p", { className: "hint" }, j.note));
    return { sig: JSON.stringify(j), nodes };
  });
}
async function historyDialog(pid) {
  const rows = await api(`/projects/${pid}/uploads`), bad = rows.some((r) => r.state === "error");
  const kind = { done: "저장함", error: "실패", queued: "대기", sent: "저장하는 중" };
  await dialog("Google 포토 저장 내역", rows.length ? [h("div", { className: "scroll tall" }, h("table", {}, h("thead", {}, h("tr", {}, ["사진", "앨범", "상태", "날짜"].map((t) => h("th", {}, t)))), h("tbody", {}, rows.map((r) => h("tr", {},
    h("td", {}, r.url ? link(r.url, r.name) : r.name), h("td", {}, r.album || "앨범 없음"), h("td", {}, kind[r.state], r.error ? h("small", { className: "bad-t" }, ` ${r.error}`) : null), h("td", {}, new Date(r.created * 1000).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" }))))))),
  bad ? h("div", { className: "row" }, btn("실패한 사진 다시 저장", async () => { await api("/google/upload/retry", { method: "POST", json: { project_id: pid } }); uploadProgress(); }, "primary")) : null] : h("p", {}, "아직 저장한 사진이 없어요."));
}

export async function saveDialog() {
  const { A } = hooks, pid = A.pid;
  const s = await api("/google");
  if (s.upload?.state === "running") return uploadProgress();
  if (!(await connected("upload"))) return;
  if (!(await hooks.settled())) return;
  const [now, done, log] = await Promise.all([api("/google"), api(`/projects/${pid}/finals`), api(`/projects/${pid}/uploads`)]), missed = log.filter((r) => r.state === "error").length;
  const sel = hooks.targets().filter((i) => A.photos.find((p) => p.id === i)?.status === "done"), all = A.photos.filter((p) => p.status === "done").map((p) => p.id);
  const radio = (name, value, text, on, off) => h("label", { className: "check" }, h("input", { type: "radio", name, value, checked: on, disabled: off, onchange: () => update() }), text);
  const chosen = (name) => $(`input[name=${name}]:checked`, body)?.value;
  const project = A.projects.find((p) => p.id === pid)?.name || "";
  const title = h("input", { type: "text", id: "album-title", maxLength: 200, value: `깨비 AI 보정 완료 - ${project}`, "aria-label": "새 앨범 이름" });
  const exist = h("select", { id: "album-old", "aria-label": "만들어 둔 앨범" }, now.albums.map((a) => h("option", { value: a.id }, a.title)));
  const date = h("input", { type: "checkbox", onchange: () => update() }), gps = h("input", { type: "checkbox" });
  const gpsRow = h("label", { className: "check" }, gps, "위치 정보 빼고 저장"), dateRow = h("label", { className: "check" }, date, h("span")), info = h("p", { className: "hint" });
  const src = h("div", {}, radio("src", "app", "이 프로그램에서 보정한 사진", true, !all.length), radio("src", "lightroom", `Lightroom에서 내보낸 완성본 (${done.length}장)`, false, !done.length));
  const who = h("div", {}, radio("who", "sel", "", A.picking && sel.length > 0, !sel.length), radio("who", "all", "", !A.picking || !sel.length));
  const size = h("div", {}, h("h3", {}, "크기"), radio("size", "", "원본 크기 그대로", true), radio("size", "2048", "블로그용 (긴 변 2048px, 더 빨리 끝나요)"));
  const albums = h("div", { className: "album-pick" }, radio("alb", "new", "새 앨범", true), title, dateRow, now.albums.length ? [radio("alb", "old", "만들어 둔 앨범에 추가", false), exist] : null, radio("alb", "none", "앨범 없이 저장", false));
  const rest = missed ? h("div", { className: "warn" }, h("p", {}, `지난번에 저장하지 못한 사진이 ${missed}장 있어요.`), h("div", { className: "row" }, btn("그 사진만 이어서 저장", async () => { await api("/google/upload/retry", { method: "POST", json: { project_id: pid } }); uploadProgress(); }, "primary"))) : null;
  const body = h("div", { className: "live" }, rest, h("h3", {}, "어떤 사진"), src, who, size, h("h3", {}, "어디에"), albums, gpsRow, info,
    list("ul", ["새 사진으로 저장해요. 원래 있던 사진은 바뀌거나 지워지지 않아요.", "Google 계정의 저장 용량을 써요. 큰 사진이 여러 장이면 금방 25MB를 넘을 수 있어요.", "똑같은 보정본을 이미 저장했다면 다시 올리지 않아요."]),
    h("p", { className: "hint" }, `연결된 계정: ${now.email || "확인하지 못함"}`));
  const ids = () => {
    const lr = chosen("src") === "lightroom", one = chosen("who") === "sel";
    return lr ? done.filter((f) => !one || sel.includes(f.photo_id)).map((f) => f.id) : one ? sel : all;
  };
  let day = "", asked = 0;
  async function update() {
    const lr = chosen("src") === "lightroom", mine = done.filter((f) => sel.includes(f.photo_id)).length;
    who.children[0].lastChild.data = `${A.picking ? "선택한" : "지금 보는"} 사진 (${lr ? mine : sel.length}장)`;
    who.children[1].lastChild.data = `전체 사진 (${lr ? done.length : all.length}장)`;
    gpsRow.hidden = size.hidden = lr;
    const turn = ++asked, p = await api("/google/plan", { method: "POST", json: { project_id: pid, source: chosen("src"), ids: ids() } });
    if (turn !== asked) return;
    info.textContent = p.bytes ? `보낼 용량 ${mb(p.bytes)}. 내보낸 파일을 다시 압축하지 않고 그대로 올려요. 위치 정보를 빼려면 Lightroom에서 내보낼 때 빼 주세요.` : "";
    day = p.date || "";
    dateRow.hidden = !day; dateRow.lastChild.textContent = `이름에 촬영 날짜 붙이기 (${day})`;
    title.value = title.value.replace(/ \d{4}-\d\d-\d\d$/, "") + (date.checked && day ? ` ${day}` : "");
  }
  await hooks.flush();
  await update();
  const ok = await dialog("Google 포토에 저장", body, [["취소", null], ["저장 내역", "log"], ["Google 포토에 저장", "ok", "primary"]]);
  if (ok === "log") return historyDialog(pid);
  if (!ok) return;
  const list_ = ids(), alb = chosen("alb");
  if (!list_.length) throw new Error("저장할 사진이 없어요.");
  if (alb === "new" && !title.value.trim()) throw new Error("앨범 이름을 넣어 주세요.");
  await api("/google/upload", { method: "POST", json: { project_id: pid, source: chosen("src"), ids: list_, album_id: alb === "old" ? exist.value : null, album_title: alb === "new" ? title.value.trim() : null, remove_location: chosen("src") === "app" && gps.checked, edge: (chosen("src") === "app" && Number(chosen("size"))) || null, consent: true } });
  await uploadProgress();
}

// --- 라이트룸에서 내보낸 완성 사진 ---------------------------------------------------
export async function finalsDialog() {
  const pid = await hooks.ensureProject(), box = h("div", { className: "live" }), out = h("div");
  const input = h("input", { type: "file", multiple: true, hidden: true, accept: ".jpg,.jpeg,.png,.webp,.heic,.heif,.avif,.tif,.tiff" });
  const draw = async () => {
    const rows = await api(`/projects/${pid}/finals`);
    box.replaceChildren(h("h3", {}, `등록한 완성본 ${rows.length}장`), rows.length ? h("div", { className: "scroll" }, h("table", {}, h("tbody", {}, rows.map((r) => h("tr", {},
      h("td", {}, r.name), h("td", {}, `${r.width} × ${r.height}`), h("td", {}, r.photo ? `원본: ${r.photo}` : "짝이 되는 원본을 못 찾음"),
      h("td", {}, btn("빼기", async () => { await api(`/finals/${r.id}`, { method: "DELETE" }); await draw(); }, "small"))))))) : h("p", { className: "hint" }, "아직 없어요."));
  };
  input.onchange = act(async () => {
    const files = [...input.files], bad = []; let n = 0, dup = 0;
    input.value = "";
    for (const f of files) {
      out.replaceChildren(h("p", {}, `${n + dup + bad.length + 1} / ${files.length}장 확인하는 중`));
      try { (await api(`/projects/${pid}/finals`, { method: "POST", body: f, headers: { "X-Filename": encodeURIComponent(f.name), "Content-Type": "application/octet-stream" } })).duplicate ? dup++ : n++; }
      catch (e) { bad.push({ name: f.name, error: e.message }); }
    }
    out.replaceChildren(h("p", { className: "ok-t" }, `${n}장을 등록했어요.${dup ? ` 이미 있던 ${dup}장은 건너뛰었어요.` : ""}`), ...(bad.length ? [failed({ failed: bad })] : []));
    await draw();
  });
  await draw();
  await dialog("Lightroom에서 내보낸 사진", [
    h("p", {}, "Lightroom에서 최종 보정을 마치고 [내보내기]로 만든 JPG, PNG, TIFF, HEIC, WebP, AVIF를 골라 주세요."),
    h("p", { className: "hint" }, "XMP 파일이나 이 프로그램이 만든 전달용 사본은 아직 색이 입혀지지 않은 파일이라 등록할 수 없어요. 등록한 파일은 바꾸지 않고 그대로 써요."),
    h("div", { className: "row" }, input, h("button", { type: "button", className: "primary", onclick: () => input.click() }, "완성본 고르기")), out, box]);
}

// --- 폴더 지켜보기 ---------------------------------------------------------------
export async function watchDialog() {
  const pid = await hooks.ensureProject();
  const folder = h("input", { type: "text", id: "w-folder", placeholder: "예: C:\\Users\\이름\\Pictures\\휴대폰" }), old = h("input", { type: "checkbox" });
  const role = h("select", { id: "w-role" }, h("option", { value: "new" }, "새로 찍은 사진: 보정 대기에 넣기"), h("option", { value: "final" }, "Lightroom에서 내보낸 완성본: 등록하기"));
  const name = hooks.A.projects.find((p) => p.id === pid)?.name;
  const form = h("div", { className: "live" }, h("h3", {}, "폴더 추가"),
    h("div", { className: "fields wide" }, h("label", {}, "폴더", h("span", { className: "with-btn" }, folder, btn("고르기", async () => { const r = await api("/pick-folder", { method: "POST" }); if (r.folder) folder.value = r.folder; }))), h("label", {}, "들어오는 파일", role)),
    h("label", { className: "check" }, old, "지금 들어 있는 파일도 가져오기"));
  await live("폴더 지켜보기", async (redraw) => {
    const w = await api("/watch");
    const add = btn(`'${name}'에 추가`, async () => { await api("/watch", { method: "POST", json: { folder: folder.value, role: role.value, project_id: pid, include_existing: old.checked } }); folder.value = ""; await redraw(); }, "primary");
    const nodes = [h("p", {}, "프로그램이 켜져 있는 동안 내 컴퓨터의 폴더를 살펴보고, 저장이 끝난 새 파일만 가져와요. 폴더 안의 파일은 바꾸거나 지우지 않아요."),
      w.folders.length ? h("table", {}, h("tbody", {}, w.folders.map((f) => h("tr", {}, h("td", {}, h("div", { className: "break" }, f.folder), h("small", { className: f.problem ? "bad-t" : "hint" }, f.problem || `${f.role === "final" ? "완성본" : "새 사진"} → ${f.project} · 지금까지 ${f.added}장`)),
        h("td", { className: "nowrap" }, btn(f.enabled ? "잠시 멈춤" : "다시 켜기", async () => { await api(`/watch/${f.id}`, { method: "PATCH", json: { on: !f.enabled } }); await redraw(); }, "small"), " ", btn("그만 보기", async () => { await api(`/watch/${f.id}`, { method: "DELETE" }); await redraw(); }, "small")))))) : null,
      form, h("div", { className: "row" }, add),
      w.recent.length ? h("div", {}, h("h3", {}, "최근에 들어온 파일"), h("ul", { className: "scroll" }, w.recent.slice(0, 20).map((r) => h("li", { className: r.ok ? "" : "bad-t" }, r.ok ? `${r.name}${r.dup ? " (이미 있어서 건너뜀)" : ""}` : `${r.name}: ${r.error}`)))) : null,
      more("휴대폰 사진이 이 폴더로 들어오게 하려면",
        list("ul", ["Google 포토는 사진을 PC 폴더로 자동으로 내려 주지 않아요. Google 드라이브와도 따로 움직여서, 드라이브 폴더를 지켜봐도 Google 포토의 새 사진은 들어오지 않아요.",
          "휴대폰 사진을 PC 폴더로 넣어 주는 동기화 앱(예: OneDrive 카메라 업로드)을 쓰고 그 폴더를 여기에 추가하면 돼요. 그 폴더를 '항상 이 장치에 유지'로 해 두면 더 확실해요.",
          "동기화 앱을 쓰지 않는다면 'Google 포토에서 가져오기'로 필요한 사진만 고르는 게 가장 간단해요."]))];
    return { sig: JSON.stringify(w), nodes };
  }, 2500);
  await hooks.refresh();
}

// --- 진행 단계 ------------------------------------------------------------------
export async function flowDialog() {
  const pid = hooks.A.pid;
  if (!pid) throw new Error("먼저 사진을 가져와 주세요.");
  const label = { done: "완료", doing: "진행 중", todo: "아직", outside: "직접 확인", later: "개발 전" };
  await live("작업 진행 단계", async (redraw) => {
    const s = await api(`/projects/${pid}/flow`);
    return { sig: JSON.stringify(s), nodes: [h("ol", { className: "flow" }, s.map((x) => h("li", { className: x.state }, h("div", {}, h("b", {}, x.title), h("small", {}, x.text)),
      x.action ? btn(x.state === "done" ? "확인 취소" : "확인했어요", async () => { await api(`/projects/${pid}/reviewed`, { method: "PUT", json: { on: x.state !== "done" } }); await redraw(); }, "small") : null, h("span", { className: "badge" }, label[x.state]))))] };
  }, 2500);
}

// --- 뒤에서 도는 일 살피기 ---------------------------------------------------------
export function init(h_) {
  hooks = h_;
  let was = {}, n = 0, on = false, busy = false, watched = null;
  const box = $("#g-progress");
  box.onclick = act(() => (box.dataset.kind === "upload" ? uploadProgress() : importProgress()));
  setInterval(async () => {
    if (on || document.hidden || !(busy || n++ % 4 === 0)) return;
    on = true;
    try {
      const s = await api("/google"), i = s.import, u = s.upload;
      busy = ["picking", "running"].includes(i?.state) || u?.state === "running";
      const text = u?.state === "running" ? `Google 포토에 저장 ${u.done} / ${u.total}` : i?.state === "running" ? `Google 포토에서 받기 ${i.done} / ${i.total}` : i?.state === "picking" ? "Google 포토에서 고르는 중" : "";
      box.hidden = !text; box.textContent = text; box.dataset.kind = u?.state === "running" ? "upload" : "import";
      const added = i && i.project_id === hooks.A.pid && i.added !== was.added;
      if (was.i && was.i !== i?.state && ["done", "error"].includes(i?.state) && !$("#dialog").open) toast(i.error || `Google 포토에서 ${i.added}장을 가져왔어요.${i.failed.length ? ` ${i.failed.length}장은 받지 못했어요.` : ""}`, !!(i.error || i.failed.length));
      if (was.u === "running" && u?.state !== "running" && !$("#dialog").open) toast(u.error || `Google 포토에 ${u.added}장을 저장했어요.${u.failed.length ? ` ${u.failed.length}장은 실패했어요.` : ""}`, !!(u.error || u.failed.length));
      was = { i: i?.state, u: u?.state, added: i?.added };
      const w = added || cloud() ? null : await api("/watch"), sum = w?.folders.reduce((a, f) => a + f.added, 0);
      if (added || (w && watched !== null && sum !== watched)) await hooks.refresh();
      if (w) watched = sum;
    } catch { /* 다음 차례에 다시 */ } finally { on = false; }
  }, 1500);
}
