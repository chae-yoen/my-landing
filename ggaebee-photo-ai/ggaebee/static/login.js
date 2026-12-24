document.documentElement.dataset.theme = localStorage.getItem("theme") === "light" ? "light" : "dark";
const $ = (s) => document.querySelector(s), form = $("#login"), msg = $("#msg");
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const b = $("#login button");
  b.disabled = true; msg.textContent = "";
  try {
    const r = await fetch("/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: $("#pw").value }) });
    if (r.ok) { location.replace("/" + location.search); return; }
    msg.textContent = (await r.json().catch(() => ({}))).error || "로그인하지 못했어요.";
    $("#pw").select();
  } catch { msg.textContent = "서버에 연결할 수 없어요. 잠시 뒤에 다시 해 주세요."; }
  b.disabled = false;
});
