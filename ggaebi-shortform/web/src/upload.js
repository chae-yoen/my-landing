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

/**
 * 여러 파일을 조각으로 나눠 동시에 올리고, 서버 처리(변환·분석)가 끝날 때까지 기다림
 * onProgress({ phase, done, total, bytesPerSec, etaSec, file })
 */
export async function uploadChunked(projectId, files, onProgress) {
  const lock = await keepAwake();
  const relock = () => { if (document.visibilityState === 'visible') keepAwake(); };
  document.addEventListener('visibilitychange', relock);
  try {
    // 1) 사진 줄이기
    const prepared = [];
    for (let i = 0; i < files.length; i++) {
      onProgress?.({ phase: 'shrink', done: i, total: files.length, file: files[i].name });
      prepared.push(await shrinkPhoto(files[i]));
    }
    const before = files.reduce((a, f) => a + f.size, 0), after = prepared.reduce((a, f) => a + f.size, 0);

    // 2) 조각 목록 만들기
    const tasks = [];
    const uploads = [];
    for (const f of prepared) {
      try {
        const u = await api.post(`/api/projects/${projectId}/upload/init`, { name: f.name, size: f.size });
        uploads.push({ file: f, ...u, sent: 0 });
        for (let i = 0; i < u.chunks; i++) tasks.push({ up: uploads[uploads.length - 1], index: i });
      } catch (e) { uploads.push({ file: f, error: e.message }); }
    }
    const totalBytes = uploads.reduce((a, u) => a + (u.error ? 0 : u.file.size), 0) || 1;
    let sentBytes = 0;
    const t0 = Date.now();
    const report = (name) => {
      const sec = (Date.now() - t0) / 1000;
      const bps = sec > 0.5 ? sentBytes / sec : 0;
      onProgress?.({ phase: 'upload', done: sentBytes, total: totalBytes, bytesPerSec: bps, etaSec: bps ? (totalBytes - sentBytes) / bps : null, file: name, saved: before - after });
    };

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
          try {
            const r = await fetch(`/api/projects/${projectId}/upload/${t.up.uploadId}/${t.index}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: part });
            if (r.status === 401) { window.location.href = '/login'; throw new Error('로그인이 필요해요'); }
            ok = r.ok;
          } catch { ok = false; }
        }
        if (!ok) { t.up.error = '인터넷 연결이 불안정해서 올리지 못했어요'; continue; }
        sentBytes += part.size;
        report(t.up.file.name);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, tasks.length || 1) }, worker));

    // 4) 서버에서 합치고 처리 (동영상 변환은 시간이 걸려서 작업으로 기다림)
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
