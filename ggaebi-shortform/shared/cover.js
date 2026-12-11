// 영상 첫 장면 "커버" (플랫폼 썸네일이 되는 화면) — 서버 기획기와 브라우저 편집기가 함께 사용
// 커버는 일반 장면 1개 + 큰 제목 자막(+ 매장명·지역 줄)으로 표현되어, 미리보기·렌더링·캡컷 패키지에 그대로 반영된다.
import { OUT_H, safeAreaFor } from './timeline.js';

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
  // ---- 2026 숏폼 트렌드 디자인 (모두 이 프로그램의 오리지널 디자인, 폰트는 상업용 무료 OFL) ----
  sticker: {
    label: '스티커 팝형', desc: '노란 글씨 + 검정·흰 이중 테두리, 살짝 기울어진 스티커', position: 0.42,
    overlay: [{ t: 'dim', color: '#000000', a: 0.15 }],
    title: { font: 'blackhansans', size: 128, color: '#FFE94D', highlightColor: '#FF5A7A', outlineColor: '#111111', outlineWidth: 7, outline2Color: '#FFFFFF', outline2Width: 9, shadowColor: '#000000', shadowDepth: 6, shadowOpacity: 0.45, boxEnabled: false, lineSpacing: 1.12, letterSpacing: 0, rotate: -4, opacity: 1 },
    sub: { font: 'pretendard-extrabold', size: 46, color: '#FFFFFF', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#111111', boxOpacity: 0.9, boxPadding: 14, lineSpacing: 1.2, letterSpacing: 0, rotate: -4, opacity: 1 },
  },
  news: {
    label: '속보 뉴스형', desc: '빨간 띠 제목 + 노란 보조 문구, 하단 어둡게', position: 0.7,
    overlay: [{ t: 'grad', y: 0.5, h: 0.5, color: '#000000', from: 0, to: 0.65 }],
    title: { font: 'gothica1-black', size: 132, color: '#FFFFFF', highlightColor: '#FFE600', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#E8222B', boxOpacity: 1, boxPadding: 22, lineSpacing: 1.32, letterSpacing: 0, opacity: 1 },
    sub: { font: 'pretendard-extrabold', size: 46, color: '#111111', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#FFE600', boxOpacity: 1, boxPadding: 12, lineSpacing: 1.2, letterSpacing: 0, opacity: 1 },
  },
  magazine: {
    label: '매거진 커버형', desc: '흰 테두리 프레임 + 위쪽 명조 제목', position: 0.17,
    overlay: [{ t: 'grad', y: 0, h: 0.42, color: '#000000', from: 0.55, to: 0 }, { t: 'frame', inset: 40, w: 6, color: '#FFFFFF', a: 0.95 }],
    title: { font: 'songmyung', size: 112, color: '#FFFFFF', highlightColor: '#F3D9A4', outlineWidth: 0, shadowColor: '#000000', shadowDepth: 3, shadowOpacity: 0.5, boxEnabled: false, lineSpacing: 1.25, letterSpacing: 4, opacity: 1 },
    sub: { font: 'pretendard-regular', size: 38, color: '#FFFFFF', outlineWidth: 0, shadowColor: '#000000', shadowDepth: 2, shadowOpacity: 0.5, boxEnabled: false, lineSpacing: 1.2, letterSpacing: 8, opacity: 1 },
  },
  cinema: {
    label: '시네마 레터박스형', desc: '위아래 검은 띠 + 영화 자막 같은 명조 제목', position: 0.69,
    overlay: [{ t: 'grad', y: 0.45, h: 0.44, color: '#000000', from: 0, to: 0.5 }, { t: 'rect', x: 0, y: 0, w: 1, h: 0.11, color: '#000000', a: 1 }, { t: 'rect', x: 0, y: 0.89, w: 1, h: 0.11, color: '#000000', a: 1 }],
    title: { font: 'songmyung', size: 84, color: '#F5F0E6', highlightColor: '#E9C27A', outlineWidth: 0, shadowColor: '#000000', shadowDepth: 2, shadowOpacity: 0.5, boxEnabled: false, lineSpacing: 1.25, letterSpacing: 6, opacity: 1 },
    sub: { font: 'pretendard-regular', size: 34, color: '#CFC7B8', outlineWidth: 0, shadowDepth: 0, boxEnabled: false, lineSpacing: 1.2, letterSpacing: 10, opacity: 1 },
  },
  neon: {
    label: '네온 나이트형', desc: '어둡게 깔고 핑크·보라 네온 테두리', position: 0.45,
    overlay: [{ t: 'dim', color: '#0B0614', a: 0.45 }],
    title: { font: 'gugi', size: 110, color: '#FFF7FD', highlightColor: '#7CF9FF', outlineColor: '#FF4FB8', outlineWidth: 5, outline2Color: '#6A1FB0', outline2Width: 7, shadowDepth: 0, boxEnabled: false, lineSpacing: 1.2, letterSpacing: 2, opacity: 1 },
    sub: { font: 'sunflower', size: 46, color: '#7CF9FF', outlineColor: '#0B0614', outlineWidth: 3, shadowDepth: 0, boxEnabled: false, lineSpacing: 1.2, letterSpacing: 4, opacity: 1 },
  },
  diary: {
    label: '다이어리 손글씨형', desc: '크림색 메모지 위 손글씨, 살짝 기울임', position: 0.5,
    title: { font: 'gaegu', size: 104, color: '#4A3426', highlightColor: '#E46A4A', outlineWidth: 0, shadowColor: '#000000', shadowDepth: 0, boxEnabled: true, boxColor: '#FFF8E7', boxOpacity: 0.95, boxPadding: 24, lineSpacing: 1.35, letterSpacing: 0, rotate: 3, opacity: 1 },
    sub: { font: 'gaegu', size: 48, color: '#FFF8E7', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#4A3426', boxOpacity: 0.88, boxPadding: 12, lineSpacing: 1.2, letterSpacing: 0, rotate: 3, opacity: 1 },
  },
  pastel: {
    label: '파스텔 말랑형', desc: '동글동글 큰 글씨 + 핑크 테두리, 아래 파스텔 그라데이션', position: 0.64,
    overlay: [{ t: 'grad', y: 0.45, h: 0.55, color: '#FFB6D0', from: 0, to: 0.55 }],
    title: { font: 'dongle', size: 230, color: '#FFFFFF', highlightColor: '#FFF27A', outlineColor: '#FF7FAE', outlineWidth: 9, shadowDepth: 0, boxEnabled: false, lineSpacing: 0.95, letterSpacing: 0, opacity: 1 },
    sub: { font: 'jua', size: 48, color: '#FF6F9A', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#FFFFFF', boxOpacity: 0.95, boxPadding: 14, lineSpacing: 1.2, letterSpacing: 0, opacity: 1 },
  },
  brush: {
    label: '붓글씨 임팩트형', desc: '큼직한 붓글씨 + 하단 어둡게', position: 0.7,
    overlay: [{ t: 'grad', y: 0.4, h: 0.6, color: '#000000', from: 0, to: 0.7 }],
    title: { font: 'eastseadokdo', size: 200, color: '#FFFFFF', highlightColor: '#FFD58A', outlineWidth: 0, shadowColor: '#000000', shadowDepth: 5, shadowOpacity: 0.7, boxEnabled: false, lineSpacing: 1.0, letterSpacing: 0, opacity: 1 },
    sub: { font: 'pretendard-bold', size: 42, color: '#FFFFFF', outlineWidth: 0, shadowColor: '#000000', shadowDepth: 2, shadowOpacity: 0.6, boxEnabled: false, lineSpacing: 1.2, letterSpacing: 4, opacity: 1 },
  },
  retro: {
    label: '레트로 간판형', desc: '주황 간판 글씨 + 크림 이중 테두리', position: 0.36,
    title: { font: 'gugi', size: 112, color: '#FF7A1A', highlightColor: '#FFE14D', outlineColor: '#3B1D0E', outlineWidth: 6, outline2Color: '#FFE9C7', outline2Width: 8, shadowColor: '#000000', shadowDepth: 4, shadowOpacity: 0.4, boxEnabled: false, lineSpacing: 1.15, letterSpacing: 0, rotate: -3, opacity: 1 },
    sub: { font: 'dohyeon', size: 48, color: '#FFE9C7', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#3B1D0E', boxOpacity: 0.9, boxPadding: 12, lineSpacing: 1.2, letterSpacing: 0, rotate: -3, opacity: 1 },
  },
  marker: {
    label: '형광펜 강조형', desc: '노란 형광펜 띠 위 검정 굵은 글씨', position: 0.6,
    title: { font: 'pretendard-extrabold', size: 110, color: '#111111', highlightColor: '#E8222B', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#FFE600', boxOpacity: 1, boxPadding: 16, lineSpacing: 1.32, letterSpacing: -1, opacity: 1 },
    sub: { font: 'pretendard-bold', size: 44, color: '#FFFFFF', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#111111', boxOpacity: 0.9, boxPadding: 12, lineSpacing: 1.2, letterSpacing: 0, opacity: 1 },
  },
  minimal: {
    label: '미니멀 상단형', desc: '얇은 글씨 넓은 자간, 위쪽만 살짝 어둡게', position: 0.14,
    overlay: [{ t: 'grad', y: 0, h: 0.36, color: '#000000', from: 0.5, to: 0 }],
    title: { font: 'pretendard-regular', size: 88, color: '#FFFFFF', highlightColor: '#FFE7B0', outlineWidth: 0, shadowColor: '#000000', shadowDepth: 2, shadowOpacity: 0.55, boxEnabled: false, lineSpacing: 1.25, letterSpacing: 6, opacity: 1 },
    sub: { font: 'pretendard-regular', size: 34, color: '#FFFFFF', outlineWidth: 0, shadowColor: '#000000', shadowDepth: 2, shadowOpacity: 0.5, boxEnabled: false, lineSpacing: 1.2, letterSpacing: 10, opacity: 0.9 },
  },
  polaroid: {
    label: '폴라로이드형', desc: '흰 폴라로이드 테두리 + 아래 손글씨 메모', position: 0.645,
    overlay: [{ t: 'rect', x: 0, y: 0, w: 1, h: 0.03, color: '#FBFAF6', a: 1 }, { t: 'rect', x: 0, y: 0, w: 0.05, h: 1, color: '#FBFAF6', a: 1 }, { t: 'rect', x: 0.95, y: 0, w: 0.05, h: 1, color: '#FBFAF6', a: 1 }, { t: 'rect', x: 0, y: 0.58, w: 1, h: 0.42, color: '#FBFAF6', a: 1 }],
    title: { font: 'nanumpen', size: 100, color: '#2F2A26', highlightColor: '#D2553C', outlineWidth: 0, shadowDepth: 0, boxEnabled: false, lineSpacing: 1.05, letterSpacing: 0, opacity: 1 },
    sub: { font: 'nanumpen', size: 52, color: '#8A8178', outlineWidth: 0, shadowDepth: 0, boxEnabled: false, lineSpacing: 1.1, letterSpacing: 0, opacity: 1 },
  },
  tag: {
    label: '핑크 라벨형', desc: '핑크 라벨 위 흰 글씨, 살짝 기울인 태그', position: 0.3,
    overlay: [{ t: 'dim', color: '#000000', a: 0.1 }],
    title: { font: 'pretendard-extrabold', size: 104, color: '#FFFFFF', highlightColor: '#FFF27A', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#FF5C93', boxOpacity: 1, boxPadding: 22, lineSpacing: 1.35, letterSpacing: -1, rotate: -3, opacity: 1 },
    sub: { font: 'singleday', size: 52, color: '#FF5C93', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#FFFFFF', boxOpacity: 1, boxPadding: 12, lineSpacing: 1.2, letterSpacing: 0, rotate: -3, opacity: 1 },
  },
  // ---- 추가 디자인 (오리지널) ----
  unbox: {
    label: '언박싱 라벨형', desc: '아래쪽 흰 라벨 띠 + 굵은 검정 제목, 제품 사진이 주인공', position: 0.74,
    overlay: [{ t: 'rect', x: 0, y: 0.53, w: 1, h: 0.29, color: '#FFFFFF', a: 0.92 }],
    title: { font: 'pretendard-extrabold', size: 100, color: '#111111', highlightColor: '#E8533F', outlineWidth: 0, shadowDepth: 0, boxEnabled: false, lineSpacing: 1.18, letterSpacing: -1, opacity: 1 },
    sub: { font: 'pretendard-bold', size: 42, color: '#FFFFFF', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#111111', boxOpacity: 1, boxPadding: 12, lineSpacing: 1.2, letterSpacing: 1, opacity: 1 },
  },
  spec: {
    label: '테크 스펙형', desc: '어두운 하단 + 시안색 테크 글씨, 숫자·스펙 강조', position: 0.7,
    overlay: [{ t: 'grad', y: 0.45, h: 0.55, color: '#05090F', from: 0, to: 0.85 }],
    title: { font: 'orbit', size: 104, color: '#FFFFFF', highlightColor: '#53E3FF', outlineWidth: 0, shadowColor: '#000000', shadowDepth: 3, shadowOpacity: 0.6, boxEnabled: false, lineSpacing: 1.2, letterSpacing: 2, opacity: 1 },
    sub: { font: 'orbit', size: 42, color: '#53E3FF', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#0D1622', boxOpacity: 0.9, boxPadding: 12, lineSpacing: 1.2, letterSpacing: 4, opacity: 1 },
  },
  softcard: {
    label: '뽀얀 카드형', desc: '가운데 반투명 흰 카드 + 부드러운 고딕, 뷰티·일상', position: 0.5,
    overlay: [{ t: 'dim', color: '#FFFFFF', a: 0.12 }],
    title: { font: 'gowundodum', size: 92, color: '#5A3E48', highlightColor: '#D9798F', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#FFFFFF', boxOpacity: 0.86, boxPadding: 28, lineSpacing: 1.35, letterSpacing: 1, opacity: 1 },
    sub: { font: 'gowundodum', size: 42, color: '#FFFFFF', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#D9798F', boxOpacity: 0.92, boxPadding: 12, lineSpacing: 1.2, letterSpacing: 2, opacity: 1 },
  },
  bubble: {
    label: '버블 팝형', desc: '통통한 굵은 글씨 + 주황·흰 이중 테두리', position: 0.38,
    overlay: [{ t: 'dim', color: '#000000', a: 0.12 }],
    title: { font: 'bagelfatone', size: 124, color: '#FFFFFF', highlightColor: '#FFE94D', outlineColor: '#FF6A3D', outlineWidth: 8, outline2Color: '#FFFFFF', outline2Width: 6, shadowColor: '#000000', shadowDepth: 5, shadowOpacity: 0.35, boxEnabled: false, lineSpacing: 1.1, letterSpacing: 0, rotate: -3, opacity: 1 },
    sub: { font: 'pretendard-extrabold', size: 46, color: '#111111', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#FFE94D', boxOpacity: 1, boxPadding: 12, lineSpacing: 1.2, letterSpacing: 0, rotate: -3, opacity: 1 },
  },
  film: {
    label: '필름 프레임형', desc: '위아래 검정 필름 띠 + 크림색 레트로 손글씨', position: 0.78,
    overlay: [{ t: 'rect', x: 0, y: 0, w: 1, h: 0.08, color: '#111111', a: 1 }, { t: 'rect', x: 0, y: 0.92, w: 1, h: 0.08, color: '#111111', a: 1 }, { t: 'grad', y: 0.55, h: 0.37, color: '#2A1608', from: 0, to: 0.6 }],
    title: { font: 'yeonsung', size: 110, color: '#FFF1D6', highlightColor: '#FF9F43', outlineColor: '#4A2A14', outlineWidth: 4, shadowDepth: 3, shadowOpacity: 0.5, boxEnabled: false, lineSpacing: 1.15, letterSpacing: 0, opacity: 1 },
    sub: { font: 'yeonsung', size: 50, color: '#FFD9A0', outlineWidth: 0, shadowDepth: 2, shadowOpacity: 0.5, boxEnabled: false, lineSpacing: 1.2, letterSpacing: 2, opacity: 1 },
  },
  heavy: {
    label: '헤비 임팩트형', desc: '아주 굵은 글씨 노란 박스, 멀리서도 읽히는 썸네일', position: 0.3,
    overlay: [{ t: 'grad', y: 0, h: 0.5, color: '#000000', from: 0.35, to: 0 }],
    title: { font: 'gasoekone', size: 116, color: '#111111', highlightColor: '#E8222B', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#FFD400', boxOpacity: 1, boxPadding: 22, lineSpacing: 1.32, letterSpacing: 0, opacity: 1 },
    sub: { font: 'pretendard-extrabold', size: 46, color: '#FFFFFF', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#111111', boxOpacity: 0.9, boxPadding: 12, lineSpacing: 1.2, letterSpacing: 0, opacity: 1 },
  },
};

// 영상 스타일별로 잘 어울리는 커버 디자인 후보 (앞쪽일수록 잘 어울림)
const STYLE_COVERS = {
  premium: ['magazine', 'box', 'cinema', 'minimal'],
  emotional: ['box', 'diary', 'polaroid', 'minimal', 'brush'],
  cinematic: ['cinema', 'brush', 'clean', 'magazine'],
  vlog: ['polaroid', 'clean', 'diary', 'minimal'],
  trendy: ['sticker', 'bold', 'neon', 'marker', 'news'],
  cute: ['pastel', 'tag', 'sticker', 'diary'],
  info: ['marker', 'news', 'bold', 'clean'],
  unboxing: ['unbox', 'spec', 'clean', 'marker'],
  tech: ['spec', 'clean', 'minimal', 'news'],
  beauty: ['softcard', 'minimal', 'magazine', 'pastel'],
  calm: ['minimal', 'cinema', 'clean', 'box'],
  retro: ['retro', 'film', 'polaroid', 'diary'],
  editorial: ['magazine', 'minimal', 'softcard', 'box'],
  popart: ['bubble', 'sticker', 'bold', 'tag'],
  cozy: ['diary', 'polaroid', 'softcard', 'box'],
  night: ['neon', 'cinema', 'brush', 'film'],
};
export function coverDesignsForStyle(styleId) {
  return STYLE_COVERS[styleId] || ['clean', 'bold', 'box'];
}
/** 영상 스타일 → 어울리는 커버 디자인 (pick: 후보 중 몇 번째, 기본 첫 번째) */
export function coverDesignForStyle(styleId, pick = 0) {
  const list = coverDesignsForStyle(styleId);
  return list[((pick % list.length) + list.length) % list.length];
}

/**
 * 커버 장면 위에 깔리는 그래픽(어둡게·그라데이션·띠·프레임)을 SVG로 — 미리보기와 렌더링이 같은 SVG를 그린다.
 * overlay: [{t:'dim'|'grad'|'rect'|'frame', ...}] (x·y·w·h는 화면 비율 0~1, inset·w(frame)는 px)
 */
export function overlaySvg(overlay, W = 1080, H = 1920) {
  if (!overlay?.length) return null;
  const defs = [];
  const body = [];
  overlay.forEach((o, i) => {
    if (o.t === 'dim') body.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="${o.color}" fill-opacity="${o.a}"/>`);
    else if (o.t === 'rect') body.push(`<rect x="${(o.x * W).toFixed(1)}" y="${(o.y * H).toFixed(1)}" width="${(o.w * W).toFixed(1)}" height="${(o.h * H).toFixed(1)}" fill="${o.color}" fill-opacity="${o.a}"/>`);
    else if (o.t === 'grad') {
      defs.push(`<linearGradient id="g${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${o.color}" stop-opacity="${o.from}"/><stop offset="1" stop-color="${o.color}" stop-opacity="${o.to}"/></linearGradient>`);
      body.push(`<rect x="0" y="${(o.y * H).toFixed(1)}" width="${W}" height="${(o.h * H).toFixed(1)}" fill="url(#g${i})"/>`);
    } else if (o.t === 'frame') {
      const k = o.inset + o.w / 2;
      body.push(`<rect x="${k}" y="${k}" width="${W - 2 * k}" height="${H - 2 * k}" fill="none" stroke="${o.color}" stroke-opacity="${o.a}" stroke-width="${o.w}"/>`);
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><defs>${defs.join('')}</defs>${body.join('')}</svg>`;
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
    overlay: design.overlay || null,
  });
  const title = wrapCoverTitle(c.title);
  const tStyle = { ...design.title, ...(c.titleStyle || {}) };
  const blockH = title.length * tStyle.size * tStyle.lineSpacing + (tStyle.boxEnabled ? tStyle.boxPadding * 2 : 0);
  const sStyle = { ...design.sub };
  const gap = 30 + (sStyle.boxEnabled ? sStyle.boxPadding : 0) + (tStyle.boxEnabled ? tStyle.boxPadding : 0);
  const subH = c.sub && design.subPosition == null ? sStyle.size * (sStyle.lineSpacing || 1.2) + (sStyle.boxEnabled ? sStyle.boxPadding * 2 : 0) : 0;
  // 제목+보조 문구 덩어리 전체가 플랫폼 버튼·설명 영역(안전 영역) 안에 들어오게 같이 올리고 내림
  const sa = safeAreaFor(tl.platform);
  let cy = (typeof c.position === 'number' ? c.position : design.position) * OUT_H;
  cy = Math.min(cy, OUT_H - sa.bottom - 10 - (subH ? gap + subH : 0) - blockH / 2);
  cy = Math.max(cy, sa.top + 10 + blockH / 2);
  const pos = +(cy / OUT_H).toFixed(4);
  tl.captions.unshift({
    id: 'cap_cover_title', sceneId: 'sc_cover', isCover: true, lines: title, highlight: (c.highlight || []).filter((w) => title.join(' ').includes(w)),
    start: 0, end: +d.toFixed(3), position: pos, animIn: 'none', animOut: 'fade', styleOverride: tStyle,
  });
  if (c.sub) {
    const subY = design.subPosition ?? (cy + blockH / 2 + gap + subH / 2) / OUT_H;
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
  unboxing: { colors: ['#F4F4F1', '#DADBD6'], tone: 'dark', text: '#1C1C1C', accent: '#E8533F', font: 'pretendard-extrabold' },
  tech: { colors: ['#0D1622', '#1C2B3D'], tone: 'light', text: '#FFFFFF', accent: '#53E3FF', font: 'orbit' },
  beauty: { colors: ['#FBEFF1', '#F1D9DE'], tone: 'dark', text: '#6A3E4A', accent: '#D9798F', font: 'gowundodum' },
  calm: { colors: ['#E9E5DE', '#CFC8BC'], tone: 'dark', text: '#3E3A34', accent: '#8C7F6C', font: 'pretendard-regular' },
  retro: { colors: ['#F1DFC0', '#D9B98A'], tone: 'dark', text: '#4A2A14', accent: '#C65D2E', font: 'yeonsung' },
  editorial: { colors: ['#EDEBE7', '#D5D1CA'], tone: 'dark', text: '#222222', accent: '#8B7A5E', font: 'gowundodum' },
  popart: { colors: ['#FFD400', '#FF6A3D'], tone: 'dark', text: '#111111', accent: '#FFFFFF', font: 'bagelfatone' },
  cozy: { colors: ['#FFF4E2', '#F3DEC0'], tone: 'dark', text: '#5A4030', accent: '#D08A5A', font: 'gaegu' },
  night: { colors: ['#0B0B1A', '#24123A'], tone: 'light', text: '#FFF7FD', accent: '#7CF9FF', font: 'sunflower' },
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
