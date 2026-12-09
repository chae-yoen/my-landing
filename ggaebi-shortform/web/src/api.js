import { useEffect, useRef, useState } from 'react';

async function handle(res) {
  const ct = res.headers.get('content-type') || '';
  const body = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    // 인터넷 주소로 들어왔는데 로그인이 풀린 경우 → 로그인 화면으로
    if (res.status === 401 && body?.code === 'AUTH_REQUIRED') {
      window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.hash)}`;
    }
    const err = new Error(body?.error || `요청 실패 (${res.status})`);
    err.code = body?.code;
    err.detail = body?.detail;
    err.status = res.status;
    throw err;
  }
  return body;
}

export const api = {
  get: (url) => fetch(url).then(handle),
  post: (url, data) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data || {}) }).then(handle),
  put: (url, data) => fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data || {}) }).then(handle),
  patch: (url, data) => fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data || {}) }).then(handle),
  del: (url) => fetch(url, { method: 'DELETE' }).then(handle),
};

/** 업로드 진행률이 필요한 multipart 전송 */
export function upload(url, files, fields = {}, onProgress, fieldName = 'files') {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    for (const f of files) fd.append(fieldName, f, f.name);
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let body;
      try { body = JSON.parse(xhr.responseText); } catch { body = xhr.responseText; }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body);
      else {
        if (xhr.status === 413) {
          reject(new Error('파일이 너무 커서 인터넷 주소로는 올릴 수 없어요 (무료 터널은 한 번에 100MB까지). 이 PC에서 직접 올리거나 영상을 줄여 주세요.'));
          return;
        }
        const err = new Error(body?.error || `업로드 실패 (${xhr.status})`);
        err.code = body?.code;
        reject(err);
      }
    };
    xhr.onerror = () => reject(new Error('업로드 중 네트워크 오류'));
    xhr.send(fd);
  });
}

/**
 * 작업 진행 상태 폴링.
 * 휴대폰에서 다른 앱을 쓰는 동안 인터넷 요청이 잠깐 실패해도 작업은 서버에서 계속되니까 실패로 치지 않고,
 * 화면으로 돌아오거나 인터넷이 다시 연결되면 바로 이어서 확인해요.
 */
export function waitJob(jobId, onUpdate) {
  return new Promise((resolve, reject) => {
    let timer = null, fails = 0, stopped = false;
    const again = (ms) => { clearTimeout(timer); timer = setTimeout(tick, ms); };
    const wake = () => { if (document.visibilityState === 'visible') again(50); };
    const stop = () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', wake); window.removeEventListener('online', wake); };
    async function tick() {
      if (stopped) return;
      try {
        const j = await api.get(`/api/jobs/${jobId}`);
        fails = 0;
        onUpdate?.(j);
        if (j.status === 'done') { stop(); return resolve(j); }
        if (j.status === 'error' || j.status === 'cancelled') {
          stop();
          const e = new Error(j.error || '작업 실패');
          e.cancelled = j.status === 'cancelled';
          return reject(e);
        }
        again(document.visibilityState === 'visible' ? 700 : 5000);
      } catch (e) {
        // 404(서버 재시작으로 작업 기록이 없어짐)·로그인 만료는 진짜 실패, 그 밖의 연결 오류는 잠시 뒤 다시
        if (e.status === 404 || e.status === 401 || (e.status && e.status < 500 && ++fails > 3)) { stop(); return reject(e); }
        again(Math.min(15000, 1000 * 2 ** Math.min(4, fails++)));
      }
    }
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    tick();
  });
}

export function useAsync(fn, deps = []) {
  const [state, setState] = useState({ loading: true, data: null, error: null });
  const n = useRef(0);
  const reload = () => {
    const my = ++n.current;
    setState((s) => ({ ...s, loading: true }));
    return Promise.resolve(fn()).then(
      (data) => my === n.current && setState({ loading: false, data, error: null }),
      (error) => my === n.current && setState({ loading: false, data: null, error }),
    );
  };
  useEffect(() => { reload(); }, deps); // eslint-disable-line
  return { ...state, reload, setData: (d) => setState((s) => ({ ...s, data: typeof d === 'function' ? d(s.data) : d })) };
}

export function fileUrl(projectId, rel, download) {
  if (!rel) return '';
  return `/files/${projectId}/${rel.split('/').map(encodeURIComponent).join('/')}${download ? '?download=1' : ''}`;
}

export function fmtTime(s) {
  if (s == null || !Number.isFinite(s)) return '-';
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(1).padStart(4, '0')}`;
}

export function fmtBytes(b) {
  if (!b) return '0B';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(i ? 1 : 0)}${u[i]}`;
}

export function fmtDate(s) {
  if (!s) return '';
  const d = new Date(s);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export async function copyText(t) {
  try {
    await navigator.clipboard.writeText(t);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = t;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    return true;
  }
}

/** 이 PC가 아닌 곳(인터넷 주소·다른 기기)에서 열었는지 */
export const isRemoteView = () => { const h = window.location.hostname; return !(['localhost', '127.0.0.1', '[::1]'].includes(h) || h.endsWith('.localhost')); };

/** 클립보드 복사 (휴대폰에선 공유 시트) */
export async function shareOrCopy(url, title) {
  try {
    if (navigator.share && /Android|iPhone|iPad/i.test(navigator.userAgent)) { await navigator.share({ title, url }); return 'shared'; }
  } catch { /* 취소 */ }
  try { await navigator.clipboard.writeText(url); return 'copied'; } catch { /* http에서는 막힐 수 있음 */ }
  window.prompt('이 주소를 복사해 주세요', url);
  return 'prompt';
}

/** 다른 기기(휴대폰)에서 열 수 있는 인터넷 주소 준비: 꺼져 있으면 켜고(처음엔 연결 프로그램 설치) 주소를 돌려줌 */
export async function ensurePublic() {
  if (isRemoteView()) return { url: window.location.origin, passwordSet: true };
  return api.post('/api/access/public', {});
}
