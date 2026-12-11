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
  // ---- 추가 스타일 (모두 이 프로그램의 오리지널 편집 규칙) ----
  unboxing: {
    id: 'unboxing', label: '언박싱 리뷰 스타일', desc: '상자 여는 순서대로 또박또박, 디테일은 확대해서 보여주는 제품 리뷰',
    avgScene: 2.2, minScene: 1.4, beatsPerCut: 2, transitions: ['cut', 'slideup', 'cut', 'wipeleft'], transitionDur: 0.25,
    motions: ['focusZoom', 'zoomIn', 'subtle', 'panUp', 'zoomOut'], subtitle: 'whitelabel', color: 'clean', sfxRate: 0.3, sfx: ['swish', 'pop', 'shutter'],
  },
  tech: {
    id: 'tech', label: '테크 스펙 리뷰 스타일', desc: '차가운 톤, 깔끔한 컷 전환, 숫자·스펙을 또렷하게',
    avgScene: 2.0, minScene: 1.3, beatsPerCut: 2, transitions: ['cut', 'wipeleft', 'slideleft', 'cut'], transitionDur: 0.22,
    motions: ['zoomIn', 'focusZoom', 'panLeft', 'subtle', 'panRight'], subtitle: 'techline', color: 'coolTech', sfxRate: 0.3, sfx: ['ding', 'swish', 'pop'],
  },
  beauty: {
    id: 'beauty', label: '뷰티·코스메틱 스타일', desc: '뽀얗고 부드러운 색감, 천천히 번지는 전환, 텍스처·발색 클로즈업',
    avgScene: 2.6, minScene: 1.8, beatsPerCut: 4, transitions: ['fade', 'fadewhite', 'fade', 'slideup'], transitionDur: 0.55,
    motions: ['focusZoom', 'zoomIn', 'subtle', 'kenBurns', 'zoomOut'], subtitle: 'softglow', color: 'softGlow', sfxRate: 0.15, sfx: ['sparkle', 'shutter'],
  },
  calm: {
    id: 'calm', label: '잔잔한 ASMR·디테일 스타일', desc: '느린 화면, 아주 미세한 움직임, 효과음 거의 없이 소리·질감에 집중',
    avgScene: 3.4, minScene: 2.4, beatsPerCut: 4, transitions: ['fade', 'fade', 'cut'], transitionDur: 0.8,
    motions: ['subtle', 'zoomIn', 'subtle', 'panRight', 'zoomOut'], subtitle: 'minimal', color: 'film', sfxRate: 0, sfx: [],
  },
  retro: {
    id: 'retro', label: '레트로 필름 스타일', desc: '바랜 필름 색감, 검정 페이드, 손글씨 간판 같은 자막',
    avgScene: 2.6, minScene: 1.8, beatsPerCut: 4, transitions: ['fadeblack', 'cut', 'fade', 'wiperight'], transitionDur: 0.45,
    motions: ['kenBurns', 'panRight', 'zoomIn', 'panLeft', 'subtle'], subtitle: 'yeonsung', color: 'vintage', sfxRate: 0.2, sfx: ['shutter', 'whoosh'],
  },
  editorial: {
    id: 'editorial', label: '매거진 에디토리얼 스타일', desc: '차분한 저채도, 넓은 자간의 얇은 자막, 잡지 화보처럼 여백 있게',
    avgScene: 3.0, minScene: 2.2, beatsPerCut: 4, transitions: ['fade', 'cut', 'fadewhite', 'fade'], transitionDur: 0.6,
    motions: ['panRight', 'zoomOut', 'subtle', 'panLeft', 'zoomIn'], subtitle: 'editorial', color: 'muted', sfxRate: 0.05, sfx: ['shutter'],
  },
  popart: {
    id: 'popart', label: '팝아트 하이텐션 스타일', desc: '아주 빠른 컷, 통통 튀는 굵은 자막, 쨍한 색감',
    avgScene: 1.2, minScene: 0.8, beatsPerCut: 1, transitions: ['cut', 'slideup', 'cut', 'slideleft', 'cut', 'wiperight'], transitionDur: 0.2,
    motions: ['zoomIn', 'focusZoom', 'panUp', 'zoomOut', 'panLeft'], subtitle: 'bubble', color: 'vivid', sfxRate: 0.5, sfx: ['pop', 'whoosh', 'swish'],
  },
  cozy: {
    id: 'cozy', label: '포근한 일상 스타일', desc: '크림빛 따뜻한 색감, 느긋한 전환, 다정한 손글씨 자막',
    avgScene: 2.6, minScene: 1.8, beatsPerCut: 4, transitions: ['fade', 'slideleft', 'fade', 'cut'], transitionDur: 0.5,
    motions: ['kenBurns', 'zoomIn', 'panRight', 'subtle', 'zoomOut'], subtitle: 'diary', color: 'cream', sfxRate: 0.12, sfx: ['sparkle', 'shutter'],
  },
  night: {
    id: 'night', label: '나이트 무드 스타일', desc: '어두운 밤 분위기, 네온 자막, 차가운 조명 색감 (바·야경·전시)',
    avgScene: 2.4, minScene: 1.5, beatsPerCut: 2, transitions: ['fadeblack', 'cut', 'slideleft', 'fade'], transitionDur: 0.4,
    motions: ['zoomIn', 'panLeft', 'kenBurns', 'focusZoom', 'panRight'], subtitle: 'neon', color: 'nightCool', sfxRate: 0.2, sfx: ['whoosh', 'swish'],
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
  // ---- 추가 자막 (오리지널 디자인 · 새 폰트도 모두 상업용 무료 OFL) ----
  bubble: { ...baseSub, id: 'bubble', label: '통통 버블 자막', font: 'bagelfatone', size: 86, hookSize: 104, color: '#FFFFFF', highlightColor: '#FFE94D', outlineColor: '#FF6A3D', outlineWidth: 6, outline2Color: '#FFFFFF', outline2Width: 4, shadowDepth: 3, shadowOpacity: 0.3, lineSpacing: 1.15, animIn: 'pop', animOut: 'popOut' },
  heavy: { ...baseSub, id: 'heavy', label: '헤비 임팩트 박스 자막', font: 'gasoekone', size: 84, hookSize: 102, color: '#111111', highlightColor: '#E8222B', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#FFD400', boxOpacity: 1, boxPadding: 14, lineSpacing: 1.35, animIn: 'pop', animOut: 'none' },
  softglow: { ...baseSub, id: 'softglow', label: '뽀얀 글로우 자막', font: 'gowundodum', size: 66, hookSize: 82, color: '#FFFFFF', highlightColor: '#FFC4D6', outlineColor: '#C9879A', outlineWidth: 2, shadowColor: '#7A4A58', shadowDepth: 3, shadowOpacity: 0.35, letterSpacing: 1, lineSpacing: 1.35, animIn: 'fade' },
  brushpen: { ...baseSub, id: 'brushpen', label: '붓펜 손글씨 자막', font: 'nanumbrush', size: 112, hookSize: 136, color: '#FFFFFF', highlightColor: '#FFE08A', outlineColor: '#1E1A16', outlineWidth: 3, shadowDepth: 3, shadowOpacity: 0.55, lineSpacing: 1.0, animIn: 'typewriter' },
  yeonsung: { ...baseSub, id: 'yeonsung', label: '레트로 손글씨 자막', font: 'yeonsung', size: 76, hookSize: 92, color: '#FFF1D6', highlightColor: '#FF9F43', outlineColor: '#4A2A14', outlineWidth: 4, shadowDepth: 2, shadowOpacity: 0.45, lineSpacing: 1.25, animIn: 'fade' },
  techline: { ...baseSub, id: 'techline', label: '테크 라인 자막', font: 'orbit', size: 64, hookSize: 80, color: '#FFFFFF', highlightColor: '#53E3FF', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#0D1622', boxOpacity: 0.78, boxPadding: 14, letterSpacing: 1, lineSpacing: 1.4, animIn: 'slideUp' },
  editorial: { ...baseSub, id: 'editorial', label: '에디토리얼 자간 자막', font: 'gowundodum', size: 54, hookSize: 68, color: '#FFFFFF', highlightColor: '#F2E3C6', outlineWidth: 0, shadowDepth: 2, shadowOpacity: 0.6, letterSpacing: 6, lineSpacing: 1.5, animIn: 'fade' },
  mintlabel: { ...baseSub, id: 'mintlabel', label: '민트 라벨 자막', font: 'pretendard-extrabold', size: 66, hookSize: 82, color: '#0E3B33', highlightColor: '#E8533F', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#B8F2E6', boxOpacity: 0.96, boxPadding: 14, lineSpacing: 1.4, animIn: 'pop' },
  pricetag: { ...baseSub, id: 'pricetag', label: '가격표 태그 자막', font: 'dohyeon', size: 72, hookSize: 88, color: '#FFFFFF', highlightColor: '#FFE94D', outlineWidth: 0, shadowDepth: 0, boxEnabled: true, boxColor: '#E8222B', boxOpacity: 0.95, boxPadding: 14, lineSpacing: 1.4, rotate: -2, animIn: 'pop', animOut: 'none' },
  comic: { ...baseSub, id: 'comic', label: '만화 말풍선 자막', font: 'dohyeon', size: 78, hookSize: 96, color: '#111111', highlightColor: '#E8222B', outlineWidth: 0, shadowColor: '#000000', shadowDepth: 5, shadowOpacity: 0.9, boxEnabled: true, boxColor: '#FFFFFF', boxOpacity: 1, boxPadding: 16, lineSpacing: 1.35, rotate: 2, animIn: 'pop' },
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
  clean: { label: '깨끗한 제품 컷', brightness: 0.03, contrast: 1.03, saturation: 1.0, temperature: -120, highlights: -0.03, shadows: 0.05, sharpen: 0.35 },
  coolTech: { label: '차가운 테크 톤', brightness: 0, contrast: 1.07, saturation: 0.94, temperature: -380, highlights: -0.04, shadows: -0.01, sharpen: 0.3 },
  softGlow: { label: '뽀얀 소프트 톤', brightness: 0.05, contrast: 0.95, saturation: 1.02, temperature: 120, highlights: -0.05, shadows: 0.08, sharpen: 0.1 },
  film: { label: '잔잔한 필름 톤', brightness: -0.01, contrast: 0.97, saturation: 0.88, temperature: 220, highlights: -0.05, shadows: 0.06, sharpen: 0.05 },
  cream: { label: '크림빛 포근한 톤', brightness: 0.03, contrast: 0.98, saturation: 0.98, temperature: 420, highlights: -0.03, shadows: 0.06, sharpen: 0.1 },
  muted: { label: '차분한 저채도 매거진', brightness: 0.01, contrast: 1.04, saturation: 0.8, temperature: 60, highlights: -0.05, shadows: 0.02, sharpen: 0.15 },
  nightCool: { label: '밤 조명 쿨톤', brightness: -0.02, contrast: 1.08, saturation: 1.05, temperature: -260, highlights: -0.06, shadows: -0.02, sharpen: 0.15 },
};

export const MOODS = ['자동', '따뜻하고 감성적인', '세련되고 고급스러운', '밝고 경쾌한', '귀엽고 사랑스러운', '차분하고 잔잔한', '트렌디하고 힙한', '정보 위주로 깔끔한',
  '포근하고 아늑한', '시원하고 청량한', '레트로하고 빈티지한', '몽환적이고 신비로운', '활기차고 신나는', '미니멀하고 모던한', '꾸밈없이 솔직한', '유쾌하고 재밌는'];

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
  if (blog.category === 'product') {
    if (/화장품|코스메틱|립|쿠션|파운데이션|세럼|크림|토너|향수|네일|스킨케어|뷰티|발색/.test(text)) return { styleId: 'beauty', reason: '뷰티 제품이라 뽀얀 색감에 텍스처·발색을 살리는 뷰티 스타일을 추천해요.' };
    if (/이어폰|헤드폰|노트북|태블릿|스마트폰|키보드|마우스|충전|배터리|모니터|카메라|스피커|워치|가전|스펙|GB|mAh/i.test(text)) return { styleId: 'tech', reason: '전자기기라 스펙을 또렷하게 보여주는 테크 리뷰 스타일을 추천해요.' };
    return { styleId: 'unboxing', reason: '제품 리뷰라 패키지부터 디테일까지 순서대로 보여주는 언박싱 스타일을 추천해요.' };
  }
  if ((blog.menus || []).length >= 4) return { styleId: 'info', reason: '메뉴·가격 정보가 많아 정보 전달형 스타일을 추천해요.' };
  if (avgBright < 0.38) return { styleId: 'cinematic', reason: '사진이 전체적으로 어두운 분위기라 시네마틱 스타일을 추천해요.' };
  if (avgWarm > 0.06) return { styleId: 'emotional', reason: '따뜻한 색감의 사진이 많아 감성 스타일을 추천해요.' };
  return { styleId: 'trendy', reason: '기본 추천: 리듬감 있는 릴스 스타일' };
}

function avg(a) {
  return a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0;
}
