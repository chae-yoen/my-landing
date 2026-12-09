// 미리 분석: 사용자가 사진을 올리는 동안 가게 정보·사진 분석을 먼저 해 둬서,
// [영상 만들기]를 누르면 바로 기획부터 시작하게 한다.
// - 분석은 프로젝트 잠금 밖에서 하고(업로드를 막지 않게), 결과만 잠금 안에서 합친다.
// - 그 사이 가게 정보가 바뀌었으면 결과를 버린다(엉뚱한 분석이 섞이지 않게).
import crypto from 'node:crypto';
import { aiAvailable } from './ai.js';
import { analyzeBlogStep, analyzeMediaStep } from './pipeline.js';
import { loadProject, withProject, addLog } from './store.js';

const blogRuns = new Map(); // projectId → 진행 중인 promise
const mediaRuns = new Map(); // projectId → { timer, promise, again }

const rawKey = (raw) => crypto.createHash('sha1').update(JSON.stringify([raw?.kind, raw?.title, raw?.text, raw?.voiceMode, raw?.userNotes])).digest('hex');
const queued = (id) => withProject(id, (p) => p); // 앞에 걸린 저장이 끝난 뒤의 최신 상태

export function prefetchBlog(id) {
  if (!aiAvailable()) return null;
  const prev = blogRuns.get(id);
  const run = (async () => {
    await prev; // 앞의 미리 분석이 끝난 뒤에 (같은 내용이면 이미 분석이 있어서 바로 끝남)
    const p = await queued(id);
    if (!p.blogRaw || p.blog) return;
    const key = rawKey(p.blogRaw);
    const tmp = { id, blogRaw: p.blogRaw, steps: {}, log: [], title: p.title };
    await analyzeBlogStep(tmp);
    // AI가 실패해서 규칙 기반으로 대신한 결과는 저장하지 않음 → [영상 만들기] 때 AI로 다시 시도
    if (tmp.blog?.analyzedBy !== 'claude') return;
    let merged = false;
    await withProject(id, (q) => {
      if (q.blog || !q.blogRaw || rawKey(q.blogRaw) !== key) return;
      q.blog = tmp.blog;
      q.steps.blog = tmp.steps.blog;
      if (!q.title) q.title = tmp.title;
      for (const l of tmp.log) addLog(q, `${l.message} · 미리 분석`, l.level);
      merged = true;
    });
    if (merged) scheduleMediaPrefetch(id, 0);
  })().catch(() => {}).finally(() => { if (blogRuns.get(id) === run) blogRuns.delete(id); });
  blogRuns.set(id, run); // 바로 등록 → [영상 만들기]가 곧바로 눌려도 이걸 기다림 (두 번 분석 안 함)
  return run;
}

/** 사진·영상이 올라올 때마다 부름: 마지막 업로드 후 잠깐 기다렸다가 새로 올라온 것만 분석 */
export function scheduleMediaPrefetch(id, delay = 4000) {
  const r = mediaRuns.get(id) || {};
  clearTimeout(r.timer);
  r.timer = setTimeout(() => { r.timer = null; runMedia(id); }, delay);
  mediaRuns.set(id, r);
}

function runMedia(id) {
  const r = mediaRuns.get(id);
  if (!r) return;
  if (r.promise) { r.again = true; return; }
  r.promise = (async () => {
    await blogRuns.get(id);
    const snap = await queued(id);
    if (!snap.blog || !snap.media.length || snap.steps.media?.done) return;
    const ids = snap.media.map((m) => m.id).join(',');
    await analyzeMediaStep(snap);
    await withProject(id, (q) => mergeMedia(q, snap, ids));
  })().catch(() => {}).finally(() => {
    r.promise = null;
    if (r.again) { r.again = false; scheduleMediaPrefetch(id, 500); } else if (!r.timer) mediaRuns.delete(id);
  });
}

function mergeMedia(q, snap, ids) {
  if ((q.steps.blog?.at || null) !== (snap.steps.blog?.at || null)) return; // 그 사이 가게 정보가 바뀜
  for (const m of q.media) {
    const s = snap.media.find((x) => x.id === m.id);
    if (!s) continue;
    if (s.shots && s.shotsVersion && !(m.shots?.length && m.shotsVersion === s.shotsVersion)) { m.shots = s.shots; m.shotsVersion = s.shotsVersion; }
    else if (s.shots && m.shots) for (const sh of m.shots) { const t = s.shots.find((x) => x.id === sh.id); if (t?.ai) sh.ai = t.ai; }
    if (s.ai) m.ai = s.ai;
    if (s.ruleCategory) m.ruleCategory = s.ruleCategory;
  }
  const before = new Set((q.log || []).map((l) => l.at + l.message));
  for (const l of snap.log || []) if (!before.has(l.at + l.message)) addLog(q, `${l.message} · 미리 분석`, l.level);
  // 분석하는 동안 새 사진이 안 올라왔을 때만 '분석 끝'으로 표시 (새로 올라온 건 다음 분석에서)
  if (q.media.map((m) => m.id).join(',') === ids && snap.steps.media?.by !== 'local') q.steps.media = snap.steps.media;
}

/** [영상 만들기]·[기획] 전에: 진행 중인 미리 분석이 있으면 기다리고(중복 비용 방지), 예약만 된 건 취소 */
export async function settlePrefetch(id) {
  await blogRuns.get(id);
  const r = mediaRuns.get(id);
  if (r?.timer) { clearTimeout(r.timer); r.timer = null; }
  await r?.promise;
}
