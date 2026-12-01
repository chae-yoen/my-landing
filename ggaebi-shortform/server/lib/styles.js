// 영상 스타일·자막 스타일·색감 프리셋 + 사용자 학습 스타일 저장소
import { STYLES_FILE, readJson, writeJsonAtomic } from './config.js';

export const VIDEO_STYLES = {
  emotional: {
    id: 'emotional', label: '감성적인 맛집 소개', desc: '따뜻한 색감, 자연스러운 화면 전환, 감성적인 배경음악, 깔끔한 자막',
    avgScene: 2.6, minScene: 1.8, beatsPerCut: 4, transitions: ['fade', 'fade', 'fadewhite', 'cut'], transitionDur: 0.5,
    motions: ['kenBurns', 'zoomIn', 'panRight', 'focusZoom', 'zoomOut', 'panLeft'], subtitle: 'ivory', color: 'warm', sfxRate: 0.15, sfx: ['shutter', 'whoosh'],
  },
  trendy: {
    id: 'trendy', label: '트렌디한 릴스 스타일', desc: '빠른 장면 전환, 음악 비트에 맞춘 편집, 시선을 끄는 자막',
    avgScene: 1.5, minScene: 0.9, beatsPerCut: 2, transitions: ['cut', 'slideleft', 'cut', 'slideup', 'wipeleft'], transitionDur: 0.25,
    motions: ['focusZoom', 'zoomIn', 'panLeft', 'zoomOut', 'panUp', 'kenBurns'], subtitle: 'bold', color: 'vivid', sfxRate: 0.4, sfx: ['whoosh', 'pop', 'swish'],
  },
  premium: {
    id: 'premium', label: '고급스러운 프리미엄 스타일', desc: '세련된 폰트와 차분한 음악, 부드러운 화면 움직임',
    avgScene: 3.0, minScene: 2.2, beatsPerCut: 4, transitions: ['fade', 'fadeblack', 'fade'], transitionDur: 0.7,
    motions: ['zoomIn', 'panRight', 'subtle', 'zoomOut', 'panLeft', 'kenBurns'], subtitle: 'serif', color: 'luxWarm', sfxRate: 0.05, sfx: ['whoosh'],
  },
  cute: {
    id: 'cute', label: '귀엽고 발랄한 스타일', desc: '밝은 색감과 경쾌한 음악, 통통 튀는 자막',
    avgScene: 2.0, minScene: 1.2, beatsPerCut: 2, transitions: ['slideup', 'wiperight', 'fadewhite', 'slideleft'], transitionDur: 0.35,
    motions: ['zoomIn', 'focusZoom', 'panUp', 'kenBurns', 'zoomOut'], subtitle: 'pastel', color: 'bright', sfxRate: 0.35, sfx: ['sparkle', 'pop'],
  },
  cinematic: {
    id: 'cinematic', label: '시네마틱 스타일', desc: '영화 같은 색감, 자연스러운 줌, 몰입감 있는 편집',
    avgScene: 3.2, minScene: 2.4, beatsPerCut: 4, transitions: ['fadeblack', 'fade', 'fade'], transitionDur: 0.8,
    motions: ['kenBurns', 'panRight', 'zoomIn', 'panLeft', 'zoomOut'], subtitle: 'minimal', color: 'cinematic', sfxRate: 0.05, sfx: ['whoosh'],
  },
  info: {
    id: 'info', label: '정보 전달형 스타일', desc: '위치·메뉴·가격·특징을 효율적으로 전달',
    avgScene: 2.4, minScene: 1.6, beatsPerCut: 4, transitions: ['cut', 'slideleft', 'cut'], transitionDur: 0.3,
    motions: ['zoomIn', 'focusZoom', 'panLeft', 'subtle', 'kenBurns'], subtitle: 'keyword', color: 'natural', sfxRate: 0.25, sfx: ['ding', 'pop'],
  },
  vlog: {
    id: 'vlog', label: '브이로그 스타일', desc: '방문 순서대로 자연스럽게 이어지는 이야기',
    avgScene: 2.2, minScene: 1.5, beatsPerCut: 4, transitions: ['fade', 'cut', 'slideleft', 'fade'], transitionDur: 0.4,
    motions: ['panRight', 'kenBurns', 'zoomIn', 'panLeft', 'subtle'], subtitle: 'vlog', color: 'warm', sfxRate: 0.15, sfx: ['shutter', 'swish'],
  },
};

const baseSub = {
  font: 'pretendard-bold', size: 72, color: '#FFFFFF', highlightColor: '#FFE08A', outlineColor: '#000000', outlineWidth: 4,
  shadowColor: '#000000', shadowDepth: 2, shadowOpacity: 0.5, boxEnabled: false, boxColor: '#000000', boxOpacity: 0.55, boxPadding: 18,
  opacity: 1, position: 'bottom', lineSpacing: 1.25, animIn: 'fade', animOut: 'fade', letterSpacing: 0, hookSize: 88,
  outline2Color: '#FFFFFF', outline2Width: 0, rotate: 0,
};

export const SUBTITLE_STYLES = {
  white: { ...baseSub, id: 'white', label: '깔끔한 화이트 자막' },
  ivory: { ...baseSub, id: 'ivory', label: '감성적인 아이보리 자막', color: '#FFF6E5', outlineColor: '#3B2F25', outlineWidth: 3, shadowDepth: 3, shadowOpacity: 0.35, highlightColor: '#FFD9A0', animIn: 'fade' },
  bold: { ...baseSub, id: 'bold', label: '트렌디한 볼드 자막', font: 'blackhansans', size: 84, hookSize: 100, outlineWidth: 6, highlightColor: '#FFE600', animIn: 'pop', animOut: 'none' },
  serif: { ...baseSub, id: 'serif', label: '고급스러운 명조체 자막', font: 'nanummyeongjo-bold', size: 66, hookSize: 78, color: '#F7F1E6', outlineWidth: 0, shadowDepth: 3, shadowOpacity: 0.6, highlightColor: '#E8C98B', lineSpacing: 1.4, letterSpacing: 2 },
  pastel: { ...baseSub, id: 'pastel', label: '귀여운 파스텔 자막', font: 'jua', size: 78, hookSize: 92, color: '#5B3A4A', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#FFE3EC', boxOpacity: 0.92, boxPadding: 20, highlightColor: '#FF6F9A', animIn: 'pop' },
  keyword: { ...baseSub, id: 'keyword', label: '키워드 강조형 자막', font: 'pretendard-extrabold', size: 74, hookSize: 90, highlightColor: '#7CFFB2', outlineWidth: 5, animIn: 'slideUp' },
  minimal: { ...baseSub, id: 'minimal', label: '미니멀 자막', font: 'pretendard-regular', size: 58, hookSize: 70, outlineWidth: 0, shadowDepth: 2, shadowOpacity: 0.7, highlightColor: '#FFFFFF', letterSpacing: 1 },
  vlog: { ...baseSub, id: 'vlog', label: '브이로그 스타일 자막', font: 'nanumpen', size: 92, hookSize: 108, color: '#FFFFFF', outlineWidth: 0, boxEnabled: true, boxColor: '#2F3E34', boxOpacity: 0.6, boxPadding: 16, highlightColor: '#C8F0C0', animIn: 'typewriter' },
  // ---- 2026 숏폼 트렌드 자막 (오리지널 디자인 · 폰트는 모두 상업용 무료 OFL) ----
  sticker: { ...baseSub, id: 'sticker', label: '스티커 이중테두리 자막', font: 'blackhansans', size: 80, hookSize: 98, color: '#FFE94D', highlightColor: '#FF5A7A', outlineColor: '#111111', outlineWidth: 5, outline2Color: '#FFFFFF', outline2Width: 6, shadowDepth: 3, shadowOpacity: 0.35, animIn: 'pop', animOut: 'none' },
  marker: { ...baseSub, id: 'marker', label: '노랑 형광펜 자막', font: 'pretendard-extrabold', size: 68, hookSize: 84, color: '#111111', highlightColor: '#E8222B', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#FFE600', boxOpacity: 1, boxPadding: 12, lineSpacing: 1.4, animIn: 'slideUp' },
  blackbox: { ...baseSub, id: 'blackbox', label: '블랙 박스 자막 (뉴스형)', font: 'pretendard-extrabold', size: 66, hookSize: 82, color: '#FFFFFF', highlightColor: '#FFD400', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#000000', boxOpacity: 0.85, boxPadding: 14, lineSpacing: 1.4, animIn: 'fade' },
  whitelabel: { ...baseSub, id: 'whitelabel', label: '화이트 라벨 자막 (스토리형)', font: 'pretendard-bold', size: 66, hookSize: 82, color: '#111111', highlightColor: '#FF4D6D', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#FFFFFF', boxOpacity: 0.95, boxPadding: 14, lineSpacing: 1.4, animIn: 'pop' },
  impact: { ...baseSub, id: 'impact', label: '예능 임팩트 자막', font: 'gothica1-black', size: 108, hookSize: 128, color: '#FFFFFF', highlightColor: '#FFE600', outlineColor: '#000000', outlineWidth: 7, shadowDepth: 4, shadowOpacity: 0.6, lineSpacing: 1.15, animIn: 'pop', animOut: 'none' },
  neon: { ...baseSub, id: 'neon', label: '네온 글로우 자막', font: 'sunflower', size: 74, hookSize: 90, color: '#FFF7FD', highlightColor: '#7CF9FF', outlineColor: '#FF4FB8', outlineWidth: 4, outline2Color: '#5B1E8C', outline2Width: 5, shadowDepth: 0, letterSpacing: 1, animIn: 'fade' },
  dongle: { ...baseSub, id: 'dongle', label: '동글 말랑 자막', font: 'dongle', size: 170, hookSize: 200, color: '#FFFFFF', highlightColor: '#FFD6F0', outlineColor: '#5A4A8A', outlineWidth: 6, shadowDepth: 0, lineSpacing: 0.95, animIn: 'pop' },
  diary: { ...baseSub, id: 'diary', label: '다이어리 손글씨 자막', font: 'gaegu', size: 74, hookSize: 90, color: '#4A3426', highlightColor: '#E46A4A', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#FFF8E7', boxOpacity: 0.92, boxPadding: 14, lineSpacing: 1.4, rotate: -2, animIn: 'fade' },
  brush: { ...baseSub, id: 'brush', label: '붓글씨 감성 자막', font: 'eastseadokdo', size: 118, hookSize: 146, color: '#FFFFFF', highlightColor: '#FFD58A', outlineWidth: 0, shadowDepth: 4, shadowOpacity: 0.7, lineSpacing: 1.05, animIn: 'fade' },
  retro: { ...baseSub, id: 'retro', label: '레트로 간판 자막', font: 'gugi', size: 70, hookSize: 86, color: '#FF7A1A', highlightColor: '#FFE14D', outlineColor: '#3B1D0E', outlineWidth: 4, outline2Color: '#FFE9C7', outline2Width: 5, shadowDepth: 2, shadowOpacity: 0.4, animIn: 'pop' },
  cinema: { ...baseSub, id: 'cinema', label: '시네마 명조 자막', font: 'songmyung', size: 62, hookSize: 76, color: '#F5F0E6', highlightColor: '#E9C27A', outlineWidth: 0, shadowDepth: 3, shadowOpacity: 0.65, letterSpacing: 3, lineSpacing: 1.4, animIn: 'fade' },
  pinktag: { ...baseSub, id: 'pinktag', label: '핑크 태그 자막', font: 'singleday', size: 74, hookSize: 90, color: '#FFFFFF', highlightColor: '#FFF27A', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#FF5C93', boxOpacity: 0.95, boxPadding: 14, lineSpacing: 1.4, rotate: -3, animIn: 'pop' },
};

// 색감 프리셋 — 과도한 왜곡을 피하도록 보정 폭을 작게 유지
export const COLOR_PRESETS = {
  natural: { label: '자연스러운 원본 색감', brightness: 0, contrast: 1, saturation: 1, temperature: 0, highlights: 0, shadows: 0, sharpen: 0 },
  warm: { label: '따뜻한 감성', brightness: 0.01, contrast: 1.02, saturation: 1.05, temperature: 350, highlights: -0.03, shadows: 0.03, sharpen: 0.2 },
  bright: { label: '깨끗하고 밝은 느낌', brightness: 0.04, contrast: 1.0, saturation: 1.06, temperature: 0, highlights: -0.02, shadows: 0.06, sharpen: 0.25 },
  luxWarm: { label: '고급스러운 웜톤', brightness: -0.02, contrast: 1.08, saturation: 0.95, temperature: 450, highlights: -0.05, shadows: -0.02, sharpen: 0.15 },
  cinematic: { label: '시네마틱', brightness: -0.03, contrast: 1.1, saturation: 0.9, temperature: 150, highlights: -0.06, shadows: -0.03, sharpen: 0.1 },
  vintage: { label: '빈티지 감성', brightness: 0.02, contrast: 0.94, saturation: 0.82, temperature: 500, highlights: -0.04, shadows: 0.07, sharpen: 0 },
  vivid: { label: '선명한 음식 색감', brightness: 0.01, contrast: 1.06, saturation: 1.14, temperature: 120, highlights: -0.02, shadows: 0.02, sharpen: 0.35 },
};

export const MOODS = ['자동', '따뜻하고 감성적인', '세련되고 고급스러운', '밝고 경쾌한', '귀엽고 사랑스러운', '차분하고 잔잔한', '트렌디하고 힙한', '정보 위주로 깔끔한'];

export const PLATFORMS = {
  naverclip: '네이버 클립',
  reels: '인스타그램 릴스',
  shorts: '유튜브 쇼츠',
  tiktok: '틱톡',
  all: '전체 플랫폼 공용',
};

// ---- 사용자 저장 스타일 (학습/커스텀) ----
export function userStyles() {
  return readJson(STYLES_FILE, { subtitle: [], video: [], learned: [], activeLearnedId: null });
}

export function saveUserStyles(next) {
  writeJsonAtomic(STYLES_FILE, next);
  return next;
}

export function allSubtitleStyles() {
  const u = userStyles();
  return [...Object.values(SUBTITLE_STYLES).map((s) => ({ ...s, builtin: true })), ...u.subtitle];
}

export function subtitleStyleById(id) {
  return allSubtitleStyles().find((s) => s.id === id) || SUBTITLE_STYLES.white;
}

export function activeLearnedStyle() {
  const u = userStyles();
  return u.learned.find((l) => l.id === u.activeLearnedId && l.approved) || null;
}

/** 블로그 카테고리·사진 분위기 기반 규칙 추천 (AI 미연결 시) */
export function ruleRecommendStyle(blog, media) {
  const text = JSON.stringify(blog);
  const avgWarm = avg(media.map((m) => m.metrics?.warmth || 0));
  const avgBright = avg(media.map((m) => m.metrics?.brightness || 0.5));
  if (/오마카세|파인다이닝|코스|호텔|스위트|라운지|기념일|프라이빗/.test(text)) return { styleId: 'premium', reason: '코스·기념일·프라이빗 등 고급스러운 키워드가 있어 프리미엄 스타일을 추천해요.' };
  if (blog.category === 'cafe' && /디저트|케이크|딸기|귀여|캐릭터|마카롱/.test(text)) return { styleId: 'cute', reason: '디저트·카페 콘텐츠라 밝고 발랄한 스타일을 추천해요.' };
  if (blog.category === 'travel') return { styleId: 'vlog', reason: '여행 콘텐츠라 방문 순서를 따라가는 브이로그 스타일을 추천해요.' };
  if (blog.category === 'product') return { styleId: 'info', reason: '제품 리뷰라 특징·가격을 전달하는 정보형 스타일을 추천해요.' };
  if ((blog.menus || []).length >= 4) return { styleId: 'info', reason: '메뉴·가격 정보가 많아 정보 전달형 스타일을 추천해요.' };
  if (avgBright < 0.38) return { styleId: 'cinematic', reason: '사진이 전체적으로 어두운 분위기라 시네마틱 스타일을 추천해요.' };
  if (avgWarm > 0.06) return { styleId: 'emotional', reason: '따뜻한 색감의 사진이 많아 감성 스타일을 추천해요.' };
  return { styleId: 'trendy', reason: '기본 추천: 리듬감 있는 릴스 스타일' };
}

function avg(a) {
  return a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0;
}
