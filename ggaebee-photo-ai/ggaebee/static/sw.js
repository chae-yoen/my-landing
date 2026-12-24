// 폰의 [공유]로 받은 사진을 잠깐 맡아 두는 일만 한다. 화면이 열리면 main.js가 꺼내서 올린다.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "POST" || new URL(e.request.url).pathname !== "/share") return;
  e.respondWith((async () => {
    try {
      const files = (await e.request.formData()).getAll("photos").filter((f) => f instanceof File && f.size);
      const box = await caches.open("shared"), batch = Date.now();
      for (const [i, f] of files.entries()) {
        await box.put(`/shared/${batch}/${String(i).padStart(4, "0")}`, new Response(f, { headers: { "Content-Type": f.type || "application/octet-stream", "X-Name": encodeURIComponent(f.name) } }));
      }
      return Response.redirect(files.length ? "/?shared=ok" : "/?shared=none", 303);
    } catch { return Response.redirect("/?shared=fail", 303); }
  })());
});
