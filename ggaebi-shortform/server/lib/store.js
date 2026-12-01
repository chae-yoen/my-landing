// 프로젝트 저장소 (로컬 파일 기반, 별도 DB 설치 불필요)
// data/projects/<id>/project.json + media/ + renders/ + exports/ + cache/
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PROJECTS_DIR, readJson, writeJsonAtomic } from './config.js';

export const STATUSES = {
  draft: '입력 중',
  analyzing: '분석 중',
  producing: '제작 중',
  review: '검토 필요',
  rendering: '렌더링 중',
  done: '제작 완료',
  capcut: '캡컷 추가 편집 예정',
  error: '오류',
};

export function projectDir(id) {
  if (!/^p_[a-z0-9]+$/.test(id)) throw new Error('잘못된 프로젝트 ID');
  return path.join(PROJECTS_DIR, id);
}

export function createProject(settings = {}) {
  const id = `p_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
  const dir = projectDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const now = new Date().toISOString();
  const p = {
    id,
    createdAt: now,
    updatedAt: now,
    status: 'draft',
    mode: settings.mode || 'oneclick',
    title: '',
    settings: {
      platform: settings.platform || 'all',
      duration: settings.duration ?? 30,
      style: settings.style || 'auto',
      mood: settings.mood || '자동',
      subtitleStyle: settings.subtitleStyle || 'auto',
      narration: !!settings.narration,
      voice: settings.voice || 'natural-female',
      sfxEnabled: settings.sfxEnabled !== false,
      cover: settings.cover !== false,
      outro: settings.outro !== false,
      outroBg: settings.outroBg || 'color',
      useAiImages: settings.useAiImages ?? null,
      musicMode: settings.musicMode || null, // null = 환경 설정 따름
    },
    source: null,
    blogRaw: null,
    blog: null,
    media: [],
    plan: null,
    timeline: null,
    timelineOriginal: null,
    renders: [],
    exports: [],
    posts: null,
    cover: null,
    steps: {},
    log: [],
  };
  saveProject(p);
  return p;
}

export function loadProject(id) {
  const file = path.join(projectDir(id), 'project.json');
  const p = readJson(file, null);
  if (!p) throw Object.assign(new Error('프로젝트를 찾을 수 없어요'), { status: 404 });
  return p;
}

export function saveProject(p) {
  p.updatedAt = new Date().toISOString();
  writeJsonAtomic(path.join(projectDir(p.id), 'project.json'), p);
  return p;
}

const locks = new Map();
/** 동시 수정 방지: 같은 프로젝트에 대한 수정 작업을 순서대로 실행 */
export async function withProject(id, fn) {
  const prev = locks.get(id) || Promise.resolve();
  let release;
  const next = new Promise((r) => { release = r; });
  locks.set(id, prev.then(() => next));
  await prev;
  try {
    const p = loadProject(id);
    const out = await fn(p);
    saveProject(p);
    return out === undefined ? p : out;
  } finally {
    release();
  }
}

export function addLog(p, message, level = 'info') {
  p.log = p.log || [];
  p.log.push({ at: new Date().toISOString(), level, message });
  if (p.log.length > 200) p.log = p.log.slice(-200);
}

export function listProjects() {
  if (!fs.existsSync(PROJECTS_DIR)) return [];
  return fs.readdirSync(PROJECTS_DIR)
    .filter((d) => d.startsWith('p_'))
    .map((d) => readJson(path.join(PROJECTS_DIR, d, 'project.json'), null))
    .filter(Boolean)
    .map(summary);
}

/** 최근에 만든 영상들이 쓴 배경음악 id (최근 순, 중복 없이) — 새 영상에서 같은 곡이 반복되지 않게 */
export function recentMusicIds(excludeId, n = 8) {
  if (!fs.existsSync(PROJECTS_DIR)) return [];
  const list = fs.readdirSync(PROJECTS_DIR).filter((d) => d.startsWith('p_') && d !== excludeId)
    .map((d) => readJson(path.join(PROJECTS_DIR, d, 'project.json'), null))
    .filter((p) => p?.timeline?.music?.trackId)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return [...new Set(list.map((p) => p.timeline.music.trackId))].slice(0, n);
}

export function summary(p) {
  const cover = p.media?.find((m) => m.id === p.timeline?.scenes?.[0]?.mediaId) || p.media?.[0];
  return {
    id: p.id,
    title: p.title || p.blog?.title || p.blogRaw?.title || '제목 없음',
    placeName: p.blog?.placeName || null,
    blogTitle: p.blog?.title || p.blogRaw?.title || null,
    category: p.blog?.category || null,
    categoryLabel: p.blog?.categoryLabel || null,
    platform: p.settings?.platform,
    duration: p.timeline?.total || null,
    status: p.status,
    statusLabel: STATUSES[p.status] || p.status,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    mediaCount: p.media?.length || 0,
    renderCount: p.renders?.length || 0,
    thumb: cover ? `/files/${p.id}/${cover.thumbFile}` : null,
  };
}

export function deleteProject(id) {
  fs.rmSync(projectDir(id), { recursive: true, force: true });
}

export function dirSize(dir) {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    total += e.isDirectory() ? dirSize(f) : fs.statSync(f).size;
  }
  return total;
}
