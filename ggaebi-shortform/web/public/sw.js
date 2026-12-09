// 깨비 숏폼 서비스 워커
// 1) 백그라운드 업로드: 휴대폰에서 다른 앱으로 넘어가거나 화면을 꺼도 사진·영상 올리기를 이어서 해요
//    (안드로이드 크롬·삼성 인터넷. 페이지가 고른 파일을 IndexedDB 대기열에 넣으면 여기서 조각으로 올림.
//     중간에 끊기면 '백그라운드 동기화'로 브라우저가 나중에 다시 깨워 주고, 서버가 받은 조각부터 이어서)
// 2) 휴대폰 알림: 영상이 다 만들어지면 서버가 보내는 알림을 띄우고, 누르면 결과 화면으로
// 화면 파일을 캐시하지 않아요(업데이트가 바로 반영되게).

const DB = 'ggaebi-upload';
const STORE = 'queue';
const PARALLEL = 4;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// ---------- IndexedDB 대기열 ----------
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
function openDb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'uploadId' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function withStore(mode, fn) {
  const db = await openDb();
  try { return await req(fn(db.transaction(STORE, mode).objectStore(STORE))); } finally { db.close(); }
}
const allItems = () => withStore('readonly', (s) => s.getAll());
const putItem = (v) => withStore('readwrite', (s) => s.put(v));

// ---------- 업로드 ----------
const bc = new BroadcastChannel('ggaebi-upload');
const say = (m) => { try { bc.postMessage(m); } catch { /* */ } };
let running = null;
function runQueue() {
  if (!running) running = processQueue().finally(() => { running = null; });
  return running;
}

class Offline extends Error {}
async function call(url, opts) {
  let r;
  try { r = await fetch(url, { credentials: 'same-origin', ...opts }); } catch { throw new Offline('인터넷 연결 끊김'); }
  if (r.status === 401) { say({ type: 'auth' }); throw new Offline('로그인이 필요해요'); }
  return r;
}

// 사진 줄이기 (긴 변 3072px JPEG — 영상은 1080×1920이라 확대·패닝까지 해도 화질 차이 없음). 못 하면 원본 그대로
const MAX_SIDE = 3072;
async function shrinkPhoto(file, name) {
  if (!/^image\//.test(file.type) && !/\.(jpe?g|png|webp|heic|heif)$/i.test(name)) return { file, name };
  if (/gif|svg/.test(file.type) || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return { file, name };
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const long = Math.max(bmp.width, bmp.height);
    if (long <= MAX_SIDE && file.size < 1.5 * 1024 * 1024 && /jpe?g/i.test(file.type)) { bmp.close?.(); return { file, name }; }
    const k = Math.min(1, MAX_SIDE / long);
    const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
    if (!blob || blob.size >= file.size) return { file, name };
    return { file: blob, name: name.replace(/\.(heic|heif|png|webp|jpe?g)$/i, '') + '.jpg' };
  } catch {
    return { file, name }; // 못 여는 형식(일부 HEIC)은 원본 그대로 → 서버가 변환
  }
}

/** 방금 고른 파일(raw): 줄이고 → 서버에 업로드 등록 → 올릴 대기열(pending)로 */
async function prepareRaw() {
  const raws = (await allItems()).filter((it) => it.status === 'raw' && it.blob);
  for (let i = 0; i < raws.length; i++) {
    const it = raws[i];
    say({ type: 'shrink', projectId: it.projectId, done: i, total: raws.length, name: it.name });
    const { file, name } = await shrinkPhoto(it.blob, it.name);
    const r = await call(`/api/projects/${it.projectId}/upload/init`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, size: file.size, expectId: it.expectId }) });
    const u = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (r.status >= 500) throw new Offline(u.error || `서버 오류 ${r.status}`);
      await putItem({ ...it, blob: null, status: 'error', error: u.error || '올리지 못했어요' });
      say({ type: 'item', expectId: it.expectId, projectId: it.projectId, status: 'error', error: u.error });
      continue;
    }
    await withStore('readwrite', (s) => s.delete(it.uploadId));
    await putItem({ uploadId: u.uploadId, expectId: it.expectId, projectId: it.projectId, name, size: file.size, chunkSize: u.chunkSize, chunks: u.chunks, blob: file, status: 'pending', createdAt: it.createdAt, saved: Math.max(0, it.blob.size - file.size) });
  }
}

async function processQueue() {
  await prepareRaw();
  const items = (await allItems()).filter((it) => it.status === 'pending' && it.blob);
  if (!items.length) { say({ type: 'idle' }); return; }
  const saved = {};
  for (const it of items) saved[it.projectId] = (saved[it.projectId] || 0) + (it.saved || 0);
  // 서버가 이미 받은 조각은 건너뜀 (이어 올리기)
  const tasks = [];
  const prog = {}; // projectId → { sent, total }
  for (const it of items) {
    const r = await call(`/api/projects/${it.projectId}/upload/${it.uploadId}`);
    const st = await r.json().catch(() => ({}));
    const pp = (prog[it.projectId] ||= { sent: 0, total: 0 });
    pp.total += it.size;
    if (r.status === 404) { await putItem({ ...it, blob: null, status: 'error', error: st.error || '업로드 기록이 없어요. 다시 올려 주세요.' }); say({ type: 'item', expectId: it.expectId, projectId: it.projectId, status: 'error', error: st.error }); continue; }
    if (!r.ok) throw new Offline(st.error || `서버 오류 ${r.status}`);
    if (st.done) { await markUploaded(it, st.jobId); pp.sent += it.size; continue; }
    pp.sent += it.size - st.missing.reduce((a, i) => a + Math.min(it.chunkSize, it.size - i * it.chunkSize), 0);
    for (const index of st.missing) tasks.push({ it, index });
  }
  const report = (projectId) => say({ type: 'progress', projectId, ...prog[projectId], saved: saved[projectId] || 0 });
  Object.keys(prog).forEach(report);
  let next = 0;
  let offline = null;
  const worker = async () => {
    while (next < tasks.length && !offline) {
      const { it, index } = tasks[next++];
      const start = index * it.chunkSize;
      const part = it.blob.slice(start, Math.min(it.size, start + it.chunkSize));
      let r = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        if (attempt) await new Promise((res) => setTimeout(res, 1000 * 2 ** attempt));
        try {
          r = await call(`/api/projects/${it.projectId}/upload/${it.uploadId}/${index}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: part });
          if (r.ok) break;
        } catch (e) { if (e instanceof Offline && !navigator.onLine) { offline = e; return; } r = null; }
      }
      if (!r?.ok) { offline = new Offline('조각을 올리지 못했어요'); return; }
      prog[it.projectId].sent += part.size;
      report(it.projectId);
      const body = await r.json().catch(() => ({}));
      if (body.jobId) await markUploaded(it, body.jobId); // 마지막 조각 → 서버가 알아서 합치고 처리 시작
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, tasks.length || 1) }, worker));
  if (offline) throw offline; // 실패를 알려야 브라우저가 '백그라운드 동기화'로 나중에 다시 깨워 줌
  // 다 보냈는데 마무리가 안 된 파일(서버가 재시작된 경우 등)은 한 번 더 확인
  const left = (await allItems()).filter((it) => it.status === 'pending' && it.blob);
  if (left.length) {
    for (const it of left) {
      const r = await call(`/api/projects/${it.projectId}/upload/${it.uploadId}/finish`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.id) await markUploaded(it, j.id);
    }
  }
  say({ type: 'idle' });
}

async function markUploaded(it, jobId) {
  // 서버에 다 올라갔으니 휴대폰 저장공간에서 파일은 지움 (기록만 남김)
  await putItem({ ...it, blob: null, status: 'uploaded', jobId, uploadedAt: Date.now() });
  say({ type: 'item', expectId: it.expectId, projectId: it.projectId, status: 'uploaded', jobId });
}

self.addEventListener('message', (e) => {
  if (e.data?.type === 'upload-run') e.waitUntil(runQueue().catch(() => {}));
});
self.addEventListener('sync', (e) => {
  if (e.tag === 'ggaebi-upload') e.waitUntil(runQueue());
});

// ---------- 휴대폰 알림 ----------
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data?.json() || {}; } catch { d = { body: e.data?.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || '🎬 깨비 숏폼', {
    body: d.body || '', tag: d.tag, renotify: true, icon: '/icon-192.png', badge: '/icon-192.png', data: { url: d.url || '/' },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin) {
        await w.focus();
        try { await w.navigate(url); } catch { w.postMessage({ type: 'open', url }); }
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
