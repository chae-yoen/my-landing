// 브라우저 IndexedDB 저장소 (포스팅·사진·스타일 모두 이 브라우저 안에만 저장)
const DB_NAME = 'ggaebi-blog-mate';
const VERSION = 1;
let dbp = null;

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

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    Promise.resolve(fn(s)).then((r) => (result = r));
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('저장이 취소됐어요 (저장 공간이 부족할 수 있어요)'));
  });
}
const req2p = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const savePost = (post) => tx('posts', 'readwrite', (s) => s.put(post));
export const getPost = (id) => tx('posts', 'readonly', (s) => req2p(s.get(id)));
export const deletePost = (id) => tx('posts', 'readwrite', (s) => s.delete(id));
export const listPosts = () => tx('posts', 'readonly', (s) => req2p(s.getAll()));
export const clearPosts = () => tx('posts', 'readwrite', (s) => s.clear());
export const kvGet = (k) => tx('kv', 'readonly', (s) => req2p(s.get(k)));
export const kvSet = (k, v) => tx('kv', 'readwrite', (s) => s.put(v, k));
export const kvDel = (k) => tx('kv', 'readwrite', (s) => s.delete(k));

export async function storageEstimate() {
  if (!navigator.storage?.estimate) return null;
  const e = await navigator.storage.estimate();
  return { usage: e.usage, quota: e.quota };
}
