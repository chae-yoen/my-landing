// 오래 걸리는 작업(분석·렌더링·내보내기)의 진행률·예상 시간·취소 관리
import { withUsageContext } from './usage.js';
import crypto from 'node:crypto';
import { isNoSpaceError, noSpaceMessage, pruneCaches } from './diskspace.js';

const jobs = new Map();
const endListeners = [];
/** 작업이 끝날 때(완료·실패·취소) 불림 — 휴대폰 알림용 */
export function onJobEnd(fn) { endListeners.push(fn); }
function emitEnd(job) { for (const fn of endListeners) { try { fn(getJob(job.id)); } catch (e) { console.error('[job end]', e); } } }

export function createJob(type, projectId, label) {
  const id = `job_${crypto.randomBytes(5).toString('hex')}`;
  const ctl = new AbortController();
  const job = {
    id, type, projectId, label,
    status: 'running',
    progress: 0,
    stage: '준비 중',
    startedAt: Date.now(),
    finishedAt: null,
    etaSec: null,
    error: null,
    result: null,
    log: [],
    controller: ctl,
  };
  jobs.set(id, job);
  return job;
}

export function updateJob(job, progress, stage) {
  if (job.status !== 'running') return;
  if (typeof progress === 'number') job.progress = Math.max(job.progress, Math.min(0.999, progress));
  if (stage && stage !== job.stage) {
    job.stage = stage;
    job.log.push({ at: Date.now(), stage });
  }
  const el = (Date.now() - job.startedAt) / 1000;
  job.etaSec = job.progress > 0.03 ? Math.max(0, Math.round(el / job.progress - el)) : null;
}

export function finishJob(job, result) {
  job.status = 'done';
  job.progress = 1;
  job.etaSec = 0;
  job.result = result;
  job.finishedAt = Date.now();
  emitEnd(job);
}

export function failJob(job, err) {
  job.status = err?.cancelled || job.controller.signal.aborted ? 'cancelled' : 'error';
  if (job.status === 'error' && isNoSpaceError(err) && !err.noSpace) {
    // 공간이 없어서 실패했으면 바로 중간 파일 정리 (다시 누르면 될 수 있게)
    try { pruneCaches({ busyProjects: runningProjectIds().filter((id) => id !== job.projectId) }); } catch { /* 무시 */ }
    job.error = noSpaceMessage();
  } else job.error = job.status === 'cancelled' ? '사용자가 취소했어요' : (err?.message || String(err));
  job.finishedAt = Date.now();
  emitEnd(job);
}

export function cancelJob(id) {
  const j = jobs.get(id);
  if (!j || j.status !== 'running') return false;
  j.controller.abort();
  return true;
}

export function getJob(id) {
  const j = jobs.get(id);
  if (!j) return null;
  const { controller, ...rest } = j;
  return { ...rest, elapsedSec: Math.round(((j.finishedAt || Date.now()) - j.startedAt) / 1000) };
}

/** 지금 작업이 돌고 있는 프로젝트 id들 */
export function runningProjectIds() {
  return [...new Set([...jobs.values()].filter((j) => j.status === 'running').map((j) => j.projectId).filter(Boolean))];
}

export function jobsForProject(projectId) {
  return [...jobs.values()].filter((j) => j.projectId === projectId).map((j) => getJob(j.id));
}

/** 작업 실행 헬퍼 */
export function runJob(type, projectId, label, fn) {
  const job = createJob(type, projectId, label);
  Promise.resolve()
    .then(() => withUsageContext({ projectId }, () => fn(job, job.controller.signal)))
    .then((r) => finishJob(job, r))
    .catch((e) => {
      console.error(`[job ${type}]`, e?.stack || e);
      failJob(job, e);
    });
  return getJob(job.id);
}
