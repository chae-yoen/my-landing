// 라이트룸 전달, 프리셋, AI 설정, 기능 현황 창
import { $, act, api, dialog, h, toast, usd } from "./util.js";
import { deliveryBox, pcDialog } from "./cloud.js";

export const openBtn = (path) => h("button", { type: "button", onclick: act(() => api("/open-folder", { method: "POST", json: { path } })) }, "폴더 열기");
const made = (r) => (r.delivery ? [deliveryBox(r)] : [h("div", { className: "path" }, r.folder), openBtn(r.folder)]);
export const scopeRadio = (A, ids) => {
  const all = A.photos.filter((p) => p.status === "done").map((p) => p.id);
  const mk = (v, t, n, on) => h("label", { className: "check" }, h("input", { type: "radio", name: "who", value: v, checked: on, disabled: !n }), `${t} (${n}장)`);
  const box = h("div", {}, mk("sel", A.picking ? "선택한 사진" : "지금 보는 사진", ids.length, ids.length > 0), mk("all", "전체 사진", all.length, !ids.length));
  return [box, () => ($("input:checked", box)?.value === "sel" ? ids : all)];
};

export async function sendDialog(A, ids) {
  const [box, who] = scopeRadio(A, ids);
  const ok = await dialog("라이트룸으로 보내기", [
    h("p", {}, "사진마다 다른 보정값을 담은 사본 폴더를 만들어요. 이 폴더를 라이트룸에 추가하면 슬라이더가 움직인 상태로 열리도록 만든 파일이에요. 처음이라면 [라이트룸 연동]의 테스트 파일로 내 라이트룸에서 되는지 먼저 확인해 주세요."), box,
    h("ul", {}, h("li", {}, "JPG · PNG · DNG는 사본 안에 보정값을 넣어요. 사진을 다시 압축하지 않아요."),
      h("li", {}, "카메라 RAW는 사본 옆에 .xmp 파일을 만들어요. 두 파일을 떼어 놓지 마세요."),
      h("li", {}, "HEIC · WebP는 고품질 JPG로 바꾼 사본에 넣어요.")),
    h("p", { className: "hint" }, "원본은 건드리지 않아요. 라이트룸에서 직접 여는 단계는 자동이 아니라 한 번 눌러 주셔야 해요.")],
  [["취소", null], ["전달 폴더 만들기", "ok", "primary"]]);
  if (!ok) return;
  toast("전달 폴더를 만드는 중이에요.");
  const r = await api("/lightroom/send", { method: "POST", json: { ids: who() } });
  const good = r.results.filter((x) => x.ok), bad = r.results.filter((x) => !x.ok), n = {};
  good.forEach((x) => (n[x.method] = (n[x.method] || 0) + 1));
  await dialog(`${good.length}장을 준비했어요`, [
    ...made(r),
    h("ul", {}, Object.entries(n).map(([k, c]) => h("li", {}, `${r.labels[k]}: ${c}장`))),
    bad.length ? h("div", { className: "bad-t" }, `${bad.length}장은 만들지 못했어요`, h("ul", {}, bad.map((b) => h("li", {}, `${b.name}: ${b.error}`)))) : null,
    h("h3", {}, "이제 라이트룸에서"), ...(await guide())]);
}

async function guide() {
  const s = await api("/lightroom"), names = s.apps.length ? [...new Set(s.apps.map((a) => a.product))] : Object.keys(s.guide);
  return names.flatMap((n) => [h("h3", {}, n), h("ol", {}, s.guide[n].steps.slice(1).map((t) => h("li", {}, t)))]);
}

export async function presetDialog(A, ids) {
  const [box, who] = scopeRadio(A, ids);
  const opt = (v, t, d, on) => h("label", { className: "opt" }, h("input", { type: "radio", name: "scope", value: v, checked: on }), h("b", {}, t), h("small", {}, d));
  const kinds = h("div", { className: "fields" },
    opt("category", "사진 유형별 공통 프리셋", "고른 사진들의 공통 색감을 유형마다 하나로 묶어요. 사진마다 달라야 하는 노출과 색온도는 빼요.", true),
    opt("personal", "나만의 프리셋", "지금 보고 있는 사진의 색감을 이름 붙여 저장해요. 노출과 색온도는 빼요."),
    opt("photo", "사진별 프리셋 (임시)", "사진 수만큼 생겨요. 보통은 '라이트룸으로 보내기'가 더 편해요. GGAEBEE TEMP 그룹에 모아서 나중에 한 번에 정리할 수 있어요."));
  const name = h("input", { type: "text", maxLength: 80, id: "preset-name", placeholder: "나만의 색감 이름" });
  const list = await api("/presets"), temp = list.filter((p) => p.temp);
  const table = list.length ? h("div", {}, h("h3", {}, `지금까지 만든 프리셋 ${list.length}개`),
    h("div", { className: "scroll" }, h("table", {}, h("tbody", {}, list.map((p) => h("tr", {}, h("td", {}, p.name), h("td", {}, p.grp), h("td", {}, p.exists ? (p.temp ? "임시" : "보관") : "파일 없음")))))),
    temp.length ? h("div", { className: "row" }, h("button", { type: "button", onclick: act(async (e) => { const b = e.currentTarget; const r = await api("/presets/cleanup", { method: "POST", json: { ids: null } }); b.replaceWith(h("span", {}, `임시 프리셋 ${r.removed}개를 정리했어요.`)); }) }, `임시 프리셋 파일 ${temp.length}개 정리`)) : null,
    h("p", { className: "hint" }, "여기서 정리하면 내 컴퓨터의 파일만 지워져요. 라이트룸에 이미 가져온 프리셋은 라이트룸에서 지워 주세요.")) : null;
  const ok = await dialog("XMP 프리셋 만들기", [kinds, h("label", { className: "fields" }, "나만의 프리셋 이름", name), h("div", {}, h("h3", {}, "대상 사진"), box), table], [["취소", null], ["만들기", "ok", "primary"]]);
  if (!ok) return;
  const scope = $("input:checked", kinds).value;
  if (scope === "personal" && !A.cur) throw new Error("먼저 색감을 저장할 사진을 골라 주세요.");
  const r = await api("/presets", { method: "POST", json: { ids: scope === "personal" ? [A.cur] : who(), scope, name: name.value.trim() || null } });
  await dialog(`프리셋 ${r.presets.length}개를 만들었어요`, [
    ...made(r),
    h("div", { className: "scroll" }, h("ul", {}, r.presets.map((p) => h("li", {}, `${p.group} / ${p.name}`)))),
    h("h3", {}, "라이트룸에 등록하기"),
    h("ol", {}, h("li", {}, "PC 라이트룸에서 사진을 열고 [사전 설정] 패널의 ⋯ 메뉴에서 [사전 설정 가져오기]를 눌러요. Classic은 [파일 > 현상 프로필 및 사전 설정 가져오기]예요."),
      h("li", {}, "위 폴더의 .xmp 파일을 골라요."), h("li", {}, "같은 Adobe 계정이면 PC 라이트룸에 넣은 프리셋이 안드로이드에도 동기화돼요.")),
    h("p", { className: "hint" }, "프리셋은 등록만 되고 사진에 저절로 적용되지는 않아요. 사진별로 자동 적용하려면 '라이트룸으로 보내기'를 쓰세요.")]);
}

const CHECKS = [["desktop_metadata", "1번 사진을 추가했더니 바로 흑백으로 보인다", "사진별 보정값 자동 적용"], ["android_edit", "1번 사진이 안드로이드에서도 흑백으로 보인다", "사진별 보정값 동기화"],
  ["desktop_preset", "3번 프리셋을 가져와 2번 사진에 적용하니 흑백이 된다", "XMP 프리셋"], ["android_preset", "그 프리셋이 안드로이드 라이트룸에도 나타난다", "프리셋 동기화"]];
export async function lightroomDialog(cloud) {
  const s = await api("/lightroom");
  const apps = s.apps.length ? h("ul", {}, s.apps.map((a) => h("li", {}, h("b", {}, a.product), ` ${a.version || "(버전 확인 안 됨)"}`)))
    : cloud ? h("p", {}, "서버는 내 PC의 라이트룸을 볼 수 없어요. 아래에서 쓰는 버전을 따라 하세요. 전달 폴더는 PC 도우미가 PC로 받아 둬요. ", h("button", { type: "button", className: "small", onclick: act(pcDialog) }, "PC 연결"))
    : h("p", { className: "warn" }, s.supported_platform ? "이 컴퓨터에서 라이트룸을 찾지 못했어요. 다른 위치에 설치했다면 아래 두 방법 중 쓰는 버전을 따라 하세요." : "라이트룸은 윈도우와 맥에서만 찾을 수 있어요.");
  const names = s.apps.length ? [...new Set(s.apps.map((a) => a.product))] : Object.keys(s.guide);
  const rows = CHECKS.map(([k, t, f]) => {
    const sel = h("select", { "aria-label": t, onchange: act(() => api("/lightroom/test", { method: "PUT", json: { check: k, result: sel.value } })) }, [["unknown", "아직 확인 안 함"], ["ok", "됐어요"], ["fail", "안 됐어요"]].map(([v, l]) => h("option", { value: v }, l)));
    sel.value = s.tests[k] || "unknown";
    return h("tr", {}, h("td", {}, h("b", {}, f), h("br"), t), h("td", {}, sel));
  });
  const out = h("div");
  await dialog("라이트룸 연동", [h("h3", {}, cloud ? "내 PC의 라이트룸" : "이 컴퓨터의 라이트룸"), apps,
    ...names.flatMap((n) => [h("h3", {}, `${n}에서 쓰는 방법`), h("p", {}, s.guide[n].method), h("ol", {}, s.guide[n].steps.map((t) => h("li", {}, t))), ...s.guide[n].limits.map((t) => h("p", { className: "hint" }, t))]),
    h("h3", {}, "내 라이트룸에서 되는지 확인하기"),
    h("p", {}, "파일 구조 검사는 프로그램이 자동으로 하지만, 실제 라이트룸에서 열리는지는 여기서 한 번 확인해야 해요. 테스트 파일은 결과가 확실히 보이도록 일부러 흑백으로 만들어요."),
    h("button", { type: "button", onclick: act(async () => { const r = await api("/lightroom/testkit", { method: "POST" }); out.replaceChildren(...made(r)); }) }, "테스트 파일 만들기"), out,
    h("table", {}, h("tbody", {}, rows))]);
}

export async function aiDialog(A, ids, refresh) {
  const box = h("div", { className: "fields" });
  let timer = null, last = "";
  const model = h("select", { id: "claude-model" }, A.config.models.map((m) => h("option", { value: m.id }, `${m.label} · 입력 $${m.price[0]} / 출력 $${m.price[1]} (100만 토큰)`)));
  model.value = localStorage.getItem("claude-model") || A.config.default_model;
  if (!model.value) model.value = A.config.default_model;
  model.onchange = () => localStorage.setItem("claude-model", model.value);
  const key = h("input", { type: "password", id: "claude-key", autocomplete: "off", placeholder: "sk-ant-..." });
  const run = act(async () => {
    const e = await api("/ai/claude/estimate", { method: "POST", json: { ids, model: model.value } });
    if (!e.photos) { toast("고른 사진은 이미 Claude가 분석했어요. 저장된 결과를 쓰고 있어요."); return; }
    const label = A.config.models.find((m) => m.id === model.value).label;
    clearInterval(timer);
    const ok = await dialog("사진을 Claude로 보낼까요?", [
      h("p", {}, `사진 ${e.photos}장을 줄인 사본으로 Anthropic에 보내요.${e.cached ? ` 이미 분석한 ${e.cached}장은 다시 보내지 않아요.` : ""}`),
      h("ul", {}, h("li", {}, "긴 변 768px로 줄인 사진만 보내고 원본은 보내지 않아요."), h("li", {}, "위치, 촬영 시간, 카메라 정보와 파일 이름은 보내지 않아요."), h("li", {}, "보낸 내용은 Anthropic의 데이터 보관 정책을 따라요. Opus 5.6은 30일 보관이 켜진 계정에서만 쓸 수 있어요."), h("li", { className: "warn" }, "사진에 찍힌 얼굴, 차 번호, 영수증 글자는 그대로 보여요. 보내기 싫은 사진이 있으면 취소하고 빼 주세요.")),
      h("p", {}, h("b", {}, `예상 비용 약 ${usd(e.usd)}`), ` · ${label}`), h("p", { className: "hint" }, "추정 금액이에요. 실제 사용량은 분석한 뒤 기록되고, 청구 금액은 Anthropic 콘솔이 기준이에요.")],
    [["취소", null], [`${e.photos}장 보내고 분석`, "ok", "primary"]]);
    if (!ok) return;
    // Google 포토에서 받은 사진은 Google 정책에 따라 따로 동의를 받는다
    const google = e.google && await dialog("Google 포토에서 가져온 사진이 있어요", [
      h("p", {}, `보낼 사진 가운데 ${e.google}장은 Google 포토에서 가져온 사진이에요. 이 사진의 줄인 사본을 Anthropic에 보내서, 사진 유형과 메뉴 이름, 보정할 때 주의할 점을 받아 와요.`),
      h("p", {}, "이 용도로만 쓰고, 이 프로그램이 AI 학습에 쓰지 않아요. 동의하지 않으면 한 장도 보내지 않아요.")], [["동의하지 않음", null], ["동의하고 보내기", "ok", "primary"]]);
    if (e.google && !google) return;
    await api("/ai/claude/run", { method: "POST", json: { ids, model: model.value, consent: true, google_consent: !!google } });
    toast("Claude가 분석하는 중이에요. 끝나면 보정값이 자동으로 바뀌어요.");
    for (;;) {
      await new Promise((r) => setTimeout(r, 1500));
      const { job } = (await api("/status")).claude;
      await refresh();
      if (job.state !== "running") { toast(job.error || `분석을 마쳤어요. 사용한 비용은 약 ${usd(job.usd)}예요.`, !!job.error); break; }
    }
  });
  const draw = async () => {
    const s = await api("/status"), L = s.local_ai, c = s.claude, sig = JSON.stringify([L, c.key_source, c.usd, c.job.state]);
    if (sig === last) return;
    const finished = last && L.state === "done" && !JSON.parse(last)[0].available; last = sig;
    box.replaceChildren(
      h("h3", {}, A.config.cloud ? "서버 안의 AI (무료)" : "내 컴퓨터 AI (무료)"),
      h("p", {}, `사진 유형을 18가지로 나눠요. 사진이 ${A.config.cloud ? "내 서버" : "컴퓨터"} 밖으로 나가지 않아요.`),
      L.available ? h("div", {}, h("p", { className: "ok-t" }, "사용할 수 있어요."), h("div", { className: "row" }, h("button", { type: "button", onclick: act(reclassify) }, "이 프로젝트 다시 분류")))
        : L.state === "running" ? h("p", {}, `모델을 받는 중 ${Math.round(L.done / 1048576)} / ${Math.round(L.total / 1048576)}MB`)
          : h("div", {}, L.error ? h("p", { className: "bad-t" }, L.error) : null, h("button", { type: "button", className: "primary", onclick: act(async () => { await api("/ai/local/download", { method: "POST" }); last = ""; await draw(); }) }, "분류 모델 받기 (약 335MB, 한 번만)")),
      h("h3", {}, "Claude 분석 (유료, 선택)"),
      h("p", {}, "메뉴 이름, 조명, 보정할 때 주의할 점까지 읽어요. 누르기 전에는 아무 사진도 보내지 않아요."),
      c.key_source ? h("p", { className: "ok-t" }, `API 키가 연결돼 있어요 (${c.key_source}).`) : h("label", { className: "fields" }, "API 키", key),
      h("label", { className: "fields" }, "모델", model),
      h("div", { className: "row" },
        c.key_source ? h("button", { type: "button", className: "primary", disabled: !ids.length || c.job.state === "running", onclick: run }, `선택한 ${ids.length}장 분석`)
          : h("button", { type: "button", onclick: act(async () => { await api("/ai/claude/key", { method: "PUT", json: { key: key.value } }); key.value = ""; last = ""; await draw(); }) }, "키를 보안 저장소에 저장"),
        c.key_source && c.key_source !== "환경변수" ? h("button", { type: "button", className: "danger", onclick: act(async () => { await api("/ai/claude/key", { method: "DELETE" }); last = ""; await draw(); }) }, "저장한 키 지우기") : null),
      h("p", { className: "hint" }, `이번 달 ${usd(c.usd_month)} · 지금까지 ${c.calls}장, 입력 ${c.input.toLocaleString()} / 출력 ${c.output.toLocaleString()} 토큰, 약 ${usd(c.usd)}`));
    if (finished) await reclassify();
  };
  const reclassify = async () => {
    const list = A.photos.filter((p) => !p.edited).map((p) => p.id);
    if (!list.length) return;
    await api("/auto", { method: "POST", json: { ids: list } });
    toast(`${list.length}장을 분류하고 유형에 맞게 다시 보정할게요.`); await refresh();
  };
  await draw();
  timer = setInterval(() => draw().catch(() => {}), 1200);
  await dialog("AI 설정", box);
  clearInterval(timer);
}

export function statusDialog(cloud) {
  const sec = (t, cls, items) => [h("h3", { className: cls }, t), h("ul", {}, items.map((i) => h("li", {}, i)))];
  return dialog("기능 현황", [
    ...sec("지금 되는 것", "ok-t", ["여러 장 · 폴더 · 끌어다 놓기 업로드", "픽셀 분석과 사진 유형 분류", "내 음식 프리셋 값을 보면서 조절하고 저장하기", "음식 사진에 내 프리셋 그대로 넣기, 나머지는 사진마다 따로 계산하는 자동 보정", "슬라이더, 톤 커브, HSL, 색상 그레이딩, 강도 0~150%, 되돌리기", "전후 비교, 스타일 비교, 확대", "보정한 사진을 JPG로 한꺼번에 저장, 안드로이드 폰에 한 장씩 바로 저장", "모든 프로젝트의 보정 기록을 날짜별로 다시 보기", "사진별 보정값을 담은 라이트룸 전달 폴더", "유형별 · 개인 · 사진별 XMP 프리셋", "Lightroom에서 내보낸 완성본 등록, 진행 단계", cloud ? "폰과 PC 어디서나 접속, PC 도우미로 전달 폴더 자동 받기" : "내 컴퓨터 폴더 지켜보기"]),
    ...sec("내 Google 계정에서 확인이 필요한 것", "warn", ["Google 포토에서 골라 가져오기, 완성 사진을 새 사진과 앨범으로 저장하기", "개발할 때는 가짜 Google 서버로 시험했어요. 내 계정에서 문제가 있으면 알려 주세요."]),
    ...sec("라이트룸에서 확인이 필요한 것", "warn", ["전달한 보정값과 프리셋이 내 라이트룸에서 열리는지", "PC에서 안드로이드로 동기화되는지", "'라이트룸 연동'의 테스트 파일로 확인할 수 있어요."]),
    ...sec("다음 단계에서 만들 것", "", ["2차: 내가 보정한 사진으로 색감 학습, 같은 장소 색감 통일, 매장별 프리셋", "3차: 사진 자동 선별, 수평과 크롭, PNG · WebP 저장과 파일 순서 바꾸기", "4차: 수정 습관 반영, 블로그 메이트 전달"]),
    ...sec("만들 수 없는 것", "", [...(cloud ? ["서버에서 내 PC 폴더 지켜보기: 폰이나 PC에서 직접 올려 주세요."] : []), "버튼 하나로 라이트룸 안까지 완전 자동 전송: Adobe가 개인 프로그램에 그 통로를 열어 주지 않아요.", "Adobe와 100% 같은 미리보기 색", "렌즈 프로필 보정 미리보기: 값은 전달되고 라이트룸에서 적용돼요.", "Google 포토의 새 사진을 알아서 가져오기: Google이 허용하지 않아서 직접 고른 사진만 받을 수 있어요."])]);
}
