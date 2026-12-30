// 저장공간 관리: 렌더링 중간 파일(장면 클립·묶음·합성 작업 파일)이 쌓여서 서버 볼륨이 꽉 차지 않게
// - 장면 클립은 화질을 지키려고 아주 큰 파일(초당 약 5MB)로 만들어서, 편집·렌더링을 반복하면 금방 몇 GB가 돼요
// - 중간 파일은 언제든 다시 만들 수 있어서 지워도 안전해요 (완성 영상·사진·캡컷 ZIP은 건드리지 않아요)
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, PROJECTS_DIR } from './config.js';

const MB = 1024 * 1024;
// 다른 작업이 방금 만든 파일은 건드리지 않게
const FRESH_MS = 10 * 60 * 1000;
// 지워도 다시 만들 수 있는 중간 파일 폴더 (프로젝트 폴더 기준)
const CACHE_SUBDIRS = [['cache', 'clips'], ['cache', 'segments'], ['cache', 'compose'], ['cache', 'tmp']];

export function diskInfo() {
  try {
    const s = fs.statfsSync(DATA_DIR);
    return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
  } catch {
    return null;
  }
}

export function freeBytes() {
  const d = diskInfo();
  return d ? d.free : Infinity;
}

function rmOld(fp, minAge = FRESH_MS) {
  try {
    const st = fs.statSync(fp);
    if (Date.now() - st.mtimeMs < minAge) return 0;
    const size = st.isDirectory() ? sizeOf(fp) : st.size;
    fs.rmSync(fp, { recursive: true, force: true });
    return size;
  } catch {
    return 0;
  }
}

function sizeOf(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isDirectory()) return st.size;
    let t = 0;
    for (const e of fs.readdirSync(p)) t += sizeOf(path.join(p, e));
    return t;
  } catch {
    return 0;
  }
}

function listDir(d) {
  try {
    return fs.readdirSync(d);
  } catch {
    return [];
  }
}

/**
 * 지금 영상에 안 쓰는 장면 클립 지우기 (편집할 때마다 새 클립이 생겨서 예전 것이 쌓임)
 * keepFiles: 지금 타임라인이 쓰는 클립 파일 경로들
 */
export function pruneProjectClips(projectDirPath, keepFiles, { minAge = FRESH_MS } = {}) {
  const keep = new Set([...keepFiles].map((f) => path.basename(f)));
  const dir = path.join(projectDirPath, 'cache', 'clips');
  let freed = 0;
  for (const f of listDir(dir)) if (!keep.has(f)) freed += rmOld(path.join(dir, f), minAge);
  return freed;
}

/**
 * 서버 전체 중간 파일 정리
 * busyProjects: 지금 작업(렌더링·내보내기 등)이 돌고 있는 프로젝트 id — 건드리지 않음
 */
export function pruneCaches({ busyProjects = [] } = {}) {
  const busy = new Set(busyProjects);
  let freed = 0;
  for (const id of listDir(PROJECTS_DIR)) {
    if (busy.has(id)) continue;
    const pd = path.join(PROJECTS_DIR, id);
    for (const sub of CACHE_SUBDIRS) {
      const d = path.join(pd, ...sub);
      for (const f of listDir(d)) freed += rmOld(path.join(d, f));
    }
    // 내보내기가 중간에 실패해서 남은 작업 폴더 (완성된 ZIP은 그대로)
    const ex = path.join(pd, 'exports');
    for (const f of listDir(ex)) if (f.startsWith('pkg_')) freed += rmOld(path.join(ex, f));
  }
  // 올리다 끊긴 업로드 임시 파일 (1시간 넘은 것)
  const tmp = path.join(DATA_DIR, 'tmp');
  for (const f of listDir(tmp)) freed += rmOld(path.join(tmp, f), 60 * 60 * 1000);
  return freed;
}

/** 무엇이 공간을 차지하는지 (안내 문구용) */
export function usageBreakdown() {
  const out = { renders: 0, media: 0, exports: 0, cache: 0, other: 0 };
  for (const id of listDir(PROJECTS_DIR)) {
    const pd = path.join(PROJECTS_DIR, id);
    for (const e of listDir(pd)) {
      const s = sizeOf(path.join(pd, e));
      if (e === 'renders' || e === 'covers') out.renders += s;
      else if (e === 'media') out.media += s;
      else if (e === 'exports') out.exports += s;
      else if (e === 'cache') out.cache += s;
      else out.other += s;
    }
  }
  return out;
}

export const fmtMB = (b) => (b >= 1024 * MB ? `${(b / 1024 / MB).toFixed(1)}GB` : `${Math.max(0, Math.round(b / MB))}MB`);

/**
 * 렌더링 전에 공간 확보: 모자라면 중간 파일부터 정리하고, 그래도 모자라면 알기 쉬운 오류
 * needed: 필요한 대략의 바이트
 */
export function ensureSpace(needed, { busyProjects = [], current } = {}) {
  if (freeBytes() >= needed) return { cleaned: 0 };
  let cleaned = pruneCaches({ busyProjects });
  if (freeBytes() < needed && current) cleaned += pruneProjectClips(current.dir, current.keep || [], { minAge: 0 });
  const free = freeBytes();
  if (free >= needed) return { cleaned };
  const u = usageBreakdown();
  throw Object.assign(
    new Error(
      `서버 저장공간이 부족해요 (남은 공간 ${fmtMB(free)}, 이번 렌더링에 약 ${fmtMB(needed)} 필요). ` +
        `임시 파일은 이미 정리했어요. 렌더링 결과에서 예전 영상(${fmtMB(u.renders)})이나 캡컷 ZIP(${fmtMB(u.exports)}), 다 쓴 프로젝트를 지운 뒤 다시 렌더링해 주세요.`
    ),
    { noSpace: true }
  );
}

/** 오류가 저장공간 부족 때문인지 (FFmpeg는 공간이 없으면 코드 228 = -28 ENOSPC로 끝나요) */
export function isNoSpaceError(e) {
  return !!e && (e.noSpace || e.code === 'ENOSPC' || /ENOSPC|No space left/i.test(`${e.message || ''} ${e.detail || ''}`) || /FFmpeg 코드 228\b/.test(e.message || ''));
}

export function noSpaceMessage() {
  const free = freeBytes();
  return `서버 저장공간이 꽉 차서 영상을 만들지 못했어요${Number.isFinite(free) ? ` (남은 공간 ${fmtMB(free)})` : ''}. 임시 파일은 자동으로 정리했으니 다시 렌더링해 보고, 그래도 안 되면 예전 렌더링 영상이나 다 쓴 프로젝트를 지워 주세요.`;
}
