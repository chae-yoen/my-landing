// 공용 타임라인 수학 — 서버 렌더러(FFmpeg/sharp)와 브라우저 미리보기(canvas)가 "같은 코드"를 사용한다.
// 미리보기와 최종 렌더링 결과의 장면 길이·움직임·전환·자막 타이밍이 일치하도록 하는 핵심 모듈.

export const OUT_W = 1080;
export const OUT_H = 1920;
export const FPS = 30;
export const VIEW_ASPECT = OUT_W / OUT_H; // 9:16

export const TRANSITIONS = {
  cut: { label: '컷 (바로 전환)', ffmpeg: null },
  fade: { label: '부드러운 크로스페이드', ffmpeg: 'fade' },
  fadeblack: { label: '검정 페이드', ffmpeg: 'fadeblack' },
  fadewhite: { label: '흰색 페이드', ffmpeg: 'fadewhite' },
  slideleft: { label: '왼쪽으로 밀기', ffmpeg: 'slideleft' },
  slideright: { label: '오른쪽으로 밀기', ffmpeg: 'slideright' },
  slideup: { label: '위로 밀기', ffmpeg: 'slideup' },
  slidedown: { label: '아래로 밀기', ffmpeg: 'slidedown' },
  wipeleft: { label: '왼쪽 와이프', ffmpeg: 'wipeleft' },
  wiperight: { label: '오른쪽 와이프', ffmpeg: 'wiperight' },
};

export const MOTIONS = {
  zoomIn: '부드러운 줌인',
  zoomOut: '부드러운 줌아웃',
  panLeft: '왼쪽으로 패닝',
  panRight: '오른쪽으로 패닝',
  panUp: '위로 이동',
  panDown: '아래로 이동',
  kenBurns: '켄 번즈 (줌+이동)',
  focusZoom: '피사체 중심 확대',
  subtle: '아주 미세한 움직임',
};

export const FITS = {
  cover: '화면 가득 (자동 크롭)',
  blurFill: '배경 블러 + 원본 전체',
  pan: '가로 사진 전체를 패닝으로',
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const easeInOutSine = (p) => (1 - Math.cos(Math.PI * clamp(p, 0, 1))) / 2;
export const easeOutCubic = (p) => 1 - Math.pow(1 - clamp(p, 0, 1), 3);

export function transitionDuration(scene) {
  const t = scene?.transitionOut;
  if (!t || !t.type || t.type === 'cut') return 0;
  return clamp(Number(t.duration) || 0.5, 0.15, 1.5);
}

/**
 * 장면 배치 계산. 장면 i는 명목상 [start, start+duration] 구간을 차지하고,
 * 전환은 경계 b를 중심으로 [b - T/2, b + T/2] 동안 진행된다.
 * 따라서 각 클립은 leadIn(앞 전환의 절반) + duration + tail(뒤 전환의 절반) 길이로 렌더링된다.
 * 전체 영상 길이 = 장면 길이의 합 (전환이 길이를 줄이지 않음).
 */
export function layoutScenes(scenes) {
  const out = [];
  let t = 0;
  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    const dur = Math.max(0.3, Number(s.duration) || 2);
    const prevT = i > 0 ? transitionDuration(scenes[i - 1]) : 0;
    const nextT = i < scenes.length - 1 ? transitionDuration(s) : 0;
    let leadIn = prevT / 2;
    let tail = nextT / 2;
    out.push({
      id: s.id,
      index: i,
      start: round3(t),
      end: round3(t + dur),
      duration: dur,
      leadIn,
      tail,
      clipStart: round3(t - leadIn),
      clipDuration: round3(leadIn + dur + tail),
    });
    t += dur;
  }
  return { items: out, total: round3(t) };
}

export function round3(v) {
  return Math.round(v * 1000) / 1000;
}

/** 프레임 단위로 맞춘 장면 길이 (렌더러와 미리보기가 동일한 프레임 수를 쓰도록) */
export function framesOf(sec) {
  return Math.max(1, Math.round(sec * FPS));
}

/**
 * 캔버스(원본 사진을 가공한 이미지) 안에서 9:16 뷰포트의 기본 크기 (정규화 좌표).
 * canvasAspect = cw/ch
 */
export function baseViewport(canvasAspect) {
  if (canvasAspect >= VIEW_ASPECT) return { vw: VIEW_ASPECT / canvasAspect, vh: 1 };
  return { vw: 1, vh: canvasAspect / VIEW_ASPECT };
}

/**
 * 움직임 키프레임 계산. focus = 피사체 중심 (0~1 정규화 좌표).
 * 반환: { from: {z,cx,cy}, to: {z,cx,cy}, ease }
 */
export function motionKeyframes(motion, canvasAspect, focus) {
  const type = motion?.type || 'kenBurns';
  const k = clamp(Number(motion?.intensity ?? 1), 0.2, 2.5);
  const fx = clamp(focus?.x ?? 0.5, 0, 1);
  const fy = clamp(focus?.y ?? 0.5, 0, 1);
  const { vw, vh } = baseViewport(canvasAspect);
  const wideSpare = 1 - vw; // 가로 여유
  const tallSpare = 1 - vh; // 세로 여유
  switch (type) {
    case 'zoomIn':
      return { from: { z: 1.0, cx: fx, cy: fy }, to: { z: 1 + 0.16 * k, cx: fx, cy: fy }, ease: 'sine' };
    case 'zoomOut':
      return { from: { z: 1 + 0.16 * k, cx: fx, cy: fy }, to: { z: 1.0, cx: fx, cy: fy }, ease: 'sine' };
    case 'focusZoom':
      return { from: { z: 1.02, cx: 0.5, cy: 0.5 }, to: { z: 1 + 0.32 * k, cx: fx, cy: fy }, ease: 'sine' };
    case 'panLeft':
    case 'panRight': {
      // 가로 여유가 충분하면 전체 폭을 훑고, 아니면 살짝 확대 후 이동
      const z = wideSpare > 0.12 ? 1.0 : 1.12 + 0.04 * k;
      const span = wideSpare > 0.12 ? 1 : 0.5 * k;
      const a = 0.5 - span / 2, b = 0.5 + span / 2;
      const [x0, x1] = type === 'panRight' ? [a, b] : [b, a];
      // cx는 clampViewport에서 경계 안으로 보정된다 (span=1이면 양 끝까지)
      return { from: { z, cx: x0 < 0.5 ? 0 : 1, cy: fy, rel: true, rx: x0 }, to: { z, cx: x1, cy: fy, rel: true, rx: x1 }, ease: 'sine' };
    }
    case 'panUp':
    case 'panDown': {
      const z = tallSpare > 0.12 ? 1.0 : 1.12 + 0.04 * k;
      const span = tallSpare > 0.12 ? 1 : 0.5 * k;
      const a = 0.5 - span / 2, b = 0.5 + span / 2;
      const [y0, y1] = type === 'panDown' ? [a, b] : [b, a];
      return { from: { z, cx: fx, cy: y0, rel: true, ry: y0 }, to: { z, cx: fx, cy: y1, rel: true, ry: y1 }, ease: 'sine' };
    }
    case 'subtle':
      return { from: { z: 1.02, cx: fx, cy: fy }, to: { z: 1.02 + 0.04 * k, cx: fx, cy: fy }, ease: 'sine' };
    case 'kenBurns':
    default: {
      // 피사체 반대편에서 피사체 쪽으로 천천히 이동하며 확대
      const dx = (fx - 0.5) * 0.25, dy = (fy - 0.5) * 0.25;
      return {
        from: { z: 1.04, cx: fx - dx, cy: fy - dy },
        to: { z: 1.04 + 0.14 * k, cx: fx, cy: fy },
        ease: 'sine',
      };
    }
  }
}

/** 상대 패닝 좌표(rx: 0=왼쪽 끝, 1=오른쪽 끝)를 실제 중심 좌표로 */
function resolveCenter(kf, half) {
  let cx = kf.cx, cy = kf.cy;
  if (kf.rel && kf.rx !== undefined) cx = half.w + (1 - 2 * half.w) * kf.rx;
  if (kf.rel && kf.ry !== undefined) cy = half.h + (1 - 2 * half.h) * kf.ry;
  return {
    cx: clamp(cx, half.w, 1 - half.w),
    cy: clamp(cy, half.h, 1 - half.h),
  };
}

/**
 * 진행률 p(0~1)에서 캔버스 내 뷰포트 사각형 (정규화 좌표 x,y,w,h).
 * 렌더러와 미리보기 모두 이 함수로 프레임을 잘라낸다.
 */
export function viewportAt(motion, canvasAspect, focus, p) {
  const kf = motionKeyframes(motion, canvasAspect, focus);
  const e = easeInOutSine(p);
  const { vw, vh } = baseViewport(canvasAspect);
  const z = kf.from.z + (kf.to.z - kf.from.z) * e;
  const w = vw / z, h = vh / z;
  const half = { w: w / 2, h: h / 2 };
  const a = resolveCenter(kf.from, half);
  const b = resolveCenter(kf.to, half);
  const cx = a.cx + (b.cx - a.cx) * e;
  const cy = a.cy + (b.cy - a.cy) * e;
  return { x: cx - w / 2, y: cy - h / 2, w, h, z };
}

/** 클립 내부 진행률. tLocal은 clipStart 기준 시간 */
export function clipProgress(tLocal, clipDuration) {
  if (clipDuration <= 0) return 0;
  return clamp(tLocal / clipDuration, 0, 1);
}

/** 전체 시간 t에서 보여야 할 장면(들)과 전환 진행 상황 */
export function frameStateAt(scenes, layout, t) {
  const items = layout.items;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const next = items[i + 1];
    if (next) {
      const T = transitionDuration(scenes[i]);
      const b = it.end;
      if (T > 0 && t >= b - T / 2 && t < b + T / 2) {
        return { a: i, b: i + 1, progress: (t - (b - T / 2)) / T, type: scenes[i].transitionOut.type };
      }
    }
    if (t >= it.start && t < it.end) return { a: i, b: null, progress: 0 };
  }
  return { a: Math.max(0, items.length - 1), b: null, progress: 0 };
}

/** 자막/텍스트 등장·퇴장 효과의 공통 정의 (ASS와 canvas가 같은 값 사용) */
export const CAPTION_IN = {
  none: '없음',
  fade: '페이드 인',
  pop: '톡 튀어나오기',
  slideUp: '아래에서 올라오기',
  typewriter: '타자기',
};
export const CAPTION_OUT = {
  none: '없음',
  fade: '페이드 아웃',
  slideDown: '아래로 사라지기',
  popOut: '작아지며 사라지기',
};
export const ANIM_MS = { in: 250, out: 200, pop: 220, slide: 260 };

/** 자막 애니메이션 상태 (canvas 미리보기용; ASS 생성기와 동일한 선형 보간) */
export function captionAnimState(cap, t, style) {
  const inType = cap.animIn || style.animIn || 'fade';
  const outType = cap.animOut || style.animOut || 'fade';
  const local = (t - cap.start) * 1000;
  const remain = (cap.end - t) * 1000;
  let alpha = 1, scale = 1, dy = 0, chars = Infinity;
  if (inType === 'fade') alpha *= clamp(local / ANIM_MS.in, 0, 1);
  if (inType === 'pop') {
    const p = clamp(local / ANIM_MS.pop, 0, 1);
    scale *= 0.8 + 0.2 * p;
    alpha *= clamp(local / 150, 0, 1);
  }
  if (inType === 'slideUp') {
    const p = clamp(local / ANIM_MS.slide, 0, 1);
    dy += 40 * (1 - p);
    alpha *= clamp(local / 150, 0, 1);
  }
  if (inType === 'typewriter') chars = Math.floor(local / 55) + 1;
  if (outType === 'fade') alpha *= clamp(remain / ANIM_MS.out, 0, 1);
  if (outType === 'slideDown') {
    const p = clamp(1 - remain / ANIM_MS.slide, 0, 1);
    dy += 40 * p;
    alpha *= clamp(remain / 150, 0, 1);
  }
  if (outType === 'popOut') {
    const p = clamp(1 - remain / ANIM_MS.pop, 0, 1);
    scale *= 1 - 0.2 * p;
    alpha *= clamp(remain / 150, 0, 1);
  }
  return { alpha, scale, dy, chars };
}

/** 내레이션 구간에 따른 배경음악 덕킹 배율 (FFmpeg volume 식과 동일) */
export const DUCK_RAMP = 0.3;
export function duckGainAt(t, segments, duckLevel) {
  let e = 0;
  for (const s of segments) {
    const a = clamp((t - (s.start - DUCK_RAMP)) / DUCK_RAMP, 0, 1);
    const b = clamp((s.start + s.duration + DUCK_RAMP - t) / DUCK_RAMP, 0, 1);
    e = Math.max(e, Math.min(a, b));
  }
  return 1 - (1 - duckLevel) * e;
}

/** 자막 줄 배치: 각 줄의 중심 y 좌표 (PlayRes 1080x1920 기준 px) */
export function captionLineCenters(lineCount, centerY, fontSize, lineSpacing) {
  const step = fontSize * (lineSpacing || 1.25);
  const first = centerY - ((lineCount - 1) * step) / 2;
  return Array.from({ length: lineCount }, (_, i) => first + i * step);
}

/** 강조 단어를 기준으로 줄 텍스트를 [{text, hl}] 조각으로 분리 */
export function splitHighlights(line, words) {
  const list = (words || []).filter((w) => w && line.includes(w));
  if (!list.length) return [{ text: line, hl: false }];
  const parts = [];
  let rest = line;
  while (rest.length) {
    let best = -1, bw = '';
    for (const w of list) {
      const i = rest.indexOf(w);
      if (i >= 0 && (best < 0 || i < best)) { best = i; bw = w; }
    }
    if (best < 0) { parts.push({ text: rest, hl: false }); break; }
    if (best > 0) parts.push({ text: rest.slice(0, best), hl: false });
    parts.push({ text: bw, hl: true });
    rest = rest.slice(best + bw.length);
  }
  return parts;
}

/** 플랫폼별 안전 영역 (1080x1920 기준 px). 출처: 각 플랫폼 UI 실측 가이드 (2026년 확인, 비공식 수치 포함) */
export const SAFE_AREAS = {
  naverclip: { label: '네이버 클립', top: 220, bottom: 420, left: 60, right: 140, note: '네이버 공식 픽셀 수치 미공개 — 하단 설명/우측 버튼 영역을 보수적으로 설정' },
  reels: { label: '인스타그램 릴스', top: 270, bottom: 480, left: 65, right: 150, note: 'Meta 광고 가이드 기반 추정치(상단 약 14%, 하단 약 35%가 UI 영역)를 일반 릴스 기준으로 완화' },
  shorts: { label: '유튜브 쇼츠', top: 180, bottom: 400, left: 60, right: 130, note: '하단 채널명·설명, 우측 버튼 영역' },
  tiktok: { label: '틱톡', top: 200, bottom: 440, left: 60, right: 150, note: '하단 캡션·음원, 우측 버튼 영역' },
  all: { label: '전체 플랫폼 공용', top: 270, bottom: 480, left: 70, right: 150, note: '모든 플랫폼에서 안전하도록 가장 보수적인 값 적용' },
};

export function safeAreaFor(platform) {
  return SAFE_AREAS[platform] || SAFE_AREAS.all;
}

/** 자막 위치 프리셋 → 중심 y (안전 영역 안으로 보정) */
export function captionCenterY(position, platform, blockHeight) {
  const sa = safeAreaFor(platform);
  const top = sa.top + blockHeight / 2 + 10;
  const bottom = OUT_H - sa.bottom - blockHeight / 2 - 10;
  let y;
  if (typeof position === 'number') y = position * OUT_H;
  else if (position === 'top') y = top + 60;
  else if (position === 'middle') y = OUT_H * 0.5;
  else y = bottom; // bottom
  return clamp(y, top, bottom);
}

/** 자막 한 개의 레이아웃 (미리보기와 공유하는 계산) */
// 폰트별 글자 폭 (자막 크기 1당 픽셀): [한글, 공백, 영문·숫자] — 폰트 파일의 hmtx에서 측정한 값
export const FONT_ADV = {
  'pretendard-bold': [0.725, 0.193, 0.503], 'pretendard-extrabold': [0.725, 0.187, 0.513], 'pretendard-regular': [0.725, 0.21, 0.475],
  blackhansans: [0.816, 0.294, 0.593], dohyeon: [0.768, 0.3, 0.494], jua: [0.731, 0.27, 0.493], 'nanummyeongjo-bold': [0.825, 0.237, 0.472],
  nanumpen: [0.569, 0.277, 0.347], 'gothica1-black': [0.646, 0.155, 0.388], sunflower: [0.861, 0.211, 0.509], dongle: [0.349, 0.138, 0.239],
  gaegu: [0.817, 0.418, 0.501], gugi: [0.891, 0.289, 0.56], singleday: [0.805, 0.269, 0.442], eastseadokdo: [0.547, 0.199, 0.371], songmyung: [0.813, 0.209, 0.469],
  gowundodum: [0.635, 0.214, 0.37], bagelfatone: [0.602, 0.124, 0.414], gasoekone: [0.609, 0.18, 0.495], orbit: [0.628, 0.414, 0.414], nanumbrush: [0.668, 0.278, 0.374], yeonsung: [0.625, 0.26, 0.419],
};
/** 한 줄의 대략적인 가로 길이(px) — 화면 밖으로 넘치는 큰 제목을 줄이는 데 사용 (미리보기·렌더링 공통) */
export function estimateLineWidth(text, style, size) {
  const a = FONT_ADV[style.font] || FONT_ADV['pretendard-bold'];
  let w = 0;
  for (const ch of String(text)) w += ch === ' ' ? a[1] : /[\u3131-\uD7A3]/.test(ch) ? a[0] : a[2];
  return w * size + (style.letterSpacing || 0) * Math.max(0, String(text).length - 1);
}

export function captionLayout(cap, style, platform) {
  let size = cap.isHook ? (style.hookSize || style.size * 1.2) : style.size;
  const lines = cap.lines.slice(0, cap.isCover ? 3 : 2);
  // 너무 길면 화면 폭(좌우 여백 포함)에 맞게 글자 크기를 줄임
  const extra = 2 * ((style.outlineWidth || 0) + (style.outline2Width || 0) + (style.boxEnabled ? style.boxPadding || 16 : 0));
  const maxW = OUT_W - 100 - extra;
  const widest = Math.max(...lines.map((l) => estimateLineWidth(l, style, size)));
  if (widest > maxW) size = +(size * (maxW / widest)).toFixed(2);
  const blockH = lines.length * size * (style.lineSpacing || 1.25) + (style.boxEnabled ? style.boxPadding * 2 : 0);
  const cy = captionCenterY(cap.position || style.position, platform, blockH);
  const centers = captionLineCenters(lines.length, cy, size, style.lineSpacing);
  return { size, lines, centers };
}


/** 그래픽 텍스트(정보 카드 등) 레이아웃 — 미리보기와 공유 */
export function textLayout(tx, platform) {
  const sa = safeAreaFor(platform);
  const size = tx.size || 48;
  const step = size * 1.55;
  const n = (tx.lines || []).length;
  let x = OUT_W / 2, align = 'center', first;
  if (tx.position === 'topLeft') {
    x = sa.left + 20 + Math.round(size * 0.4);
    align = 'left';
    first = sa.top + size;
  } else if (tx.position === 'bottom') {
    first = OUT_H - sa.bottom - (n - 1) * step - size;
  } else if (tx.position === 'middle') {
    first = OUT_H / 2 - ((n - 1) * step) / 2;
  } else {
    first = sa.top + size + 40;
  }
  return { x, align, size, lines: tx.lines || [], centers: Array.from({ length: n }, (_, i) => first + i * step) };
}


// ---------------- 자막 ↔ 장면 묶음 ----------------
// 자막 하나가 사진(장면) 1~3장에 걸쳐 나올 수 있다: caption.sceneIds = [첫 장면, 다음 장면, ...]
export function captionScenes(c) {
  if (Array.isArray(c?.sceneIds) && c.sceneIds.length) return c.sceneIds;
  return c?.sceneId ? [c.sceneId] : [];
}

/** 이 장면에 걸쳐 나오는 자막 (커버·엔딩 자막 제외) */
export function captionForScene(tl, sceneId) {
  return (tl.captions || []).find((c) => !c.isCover && !c.isOutro && captionScenes(c).includes(sceneId)) || null;
}

/** 자막이 걸친 장면들의 전체 구간 */
export function captionSpan(layout, scenes, c) {
  const ids = captionScenes(c);
  let start = Infinity, end = -Infinity;
  scenes.forEach((s, i) => {
    if (ids.includes(s.id)) { start = Math.min(start, layout.items[i].start); end = Math.max(end, layout.items[i].end); }
  });
  return Number.isFinite(start) ? { start, end } : null;
}

/**
 * 장면 길이·순서가 바뀌었을 때 옛 시간 → 새 시간 변환기.
 * 각 시점은 자기가 속한 장면(id)을 기준으로 따라간다:
 * - 'scale': 장면 안에서의 비율 유지 (늘리면 같이 늘어남) — 자막·텍스트·효과음
 * - 'start': 장면 시작으로부터의 거리 유지 — 내레이션(음성 길이는 그대로라서)
 * 장면이 삭제됐으면 null.
 */
export function makeTimeMapper(prevScenes, nextScenes) {
  const pl = layoutScenes(prevScenes), nl = layoutScenes(nextScenes);
  const nById = {};
  nextScenes.forEach((s, i) => { nById[s.id] = nl.items[i]; });
  return (t, anchor = 'scale') => {
    if (!pl.items.length) return t;
    let i = pl.items.findIndex((it) => t < it.end - 1e-6);
    if (i < 0) i = pl.items.length - 1;
    const p = pl.items[i];
    const n = nById[prevScenes[i].id];
    if (!n) return null;
    if (anchor === 'start') return +Math.min(n.end, n.start + Math.max(0, t - p.start)).toFixed(3);
    const rel = Math.max(0, Math.min(1, (t - p.start) / Math.max(0.001, p.duration)));
    return +(n.start + rel * n.duration).toFixed(3);
  };
}

/** 자막 외의 시간 요소(효과음·내레이션·텍스트)를 새 장면 배치에 맞춰 옮김 */
export function remapTimedItems(tl, prevScenes) {
  const map = makeTimeMapper(prevScenes, tl.scenes);
  tl.sfx = (tl.sfx || []).map((f) => ({ ...f, time: map(f.time) })).filter((f) => f.time != null);
  if (tl.narration?.segments) {
    tl.narration.segments = tl.narration.segments.map((s) => ({ ...s, start: map(s.start, 'start') })).filter((s) => s.start != null);
  }
  tl.texts = (tl.texts || []).map((x) => {
    if (x.kind === 'infoCard') return x;
    const a = map(x.start), b = map(x.end);
    return a == null || b == null ? null : { ...x, start: a, end: +Math.max(a + 0.3, b).toFixed(3) };
  }).filter(Boolean);
  return tl;
}

// ---------------- 내레이션 문장별 속도 ----------------
/** 문장 하나의 실제 말하기 속도 = 전체 속도 × 문장 속도 */
export function narrSegRate(n, s) {
  return +((n?.rate || 1) * (s?.speed || 1)).toFixed(3);
}
/** 음성을 (다시) 만들어야 하는 문장인지: 음성 없음 / 목소리·대본·속도·맞출 길이가 바뀜 */
export function narrNeedsAudio(n, s) {
  if (!s?.text) return false;
  return !s.file || s.voiceUsed !== n.voice || s.textUsed !== s.text
    || Math.abs((s.rateUsed ?? 1) - narrSegRate(n, s)) > 1e-3
    || Math.abs((s.targetDuration || 0) - (s.fitUsed || 0)) > 0.01;
}
/** 타임라인에 그릴 문장 길이(초): 맞출 길이가 정해져 있으면 그 길이, 아니면 음성 길이 */
export function narrShownDuration(s) {
  return s?.targetDuration || s?.duration || 2;
}

/** 한국어 내레이션이 읽히는 데 걸리는 대략적인 시간(초) — 음성을 만들기 전 장면 길이를 미리 맞추는 데 사용 */
export function estimateSpeechSec(text, rate = 1) {
  const t = String(text || '');
  const chars = (t.match(/[가-힣A-Za-z0-9]/g) || []).length;
  const pauses = (t.match(/[,.!?~…]/g) || []).length;
  return +((chars / 6.6) / Math.max(0.5, rate) + pauses * 0.18 + 0.15).toFixed(2);
}
