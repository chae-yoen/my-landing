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

// ---------------- 마무리(엔딩) 장면 ----------------
// 마지막에 배경(스타일 색상 / 사진 블러 / AI 생성 이미지) + 끝맺는 멘트로 부드럽게 끝낸다.
// 배경 이미지는 서버가 만든 파일(bgFile)을 미리보기와 렌더링이 똑같이 사용한다.

export const OUTRO_PALETTES = {
  emotional: { colors: ['#F3E6D3', '#D8C1A3'], tone: 'dark', text: '#4A3A2C', accent: '#8A6A44', font: 'pretendard-extrabold' },
  premium: { colors: ['#1E1915', '#3B2F27'], tone: 'light', text: '#F7F1E6', accent: '#E8C98B', font: 'nanummyeongjo-bold' },
  cinematic: { colors: ['#0E1012', '#262B30'], tone: 'light', text: '#FFFFFF', accent: '#D9C7A0', font: 'pretendard-bold' },
  trendy: { colors: ['#FF6A88', '#FFB36B'], tone: 'light', text: '#FFFFFF', accent: '#FFF2A8', font: 'blackhansans' },
  cute: { colors: ['#FFE3EC', '#FFF3D9'], tone: 'dark', text: '#6B3A50', accent: '#FF6F9A', font: 'jua' },
  info: { colors: ['#E8F5EC', '#BFE3C8'], tone: 'dark', text: '#24503A', accent: '#2F6B48', font: 'pretendard-extrabold' },
  vlog: { colors: ['#DFE6D8', '#B7C6AE'], tone: 'dark', text: '#2F3E34', accent: '#4F7A5C', font: 'nanumpen' },
};

export function outroPalette(styleId) {
  return OUTRO_PALETTES[styleId] || OUTRO_PALETTES.emotional;
}

export function removeOutro(tl) {
  const o = tl.scenes.find((s) => s.isOutro);
  tl.captions = (tl.captions || []).filter((c) => !c.isOutro);
  if (o) {
    tl.scenes = tl.scenes.filter((s) => !s.isOutro);
    const last = tl.scenes[tl.scenes.length - 1];
    if (last && tl.outro?.prevTransition) last.transitionOut = tl.outro.prevTransition;
  }
  tl.endFade = 0;
  tl.total = +tl.scenes.reduce((a, s) => a + s.duration, 0).toFixed(3);
  return tl;
}

/** tl.outro 설정대로 마지막 장면(엔딩)을 다시 만든다 */
export function applyOutro(tl) {
  removeOutro(tl);
  const o = tl.outro;
  if (!o?.enabled) return tl;
  const d = Math.max(1, Math.min(6, Number(o.duration) || 2));
  const start = tl.scenes.reduce((a, s) => a + s.duration, 0);
  const last = tl.scenes[tl.scenes.length - 1];
  if (last) {
    o.prevTransition = { ...(last.transitionOut || { type: 'cut', duration: 0 }) };
    last.transitionOut = { type: o.transition || 'fade', duration: Math.min(0.6, last.duration * 0.4, d * 0.4) };
  }
  tl.scenes.push({
    id: 'sc_outro', isOutro: true, mediaId: o.mediaId || null, bgFile: o.bgFile || null, kind: 'image',
    label: '엔딩', purpose: '마무리(엔딩)', duration: +d.toFixed(3),
    motion: { type: 'subtle', intensity: 0.5 }, fit: 'cover', focus: { x: 0.5, y: 0.5 },
    trimIn: 0, speed: 1, keepAudio: false, transitionOut: { type: 'cut', duration: 0 }, color: null, isHighlight: false,
  });
  const pal = outroPalette(tl.styleId);
  const light = (o.textTone || pal.tone) === 'light';
  const textColor = light ? '#FFFFFF' : pal.text;
  const accent = light ? (pal.tone === 'light' ? pal.accent : '#FFE9B0') : pal.accent;
  const base = { outlineColor: '#000000', outlineWidth: 0, shadowColor: '#000000', shadowDepth: light ? 3 : 0, shadowOpacity: 0.5, boxEnabled: false, boxPadding: 14, lineSpacing: 1.3, letterSpacing: 0, opacity: 1 };
  const titleStyle = { ...base, font: o.font || pal.font, size: 92, color: textColor, highlightColor: accent };
  const subStyle = { ...base, font: 'pretendard-bold', size: 50, color: accent, highlightColor: accent };
  const ctaStyle = { ...base, font: 'pretendard-regular', size: 42, color: textColor, highlightColor: textColor, opacity: 0.88 };
  const end = +(start + d).toFixed(3);
  const titleLines = wrapCoverTitle(o.title, 12).slice(0, 2);
  const pos = typeof o.position === 'number' ? o.position : 0.43;
  const titleH = titleLines.length * titleStyle.size * titleStyle.lineSpacing;
  let y = pos * OUT_H + titleH / 2;
  const add = (id, lines, style, delay, anim, posY) => tl.captions.push({
    id, sceneId: 'sc_outro', isOutro: true, lines, highlight: [], start: +Math.min(end - 0.4, start + delay).toFixed(3), end, position: +(posY / OUT_H).toFixed(4), animIn: anim, animOut: 'none', styleOverride: style,
  });
  if (titleLines.length && titleLines[0]) add('cap_outro_title', titleLines, titleStyle, 0.25, 'slideUp', pos * OUT_H);
  if (o.sub) { y += 40 + subStyle.size / 2; add('cap_outro_sub', [String(o.sub).slice(0, 30)], subStyle, 0.5, 'fade', y); y += subStyle.size / 2; }
  if (o.cta) { y += 36 + ctaStyle.size / 2; add('cap_outro_cta', [String(o.cta).slice(0, 30)], ctaStyle, 0.8, 'fade', y); }
  tl.captions.sort((a, b) => a.start - b.start);
  tl.endFade = Math.max(0, Math.min(1.5, o.endFade ?? 0.6));
  tl.total = +tl.scenes.reduce((a, s) => a + s.duration, 0).toFixed(3);
  return tl;
}
