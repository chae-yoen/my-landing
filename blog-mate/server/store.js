// 클라우드 버전 저장소 (서버 디스크에 사용자별로 저장)
// DATA_DIR/users/{사용자}/posts/{id}.json · photos/{id}.jpg · kv/{key}.json
// DATA_DIR/shares.json  (공유 링크 → 사용자·글)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DATA_DIR = process.env.DATA_DIR || '';
export const storageMode = () => (DATA_DIR ? 'server' : process.env.REMOTE_URL ? 'remote' : 'browser');

const safe = (s) => String(s).replace(/[^\w가-힣-]/g, '_').slice(0, 80);
const userDir = (user) => path.join(DATA_DIR, 'users', safe(user));
const dir = (user, sub) => {
  const d = path.join(userDir(user), sub);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const readJson = (f, fallback = null) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return fallback;
  }
};
// 쓰는 도중 꺼져도 파일이 깨지지 않게 임시 파일에 쓴 뒤 바꿔치기
const writeJson = (f, data) => {
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, f);
};

/** 사진 원본은 따로 파일로 저장하고 글에는 빼서 저장 (자동 저장할 때 용량 절약) */
function splitPhotos(user, post) {
  const pdir = dir(user, 'photos');
  const photos = (post.photos || []).map((p) => {
    const { dataUrl, ...rest } = p;
    if (dataUrl && dataUrl.startsWith('data:')) {
      const b64 = dataUrl.split(',')[1] || '';
      fs.writeFileSync(path.join(pdir, `${safe(p.id)}.jpg`), Buffer.from(b64, 'base64'));
    }
    return rest;
  });
  return { ...post, photos };
}

function joinPhotos(user, post, { withData = true } = {}) {
  if (!post) return post;
  const pdir = path.join(userDir(user), 'photos');
  const photos = (post.photos || []).map((p) => {
    if (!withData) return p;
    const f = path.join(pdir, `${safe(p.id)}.jpg`);
    return fs.existsSync(f) ? { ...p, dataUrl: `data:image/jpeg;base64,${fs.readFileSync(f).toString('base64')}` } : p;
  });
  return { ...post, photos };
}

export function savePost(user, post) {
  if (!post?.id) throw new Error('글 id가 없어요');
  writeJson(path.join(dir(user, 'posts'), `${safe(post.id)}.json`), splitPhotos(user, post));
}

export function getPost(user, id) {
  return joinPhotos(user, readJson(path.join(dir(user, 'posts'), `${safe(id)}.json`)));
}

/** 목록: 기본은 첫 사진만 붙여서 가볍게, full=true 면 모든 사진 포함 (백업용) */
export function listPosts(user, { full = false } = {}) {
  const pdir = dir(user, 'posts');
  return fs
    .readdirSync(pdir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => readJson(path.join(pdir, f)))
    .filter(Boolean)
    .map((p) => {
      if (full) return joinPhotos(user, p);
      const withFirst = joinPhotos(user, { ...p, photos: (p.photos || []).slice(0, 1) });
      return { ...p, photos: [...withFirst.photos, ...(p.photos || []).slice(1)] };
    });
}

export function deletePost(user, id) {
  const f = path.join(dir(user, 'posts'), `${safe(id)}.json`);
  const post = readJson(f);
  if (post) for (const p of post.photos || []) fs.rmSync(path.join(dir(user, 'photos'), `${safe(p.id)}.jpg`), { force: true });
  fs.rmSync(f, { force: true });
}

export function clearPosts(user) {
  fs.rmSync(path.join(userDir(user), 'posts'), { recursive: true, force: true });
  fs.rmSync(path.join(userDir(user), 'photos'), { recursive: true, force: true });
}

const kvFile = (user, key) => path.join(dir(user, 'kv'), `${crypto.createHash('sha1').update(String(key)).digest('hex')}.json`);
export const kvGet = (user, key) => readJson(kvFile(user, key), { value: undefined }).value;
export const kvSet = (user, key, value) => writeJson(kvFile(user, key), { key, value });
export const kvDel = (user, key) => fs.rmSync(kvFile(user, key), { force: true });

export function usageBytes(user) {
  let total = 0;
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p);
      else total += fs.statSync(p).size;
    }
  };
  walk(userDir(user));
  return total;
}

// ── 공유 링크
const sharesFile = () => path.join(DATA_DIR, 'shares.json');
export function createShare(user, postId) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const shares = readJson(sharesFile(), {});
  const existing = Object.entries(shares).find(([, s]) => s.user === user && s.postId === postId);
  if (existing) return existing[0];
  const token = crypto.randomBytes(12).toString('base64url');
  shares[token] = { user, postId, createdAt: new Date().toISOString() };
  writeJson(sharesFile(), shares);
  return token;
}
export function revokeShare(user, postId) {
  const shares = readJson(sharesFile(), {});
  for (const [t, s] of Object.entries(shares)) if (s.user === user && s.postId === postId) delete shares[t];
  writeJson(sharesFile(), shares);
}
export function findShareToken(user, postId) {
  const shares = readJson(sharesFile(), {});
  return Object.entries(shares).find(([, s]) => s.user === user && s.postId === postId)?.[0] || null;
}
/** 공유 링크로 보는 글 (미리보기에 필요한 부분만) */
export function getShared(token) {
  const s = readJson(sharesFile(), {})[token];
  if (!s) return null;
  const post = getPost(s.user, s.postId);
  if (!post) return null;
  const style = kvGet(s.user, 'style') || null;
  const { versions, questions, naverReport, ...rest } = post;
  return { post: rest, style: style ? { ...style, referencePosts: [], screenshots: [], learnedRules: [] } : null };
}
