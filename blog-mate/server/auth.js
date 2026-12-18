// 로그인 (클라우드 버전)
// USERS="깨비:비밀번호1,친구:비밀번호2"  → 사용자마다 따로 저장
// 쿠키는 SESSION_SECRET 으로 서명, 30일 유지
// 다른 서버(깨비 PC)에서 접속할 때는 Authorization: Bearer 이름:비밀번호
import crypto from 'node:crypto';

const parseUsers = () =>
  Object.fromEntries(
    (process.env.USERS || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => {
        const i = x.indexOf(':');
        return [x.slice(0, i).trim(), x.slice(i + 1).trim()];
      })
      .filter(([n, p]) => n && p),
  );

export const authRequired = () => Object.keys(parseUsers()).length > 0;
const secret = () => process.env.SESSION_SECRET || crypto.createHash('sha256').update(`blogmate:${process.env.USERS || ''}`).digest('hex');
const sign = (v) => crypto.createHmac('sha256', secret()).update(v).digest('base64url');
const COOKIE = 'bm_session';
const MAX_AGE = 30 * 24 * 3600;

const eq = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export function checkPassword(name, password) {
  const users = parseUsers();
  if (name && users[name] !== undefined) return eq(users[name], password) ? name : null;
  // 이름 없이 비밀번호만 넣은 경우: 맞는 사용자 찾기
  for (const [n, p] of Object.entries(users)) if (eq(p, password)) return n;
  return null;
}

export function sessionCookie(user, secure) {
  const exp = Math.floor(Date.now() / 1000) + MAX_AGE;
  const v = `${Buffer.from(user).toString('base64url')}.${exp}`;
  return `${COOKIE}=${v}.${sign(v)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE}${secure ? '; Secure' : ''}`;
}
export const clearCookie = (secure) => `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;

export function userFromRequest(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    let raw = auth.slice(7);
    try {
      raw = decodeURIComponent(raw);
    } catch {
      /* 인코딩 안 된 값 */
    }
    const i = raw.indexOf(':');
    return i > 0 ? checkPassword(raw.slice(0, i), raw.slice(i + 1)) : checkPassword('', raw);
  }
  const m = (req.headers.cookie || '').match(new RegExp(`${COOKIE}=([^;]+)`));
  if (!m) return null;
  const [u, exp, sig] = m[1].split('.');
  if (!u || !exp || !sig || !eq(sign(`${u}.${exp}`), sig)) return null;
  if (Number(exp) < Date.now() / 1000) return null;
  const user = Buffer.from(u, 'base64url').toString();
  return parseUsers()[user] !== undefined ? user : null;
}

// 로그인 시도 제한 (IP당 10분에 10번)
const attempts = new Map();
export function tooManyAttempts(ip) {
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  list.push(now);
  attempts.set(ip, list);
  return list.length > 10;
}
