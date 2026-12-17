// 스토리보드 → 편집 타임라인 변환
// - 장면 길이를 영상 길이에 맞게 배분하고 음악 비트에 맞춰 컷 지점을 정렬
// - 후렴(가장 에너지가 높은 구간)에 하이라이트 장면이 오도록 음악 시작 위치 조정
// - 사진 방향·피사체 위치에 맞는 움직임/크롭 방식, 자막 위치(여백 분석), 효과음 배치
import crypto from 'node:crypto';
import { VIDEO_STYLES, SUBTITLE_STYLES, COLOR_PRESETS, subtitleStyleById, PLATFORMS, activeLearnedStyle } from './styles.js';
import { applyLearnedRules } from './styleLearn.js';
import { COVER_DESIGNS, coverDesignForStyle, applyCover, removeCover, applyOutro, removeOutro } from '../../shared/cover.js';
import { captionScenes, layoutScenes, remapTimedItems, estimateSpeechSec, narrShownDuration } from '../../shared/timeline.js';
import { getTrack, recommendTracks } from './music/library.js';
import { recentMusicIds } from './store.js';
import { expandVideoShots, trimForShot, parseShotRef, shotLimit, fitSpeedToShot } from './videoShots.js';
import { ruleHooks, shortenForCaption, wrapCaption, containsBanned } from './ruleAnalysis.js';
import { naturalizeCaption } from './captionTone.js';
import { qualityScore, categorySetFor } from './media.js';

const uid = (p) => `${p}_${crypto.randomBytes(4).toString('hex')}`;

const PURPOSE_BY_CATEGORY = {
  '매장 외관': '매장 소개', 간판: '매장 소개', 입구: '매장 소개', '카페 외관': '매장 소개', '간판·입구': '매장 소개', '호텔 외관': '장소 소개',
  인테리어: '분위기 소개', '테이블 및 좌석': '분위기 소개', '프라이빗 룸': '분위기 소개', '좌석·창가 뷰': '분위기 소개', 로비: '분위기 소개', '객실 전경': '공간 소개',
  메뉴판: '메뉴 정보', '기본 상차림': '상차림 소개', '메인 메뉴': '대표 메뉴', '시그니처 음료': '대표 메뉴', '음식 클로즈업': '음식 디테일', '음료 클로즈업': '음료 디테일',
  '사이드 메뉴': '추가 메뉴', 음료: '음료', 디저트: '디저트', 커피: '음료', 베이커리: '디저트', '조리 과정': '조리 장면', '창밖 뷰': '뷰 소개',
};

const LABEL_BY_CATEGORY = {
  '매장 외관': '매장외관', 간판: '간판', 입구: '입구', 인테리어: '인테리어', '테이블 및 좌석': '좌석', '프라이빗 룸': '프라이빗룸', 메뉴판: '메뉴판',
  '기본 상차림': '상차림', '메인 메뉴': '대표메뉴', '사이드 메뉴': '사이드메뉴', '음식 클로즈업': '음식클로즈업', '조리 과정': '조리과정', 음료: '음료', 디저트: '디저트',
};

const ORDER = {
  restaurant: ['매장 외관', '간판', '입구', '인테리어', '프라이빗 룸', '테이블 및 좌석', '메뉴판', '기본 상차림', '메인 메뉴', '음식 클로즈업', '조리 과정', '사이드 메뉴', '음료', '디저트', '기타 시설'],
  cafe: ['카페 외관', '간판·입구', '인테리어', '좌석·창가 뷰', '메뉴판', '시그니처 음료', '음료 클로즈업', '커피', '디저트', '베이커리', '소품·포토존', '기타'],
  hotel: ['호텔 외관', '로비', '객실 전경', '침구·침대', '창밖 뷰', '욕실·어메니티', '수영장·부대시설', '라운지·바', '조식·다이닝', '기타'],
  travel: ['랜드마크·풍경', '거리·골목', '액티비티', '현지 음식', '숙소', '야경', '이동·교통', '기타'],
  product: ['패키지·박스', '제품 전체', '구성품', '디테일 클로즈업', '사용 장면', '착용·적용 샷', '비교 사진', '기타'],
};

export function mediaCategory(m) {
  return m.manualCategory || m.ai?.category || m.ruleCategory || '기타';
}

/** 내레이션이 있으면 말이 다 들리도록 장면을 더 천천히 넘김 */
export function paceStyle(st, narration) {
  if (!narration) return st;
  return { ...st, avgScene: Math.max(st.avgScene, 2.6), minScene: Math.max(st.minScene, 1.8), beatsPerCut: Math.max(st.beatsPerCut || 4, 4) };
}

export function resolveDuration(setting, media, styleId, narration = false) {
  if (setting === 'auto' || !setting) {
    const good = media.filter((m) => !m.excluded && !(m.flags?.exactDuplicateOf) && !(m.flags?.similarGroup && !m.flags?.bestInGroup) && !m.flags?.blurry).length;
    const st = paceStyle(VIDEO_STYLES[styleId] || VIDEO_STYLES.emotional, narration);
    const guess = Math.round((Math.max(4, good) * st.avgScene + 2) / 5) * 5;
    return Math.max(narration ? 25 : 15, Math.min(narration ? 60 : 45, guess));
  }
  return Math.max(5, Math.min(180, Number(setting) || 30));
}

/** AI가 없을 때 사용하는 규칙 기반 기획 */
export function rulePlan(project, styleId, totalSec) {
  const blog = project.blog;
  const st = paceStyle(VIDEO_STYLES[styleId] || VIDEO_STYLES.emotional, !!project.settings.narration);
  const usable0 = project.media.filter((m) => !m.excluded && !m.flags?.exactDuplicateOf && !(m.flags?.similarGroup && !m.flags?.bestInGroup));
  // 동영상은 AI 없이도 이 PC에서 나눈 구간(선명하고 덜 흔들린 순간)을 후보로, 한 동영상에서 최대 3구간
  const usable = [];
  for (const m of usable0) {
    const parts = expandVideoShots([m]);
    if (!parts[0]?.shot) { usable.push(m); continue; }
    const best3 = new Set(parts.slice().sort((a, b) => (b.ai?.appeal ?? b.shot.score) - (a.ai?.appeal ?? a.shot.score)).slice(0, 3));
    usable.push(...parts.filter((x) => best3.has(x)));
  }
  const ranked = usable.slice().sort((a, b) => qualityScore(b) - qualityScore(a));
  const want = Math.max(3, Math.min(ranked.length, Math.round((totalSec / st.avgScene) * 1.4)));
  // 흐린 사진은 쓸 수 있는 선명한 사진이 3장 미만일 때만 사용
  const sharp = ranked.filter((m) => !m.flags?.blurry);
  const chosen = (sharp.length >= 3 ? sharp : ranked).slice(0, want);
  const order = ORDER[blog.category] || ORDER.restaurant;
  const hookMedia = chosen.slice().sort((a, b) => (b.ai?.hookScore ?? b.metrics?.hookScore ?? 0) - (a.ai?.hookScore ?? a.metrics?.hookScore ?? 0))[0];
  const rest = chosen.filter((m) => m !== hookMedia).sort((a, b) => {
    const ia = order.indexOf(mediaCategory(a)), ib = order.indexOf(mediaCategory(b));
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  const hooks = ruleHooks(blog);
  const tastes = [...(blog.tasteImpressions || [])];
  const pros = [...(blog.pros || []), ...(blog.features || [])];
  const menus = [...(blog.menus || [])];
  const used = new Set();
  const take = (list) => {
    while (list.length) {
      const s = shortenForCaption(list.shift());
      if (s && s.length >= 4 && !used.has(s) && !containsBanned(s)) { used.add(s); return s; }
    }
    return null;
  };
  const scenes = [];
  if (hookMedia) scenes.push({ mediaId: hookMedia.id, purpose: '후킹', label: '후킹장면', captionLines: wrapCaption(hooks[0]?.text || blog.placeName || ''), highlight: [], motion: 'focusZoom', weight: 1.1, sfx: 'none', narration: null, isHighlight: false });
  let introDone = false;
  // 같은 대상을 보여주는 연속 사진(같은 분류, 같은 메뉴)은 자막 하나로 2~3장 묶음
  const groups = [];
  for (const m of rest) {
    const g = groups[groups.length - 1];
    const sameMenu = (a, b) => (a.ai?.menuMatch || null) === (b.ai?.menuMatch || null);
    if (g && g.length < 3 && mediaCategory(g[0]) === mediaCategory(m) && sameMenu(g[0], m)) g.push(m);
    else groups.push([m]);
  }
  groups.forEach((g, i) => {
    const m = g[0];
    const cat = mediaCategory(m);
    const purpose = PURPOSE_BY_CATEGORY[cat] || '장면';
    let caption = null;
    let highlight = [];
    // 분류가 확실한 사진(직접 고친 분류 또는 AI 사진 분석)에만 메뉴·맛 같은 구체적 자막을 붙임
    const confident = !!(m.manualCategory || m.ai?.category);
    const aiMenu = m.ai?.menuMatch ? (blog.menus || []).find((x) => x.name === m.ai.menuMatch) || { name: m.ai.menuMatch } : null;
    if (aiMenu) {
      caption = [aiMenu.name, aiMenu.price ? `${aiMenu.price}이에요` : null].filter(Boolean).join('\n');
      highlight = [aiMenu.name];
      const k = menus.findIndex((x) => x.name === aiMenu.name);
      if (k >= 0) menus.splice(k, 1);
    } else if (m.ai?.captionIdeas?.length) {
      caption = m.ai.captionIdeas.find((c) => !used.has(c) && !containsBanned(c)) || null;
      if (caption) used.add(caption);
    } else if (!confident && /대표 메뉴|메뉴 정보|추가 메뉴|디저트|음료|디테일|조리/.test(purpose)) {
      // 사진 내용을 확신할 수 없으면 엉뚱한 메뉴 이름 대신 무난한 경험 문장 사용
      caption = take(pros) || take(tastes);
    } else if (!introDone && /매장 소개|장소 소개|분위기 소개|공간 소개/.test(purpose)) {
      caption = [blog.placeName, blog.region].filter(Boolean).join('\n') || null;
      introDone = !!caption;
      if (blog.placeName) highlight = [blog.placeName];
    } else if (/대표 메뉴|메뉴 정보|추가 메뉴|디저트|음료/.test(purpose) && menus.length) {
      const mm = menus.shift();
      caption = [mm.name, mm.price ? `${mm.price}이에요` : null].filter(Boolean).join('\n');
      highlight = [mm.name];
    } else if (/디테일|대표 메뉴|조리/.test(purpose)) {
      caption = take(tastes) || take(pros);
    } else if (/분위기|공간|뷰/.test(purpose)) {
      caption = blog.interior ? shortenForCaption(blog.interior) : take(pros);
    } else {
      caption = take(pros) || take(tastes);
    }
    if (i === groups.length - 1) {
      const end = blog.recommendedFor?.length ? `${blog.recommendedFor.slice(0, 2).join('·')}에 추천해요` : (blog.conclusion ? shortenForCaption(blog.conclusion) : null);
      caption = end || caption;
    }
    const isMenu = /대표 메뉴|디테일/.test(purpose);
    scenes.push({
      mediaId: m.id,
      mediaIds: g.map((x) => x.id),
      purpose: i === groups.length - 1 ? '마무리' : purpose,
      label: i === groups.length - 1 ? '마무리' : (LABEL_BY_CATEGORY[cat] || cat.replace(/[^가-힣A-Za-z0-9]/g, '').slice(0, 8) || '장면'),
      captionLines: caption ? wrapCaption(naturalizeCaption(caption)) : [],
      highlight,
      motion: null,
      weight: isMenu ? 1.25 : 1,
      sfx: 'none',
      narration: null,
      isHighlight: isMenu && !scenes.some((s) => s.isHighlight),
    });
  });
  const info = [blog.placeName, blog.region, blog.menus?.[0] ? `${blog.menus[0].name}${blog.menus[0].price ? ` ${blog.menus[0].price}` : ''}` : null].filter(Boolean);
  return {
    styleId,
    concept: `${blog.placeName || '이곳'}의 핵심을 ${Math.round(totalSec)}초에 담은 ${VIDEO_STYLES[styleId]?.label || ''}`,
    hooks,
    chosenHook: 0,
    scenes,
    infoCard: info.slice(0, 3),
    endingLines: [],
    musicCategories: [],
    unusedReason: '흐림·중복·유사 사진 중 차선 컷과 영상 길이에 비해 넘치는 사진은 제외했어요.',
    generatedBy: 'rules',
  };
}

function snapToGrid(t, grid) {
  if (!grid.length) return t;
  let lo = 0, hi = grid.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (grid[mid] < t) lo = mid + 1; else hi = mid;
  }
  const c = [grid[lo], grid[Math.max(0, lo - 1)]];
  return Math.abs(c[0] - t) < Math.abs(c[1] - t) ? c[0] : c[1];
}

/** 장면 길이 배분 + 비트 정렬 */
export function allocateDurations(scenes, total, style, beatGrid, mediaById) {
  const weights = scenes.map((s) => Math.max(0.5, Math.min(2, s.weight || 1)));
  const wsum = weights.reduce((a, b) => a + b, 0);
  let durs = weights.map((w) => (total * w) / wsum);
  // 동영상은 원본 길이 이상 늘릴 수 없음
  durs = durs.map((d, i) => {
    const m = mediaById[scenes[i].mediaId];
    if (m?.kind === 'video') return Math.min(d, Math.max(0.8, (m.duration || d) / (scenes[i].speed || 1)));
    return d;
  });
  // 경계 계산 후 비트 스냅
  const bounds = [];
  let acc = 0;
  for (let i = 0; i < durs.length - 1; i++) {
    const minD = scenes[i].minD ?? style.minScene;
    acc += durs[i];
    let b = beatGrid.length ? snapToGrid(acc, beatGrid) : acc;
    const prev = bounds.length ? bounds[bounds.length - 1] : 0;
    if (b - prev < minD * 0.9) b = beatGrid.find((g) => g - prev >= minD * 0.9 && g > b - 1e-6) ?? acc;
    const minLast = scenes[scenes.length - 1].minD ?? style.minScene;
    if (b > total - minLast * 0.8) b = Math.min(acc, total - minLast * 0.8);
    bounds.push(+b.toFixed(3));
  }
  const out = [];
  let prev = 0;
  for (let i = 0; i < scenes.length; i++) {
    const end = i < bounds.length ? bounds[i] : total;
    out.push(Math.max(0.5, +(end - prev).toFixed(3)));
    prev = end;
  }
  // 비트에 맞추다 너무 짧아진 장면은, 여유 있는 긴 장면에서 시간을 빌려와 최소 길이를 지킴 (전체 길이는 그대로)
  const minOf = (i) => (scenes[i].minD ?? style.minScene) * 0.9;
  for (let pass = 0; pass < 3; pass++) {
    const short = out.map((d, i) => Math.max(0, minOf(i) - d));
    const deficit = short.reduce((a, b) => a + b, 0);
    if (deficit < 0.02) break;
    const spare = out.map((d, i) => Math.max(0, d - minOf(i) - 0.2));
    const spareSum = spare.reduce((a, b) => a + b, 0);
    if (spareSum < 0.05) break;
    const take = Math.min(deficit, spareSum);
    for (let i = 0; i < out.length; i++) {
      out[i] = +(out[i] + (short[i] / deficit) * take - (spare[i] / spareSum) * take).toFixed(3);
    }
  }
  return out;
}

/** 밝은 배경 위 테두리·박스 없는 자막은 읽기 어려우므로 자동으로 얇은 어두운 외곽선 추가 */
function readabilityOverride(style, bgBrightness) {
  if (bgBrightness == null) return null;
  const weak = !style.boxEnabled && (style.outlineWidth || 0) < 2;
  const lightText = parseInt(String(style.color || '#FFFFFF').slice(1, 3), 16) > 180;
  if (weak && lightText && bgBrightness > 0.62) return { outlineWidth: 3, outlineColor: '#2B2B2B', shadowDepth: 2, shadowOpacity: 0.6, auto: '밝은 배경 가독성 보정' };
  return null;
}

function colorFor(st) {
  return { preset: st.color, ...COLOR_PRESETS[st.color] };
}

/** 커버(첫 장면·썸네일) 사진과 문구 선택: AI 추천이 있으면 사용, 없으면 후킹 점수 기반 규칙 */
export function chooseCover(project, plan, styleId) {
  const mediaById = Object.fromEntries(project.media.map((m) => [m.id, m]));
  const hookText = plan.hooks?.[plan.chosenHook || 0]?.text || project.blog?.placeName || '';
  const regionShort = project.blog?.region ? String(project.blog.region).split(' ').slice(-1)[0] : null;
  const sub = [project.blog?.placeName, regionShort].filter(Boolean).join(' · ') || null;
  const ai = plan.cover ? { ...plan.cover } : null;
  if (ai?.mediaId?.includes('#')) {
    // 동영상 구간을 커버로 고른 경우: 원본 동영상 + 그 구간의 가장 선명한 순간부터
    const ref = parseShotRef(ai.mediaId);
    const shot = mediaById[ref.mediaId]?.shots?.find((x) => x.id === ref.shotId);
    ai.mediaId = ref.mediaId;
    if (shot) ai.trimIn = trimForShot(shot, 1.3, 1, shotLimit(mediaById[ref.mediaId], shot.id));
  }
  const okMedia = (m) => m && !m.excluded && !m.flags?.blurry && !m.flags?.exactDuplicateOf;
  if (ai && okMedia(mediaById[ai.mediaId]) && ai.title && !containsBanned(ai.title)) {
    return { mediaId: ai.mediaId, trimIn: ai.trimIn || 0, title: ai.title, sub: ai.sub ?? sub, design: COVER_DESIGNS[ai.design] ? ai.design : coverDesignForStyle(styleId), reason: ai.reason || 'AI 추천', by: 'claude' };
  }
  const score = (m) => (m.ai?.hookScore ?? m.metrics?.hookScore ?? 0.5) * 0.7 + (m.ai?.appeal ?? m.metrics?.appeal ?? 0.5) * 0.3
    + (m.orientation === 'portrait' ? 0.05 : 0) - (m.kind === 'video' ? 0.08 : 0) - (m.flags?.lowRes ? 0.2 : 0) - (m.flags?.motionBlur ? 0.15 : 0) - (m.flags?.similarGroup && !m.flags?.bestInGroup ? 0.1 : 0);
  const best = project.media.filter(okMedia).sort((a, b) => score(b) - score(a))[0];
  if (!best) return null;
  // 영상마다 같은 디자인만 나오지 않게, 스타일에 어울리는 후보 중에서 골고루
  return { mediaId: best.id, title: hookText, sub, design: coverDesignForStyle(styleId, Math.floor(Math.random() * 3)), reason: `후킹 점수가 가장 높고 선명한 사진이에요 (${best.ai ? 'AI 사진 분석' : '이 PC의 사진 품질 분석'} 기준)`, by: 'rules' };
}

/** 마무리(엔딩) 멘트: AI 추천이 있으면 사용, 없으면 블로그의 추천 대상·총평 기반 */
export function chooseOutroText(project, plan, lastCaption) {
  const b = project.blog || {};
  const regionShort = b.region ? String(b.region).split(' ').slice(-1)[0] : null;
  const sub = [b.placeName, regionShort].filter(Boolean).join(' · ') || null;
  const norm = (t) => String(t || '').replace(/\s/g, '');
  const ai = plan.outro;
  const cands = [];
  if (ai?.title && !containsBanned(ai.title)) cands.push(ai.title);
  if (b.recommendedFor?.length) cands.push(`${b.recommendedFor.slice(0, 2).join('·')}에 추천해요`);
  if (b.conclusion) cands.push(shortenForCaption(b.conclusion, 20));
  cands.push('오늘의 기록은 여기까지');
  const title = cands.find((t) => t && norm(t) !== norm(lastCaption)) || cands[cands.length - 1];
  return {
    title,
    sub: ai?.sub ?? sub,
    cta: ai?.cta && !containsBanned(ai.cta) ? ai.cta : '자세한 후기는 블로그에서',
    by: ai?.title && title === ai.title ? 'claude' : 'rules',
  };
}

/**
 * 기획(plan) → 타임라인 (+ 첫 장면 커버, 마무리 엔딩 장면)
 * 커버·엔딩을 넣어도 전체 길이는 사용자가 고른 길이 그대로 유지한다.
 */
export function buildTimeline(project, plan, opts = {}) {
  const styleId = plan.styleId || 'emotional';
  const fullTotal = opts.total || resolveDuration(project.settings.duration, project.media, styleId, !!project.settings.narration);
  const cover = project.settings.cover !== false ? chooseCover(project, plan, styleId) : null;
  const wantOutro = project.settings.outro !== false;
  // 커버(약 1초)·엔딩(약 2초) 길이는 음악 박자의 배수로 맞춰 본편 컷의 비트 정렬을 유지
  const recs = recommendTracks(styleId, { category: project.blog?.category, moods: project.blog?.musicMood || [], aiCategories: plan.musicCategories || [] });
  const track = getTrack(opts.trackId || project.timeline?.music?.trackId || recs[0]?.id);
  const beat = track?.bpm ? 60 / track.bpm : 0.5;
  const coverD = cover ? +(beat * Math.max(1, Math.round(1.0 / beat))).toFixed(3) : 0;
  const outroD = wantOutro ? +(beat * Math.max(2, Math.round(2.0 / beat))).toFixed(3) : 0;
  const tl = buildTimelineCore(project, plan, { ...opts, total: Math.max(5, fullTotal - coverD - outroD) });

  if (cover) {
    // 커버 제목과 첫 후킹 자막이 같으면, 후킹 장면은 다음 후보 문구로 바꿔 반복을 피함
    const hookCap = tl.captions.find((c) => c.isHook);
    if (hookCap && hookCap.lines.join(' ').replace(/\s/g, '') === String(cover.title).replace(/\s/g, '')) {
      const alt = (plan.hooks || []).map((h) => h.text).find((t) => t && t.replace(/\s/g, '') !== String(cover.title).replace(/\s/g, '') && !containsBanned(t));
      if (alt) hookCap.lines = wrapCaption(alt);
    }
    tl.cover = { enabled: true, ...cover, duration: coverD, highlight: [] };
    applyCover(tl, project.media.find((m) => m.id === cover.mediaId));
  } else {
    tl.cover = { enabled: false };
  }

  if (wantOutro) {
    const lastScene = tl.scenes[tl.scenes.length - 1];
    const lastCap = tl.captions.filter((c) => !c.isCover && captionScenes(c).includes(lastScene?.id)).pop();
    const text = chooseOutroText(project, plan, lastCap?.lines?.join(' '));
    // 엔딩에 매장 정보가 들어가므로 마지막 장면 위 정보 카드는 생략
    tl.texts = (tl.texts || []).filter((t) => t.kind !== 'infoCard');
    if (lastCap) lastCap.position = lastCap.position === 'top' ? 'top' : 'bottom';
    tl.outro = { enabled: true, ...text, duration: outroD, bgType: project.settings.outroBg || 'color', bgFile: null, mediaId: null, endFade: 0.6 };
    applyOutro(tl);
    // 엔딩 내레이션: 마지막 장면 내레이션과 겹치는 말이면 행동 유도 문구로 대신
    const normN = (t) => String(t || '').replace(/[^가-힣A-Za-z0-9]/g, '');
    const lastN = tl.narration?.segments?.[tl.narration.segments.length - 1]?.text;
    const bigrams = (t) => { const x = normN(t); const set = new Set(); for (let i = 0; i < x.length - 1; i++) set.add(x.slice(i, i + 2)); return set; };
    const sim = (a, b) => { const A = bigrams(a), Bs = bigrams(b); if (!A.size || !Bs.size) return 0; let n = 0; for (const g of A) if (Bs.has(g)) n++; return n / Math.min(A.size, Bs.size); };
    const outroSay = lastN && sim(lastN, text.title) >= 0.6 ? text.cta : text.title;
    if (tl.narration?.enabled && outroSay) {
      const os = tl.scenes.find((x) => x.isOutro);
      const ostart = tl.scenes.slice(0, tl.scenes.indexOf(os)).reduce((a, x) => a + x.duration, 0);
      tl.narration.segments.push({ id: uid('nr'), sceneId: 'sc_outro', text: outroSay, start: +(ostart + 0.25).toFixed(3), duration: 0, file: null });
    }
  } else {
    tl.outro = { enabled: false };
  }
  return tl;
}

/**
 * 기획의 "자막 묶음"(자막 1개 + 사진 1~3장)을 사진 1장 = 장면 1개로 펼친다.
 * 같은 묶음의 사진들은 한 자막 아래에서 부드럽게 넘어가고, 묶음 안 장면은 조금 짧아도 된다.
 */
export function expandGroups(planScenes, mediaById, st, total) {
  const used = new Set();
  let groups = [];
  for (const ps of planScenes) {
    const ids = [...new Set((ps.mediaIds?.length ? ps.mediaIds : [ps.mediaId]).filter((id) => mediaById[id] && !used.has(id)))].slice(0, 3);
    if (!ids.length) continue;
    ids.forEach((id) => used.add(id));
    groups.push({ ps, ids });
  }
  const minFor = (n) => (n > 1 ? Math.max(0.9, st.minScene * 0.6) : st.minScene);
  const need = () => groups.reduce((a, g) => a + g.ids.length * minFor(g.ids.length), 0);
  // 영상 길이에 다 못 담으면: 큰 묶음의 마지막 사진부터 빼고, 그래도 넘치면 덜 중요한 묶음을 뺌
  while (need() > total * 0.95 && groups.length > 1) {
    const big = groups.filter((g) => g.ids.length > 1).sort((a, b) => b.ids.length - a.ids.length)[0];
    if (big) { big.ids.pop(); continue; }
    const drop = groups.slice(1).sort((a, b) => (a.ps.weight || 1) - (b.ps.weight || 1))[0];
    groups = groups.filter((g) => g !== drop);
  }
  const out = [];
  groups.forEach((g, gi) => {
    const n = g.ids.length;
    const gid = `grp${gi}`;
    g.ids.forEach((id, k) => out.push({
      ...g.ps,
      mediaId: id,
      groupId: gid, groupIndex: k, groupSize: n,
      weight: ((g.ps.weight || 1) * (1 + 0.55 * (n - 1))) / n,
      minD: minFor(n),
      motion: k === 0 ? g.ps.motion : null,
      label: k === 0 ? g.ps.label : `${g.ps.label || '장면'}${k + 1}`,
      captionLines: k === 0 ? g.ps.captionLines : [],
      highlight: k === 0 ? g.ps.highlight : [],
      narration: k === 0 ? g.ps.narration : null,
      sfx: k === 0 ? g.ps.sfx : 'none',
      isHighlight: k === 0 ? g.ps.isHighlight : false,
    }));
  });
  return out;
}

function buildTimelineCore(project, plan, opts = {}) {
  const styleId = plan.styleId || 'emotional';
  const learned = project.settings.useLearnedStyle === false ? null : activeLearnedStyle();
  const st = paceStyle(applyLearnedRules(learned?.rules, VIDEO_STYLES[styleId] || VIDEO_STYLES.emotional, {}).vs, !!project.settings.narration);
  const platform = project.settings.platform || 'all';
  const total = opts.total || resolveDuration(project.settings.duration, project.media, styleId, !!project.settings.narration);
  // 동영상 구간 참조('m_abc#s2')도 찾을 수 있게: 구간마다 그 구간의 분석·길이를 가진 항목
  const mediaById = Object.fromEntries([...project.media, ...expandVideoShots(project.media).filter((x) => x.shot)].map((m) => [m.id, m]));
  let planScenes = expandGroups(plan.scenes, mediaById, st, total);
  if (!planScenes.length) throw new Error('영상에 사용할 수 있는 사진이 없어요. 사진을 추가해 주세요.');

  // ---- 음악 ----
  let recs = recommendTracks(styleId, { category: project.blog?.category, moods: project.blog?.musicMood || [], aiCategories: plan.musicCategories || [], avoid: recentMusicIds(project.id) });
  const trackId = opts.trackId || project.timeline?.music?.trackId || recs[0]?.id || null;
  const track = trackId ? getTrack(trackId) : null;
  if (track?.kind === 'generated') recs = [{ id: track.id, rank: 1, reason: '이 영상을 위해 새로 만든 곡' }, ...recs.filter((r) => r.id !== track.id).slice(0, 4).map((r, i) => ({ ...r, rank: i + 2 }))];
  const chorus = track?.sections?.find((s) => s.name === 'chorus');

  // 1차: 비트 없이 배분 → 하이라이트 장면 위치 → 음악 시작 위치 결정 → 비트 격자 생성 → 재배분
  const rough = allocateDurations(planScenes, total, st, [], mediaById);
  let hlIndex = planScenes.findIndex((s) => s.isHighlight);
  if (hlIndex < 0) hlIndex = Math.min(planScenes.length - 1, Math.max(1, Math.floor(planScenes.length * 0.45)));
  const hlStartRough = rough.slice(0, hlIndex).reduce((a, b) => a + b, 0);
  let offset = 0;
  if (track && chorus) {
    offset = chorus.start - hlStartRough;
    if (offset < 0 || offset + total > track.duration - 1) offset = Math.max(0, Math.min(track.duration - total - 1.5, chorus.start - hlStartRough));
    if (offset < 0) offset = 0;
  }
  const beatEvery = Math.max(1, st.beatsPerCut >= 4 ? 2 : 1); // 컷 후보 간격(박 단위)
  const grid = track?.beats ? track.beats.filter((_, i) => i % beatEvery === 0).map((b) => +(b - offset).toFixed(3)).filter((b) => b > 0.4 && b < total - 0.4) : [];
  const durs = allocateDurations(planScenes, total, st, grid, mediaById);
  if (track && chorus) {
    // 하이라이트 장면 시작을 정확히 후렴 시작에 맞추기 (둘 다 비트 위에 있으므로 박자 정렬 유지)
    const hlStart = durs.slice(0, hlIndex).reduce((a, b) => a + b, 0);
    const o2 = chorus.start - hlStart;
    if (o2 >= 0 && o2 + total <= track.duration - 0.5) offset = +o2.toFixed(3);
  }

  // ---- 장면 ----
  let lastMotion = null;
  const scenes = planScenes.map((ps, i) => {
    const m = mediaById[ps.mediaId];
    const baseMedia = m.baseId ? mediaById[m.baseId] : m;
    // 동영상 구간: 다음 컷을 넘어가지 않게 속도·시작 지점 정하기
    const vSpeed = m.shot ? fitSpeedToShot(baseMedia, m.shot, durs[i], videoSpeed(m, durs[i], styleId)) : videoSpeed(m, durs[i], styleId);
    const landscape = m.orientation === 'landscape';
    let motion = ps.motion || st.motions[i % st.motions.length];
    if (motion === lastMotion) motion = st.motions[(st.motions.indexOf(motion) + 1) % st.motions.length];
    if (landscape && !ps.motion && /인테리어|외관|전경|풍경|로비|뷰|거리/.test(mediaCategory(m))) motion = i % 2 ? 'panLeft' : 'panRight';
    lastMotion = motion;
    const fit = landscape ? (/pan(Left|Right)/.test(motion) ? 'pan' : 'blurFill') : 'cover';
    const focus = m.ai?.focusX != null ? { x: m.ai.focusX, y: m.ai.focusY } : (m.metrics?.focus || { x: 0.5, y: 0.5 });
    const tIdx = i % st.transitions.length;
    const inGroup = ps.groupSize > 1 && ps.groupIndex < ps.groupSize - 1;
    // 같은 자막 묶음 안에서는 사진이 자연스럽게 이어지도록 짧은 크로스페이드 (트렌디는 비트 컷)
    const ttype = i === planScenes.length - 1 ? 'cut' : inGroup ? (styleId === 'trendy' ? 'cut' : 'fade') : st.transitions[tIdx];
    return {
      id: uid('sc'),
      mediaId: baseMedia.id,
      shotId: m.shot?.id || null,
      kind: m.kind,
      label: (ps.label || `장면${i + 1}`).replace(/[\\/:*?"<>|\s]/g, '').slice(0, 12) || `장면${i + 1}`,
      purpose: ps.purpose || '',
      duration: durs[i],
      motion: { type: motion, intensity: ['premium', 'cinematic', 'calm', 'editorial'].includes(styleId) ? 0.8 : 1 },
      fit,
      focus,
      // 동영상: AI가 고른 구간의 가장 선명한 순간이 장면 가운데 오게 (구간 정보가 없으면 앞 15% 지점)
      trimIn: m.kind === 'video'
        ? (m.shot ? trimForShot(m.shot, durs[i], vSpeed, shotLimit(baseMedia, m.shot.id)) : Math.max(0, Math.min((m.duration || 0) - durs[i], (m.duration || 0) * 0.15)))
        : 0,
      speed: vSpeed,
      keepAudio: false,
      transitionOut: { type: ttype, duration: ttype === 'cut' ? 0 : inGroup ? 0.35 : st.transitionDur },
      groupId: ps.groupId, groupIndex: ps.groupIndex, groupSize: ps.groupSize,
      color: null,
      isHighlight: !!ps.isHighlight || i === hlIndex,
      captionLines: ps.captionLines || [],
      highlight: ps.highlight || [],
      narration: ps.narration || null,
      sfxHint: ps.sfx || 'none',
    };
  });
  // 전환 길이가 장면보다 길지 않도록
  scenes.forEach((s, i) => {
    if (s.transitionOut.duration > 0) {
      const lim = 0.45 * Math.min(s.duration, scenes[i + 1]?.duration || s.duration);
      s.transitionOut.duration = +Math.min(s.transitionOut.duration, lim).toFixed(2);
    }
  });

  // ---- 자막 ----
  const subStyleId = project.settings.subtitleStyle && project.settings.subtitleStyle !== 'auto' ? project.settings.subtitleStyle : st.subtitle;
  const subStyle = applyLearnedRules(learned?.rules, st, { ...subtitleStyleById(subStyleId) }).ss;
  const captions = [];
  let t = 0;
  scenes.forEach((s, i) => {
    const lines = (s.captionLines || []).map((l) => String(l).trim()).filter(Boolean).slice(0, 2);
    if (lines.length) {
      const members = scenes.filter((x) => x.groupId && x.groupId === s.groupId);
      const group = members.length ? members : [s];
      const groupDur = group.reduce((a, x) => a + x.duration, 0);
      const lastIdx = scenes.indexOf(group[group.length - 1]);
      const m = mediaById[s.shotId ? `${s.mediaId}#${s.shotId}` : s.mediaId] || mediaById[s.mediaId];
      const space = m.ai?.captionSpace || m.metrics?.copySpace?.best || 'bottom';
      const pos = i === 0 ? (space === 'top' ? 'top' : 'middle') : space === 'middle' ? 'middle' : space === 'top' ? 'top' : 'bottom';
      captions.push({
        id: uid('cap'),
        sceneId: s.id,
        sceneIds: group.map((x) => x.id),
        lines,
        highlight: (s.highlight || []).filter((w) => lines.join(' ').includes(w)),
        start: +(t + (i === 0 ? 0 : 0.15)).toFixed(3),
        end: +(t + groupDur - (lastIdx === scenes.length - 1 ? 0.05 : 0.12)).toFixed(3),
        position: pos,
        isHook: i === 0,
        // 첫 프레임(플랫폼 썸네일)에 후킹 문구가 바로 보이도록 등장 효과 없음
        animIn: i === 0 ? 'none' : null,
        animOut: null,
        styleOverride: readabilityOverride(subStyle, m.metrics?.copySpace?.brightness?.[pos === 'middle' ? 'middle' : pos]),
      });
    }
    t += s.duration;
  });

  // ---- 그래픽 텍스트 (매장 정보 카드, 광고 표시) ----
  const texts = [];
  const last = scenes[scenes.length - 1];
  const lastStart = scenes.slice(0, -1).reduce((a, s) => a + s.duration, 0);
  const info = (plan.infoCard || []).filter(Boolean).slice(0, 3);
  if (info.length && last) {
    texts.push({ id: uid('tx'), kind: 'infoCard', lines: info, start: +(lastStart + 0.3).toFixed(3), end: +(total - 0.05).toFixed(3), position: 'top', size: 50, color: '#FFFFFF', boxColor: '#1F2A24', boxOpacity: 0.72, font: 'pretendard-bold' });
    // 정보 카드와 마지막 자막이 겹치지 않도록 마지막 자막은 하단으로
    const lc = captions.find((c) => captionScenes(c).includes(last.id));
    if (lc) lc.position = 'bottom';
  }
  const sp = project.blog?.sponsorship?.status;
  if (sp === 'sponsored') {
    texts.push({ id: uid('tx'), kind: 'disclosure', lines: ['광고 · 제품/서비스 제공'], start: 0, end: Math.min(total, 6), position: 'topLeft', size: 34, color: '#FFFFFF', boxColor: '#000000', boxOpacity: 0.45, font: 'pretendard-bold' });
  }

  // ---- 효과음 ----
  const sfx = [];
  if (project.settings.sfxEnabled !== false) {
    let tt = 0;
    const budget = st.sfxRate > 0 ? Math.max(1, Math.round(scenes.length * st.sfxRate)) : 0; // 잔잔한 스타일은 효과음 없이
    scenes.forEach((s, i) => {
      if (budget && s.sfxHint && s.sfxHint !== 'none' && sfx.length < budget + 1) {
        sfx.push({ id: uid('fx'), type: s.sfxHint, time: +Math.max(0, tt - (s.sfxHint === 'whoosh' ? 0.25 : 0)).toFixed(3), volume: 0.45 });
      }
      tt += s.duration;
    });
    if (!sfx.length && st.sfxRate > 0.1) {
      // AI가 효과음을 지정하지 않았으면 스타일 규칙에 따라 일부 전환에만 배치
      let acc = 0;
      scenes.forEach((s, i) => {
        acc += s.duration;
        if (i < scenes.length - 1 && sfx.length < budget && (i % Math.max(2, Math.round(1 / st.sfxRate)) === 0)) {
          const type = st.sfx[sfx.length % st.sfx.length];
          sfx.push({ id: uid('fx'), type, time: +Math.max(0, acc - (type === 'whoosh' || type === 'swish' ? 0.25 : 0)).toFixed(3), volume: 0.4 });
        }
      });
    }
  }

  // ---- 내레이션 (선택) ----
  const narration = {
    enabled: !!project.settings.narration,
    voice: project.settings.voice || 'natural-female',
    rate: 1.0,
    volume: 1.0,
    duckLevel: 0.3,
    segments: [],
  };
  if (narration.enabled) {
    // 자막 묶음(사진 1~3장)마다 한 문장: 장면마다 한 문장씩 넣으면 짧은 장면에 말이 몰려 겹친다
    const byId = Object.fromEntries(scenes.map((s) => [s.id, s]));
    for (const c of captions) {
      const group = (c.sceneIds || [c.sceneId]).map((id) => byId[id]).filter(Boolean);
      const span = Math.max(0.5, c.end - c.start);
      const said = [...new Set(group.map((s) => s.narration).filter(Boolean))];
      // 묶음 안 문장을 이어 붙여도 구간에 들어가면 이어서, 아니면 첫 문장만
      let text = said.join(' ');
      if (said.length > 1 && estimateSpeechSec(text) > span * 1.15) text = said[0];
      if (!text) text = c.lines.join(' ');
      narration.segments.push({ id: uid('nr'), sceneId: group[0]?.id || c.sceneId, captionId: c.id, text, start: +(c.start + 0.15).toFixed(3), duration: 0, file: null });
    }
  }

  for (const s of scenes) {
    delete s.captionLines; delete s.highlight; delete s.narration;
  }

  return {
    version: 1,
    width: 1080,
    height: 1920,
    fps: 30,
    platform,
    platformLabel: PLATFORMS[platform] || PLATFORMS.all,
    styleId,
    total: +total.toFixed(3),
    scenes,
    captions,
    texts,
    subtitleStyle: subStyle,
    subtitlesEnabled: true,
    color: colorFor(st),
    learnedStyleId: learned?.id || null,
    music: track ? {
      enabled: true,
      trackId: track.id,
      offset: +offset.toFixed(3),
      volume: learned?.rules?.musicVolume ?? 0.8,
      fadeIn: 0.8,
      fadeOut: 1.5,
      bpm: track.bpm,
    } : { enabled: false, trackId: null, offset: 0, volume: 0.8, fadeIn: 0.8, fadeOut: 1.5 },
    musicRecommendations: recs,
    sfx,
    sfxVolume: 1.0,
    sfxEnabled: project.settings.sfxEnabled !== false,
    narration,
    hookIndex: plan.chosenHook || 0,
  };
}

/** 타임라인 장면 길이가 바뀐 후 자막·텍스트·효과음 시간을 장면에 맞춰 재배치 */
export function reflowTimeline(tl, prevScenes) {
  // 효과음·내레이션·텍스트도 자기 장면을 따라 이동/늘어남
  if (prevScenes?.length) remapTimedItems(tl, prevScenes);
  const starts = {};
  let t = 0;
  for (const s of tl.scenes) { starts[s.id] = { start: t, end: t + s.duration }; t += s.duration; }
  const prevStarts = {};
  let pt = 0;
  for (const s of prevScenes || []) { prevStarts[s.id] = { start: pt, end: pt + s.duration }; pt += s.duration; }
  tl.total = +t.toFixed(3);
  const spanOf = (map, ids) => {
    const xs = ids.map((id) => map[id]).filter(Boolean);
    return xs.length ? { start: Math.min(...xs.map((x) => x.start)), end: Math.max(...xs.map((x) => x.end)) } : null;
  };
  for (const c of tl.captions) {
    // 자막이 걸친 장면 중 남아 있는 것만 유지
    if (c.sceneIds) c.sceneIds = c.sceneIds.filter((id) => starts[id]);
    if (c.sceneIds?.length) c.sceneId = c.sceneIds[0];
    const ids = captionScenes(c);
    const ns = spanOf(starts, ids), os = spanOf(prevStarts, ids);
    if (ns && os) {
      const rel0 = (c.start - os.start) / Math.max(0.01, os.end - os.start);
      const rel1 = (c.end - os.start) / Math.max(0.01, os.end - os.start);
      c.start = +(ns.start + rel0 * (ns.end - ns.start)).toFixed(3);
      c.end = +(ns.start + rel1 * (ns.end - ns.start)).toFixed(3);
    }
  }
  tl.captions = tl.captions.filter((c) => !captionScenes(c).length || captionScenes(c).some((id) => starts[id])).sort((a, b) => a.start - b.start);
  for (const x of tl.texts) {
    x.start = Math.min(x.start, Math.max(0, tl.total - 0.5));
    x.end = Math.min(x.end, tl.total);
  }
  tl.sfx = tl.sfx.filter((f) => f.time < tl.total);
  return tl;
}

export function pickCategorySet(blog) {
  return categorySetFor(blog?.category);
}

export { SUBTITLE_STYLES };

/** 음악 교체/비트 재정렬: 하이라이트 장면이 후렴에 오도록 음악 시작 위치를 다시 잡고, 원하면 컷 지점을 비트에 다시 맞춤 */
export function realignToMusic(project, tl, trackId, opts = {}) {
  // 커버 장면은 빼고 정렬한 뒤 다시 붙임
  const hasCover = tl.scenes.some((s) => s.isCover);
  const hasOutro = tl.scenes.some((s) => s.isOutro);
  if (!hasCover && !hasOutro) return realignCore(project, tl, trackId, opts);
  if (hasOutro) removeOutro(tl);
  if (hasCover) removeCover(tl);
  realignCore(project, tl, trackId, opts);
  if (hasCover) applyCover(tl, project.media.find((m) => m.id === tl.cover?.mediaId));
  if (hasOutro) applyOutro(tl);
  return tl;
}

function realignCore(project, tl, trackId, { resnap = true } = {}) {
  const track = getTrack(trackId);
  if (!track) throw new Error('음악을 찾을 수 없어요');
  const prevScenes = tl.scenes.map((s) => ({ id: s.id, duration: s.duration }));
  const st = VIDEO_STYLES[tl.styleId] || VIDEO_STYLES.emotional;
  const total = tl.scenes.reduce((a, s) => a + s.duration, 0);
  let hl = tl.scenes.findIndex((s) => s.isHighlight);
  if (hl < 0) hl = Math.min(tl.scenes.length - 1, Math.max(1, Math.floor(tl.scenes.length * 0.45)));
  const chorus = track.sections?.find((s) => s.name === 'chorus');
  const hlStart = () => tl.scenes.slice(0, hl).reduce((a, s) => a + s.duration, 0);
  let offset = 0;
  if (chorus) offset = Math.max(0, Math.min(Math.max(0, track.duration - total - 1), chorus.start - hlStart()));
  if (resnap && track.beats?.length) {
    const every = st.beatsPerCut >= 4 ? 2 : 1;
    const grid = track.beats.filter((_, i) => i % every === 0).map((b) => +(b - offset).toFixed(3)).filter((b) => b > 0.4 && b < total - 0.4);
    const mediaById = Object.fromEntries(project.media.map((m) => [m.id, m]));
    const weights = tl.scenes.map((s) => ({ ...s, weight: s.duration / (total / tl.scenes.length) }));
    const durs = allocateDurations(weights, total, st, grid, mediaById);
    tl.scenes.forEach((s, i) => { s.duration = durs[i]; });
    if (chorus) {
      const o2 = chorus.start - hlStart();
      if (o2 >= 0 && o2 + total <= track.duration - 0.5) offset = o2;
    }
  }
  tl.music = { ...(tl.music || {}), enabled: true, trackId: track.id, offset: +offset.toFixed(3), bpm: track.bpm, volume: tl.music?.volume ?? 0.8, fadeIn: tl.music?.fadeIn ?? 0.8, fadeOut: tl.music?.fadeOut ?? 1.5 };
  reflowTimeline(tl, prevScenes);
  return tl;
}

/**
 * 내레이션이 겹치지 않고 다 들리게 장면 길이를 늘린다.
 * - 각 문장이 끝나고(실제 음성 길이, 없으면 예상 길이) 0.3초 쉰 뒤에 다음 문장이 시작되도록,
 *   그 문장이 나오는 장면(자막 묶음)들을 비율대로 늘린다. 말을 빠르게 만들지 않는다.
 * - 뒤 장면·자막·효과음·내레이션은 같이 밀린다(reflowTimeline). 영상 전체 길이는 늘어날 수 있다.
 * 반환: { changed, before, after }
 */
export function fitTimelineToNarration(tl, project = null) {
  const mediaById = Object.fromEntries((project?.media || []).map((m) => [m.id, m]));
  const n = tl.narration;
  const before = +tl.scenes.reduce((a, s) => a + s.duration, 0).toFixed(3);
  if (!n?.enabled || !n.segments?.length) return { changed: false, before, after: before };
  const rate = (n.rate || 1);
  const need = (seg) => {
    if (seg.targetDuration) return seg.targetDuration;
    const fresh = seg.file && seg.duration && seg.textUsed === seg.text;
    return fresh ? seg.duration : estimateSpeechSec(seg.text, rate * (seg.speed || 1));
  };
  const GAP = 0.3;
  let changed = false;
  for (let pass = 0; pass < 4; pass++) {
    const layout = layoutScenes(tl.scenes);
    const total = layout.total;
    const sceneAt = (t) => {
      const i = layout.items.findIndex((it) => t >= it.start - 1e-6 && t < it.end - 1e-6);
      return i < 0 ? layout.items.length - 1 : i;
    };
    const segs = n.segments.filter((x) => x.text).slice().sort((a, b) => a.start - b.start);
    const add = new Array(tl.scenes.length).fill(0);
    segs.forEach((seg, k) => {
      const next = segs[k + 1];
      const outroIdx = tl.scenes.findIndex((x) => x.isOutro);
      const limit = next ? next.start : total - 0.1;
      const want = seg.start + need(seg) + (next ? GAP : 0.2);
      if (want <= limit + 0.02) return;
      const extra = want - limit;
      // 이 문장이 시작하는 장면부터 다음 문장이 시작하는 장면 직전까지 늘림 (커버 장면은 제외)
      const a = sceneAt(seg.start);
      let b = next ? sceneAt(next.start) - 1 : (outroIdx > a ? outroIdx - 1 : tl.scenes.length - 1);
      if (b < a) b = a;
      const idx = [];
      for (let i = a; i <= b; i++) if (!tl.scenes[i].isCover) idx.push(i);
      if (!idx.length) idx.push(a);
      // 사진 장면을 우선 늘리고, 동영상만 있으면 동영상을 살짝 느리게(최대 0.5배) 해서 늘림
      const photos = idx.filter((i) => mediaById[tl.scenes[i].mediaId]?.kind !== 'video');
      const use = photos.length ? photos : idx;
      const w = use.reduce((acc, i) => acc + tl.scenes[i].duration, 0) || 1;
      use.forEach((i) => { add[i] += (extra * tl.scenes[i].duration) / w; });
    });
    if (!add.some((x) => x > 0.01)) break;
    const prev = JSON.parse(JSON.stringify(tl.scenes));
    tl.scenes.forEach((s, i) => {
      if (add[i] <= 0) return;
      s.duration = +(s.duration + add[i] + 0.02).toFixed(3);
      const m = mediaById[s.mediaId];
      if (m?.kind === 'video' && m.duration) {
        const avail = Math.max(0.3, (s.shotId ? shotLimit(m, s.shotId) : m.duration) - (s.trimIn || 0));
        const sp = s.speed || 1;
        if (avail / sp < s.duration) s.speed = +Math.max(0.5, avail / s.duration).toFixed(3); // 원본이 모자라면 슬로모션으로
        if (avail / s.speed < s.duration) s.duration = +(avail / s.speed).toFixed(3);
      }
    });
    reflowTimeline(tl, prev);
    changed = true;
  }
  const after = +tl.scenes.reduce((a, s) => a + s.duration, 0).toFixed(3);
  tl.total = after;
  return { changed, before, after };
}

/** 동영상 장면 속도: 시네마틱·프리미엄은 구간이 넉넉하면 0.5배 슬로모션 */
function videoSpeed(m, dur, styleId) {
  return m.kind === 'video' && ['cinematic', 'premium', 'calm'].includes(styleId) && (m.duration || 0) >= dur * 2 ? 0.5 : 1;
}

/**
 * 영상 전체 길이를 target초로 맞춘다 (편집한 내용은 그대로 두고 장면 길이만 조절).
 * - 커버·엔딩 길이는 그대로, 나머지 장면을 지금 길이 비율대로 줄이거나 늘림
 * - 장면이 너무 짧아지면(최소 길이 미만) 덜 중요한 장면부터 뺌 (첫 장면·하이라이트·마지막 장면은 지킴)
 * - 동영상 장면은 원본보다 길게 늘릴 수 없어서 남는 시간은 사진 장면이 나눠 가짐
 * - 음악이 있으면 컷 지점을 다시 박자에 맞추고, 내레이션이 있으면 문장이 다 들리도록 다시 확인
 * 반환: { before, after, target, dropped: [장면 id], narrationMin: 내레이션 때문에 늘어난 경우 그 길이 }
 */
export function retimeTimeline(project, tl, target) {
  const before = +tl.scenes.reduce((a, s) => a + s.duration, 0).toFixed(3);
  target = Math.max(5, Math.min(180, Number(target) || before));
  const mediaById = Object.fromEntries((project.media || []).map((m) => [m.id, m]));
  const st = VIDEO_STYLES[tl.styleId] || VIDEO_STYLES.emotional;
  const minD = Math.max(0.8, (st.minScene || 1.2) * 0.75);
  const prevScenes = tl.scenes.map((s) => ({ id: s.id, duration: s.duration }));
  const fixed = tl.scenes.filter((s) => s.isCover || s.isOutro).reduce((a, s) => a + s.duration, 0);
  const bodyTarget = Math.max(minD, target - fixed);
  const body = () => tl.scenes.filter((s) => !s.isCover && !s.isOutro);
  const maxOf = (s) => {
    const m = mediaById[s.mediaId];
    if (m?.kind !== 'video' || !m.duration) return Infinity;
    return Math.max(minD, (m.duration - (s.trimIn || 0)) / (s.speed || 1));
  };

  // 1) 장면이 너무 많아서 최소 길이로도 안 들어가면 덜 중요한 장면부터 뺌
  const dropped = [];
  const capFirst = new Set(tl.captions.filter((c) => !c.isCover && !c.isOutro).map((c) => captionScenes(c)[0]));
  while (body().length > 2 && body().length * minD > bodyTarget + 1e-6) {
    const list = body();
    const keep = new Set([list[0].id, list[list.length - 1].id]);
    const score = (s) => (s.isHighlight ? 3 : 0) + (capFirst.has(s.id) ? 1 : 0) + (mediaById[s.mediaId]?.ai?.hookScore ?? 0.5) + s.duration * 0.05;
    const cand = list.filter((s) => !keep.has(s.id)).sort((a, b) => score(a) - score(b))[0];
    if (!cand) break;
    dropped.push(cand.id);
    tl.scenes = tl.scenes.filter((s) => s.id !== cand.id);
  }

  // 2) 남은 장면을 비율대로 줄이거나 늘림 (최소 길이·동영상 원본 길이 지키면서 남는 시간은 다른 장면에)
  const list = body();
  const durs = list.map((s) => s.duration);
  const lo = list.map(() => minD);
  const hi = list.map((s) => maxOf(s));
  for (let pass = 0; pass < 6; pass++) {
    const sum = durs.reduce((a, b) => a + b, 0);
    const diff = bodyTarget - sum;
    if (Math.abs(diff) < 0.01) break;
    const free = durs.map((d, i) => (diff > 0 ? d < hi[i] - 1e-6 : d > lo[i] + 1e-6));
    const w = durs.reduce((a, d, i) => a + (free[i] ? d : 0), 0);
    if (w <= 0) break;
    durs.forEach((d, i) => { if (free[i]) durs[i] = Math.max(lo[i], Math.min(hi[i], d + (diff * d) / w)); });
  }
  list.forEach((s, i) => { s.duration = +durs[i].toFixed(3); });
  // 자막이 걸친 장면이 빠졌으면 정리
  for (const c of tl.captions) if (c.sceneIds) c.sceneIds = c.sceneIds.filter((id) => tl.scenes.some((s) => s.id === id));
  reflowTimeline(tl, prevScenes);

  // 3) 음악 박자에 컷 다시 맞추기 (전체 길이는 그대로)
  if (tl.music?.enabled && tl.music.trackId && getTrack(tl.music.trackId)) {
    try { realignToMusic(project, tl, tl.music.trackId, { resnap: true }); } catch { /* 음악 정보가 없으면 그대로 */ }
  }
  if (tl.outro?.enabled) applyOutro(tl);
  // 박자 맞추느라 동영상 장면이 원본 끝을 넘으면, 길이는 두고 시작 지점을 앞으로 당김
  for (const s of tl.scenes) {
    const m = mediaById[s.mediaId];
    if (s.isCover || m?.kind !== 'video' || !m.duration) continue;
    const span = s.duration * (s.speed || 1);
    if ((s.trimIn || 0) + span > m.duration + 0.01) s.trimIn = +Math.max(0, m.duration - span).toFixed(3);
    if (span > m.duration + 0.01) s.speed = +Math.max(0.5, m.duration / s.duration).toFixed(3);
  }

  // 4) 내레이션이 다 들리도록 (모자라면 늘어날 수 있음)
  const mid = +tl.scenes.reduce((a, s) => a + s.duration, 0).toFixed(3);
  const fit = fitTimelineToNarration(tl, project);
  const after = +tl.scenes.reduce((a, s) => a + s.duration, 0).toFixed(3);
  tl.total = after;
  return { before, after, target: +target.toFixed(1), dropped, narrationMin: fit.changed && after > mid + 0.3 ? after : null, short: after < target - 0.5 };
}
