// 저장소
// - PC 버전(기본): 브라우저 IndexedDB (이 브라우저 안에만 저장)
// - 클라우드 버전 / 클라우드에 연결한 PC 버전: 서버에 저장 (폰·노트북 어디서나 같은 글)
const DB_NAME = 'ggaebi-blog-mate';
const VERSION = 1;
let dbp = null;
let mode = 'browser';
export const setStorageMode = (m) => {
  mode = m === 'server' ? 'server' : 'browser';
};
export const getStorageMode = () => mode;

// ── 서버 저장
const uploadedPhotos = new Set(); // 이미 서버에 올라간 사진은 다시 보내지 않음
async function http(method, path, body) {
  const res = await fetch(`/api/store/${path}`, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent('login-required'));
    throw new Error('로그인이 필요해요');
  }
  if (!res.ok || json.ok === false) throw new Error(json.error?.message || `저장소 오류 (HTTP ${res.status})`);
  return json;
}
const markUploaded = (post) => (post?.photos || []).forEach((p) => p.dataUrl && uploadedPhotos.add(p.id));
const server = {
  savePost: async (post) => {
    const photos = (post.photos || []).map((p) => (uploadedPhotos.has(p.id) ? { ...p, dataUrl: undefined } : p));
    await http('PUT', `posts/${encodeURIComponent(post.id)}`, { post: { ...post, photos } });
    markUploaded(post);
  },
  getPost: async (id) => {
    const { post } = await http('GET', `posts/${encodeURIComponent(id)}`);
    markUploaded(post);
    return post || undefined;
  },
  deletePost: (id) => http('DELETE', `posts/${encodeURIComponent(id)}`),
  listPosts: async ({ full = false } = {}) => (await http('GET', `posts${full ? '?full=1' : ''}`)).posts,
  clearPosts: () => http('DELETE', 'posts'),
  kvGet: async (k) => (await http('GET', `kv/${encodeURIComponent(k)}`)).value ?? undefined,
  kvSet: (k, v) => http('PUT', `kv/${encodeURIComponent(k)}`, { value: v }),
  kvDel: (k) => http('DELETE', `kv/${encodeURIComponent(k)}`),
};

// ── 브라우저 저장 (IndexedDB)
function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('posts')) db.createObjectStore('posts', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function tx(store, txMode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, txMode);
    const s = t.objectStore(store);
    let result;
    Promise.resolve(fn(s)).then((r) => (result = r));
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('저장이 취소됐어요 (저장 공간이 부족할 수 있어요)'));
  });
}
const req2p = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const local = {
  savePost: (post) => tx('posts', 'readwrite', (s) => s.put(post)),
  getPost: (id) => tx('posts', 'readonly', (s) => req2p(s.get(id))),
  deletePost: (id) => tx('posts', 'readwrite', (s) => s.delete(id)),
  listPosts: () => tx('posts', 'readonly', (s) => req2p(s.getAll())),
  clearPosts: () => tx('posts', 'readwrite', (s) => s.clear()),
  kvGet: (k) => tx('kv', 'readonly', (s) => req2p(s.get(k))),
  kvSet: (k, v) => tx('kv', 'readwrite', (s) => s.put(v, k)),
  kvDel: (k) => tx('kv', 'readwrite', (s) => s.delete(k)),
};

const impl = () => (mode === 'server' ? server : local);
export const savePost = (post) => impl().savePost(post);
export const getPost = (id) => impl().getPost(id);
export const deletePost = (id) => impl().deletePost(id);
export const listPosts = (opts) => impl().listPosts(opts);
export const clearPosts = () => impl().clearPosts();
export const kvGet = (k) => impl().kvGet(k);
export const kvSet = (k, v) => impl().kvSet(k, v);
export const kvDel = (k) => impl().kvDel(k);

/** 이 브라우저(IndexedDB)에 있던 글·스타일을 서버로 옮기기 */
export async function migrateBrowserToServer(onProgress) {
  const posts = await local.listPosts();
  let n = 0;
  for (const p of posts) {
    if (!p.input?.name && !p.photos?.length && !p.sections?.length) continue;
    await server.savePost(p);
    onProgress?.(++n, posts.length);
  }
  for (const k of ['style', 'settings', 'usage']) {
    const v = await local.kvGet(k);
    if (v != null) await server.kvSet(k, v);
  }
  return n;
}
export const browserPostCount = async () => (await local.listPosts()).filter((p) => p.input?.name || p.photos?.length || p.sections?.length).length;

export async function storageEstimate() {
  if (mode === 'server') {
    try {
      const r = await fetch('/api/store/usage').then((x) => x.json());
      return { usage: r.bytes || 0, quota: null, server: true };
    } catch {
      return null;
    }
  }
  if (!navigator.storage?.estimate) return null;
  const e = await navigator.storage.estimate();
  return { usage: e.usage, quota: e.quota };
}
