// 어디서나 접속·공유: 원격 접속 비밀번호, 로그인 세션, 초대 링크, 완성 영상 공유 링크
// - 이 PC에서(localhost) 여는 건 지금처럼 로그인 없이 그대로.
// - 인터넷 주소(터널)나 다른 기기로 들어오면 비밀번호 로그인 또는 초대 링크가 필요.
// - 비밀번호를 정하지 않았으면 원격 접속은 아예 막는다(실수로 열린 채 공개되는 것 방지).
// - API 키는 지금처럼 이 PC 서버에만 있고, 원격 화면에도 절대 보내지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, readJson, writeJsonAtomic } from './config.js';

const FILE = path.join(DATA_DIR, 'access.json');
const COOKIE = 'gg_session';
const SESSION_DAYS = 30;

function load() {
  const a = readJson(FILE, {});
  return { passwordHash: null, salt: null, sessions: {}, invites: {}, shares: {}, ...a };
}
function save(a) {
  // 만료된 세션·초대·공유 정리
  const now = Date.now();
  for (const k of ['sessions', 'invites', 'shares']) {
    for (const [t, v] of Object.entries(a[k] || {})) if (v.expiresAt && v.expiresAt < now) delete a[k][t];
  }
  writeJsonAtomic(FILE, a);
  try { fs.chmodSync(FILE, 0o600); } catch { /* windows */ }
}
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const newToken = (bytes = 18) => crypto.randomBytes(bytes).toString('base64url');

// ---------------- 비밀번호 ----------------
function hashPassword(pw, salt) {
  return crypto.scryptSync(String(pw), salt, 64).toString('hex');
}
export function passwordSet() {
  return !!load().passwordHash;
}
export function checkPassword(pw) {
  const a = load();
  if (!a.passwordHash) return false;
  const h = Buffer.from(hashPassword(pw, a.salt), 'hex');
  const want = Buffer.from(a.passwordHash, 'hex');
  return h.length === want.length && crypto.timingSafeEqual(h, want);
}
/** 비밀번호 정하기/바꾸기 — 바꾸면 다른 기기의 로그인은 모두 풀림 */
export function setPassword(pw, keepSessionToken) {
  if (String(pw || '').length < 8) throw Object.assign(new Error('비밀번호는 8자 이상으로 정해 주세요'), { status: 400 });
  const a = load();
  a.salt = crypto.randomBytes(16).toString('hex');
  a.passwordHash = hashPassword(pw, a.salt);
  const keep = keepSessionToken ? a.sessions[sha(keepSessionToken)] : null;
  a.sessions = keep ? { [sha(keepSessionToken)]: keep } : {};
  save(a);
}

// ---------------- 요청 판별 ----------------
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
function hostName(req) {
  const h = String(req.headers.host || '');
  return h.startsWith('[') ? h.slice(0, h.indexOf(']') + 1) : h.split(':')[0];
}
/** 이 PC 브라우저에서 직접 연 요청인지 (터널·다른 기기·프록시를 거친 요청은 원격) */
export function isRemote(req) {
  const addr = req.socket?.remoteAddress || '';
  const loopback = addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
  if (!loopback) return true;
  if (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers.forwarded || req.headers['x-forwarded-host']) return true;
  const h = hostName(req).toLowerCase();
  // ggaebi.localhost 처럼 .localhost로 끝나는 주소는 브라우저가 항상 이 PC로만 연결함 (외부로 나가지 않음)
  return !(LOCAL_HOSTS.has(h) || h.endsWith('.localhost'));
}
export function clientIp(req) {
  return String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
}
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function sessionToken(req) {
  return cookies(req)[COOKIE] || null;
}
/** 요청을 보낸 로그인 세션을 구분하는 값 (토큰 자체가 아니라 해시) — 이 PC에서 연 경우 'local' */
export function sessionKey(req) {
  if (!isRemote(req)) return 'local';
  const t = sessionToken(req);
  return t ? sha(t) : null;
}
/** 지금 요청의 권한: owner(이 PC 또는 비밀번호 로그인) / guest(초대 링크) / null(로그인 필요) */
export function roleOf(req) {
  if (!isRemote(req)) return 'owner';
  const t = sessionToken(req);
  if (!t) return null;
  const s = load().sessions[sha(t)];
  if (!s || s.expiresAt < Date.now()) return null;
  return s.role;
}

function setSessionCookie(req, res, token, days = SESSION_DAYS) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.secure;
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${days * 86400}${secure ? '; Secure' : ''}`);
}
function createSession(req, res, role, label) {
  const a = load();
  const token = newToken(24);
  a.sessions[sha(token)] = { role, label, ip: clientIp(req), ua: String(req.headers['user-agent'] || '').slice(0, 120), createdAt: Date.now(), expiresAt: Date.now() + SESSION_DAYS * 86400e3 };
  save(a);
  setSessionCookie(req, res, token);
  return token;
}

// ---------------- 로그인 (시도 횟수 제한) ----------------
const fails = new Map(); // ip -> {n, until}
export function login(req, res, pw) {
  const ip = clientIp(req);
  const f = fails.get(ip);
  if (f && f.until > Date.now() && f.n >= 8) throw Object.assign(new Error('비밀번호를 너무 많이 틀렸어요. 15분 뒤에 다시 시도해 주세요.'), { status: 429 });
  if (!checkPassword(pw)) {
    const cur = f && f.until > Date.now() ? f : { n: 0, until: Date.now() + 15 * 60e3 };
    cur.n++;
    fails.set(ip, cur);
    throw Object.assign(new Error('비밀번호가 맞지 않아요'), { status: 401 });
  }
  fails.delete(ip);
  createSession(req, res, 'owner', '비밀번호 로그인');
}
export function logout(req, res) {
  const t = sessionToken(req);
  if (t) { const a = load(); delete a.sessions[sha(t)]; save(a); }
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}
export function listSessions(req) {
  const cur = sessionToken(req);
  return Object.entries(load().sessions).map(([h, s]) => ({ id: h.slice(0, 12), role: s.role, label: s.label, ua: s.ua, createdAt: s.createdAt, current: cur ? sha(cur) === h : false }));
}
export function revokeSession(id) {
  const a = load();
  for (const h of Object.keys(a.sessions)) if (h.startsWith(id)) delete a.sessions[h];
  save(a);
}

// ---------------- 초대 링크 (손님: 영상 만들기는 되지만 키·접속 설정은 못 바꿈) ----------------
export function createInvite({ label, days = 7 } = {}) {
  const a = load();
  const token = newToken(18);
  a.invites[token] = { label: String(label || '초대').slice(0, 40), createdAt: Date.now(), expiresAt: Date.now() + Math.min(90, Math.max(1, Number(days) || 7)) * 86400e3, uses: 0 };
  save(a);
  return { token, ...a.invites[token] };
}
export function listInvites() {
  return Object.entries(load().invites).map(([token, v]) => ({ token, ...v }));
}
export function deleteInvite(token) {
  const a = load();
  delete a.invites[token];
  // 이 초대로 들어온 손님 로그인도 같이 끊기
  for (const [h, s] of Object.entries(a.sessions)) if (s.invite === token) delete a.sessions[h];
  save(a);
}
export function acceptInvite(req, res, token) {
  const a = load();
  const inv = a.invites[token];
  if (!inv || inv.expiresAt < Date.now()) return false;
  inv.uses++;
  save(a);
  const t = createSession(req, res, 'guest', `초대: ${inv.label}`);
  const b = load();
  b.sessions[sha(t)].invite = token;
  save(b);
  return inv;
}

// ---------------- 완성 영상 공유 링크 (로그인 없이 보기·다운로드만) ----------------
export function createShare({ projectId, renderId, title, days = 30 }) {
  const a = load();
  const token = newToken(12);
  a.shares[token] = { projectId, renderId, title: String(title || '').slice(0, 80), createdAt: Date.now(), expiresAt: days ? Date.now() + Math.min(365, Number(days)) * 86400e3 : null, views: 0 };
  save(a);
  return { token, ...a.shares[token] };
}
export function listShares(projectId) {
  return Object.entries(load().shares).filter(([, v]) => !projectId || v.projectId === projectId).map(([token, v]) => ({ token, ...v }));
}
export function getShare(token, { count = false } = {}) {
  const a = load();
  const s = a.shares[token];
  if (!s || (s.expiresAt && s.expiresAt < Date.now())) return null;
  if (count) { s.views++; save(a); }
  return s;
}
export function deleteShare(token) {
  const a = load();
  delete a.shares[token];
  save(a);
}

// ---------------- 미들웨어 ----------------
const PUBLIC = [/^\/(icon[\w-]*\.(png|svg)|apple-touch-icon\.png|manifest\.webmanifest|ggaebi\.ico)$/, /^\/login$/, /^\/api\/auth\/(login|me)$/, /^\/s\/[\w-]+(\/(video|cover|download))?$/, /^\/i\/[\w-]+$/, /^\/welcome$/, /^\/sw\.js$/, /^\/favicon/];
// 손님(초대 링크)이 못 하는 것: API 키·환경 설정·접속 설정 바꾸기, 프로젝트 데이터 전체 삭제
const OWNER_ONLY = [/^\/api\/secrets/, /^\/api\/access/, /^\/api\/usage\/summary/, /^\/api\/settings$/];

export function accessMiddleware(req, res, next) {
  if (PUBLIC.some((r) => r.test(req.path))) return next();
  if (isRemote(req) && !passwordSet()) {
    // 비밀번호 없이 원격으로 열린 경우: 아무것도 보여주지 않음
    const cloud = process.env.GGAEBI_CLOUD === '1';
    const how = cloud
      ? '서버(Railway) 설정의 Variables에 <b>GGAEBI_ADMIN_PASSWORD</b>(8자 이상)를 넣고 다시 배포해 주세요.'
      : '이 PC에서 깨비 숏폼 메이커를 열고 <b>🌍 어디서나 접속·공유</b>에서 원격 접속 비밀번호를 먼저 정해 주세요.';
    if (req.path.startsWith('/api/')) return res.status(403).json({ error: `로그인 비밀번호가 아직 없어요. ${how.replace(/<[^>]+>/g, '')}`, code: 'REMOTE_DISABLED' });
    return res.status(403).type('html').send(pageShell('비밀번호가 아직 없어요', `<div class="card"><div class="logo">🔒</div><h1>비밀번호가 아직 없어요</h1><p>${how}</p></div>`));
  }
  const role = roleOf(req);
  if (!role) {
    if (req.path.startsWith('/api/') || req.path.startsWith('/files/') || req.path.startsWith('/media/')) return res.status(401).json({ error: '로그인이 필요해요', code: 'AUTH_REQUIRED' });
    return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl || '/')}`);
  }
  req.role = role;
  if (role !== 'owner' && req.method !== 'GET' && OWNER_ONLY.some((r) => r.test(req.path))) {
    return res.status(403).json({ error: '초대받은 손님은 이 설정을 바꿀 수 없어요', code: 'OWNER_ONLY' });
  }
  if (role !== 'owner' && OWNER_ONLY.slice(0, 3).some((r) => r.test(req.path))) {
    return res.status(403).json({ error: '초대받은 손님은 볼 수 없는 화면이에요', code: 'OWNER_ONLY' });
  }
  next();
}

// ---------------- 화면 (로그인·공유 페이지는 앱 번들 없이 가볍게) ----------------
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
export function pageShell(title, body, head = '') {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>${head}
<style>
:root{--bg:#f6f1e7;--card:#fffdf8;--ink:#2d2a24;--muted:#7a7266;--green:#4c9a6a;--line:#e6dccb}
@media (prefers-color-scheme:dark){:root{--bg:#171a18;--card:#212622;--ink:#eee8dc;--muted:#a49d90;--green:#79c48f;--line:#343a35}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;display:flex;align-items:center;justify-content:center;padding:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:20px;padding:28px 22px;width:100%;max-width:420px;box-shadow:0 10px 30px rgba(0,0,0,.08)}
h1{font-size:21px;margin:0 0 6px}p{color:var(--muted);line-height:1.55;font-size:14px}
input{width:100%;padding:13px 14px;border-radius:12px;border:1px solid var(--line);background:transparent;color:inherit;font-size:16px;margin:10px 0}
button,.btn{display:inline-block;width:100%;padding:13px;border-radius:12px;border:0;background:var(--green);color:#fff;font-size:16px;font-weight:700;cursor:pointer;text-align:center;text-decoration:none}
.err{color:#d0473b;font-size:14px;min-height:20px}.logo{font-size:34px}
video{width:100%;border-radius:14px;background:#000;max-height:70vh}.row{display:flex;gap:8px;margin-top:12px}.row .btn{flex:1}.ghost{background:transparent;color:var(--ink);border:1px solid var(--line)}
.small{font-size:12px;color:var(--muted);margin-top:14px}
</style></head><body>${body}</body></html>`;
}

export function loginPage(next) {
  return pageShell('깨비 숏폼 메이커 로그인', `<form class="card" method="post" action="/api/auth/login" id="f">
<div class="logo">🎬</div><h1>깨비의 AI 숏폼 메이커</h1><p>원격 접속 비밀번호를 입력해 주세요.</p>
<input type="password" name="password" id="pw" autocomplete="current-password" placeholder="비밀번호" autofocus required>
<div class="err" id="err"></div><button type="submit">들어가기</button>
<details style="margin-top:14px"><summary style="cursor:pointer;font-size:14px">📨 초대 링크를 받았어요</summary>
<p style="font-size:13px">받은 초대 링크를 그대로 붙여 넣어 주세요. (아이폰은 홈 화면에 추가한 앱을 처음 열 때 한 번 더 필요해요)</p>
<input id="inv" placeholder="https://…/i/…" autocomplete="off"><button type="button" id="invGo" class="ghost" style="background:transparent;color:inherit;border:1px solid var(--line)">초대 링크로 들어가기</button></details>
<p class="small">${process.env.GGAEBI_CLOUD === '1' ? '처음 비밀번호는 서버 설정의 GGAEBI_ADMIN_PASSWORD예요. 로그인한 뒤 🌍 화면에서 바꿀 수 있어요.' : '비밀번호는 이 영상 메이커를 실행 중인 PC의 🌍 어디서나 접속·공유 화면에서 정해요.'}</p></form>
<script>
document.getElementById('f').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: document.getElementById('pw').value }) });
  const j = await r.json().catch(() => ({}));
  if (r.ok) location.href = ${JSON.stringify(next && next.startsWith('/') && !next.startsWith('//') ? next : '/')};
  else document.getElementById('err').textContent = j.error || '로그인 실패';
});
document.getElementById('invGo').onclick = () => {
  const v = String(document.getElementById('inv').value).trim();
  const tok = (v.includes('/i/') ? v.split('/i/').pop() : v).split('?')[0].split('#')[0].replace(/[^A-Za-z0-9_-]/g, '');
  if (tok.length >= 16) location.href = '/i/' + tok;
  else document.getElementById('err').textContent = '초대 링크가 맞는지 확인해 주세요';
};
</script>`);
}

/** 초대 링크로 처음 들어왔을 때: 홈 화면에 앱처럼 설치하는 방법 안내 */
export function welcomePage(label) {
  return pageShell('깨비 숏폼 메이커에 초대됐어요', `<div class="card">
<div class="logo">🎬</div><h1>깨비의 AI 숏폼 메이커에 초대됐어요!</h1>
<p>${esc(label || '')}${label ? ' · ' : ''}이제 바로 쓸 수 있어요. 홈 화면에 앱처럼 깔아 두면 더 편해요.</p>
<button id="inst" style="display:none">📲 홈 화면에 설치하기</button>
<div id="and"><p><b>갤럭시(안드로이드)</b><br>크롬: 오른쪽 위 <b>⋮</b> → <b>홈 화면에 추가</b> (또는 <b>앱 설치</b>)<br>삼성 인터넷: 아래 <b>≡</b> → <b>현재 페이지 추가</b> → <b>홈 화면</b></p></div>
<div id="ios"><p><b>아이폰</b><br><b>사파리</b>에서 열어 주세요 (카톡 안에서 열렸다면 오른쪽 아래 <b>⋯ → 다른 브라우저로 열기</b>)<br>아래 <b>공유 버튼(□↑)</b> → <b>홈 화면에 추가</b><br><span style="color:#d0473b">아이폰은 홈 화면 앱을 처음 열면 로그인 화면이 나와요 → <b>📨 초대 링크를 받았어요</b>를 눌러 이 초대 링크를 한 번 더 붙여 넣어 주세요.</span></p></div>
<a class="btn" href="/" style="margin-top:8px">바로 시작하기 →</a></div>
<script>
const ua = navigator.userAgent, ios = /iPhone|iPad|iPod/.test(ua) || (ua.includes('Mac') && 'ontouchend' in document);
document.getElementById(ios ? 'and' : 'ios').style.display = 'none';
if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) location.replace('/');
let dp = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); dp = e; document.getElementById('inst').style.display = 'block'; });
document.getElementById('inst').onclick = async () => { if (!dp) return; dp.prompt(); await dp.userChoice.catch(() => {}); dp = null; document.getElementById('inst').style.display = 'none'; };
</script>`, '<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="theme-color" content="#4c9a6a">');
}

export function sharePage(token, share, { hasCover, origin }) {
  const title = share.title || '깨비 숏폼 영상';
  const og = `<meta property="og:title" content="${esc(title)}"><meta property="og:type" content="video.other"><meta property="og:description" content="깨비의 AI 숏폼 메이커로 만든 영상">${hasCover ? `<meta property="og:image" content="${esc(origin)}/s/${token}/cover">` : ''}<meta property="og:video" content="${esc(origin)}/s/${token}/video">`;
  return pageShell(title, `<div class="card" style="max-width:460px">
<h1>${esc(title)}</h1><p>깨비의 AI 숏폼 메이커로 만든 영상이에요.</p>
<video src="/s/${token}/video" controls playsinline preload="metadata"${hasCover ? ` poster="/s/${token}/cover"` : ''}></video>
<div class="row"><a class="btn" href="/s/${token}/download">⬇️ 영상 저장하기</a><button class="btn ghost" id="sh">🔗 링크 복사</button></div>
<p class="small">링크를 가진 사람은 누구나 볼 수 있어요.${share.expiresAt ? ` ${new Date(share.expiresAt).toLocaleDateString('ko-KR')}까지 열려 있어요.` : ''}</p></div>
<script>
document.getElementById('sh').onclick = async () => {
  const url = location.href;
  try { if (navigator.share) await navigator.share({ title: document.title, url }); else { await navigator.clipboard.writeText(url); document.getElementById('sh').textContent = '복사했어요 ✓'; } } catch (e) {}
};
</script>`, og);
}
