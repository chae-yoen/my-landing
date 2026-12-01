// 영상 첫 장면 "커버" (플랫폼 썸네일이 되는 화면) — 서버 기획기와 브라우저 편집기가 함께 사용
// 커버는 일반 장면 1개 + 큰 제목 자막(+ 매장명·지역 줄)으로 표현되어, 미리보기·렌더링·캡컷 패키지에 그대로 반영된다.
import { OUT_H } from './timeline.js';

export const COVER_DESIGNS = {
  clean: {
    label: '클린 하단형',
    position: 0.64,
    title: { font: 'pretendard-extrabold', size: 108, color: '#FFFFFF', highlightColor: '#FFE08A', outlineColor: '#151515', outlineWidth: 6, shadowColor: '#000000', shadowDepth: 4, shadowOpacity: 0.55, boxEnabled: false, lineSpacing: 1.18, letterSpacing: 0, opacity: 1 },
    sub: { font: 'pretendard-bold', size: 48, color: '#FFE08A', outlineColor: '#000000', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#000000', boxOpacity: 0.55, boxPadding: 14, lineSpacing: 1.2, letterSpacing: 0, opacity: 1 },
  },
  box: {
    label: '감성 박스형',
    position: 0.47,
    title: { font: 'nanummyeongjo-bold', size: 90, color: '#3B2F25', highlightColor: '#9A6B3C', outlineColor: '#000000', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#FBF6EC', boxOpacity: 0.92, boxPadding: 26, lineSpacing: 1.4, letterSpacing: 1, opacity: 1 },
    sub: { font: 'pretendard-bold', size: 44, color: '#FBF6EC', outlineColor: '#000000', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#3B2F25', boxOpacity: 0.85, boxPadding: 14, lineSpacing: 1.2, letterSpacing: 1, opacity: 1 },
  },
  bold: {
    label: '트렌디 볼드형',
    position: 0.33,
    title: { font: 'blackhansans', size: 122, color: '#FFE600', highlightColor: '#FFFFFF', outlineColor: '#111111', outlineWidth: 8, shadowColor: '#000000', shadowDepth: 5, shadowOpacity: 0.6, boxEnabled: false, lineSpacing: 1.12, letterSpacing: 0, opacity: 1 },
    sub: { font: 'pretendard-extrabold', size: 50, color: '#FFFFFF', outlineColor: '#000000', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#111111', boxOpacity: 0.85, boxPadding: 14, lineSpacing: 1.2, letterSpacing: 0, opacity: 1 },
  },
};

/** 영상 스타일 → 어울리는 커버 디자인 */
export function coverDesignForStyle(styleId) {
  return { premium: 'box', emotional: 'box', cinematic: 'clean', vlog: 'clean', trendy: 'bold', cute: 'bold', info: 'bold' }[styleId] || 'clean';
}

export function wrapCoverTitle(text, per = 10) {
  const t = String(text || '').trim();
  if (t.includes('\n')) return t.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 3);
  if (t.length <= per) return [t];
  const words = t.split(/\s+/);
  let best = [t];
  let score = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' '), b = words.slice(i).join(' ');
    const s = Math.abs(a.length - b.length);
    if (s < score) { score = s; best = [a, b]; }
  }
  return best;
}

function shiftTimed(tl, dt) {
  for (const c of tl.captions || []) { c.start = +(c.start + dt).toFixed(3); c.end = +(c.end + dt).toFixed(3); }
  for (const t of tl.texts || []) { t.start = +Math.max(0, t.start + dt).toFixed(3); t.end = +(t.end + dt).toFixed(3); }
  for (const f of tl.sfx || []) f.time = +(f.time + dt).toFixed(3);
  for (const n of tl.narration?.segments || []) n.start = +(n.start + dt).toFixed(3);
  if (tl.music) tl.music.offset = +Math.max(0, (tl.music.offset || 0) - dt).toFixed(3);
}

/** 타임라인에서 커버 장면·커버 자막을 빼고 나머지 시간을 앞으로 당김 */
export function removeCover(tl) {
  const cov = tl.scenes.find((s) => s.isCover);
  tl.captions = (tl.captions || []).filter((c) => !c.isCover);
  if (cov) {
    tl.scenes = tl.scenes.filter((s) => !s.isCover);
    shiftTimed(tl, -cov.duration);
  }
  tl.total = +tl.scenes.reduce((a, s) => a + s.duration, 0).toFixed(3);
  return tl;
}

/**
 * tl.cover 설정대로 커버 장면을 (다시) 만든다.
 * media: 커버 사진/동영상 정보 {id, kind, orientation, ai, metrics}
 */
export function applyCover(tl, media) {
  removeCover(tl);
  const c = tl.cover;
  if (!c?.enabled || !media) return tl;
  const d = Math.max(0.4, Math.min(4, Number(c.duration) || 1));
  const design = COVER_DESIGNS[c.design] || COVER_DESIGNS.clean;
  const focus = c.focus || (media.ai?.focusX != null ? { x: media.ai.focusX, y: media.ai.focusY } : media.metrics?.focus || { x: 0.5, y: 0.5 });
  shiftTimed(tl, d);
  tl.scenes.unshift({
    id: 'sc_cover',
    isCover: true,
    mediaId: media.id,
    kind: media.kind,
    label: '커버',
    purpose: '커버(썸네일)',
    duration: +d.toFixed(3),
    motion: { type: 'subtle', intensity: 0.6 },
    fit: 'cover',
    focus,
    trimIn: media.kind === 'video' ? Math.min(c.trimIn || 0, Math.max(0, (media.duration || 1) - d)) : 0,
    speed: 1,
    keepAudio: false,
    transitionOut: { type: 'cut', duration: 0 },
    color: null,
    isHighlight: false,
  });
  const title = wrapCoverTitle(c.title);
  const tStyle = { ...design.title, ...(c.titleStyle || {}) };
  const blockH = title.length * tStyle.size * tStyle.lineSpacing + (tStyle.boxEnabled ? tStyle.boxPadding * 2 : 0);
  const pos = typeof c.position === 'number' ? c.position : design.position;
  tl.captions.unshift({
    id: 'cap_cover_title', sceneId: 'sc_cover', isCover: true, lines: title, highlight: (c.highlight || []).filter((w) => title.join(' ').includes(w)),
    start: 0, end: +d.toFixed(3), position: pos, animIn: 'none', animOut: 'fade', styleOverride: tStyle,
  });
  if (c.sub) {
    const sStyle = { ...design.sub };
    const gap = 30 + (sStyle.boxEnabled ? sStyle.boxPadding : 0) + (tStyle.boxEnabled ? tStyle.boxPadding : 0);
    const subY = (pos * OUT_H + blockH / 2 + gap + sStyle.size / 2) / OUT_H;
    tl.captions.splice(1, 0, {
      id: 'cap_cover_sub', sceneId: 'sc_cover', isCover: true, lines: [String(c.sub).slice(0, 30)], highlight: [],
      start: 0, end: +d.toFixed(3), position: +subY.toFixed(4), animIn: 'none', animOut: 'fade', styleOverride: sStyle,
    });
  }
  tl.total = +tl.scenes.reduce((a, s) => a + s.duration, 0).toFixed(3);
  return tl;
}
