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

// ---- 다른 앱으로 넘어가도 요청 결과를 잃지 않기 ----
// 저장·생성 요청마다 ID를 붙여 보내요. 휴대폰이 요청 도중 멈춰서(다른 앱 사용·화면 꺼짐) 연결이 끊기거나 응답이 안 오면,
// 서버는 그대로 끝까지 처리해 두고, 화면으로 돌아왔을 때 그 ID로 결과를 받아 와요. (요청을 다시 보내지 않아서 두 번 실행되지 않음)
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 서버에 보관된 결과를 받아 옴. 아직 처리 중이면 끝날 때까지 기다림.
 * 반환: 결과 / null(서버가 이 요청을 받은 적 없음). 화면이 보이는데 서버에 계속 연결이 안 되면 오류.
 */
async function fetchResult(id) {
  for (let fails = 0; ;) {
    let r;
    try {
      r = await fetch(`/api/bg/${id}`);
    } catch (e) {
      if (document.visibilityState === 'visible' && ++fails > 5) throw new Error('서버에 연결할 수 없어요. 인터넷 연결을 확인해 주세요.');
      await sleep(Math.min(10000, 1000 * 2 ** Math.min(3, fails)));
      continue;
    }
    if (r.status === 404) return null;
    if (!r.ok) return handle(r);
    const x = await r.json();
    if (x.status === 'done') return handle(new Response(JSON.stringify(x.body ?? null), { status: x.code || 200, headers: { 'content-type': 'application/json' } }));
    await sleep(document.visibilityState === 'visible' ? 800 : 4000);
  }
}

function send(method, url, data) {
  const id = newId();
  const init = { method, headers: { 'x-bg-id': id } };
  if (data !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(data || {}); }
  // 크기가 작은 요청은 keepalive: 누르자마자 다른 앱으로 가서 페이지가 멈춰도 브라우저가 끝까지 보내 줌 (브라우저 한도 64KB)
  if (!init.body || new TextEncoder().encode(init.body).length < 60000) init.keepalive = true;
  return new Promise((resolve, reject) => {
    let settled = false, wasHidden = document.visibilityState === 'hidden', fetchFailed = null, checking = false, since = 0;
    const done = (fn, v) => { if (settled) return; settled = true; document.removeEventListener('visibilitychange', onVis); fn(v); };
    // 보관된 결과 확인: 서버가 받았으면 그 결과를, 못 받았으면(연결이 끊겨 실패한 경우만) 오류
    const check = async () => {
      if (checking || settled) return;
      checking = true;
      try {
        const v = await fetchResult(id);
        if (v !== null) return done(resolve, v);
        if (fetchFailed) return done(reject, fetchFailed);
        // 원래 요청이 아직 가는 중일 수 있음 → 조금 더 기다렸다가 다시 확인 (화면이 보이는 채로 45초 넘게 응답이 없으면 포기)
        if (document.visibilityState === 'visible') {
          since = since || Date.now();
          if (Date.now() - since > 45000) return done(reject, new Error('응답이 오지 않아요. 인터넷 연결을 확인하고 다시 시도해 주세요.'));
        }
        setTimeout(() => { checking = false; check(); }, 4000);
        return;
      } catch (e) { done(reject, e); }
      checking = false;
    };
    // 다른 앱에 갔다 돌아왔는데 아직 응답이 없으면 보관된 결과를 확인
    function onVis() {
      if (document.visibilityState === 'hidden') { wasHidden = true; return; }
      if (wasHidden) setTimeout(check, 1500);
    }
    document.addEventListener('visibilitychange', onVis);
    fetch(url, init).then(async (res) => {
      if (res.status === 202) { fetchFailed = new Error('요청 결과를 찾지 못했어요'); return check(); } // 같은 요청이 아직 처리 중
      return handle(res).then((v) => done(resolve, v), (e) => done(reject, e));
    }, (e) => {
      // 연결이 끊김(앱 전환 등): 서버가 받았으면 결과를 받아 오고, 못 받았으면 원래 오류
      fetchFailed = e instanceof TypeError ? new Error('인터넷 연결이 끊겨 요청이 서버에 닿지 못했어요. 다시 시도해 주세요.') : e;
      check();
    });
  });
}

export const api = {
  get: (url) => fetch(url).then(handle),
  post: (url, data) => send('POST', url, data),
  put: (url, data) => send('PUT', url, data),
  patch: (url, data) => send('PATCH', url, data),
  del: (url) => send('DELETE', url),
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
