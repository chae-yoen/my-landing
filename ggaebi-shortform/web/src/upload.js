// 휴대폰·인터넷 주소에서 빠르게 올리기
// - 사진: 올리기 전에 휴대폰에서 긴 변 3072px로 줄임 (영상은 1080×1920이라 패닝·확대까지 해도 약 2800px면 충분 → 화질 차이 없음)
// - 큰 파일(동영상)은 8MB 조각으로 나눠 4개씩 동시에 올리고, 실패한 조각만 다시 보냄 (무료 터널의 100MB 제한도 없어짐)
// - 올리는 동안 화면이 꺼지지 않게 (꺼지면 휴대폰이 업로드를 멈춤)
import { api, waitJob } from './api.js';

const MAX_SIDE = 3072;
const QUALITY = 0.9;
const PARALLEL = 4;

/** 사진을 긴 변 3072px JPEG로 (이미 작으면 그대로). 실패하면 원본 그대로 */
export async function shrinkPhoto(file) {
  if (!/^image\//.test(file.type) && !/\.(jpe?g|png|webp|heic|heif)$/i.test(file.name)) return file;
  if (/gif|svg/.test(file.type)) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const long = Math.max(bmp.width, bmp.height);
    if (long <= MAX_SIDE && file.size < 1.5 * 1024 * 1024 && /jpe?g/i.test(file.type)) { bmp.close?.(); return file; }
    const k = Math.min(1, MAX_SIDE / long);
    const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const blob = canvas.convertToBlob ? await canvas.convertToBlob({ type: 'image/jpeg', quality: QUALITY }) : await new Promise((r) => canvas.toBlob(r, 'image/jpeg', QUALITY));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.(heic|heif|png|webp|jpe?g)$/i, '') + '.jpg', { type: 'image/jpeg', lastModified: file.lastModified });
  } catch {
    return file; // 브라우저가 못 여는 형식(예: 일부 HEIC)은 원본 그대로 → 서버가 변환
  }
}

async function keepAwake() {
  try { return await navigator.wakeLock?.request('screen'); } catch { return null; }
}

// ---------------- 백그라운드 업로드 (서비스 워커) ----------------
// 안드로이드 크롬·삼성 인터넷: 파일을 IndexedDB 대기열에 넣고 서비스 워커가 올림 → 다른 앱을 써도, 앱을 닫아도 이어서 올라감
// 아이폰 사파리는 앱이 뒤로 가면 서비스 워커도 멈춰서, 화면 안에서 올리고 돌아오면 이어서 올림
const DB = 'ggaebi-upload';
const STORE = 'queue';
const idbReq = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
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
  try { return await idbReq(fn(db.transaction(STORE, mode).objectStore(STORE))); } finally { db.close(); }
}
const allItems = () => withStore('readonly', (s) => s.getAll()).catch(() => []);

export function backgroundUploadSupported() {
  return typeof window !== 'undefined' && window.isSecureContext && 'serviceWorker' in navigator && 'indexedDB' in window && 'BroadcastChannel' in window;
}

let regPromise = null;
/** 서비스 워커 등록 (앱 시작할 때 한 번) */
export function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return Promise.resolve(null);
  if (!regPromise) {
    regPromise = navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).catch(() => null);
    // 다 올라간 지 오래된 기록 정리 (파일은 이미 지워져 있고 기록만 남은 것)
    allItems().then((items) => Promise.all(items.filter((it) => (it.status === 'uploaded' || it.status === 'error') && Date.now() - (it.uploadedAt || it.createdAt || 0) > 30 * 60e3)
      .map((it) => withStore('readwrite', (st) => st.delete(it.uploadId))))).catch(() => {});
  }
  return regPromise;
}

async function kick() {
  const reg = await registerServiceWorker();
  if (!reg) return false;
  (navigator.serviceWorker.controller || reg.active)?.postMessage({ type: 'upload-run' });
  try { await reg.sync?.register('ggaebi-upload'); } catch { /* 권한 없음 → 메시지만 */ }
  return true;
}

/** 이 프로젝트에서 아직 안 끝난 백그라운드 업로드 (앱을 다시 열었을 때 이어서 보여주기용) */
export async function pendingBackgroundUploads(projectId) {
  if (!backgroundUploadSupported()) return [];
  return (await allItems()).filter((it) => it.projectId === projectId && it.status !== 'done');
}

/**
 * 대기열의 파일이 다 올라가고 서버 처리까지 끝날 때까지 기다림 (진행률 표시).
 * 앱이 꺼졌다 다시 켜져도 이걸 다시 부르면 이어서 보여줘요.
 */
export async function watchBackgroundUploads(projectId, onProgress) {
  const ids = new Set((await pendingBackgroundUploads(projectId)).map((it) => it.expectId || it.uploadId));
  if (!ids.size) return { added: [], errors: [] };
  const bc = new BroadcastChannel('ggaebi-upload');
  const added = [], errors = [];
  const waiting = new Map(); // uploadId → promise(서버 처리)
  let lastMsg = Date.now();
  const wake = () => { if (document.visibilityState === 'visible' && navigator.onLine) kick(); };
  try {
    await new Promise((resolveAll) => {
      let finished = false, timer = null;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearInterval(timer);
        document.removeEventListener('visibilitychange', wake);
        window.removeEventListener('online', wake);
        resolveAll();
      };
      const check = async () => {
        const items = (await allItems()).filter((it) => ids.has(it.expectId || it.uploadId));
        for (const it of items) {
          if (it.status === 'uploaded' && it.jobId && !waiting.has(it.uploadId)) {
            waiting.set(it.uploadId, waitJob(it.jobId).then((j) => { added.push(...(j.result?.added || [])); }, (e) => { if (e.status !== 404) errors.push({ name: it.name, error: e.message }); })
              .finally(() => withStore('readwrite', (s) => s.delete(it.uploadId)).catch(() => {})));
          }
          if (it.status === 'error' && !waiting.has(it.uploadId)) {
            errors.push({ name: it.name, error: it.error || '올리지 못했어요' });
            waiting.set(it.uploadId, withStore('readwrite', (s) => s.delete(it.uploadId)).catch(() => {}));
          }
        }
        const left = items.filter((it) => it.status === 'pending' || it.status === 'raw').length;
        if (!left) finish();
        else onProgress?.({ phase: 'upload-bg', left, total: ids.size });
      };
      bc.onmessage = (e) => {
        const m = e.data || {};
        lastMsg = Date.now();
        if (m.type === 'progress' && m.projectId === projectId) onProgress?.({ phase: 'upload', done: m.sent, total: m.total || 1, saved: m.saved, background: true });
        if (m.type === 'shrink' && m.projectId === projectId) onProgress?.({ phase: 'shrink', done: m.done, total: m.total, file: m.name, background: true });
        if (m.type === 'item' || m.type === 'idle') check();
        if (m.type === 'auth') window.location.href = '/login';
      };
      // 서비스 워커가 멈췄을 수 있으니(휴대폰이 꺼 버림) 가끔 다시 깨움
      timer = setInterval(() => { check(); if (Date.now() - lastMsg > 12000) { lastMsg = Date.now(); wake(); } }, 3000);
      document.addEventListener('visibilitychange', wake);
      window.addEventListener('online', wake);
      check();
      kick();
    });
    onProgress?.({ phase: 'process', done: 0, total: waiting.size });
    await Promise.all(waiting.values());
    return { added, errors };
  } finally { bc.close(); }
}

/** 고른 파일을 그대로(줄이기 전) 백그라운드 대기열에 넣음 → 줄이기·올리기는 서비스 워커가. 실패하면 null → 화면 안에서 올리기 */
async function enqueueBackground(projectId, files, expectIds) {
  if (!backgroundUploadSupported()) return null;
  const reg = await registerServiceWorker();
  if (!reg) return null;
  let count = 0;
  for (let i = 0; i < files.length; i++) {
    try {
      await withStore('readwrite', (s) => s.put({ uploadId: expectIds[i], expectId: expectIds[i], projectId, name: files[i].name, size: files[i].size, blob: files[i], status: 'raw', createdAt: Date.now() }));
      count++;
    } catch {
      if (!count) return null; // 저장 공간 부족 등 → 예전 방식으로
      throw new Error('휴대폰 저장 공간이 부족해요');
    }
  }
  return {};
}

/**
 * 여러 파일을 조각으로 나눠 동시에 올리고, 서버 처리(변환·분석)가 끝날 때까지 기다림
 * onProgress({ phase, done, total, bytesPerSec, etaSec, file })
 */
export async function uploadChunked(projectId, files, onProgress) {
  const lock = await keepAwake();
  const relock = () => { if (document.visibilityState === 'visible') keepAwake(); };
  document.addEventListener('visibilitychange', relock);
  try {
    // 0) 서버에 '이만큼 올라올 거예요' 먼저 알림 → [영상 만들기]를 먼저 눌러도 다 올라올 때까지 기다려 줌
    const expectIds = files.map(() => `ex_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);
    await api.post(`/api/projects/${projectId}/upload/expect`, { ids: expectIds }).catch(() => {});

    // 1) 백그라운드로 올릴 수 있으면 고른 파일을 바로 대기열에 넣고 서비스 워커에게 맡김
    //    (사진 줄이기도 거기서 → 고르자마자 다른 앱으로 가도 됨)
    const bg = await enqueueBackground(projectId, files, expectIds).catch(() => null);
    if (bg) {
      let t0 = null;
      const r = await watchBackgroundUploads(projectId, (s) => {
        if (s.phase === 'upload') {
          t0 ||= Date.now();
          const sec = (Date.now() - t0) / 1000, bps = sec > 0.5 ? s.done / sec : 0;
          onProgress?.({ ...s, bytesPerSec: bps, etaSec: bps ? (s.total - s.done) / bps : null });
        } else onProgress?.(s);
      });
      const project = await api.get(`/api/projects/${projectId}`);
      return { project, added: r.added, errors: r.errors, background: true };
    }

    // 1-1) 서비스 워커를 못 쓰는 브라우저: 화면 안에서 줄이고 올림
    const prepared = [];
    for (let i = 0; i < files.length; i++) {
      onProgress?.({ phase: 'shrink', done: i, total: files.length, file: files[i].name });
      prepared.push(await shrinkPhoto(files[i]));
    }
    const before = files.reduce((a, f) => a + f.size, 0), after = prepared.reduce((a, f) => a + f.size, 0);

    // 2) 조각 목록 만들기
    const tasks = [];
    const uploads = [];
    for (const [k, f] of prepared.entries()) {
      try {
        const u = await api.post(`/api/projects/${projectId}/upload/init`, { name: f.name, size: f.size, expectId: expectIds[k] });
        uploads.push({ file: f, ...u, sent: 0 });
        for (let i = 0; i < u.chunks; i++) tasks.push({ up: uploads[uploads.length - 1], index: i });
      } catch (e) {
        uploads.push({ file: f, error: e.message });
        api.post(`/api/projects/${projectId}/upload/expect`, { cancel: [expectIds[k]] }).catch(() => {});
      }
    }
    const totalBytes = uploads.reduce((a, u) => a + (u.error ? 0 : u.file.size), 0) || 1;
    let sentBytes = 0;
    const t0 = Date.now();
    const report = (name) => {
      const sec = (Date.now() - t0) / 1000;
      const bps = sec > 0.5 ? sentBytes / sec : 0;
      onProgress?.({ phase: 'upload', done: sentBytes, total: totalBytes, bytesPerSec: bps, etaSec: bps ? (totalBytes - sentBytes) / bps : null, file: name, saved: before - after });
    };
    // 화면이 꺼졌거나(다른 앱) 인터넷이 끊긴 동안은 실패로 치지 않고, 돌아오면 이어서
    const resumable = () => new Promise((r) => {
      if (document.visibilityState === 'visible' && navigator.onLine) return r();
      const go = () => { if (document.visibilityState === 'visible' && navigator.onLine) { document.removeEventListener('visibilitychange', go); window.removeEventListener('online', go); r(); } };
      document.addEventListener('visibilitychange', go);
      window.addEventListener('online', go);
    });

    // 3) 4개씩 동시에, 실패하면 최대 4번 다시
    let next = 0;
    const worker = async () => {
      while (next < tasks.length) {
        const t = tasks[next++];
        if (t.up.error) continue;
        const start = t.index * t.up.chunkSize;
        const part = t.up.file.slice(start, Math.min(t.up.file.size, start + t.up.chunkSize));
        let ok = false;
        for (let attempt = 0; attempt < 5 && !ok; attempt++) {
          if (attempt) await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
          await resumable();
          try {
            const r = await fetch(`/api/projects/${projectId}/upload/${t.up.uploadId}/${t.index}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: part });
            if (r.status === 401) { window.location.href = '/login'; throw new Error('로그인이 필요해요'); }
            ok = r.ok;
          } catch { ok = false; if (document.visibilityState !== 'visible' || !navigator.onLine) attempt--; }
        }
        if (!ok) { t.up.error = '인터넷 연결이 불안정해서 올리지 못했어요'; continue; }
        sentBytes += part.size;
        report(t.up.file.name);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, tasks.length || 1) }, worker));

    // 4) 서버에서 합치고 처리 (마지막 조각이 오면 서버가 알아서 시작 — 여기선 그 작업을 기다림)
    onProgress?.({ phase: 'process', done: 0, total: uploads.length });
    const added = [], errors = [];
    let doneCount = 0;
    await Promise.all(uploads.map(async (u) => {
      if (u.error) { errors.push({ name: u.file.name, error: u.error }); return; }
      try {
        const job = await api.post(`/api/projects/${projectId}/upload/${u.uploadId}/finish`, {});
        const j = await waitJob(job.id);
        added.push(...(j.result?.added || []));
      } catch (e) { errors.push({ name: u.file.name, error: e.message }); }
      doneCount++;
      onProgress?.({ phase: 'process', done: doneCount, total: uploads.length });
    }));
    const project = await api.get(`/api/projects/${projectId}`);
    return { project, added, errors, savedBytes: before - after };
  } finally {
    document.removeEventListener('visibilitychange', relock);
    try { await lock?.release(); } catch { /* */ }
  }
}
