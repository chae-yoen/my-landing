// 서버로 쓸 때: 만든 파일을 PC와 폰에서 받기, PC 도우미 연결
import { act, api, dialog, h, saveBlob, toast } from "./util.js";

const ago = (now, t) => (!t ? "아직 연결된 적 없음" : now - t < 90 ? "지금 연결돼 있음" : `마지막 연결 ${new Date(t * 1000).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" })}`);
export const live = (now, d) => d.seen && now - d.seen < 90;

/** 만든 묶음을 받는 곳. PC 도우미가 받아 가면 저절로 바뀐다. */
export function deliveryBox(r) {
  const note = h("p", { className: "hint" }, "PC 도우미를 확인하는 중이에요.");
  const box = h("div", { className: "live" }, note, h("div", { className: "row" }, h("a", { className: "btn", href: `/api/deliveries/${r.delivery}/zip` }, "압축 파일로 받기"),
    h("button", { type: "button", onclick: act(pcDialog) }, "PC 연결")));
  const tick = async () => {
    if (box.isConnected || !box.dataset.seen) {
      box.dataset.seen = "1";
      try {
        const c = await api("/cloud"), d = c.deliveries.find((x) => x.id === r.delivery), on = c.devices.some((x) => live(c.now, x));
        note.className = d?.taken ? "ok-t" : on || !c.devices.length ? "hint" : "warn";
        note.textContent = d?.taken ? `PC로 보냈어요: ${d.place}` : on ? "PC 도우미가 받는 중이에요. 조금만 기다려 주세요."
          : c.devices.length ? "PC가 꺼져 있어요. PC를 켜면 저절로 받아요." : "PC 도우미를 설치하면 이 폴더가 PC로 저절로 들어와요. 지금은 압축 파일로 받아 주세요.";
        if (d?.taken) return;
      } catch { /* 다음 차례에 다시 */ }
      setTimeout(tick, 3000);
    }
  };
  setTimeout(tick, 300);
  return box;
}

export async function pcDialog() {
  const box = h("div", { className: "live" });
  let stop = false, last = "";
  const draw = async () => {
    const c = await api("/cloud"), sig = JSON.stringify([c.devices.map((d) => [d.id, live(c.now, d)]), c.deliveries]);
    if (sig === last) return;
    last = sig;
    box.replaceChildren(
      h("p", {}, "PC 도우미를 한 번 설치해 두면, 폰이나 다른 곳에서 '라이트룸으로 보내기'를 눌러도 전달 폴더가 내 PC로 저절로 들어와요. 창 없이 뒤에서 돌고, PC를 켜면 같이 켜져요."),
      c.devices.length ? h("table", {}, h("tbody", {}, c.devices.map((d) => h("tr", {}, h("td", {}, h("b", {}, d.name), h("br"), h("small", { className: live(c.now, d) ? "ok-t" : "hint" }, ago(c.now, d.seen))),
        h("td", { className: "nowrap" }, h("button", { type: "button", className: "small", onclick: act(async () => { await api(`/devices/${d.id}`, { method: "DELETE" }); await draw(); }) }, "연결 끊기")))))) : "",
      h("div", { className: "row" }, h("button", { type: "button", className: c.devices.length ? "" : "primary", onclick: act(async () => {
        saveBlob(await api("/devices", { method: "POST", json: { name: `PC (${new Date().toLocaleDateString("ko-KR")})` }, blob: true }), "ggaebee-helper.zip");
        toast("받은 압축 파일을 전부 풀고 install.bat을 더블클릭해 주세요."); await draw();
      }) }, c.devices.length ? "다른 PC에 설치하기" : "PC 도우미 받기 (Windows)")),
      h("ol", {}, ["사진을 정리하는 PC에서 이 화면을 열고 위 버튼을 눌러요.", "받은 ggaebee-helper.zip의 압축을 전부 풀어요.", "install.bat을 더블클릭하고 '설치했어요'가 나오면 창을 닫아요."].map((t) => h("li", {}, t))),
      h("p", { className: "hint" }, "받은 폴더는 PC '사진' 폴더의 GGAEBEE PHOTO AI에 쌓여요. 도우미는 사진과 XMP 파일만 받고, PC에 있는 다른 파일은 보내지 않아요. 받은 압축 파일에는 내 서버의 열쇠가 들어 있으니 다른 사람에게 보내지 마세요."),
      c.deliveries.length ? h("div", {}, h("h3", {}, "최근에 만든 파일"), h("div", { className: "scroll" }, h("table", {}, h("tbody", {}, c.deliveries.map((d) => h("tr", {}, h("td", { className: "break" }, d.folder), h("td", { className: "nowrap" }, d.gone ? "서버에서 정리함" : d.taken ? "PC가 받음" : "대기"),
        h("td", { className: "nowrap" }, d.gone ? "" : h("a", { href: `/api/deliveries/${d.id}/zip` }, "받기")))))))) : "");
  };
  await draw();
  const timer = setInterval(() => !stop && draw().catch(() => {}), 3000);
  await dialog("PC 연결", box);
  stop = true; clearInterval(timer);
}
