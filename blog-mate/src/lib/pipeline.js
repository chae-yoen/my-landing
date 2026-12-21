// 생성 파이프라인: 각 단계는 post를 받아 새 post를 돌려줌 (불변 업데이트)
import { api, slimPost, slimStyle } from './api.js';
import { dataUrlToPayload, sha256 } from './image.js';
import { kvGet, kvSet } from './db.js';
import { cleanHeading, cleanTitle, normalizeHashtags, polishParagraph } from './text.js';
import { keywordReport } from './compose.js';
import { uid } from './defaults.js';

let currentKeywords = [];
const polishOpts = (style) => ({ min: style.lineMin, max: style.lineMax, paraMax: style.paraMax, hardMax: style.lineHardMax, keywords: currentKeywords });
const setKeywords = (post) => {
  currentKeywords = [...(post.input?.bodyKeywords || []).map((k) => k.kw), ...(post.input?.titleKeywords || [])].filter(Boolean);
};

/** 작성 이력 스냅샷 (최근 20개) */
export function snapshot(post, label) {
  const snap = {
    id: uid('ver'),
    at: new Date().toISOString(),
    label,
    title: post.title,
    sections: post.sections,
    closing: post.closing,
    recommend: post.recommend,
    hashtags: post.hashtags,
  };
  return { ...post, versions: [snap, ...(post.versions || [])].slice(0, 20) };
}
export function restoreVersion(post, verId) {
  const v = (post.versions || []).find((x) => x.id === verId);
  if (!v) return post;
  const saved = snapshot(post, '되돌리기 전 상태');
  return { ...saved, title: v.title, sections: v.sections, closing: v.closing, recommend: v.recommend, hashtags: v.hashtags };
}

function makeParagraph(p, style) {
  const text = polishParagraph(p.text || '', polishOpts(style));
  return { id: uid('para'), text, original: text, needsConfirm: !!p.needsConfirm, confirmNote: p.confirmNote || '' };
}

// 글쓰기 AI 설정 (환경 설정에서 고름): claude | gpt
let writerCfg = { writer: 'claude', gptModel: '' };
export const setWriter = (cfg) => {
  writerCfg = { writer: cfg?.writer === 'gpt' ? 'gpt' : 'claude', gptModel: cfg?.gptModel || '' };
};
export const getWriter = () => writerCfg;

function ctx(post, style, extra = {}) {
  setKeywords(post);
  return { post: slimPost(post), style: slimStyle(style), writer: writerCfg.writer, gptModel: writerCfg.gptModel, ...extra };
}

// 1단계 매장 정보 조사
const RESEARCH_TTL = 7 * 24 * 3600 * 1000; // 같은 매장은 7일 동안 저장된 조사 결과 사용
const researchKey = (i) => `research:${(i.name || '').trim()}|${(i.address || '').trim()}`;

/** 서버 진행 상황을 1.5초마다 받아서 화면에 표시 */
async function withProgress(onProgress, fn) {
  const jobId = uid('job');
  let timer = null;
  if (onProgress) {
    timer = setInterval(() => {
      fetch(`/api/progress/${jobId}`)
        .then((r) => r.json())
        .then((j) => j.message && onProgress(j.message))
        .catch(() => {});
    }, 1500);
  }
  try {
    return await fn(jobId);
  } finally {
    clearInterval(timer);
  }
}

export async function runResearch(post, { force = false, onProgress } = {}) {
  if (!force) {
    const cached = await kvGet(researchKey(post.input)).catch(() => null);
    if (cached?.checkedAt && Date.now() - new Date(cached.checkedAt).getTime() < RESEARCH_TTL) {
      onProgress?.('최근에 조사한 결과를 불러왔어요');
      return { ...post, research: { ...cached, fromCache: true }, researchMode: 'web', category: cached.category || post.category };
    }
  }
  // 깨비가 직접 적은 방문 정보(경험·메모·추가 요청)도 조사 근거로 함께 보냄
  const i = post.input;
  const userFacts = [
    i.visitDate && `방문 날짜: ${i.visitDate}`,
    i.experience && `방문 경험: ${i.experience}`,
    ...(i.experienceBlocks || []).filter(Boolean).map((b) => `문단 경험: ${b}`),
    i.menus && `주문 메뉴: ${i.menus}`,
    i.etc && `추가 메모: ${i.etc}`,
    ...(post.photos || []).filter((p) => p.memo).map((p) => `사진 메모: ${p.memo}`),
  ].filter(Boolean).join('\n');
  const { research } = await withProgress(onProgress, (jobId) => api('research', { name: i.name, address: i.address, userFacts, jobId }));
  kvSet(researchKey(i), research).catch(() => {});
  return { ...post, research, researchMode: 'web', category: research.category || post.category };
}

export function emptyResearch(post) {
  const F = (value = '') => ({ value: value || '확인 필요', source: value ? '사용자 직접 입력' : '' });
  return {
    exactName: F(post.input.name), roadAddress: F(post.input.address), building: F(), floor: F(), phone: F(),
    hours: F(), breakTime: F(), lastOrder: F(), closedDays: F(), parking: F(), parkingLocation: F(), parkingSupport: F(),
    reservation: F(), reservationMethod: F(), category: '', region: { sido: '', sigungu: '', dong: '', station: '' },
    signatureMenus: [], features: [], branchNote: '', notes: '사용자가 직접 입력한 정보', sources: [],
    checkedAt: new Date().toISOString(),
  };
}

// 2단계 사진 분석 (8장씩 나눠서)
export async function runPhotos(post, { force = false, onProgress } = {}) {
  const photos = [...post.photos];
  // 같은 사진은 다시 분석하지 않음 (사진 내용 해시로 캐시, 비용 절약)
  if (!force) {
    for (let i = 0; i < photos.length; i++) {
      if (photos[i].analysis || !photos[i].dataUrl) continue;
      const hash = photos[i].hash || (await sha256(photos[i].dataUrl));
      const cached = await kvGet(`photo:${hash}`).catch(() => null);
      photos[i] = { ...photos[i], hash, ...(cached ? { analysis: { ...cached, fromCache: true } } : {}) };
    }
  }
  const targets = photos.map((p, i) => ({ p, i })).filter(({ p }) => force || !p.analysis);
  const BATCH = 8;
  for (let b = 0; b < targets.length; b += BATCH) {
    const chunk = targets.slice(b, b + BATCH);
    onProgress?.(`사진 분석 중 (${Math.min(b + BATCH, targets.length)}/${targets.length})`);
    // 번호는 chunk 안에서 1..n 으로 보내고 결과를 다시 매핑 (불연속 번호 대비)
    const { photos: results } = await api('photos/analyze', {
      storeName: post.input.name,
      startNumber: 1,
      photos: chunk.map(({ p }) => dataUrlToPayload(p.dataUrl)),
      memos: chunk.map(({ p }) => p.memo || ''),
    });
    for (const r of results || []) {
      const target = chunk[r.number - 1];
      if (!target) continue;
      const analysis = { ...r, number: undefined, analyzedAt: new Date().toISOString() };
      const hash = photos[target.i].hash || (await sha256(photos[target.i].dataUrl));
      photos[target.i] = { ...photos[target.i], hash, analysis };
      kvSet(`photo:${hash}`, analysis).catch(() => {});
    }
  }
  return { ...post, photos };
}

// 3단계 제목 후보
export async function runTitles(post, style) {
  const { result } = await api('titles', ctx(post, style, { previous: post.titles }));
  const titles = (result.titles || []).map(cleanTitle).filter(Boolean).slice(0, 5);
  // 깨비가 직접 고친 제목(후보에 없는 제목)은 유지
  const userEdited = post.title && !(post.titles || []).includes(post.title);
  return { ...post, titles, title: userEdited ? post.title : titles[0] || '' };
}

// 깨비 글 단락 순서: 도입부 → 위치정보(항상) → 외부 → 내부 → 메뉴 → 기본 찬 → 음식 → 기타
export const ROLE_ORDER = ['intro', 'location', 'exterior', 'interior', 'menu', 'sides', 'food', 'other'];
export const ROLE_EMOJI = { location: '📍', exterior: '🏠', interior: '🪑', menu: '📖', sides: '🥢' };
const CATEGORY_ROLE = {
  '매장 외관': 'exterior', 간판: 'exterior', 입구: 'exterior', 주차장: 'exterior',
  '매장 내부': 'interior', '테이블 및 좌석': 'interior', '개별 룸': 'interior',
  메뉴판: 'menu', '기본 반찬': 'sides', '기본 안주': 'sides',
};
const NEW_SECTION = {
  exterior: { heading: '첫인상이 느껴지는 매장 외관', description: '가게 외관·간판·입구 모습' },
  interior: { heading: '편하게 머물 수 있는 매장 내부', description: '매장 내부·좌석·룸' },
  menu: { heading: '한눈에 보는 메뉴 구성과 가격', description: '메뉴판과 가격' },
  sides: { heading: '함께 나온 기본 찬과 기본 세팅', description: '기본 찬' },
};

/**
 * 깨비 글 순서로 정리: 도입 → 📍위치(지도만, 사진 없음) → 🏠외부 → 🪑내부 → 📖메뉴 → 🥢기본찬 → 음식
 * - 위치 단락에 들어간 사진은 종류에 맞는 단락(없으면 새로 만듦)으로 옮기고, 위치 소제목에서 '외관' 표현을 뺌
 * @param {object[]} list 소제목 목록 (바뀜)
 * @param {object[]} photos 사진 (analysis.category 로 종류 판단)
 */
export function orderSections(list, photos = []) {
  // 도입부(인사)는 항상 맨 앞에 (대표 사진 → 인사 → 상세정보 순서로 들어감)
  for (const s of list) if (s.kind === 'intro') s.role = 'intro';
  if (list.length && !list.some((s) => s.kind === 'intro')) {
    list.unshift({ id: uid('sec'), kind: 'intro', role: 'intro', major: false, emoji: '', heading: '도입부', description: '인사, 방문 계기, 매장 소개', photoIds: [], paragraphs: [] });
  }
  // 위치정보 단락이 없으면 추가 (지도가 들어가는 자리, 본문은 본문 작성 때 채워짐)
  if (list.length && !list.some((s) => s.role === 'location')) {
    list.push({ id: uid('sec'), kind: 'section', role: 'location', major: true, emoji: '📍', heading: '찾아가는 길과 주차 정보', description: '역에서 가는 길, 주차 정보', photoIds: [], paragraphs: [] });
  }
  const loc = list.find((s) => s.role === 'location');
  const catOf = (id) => photos.find((p) => p.id === id)?.analysis?.category;
  if (loc && loc.photoIds?.length) {
    for (const id of loc.photoIds) {
      const role = CATEGORY_ROLE[catOf(id)] || 'exterior';
      let target = list.find((s) => s.role === role);
      if (!target) {
        target = { id: uid('sec'), kind: 'section', role, major: true, emoji: ROLE_EMOJI[role], ...NEW_SECTION[role], photoIds: [], paragraphs: [] };
        list.push(target);
      }
      target.photoIds = [...(target.photoIds || []), id];
      if (target.photoRows) target.photoRows = [...target.photoRows, [id]];
    }
    loc.photoIds = [];
    delete loc.photoRows;
    loc.heading = String(loc.heading || '')
      .replace(/\s*(외관|외부|간판|입구)\s*(과|와|이랑|및|,|·)\s*/g, ' ')
      .replace(/\s*(과|와|및|·)\s*(외관|외부|간판|입구)/g, '')
      .replace(/\s+/g, ' ')
      .trim() || '찾아가는 길과 주차 정보';
  }
  // 위치·외부·내부·메뉴·기본찬은 깨비 이모지로 통일
  for (const s of list) if (ROLE_EMOJI[s.role]) s.emoji = ROLE_EMOJI[s.role];
  const rank = (s) => {
    const r = ROLE_ORDER.indexOf(s.role);
    return r < 0 ? ROLE_ORDER.length : r;
  };
  // 같은 종류끼리는 원래 순서 유지 (음식 소제목 순서 등)
  const sorted = list.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i).map((x) => x.s);
  // 음식은 첫 음식만 구분선으로 시작
  let firstFood = true;
  for (const s of sorted) {
    if (s.role === 'food') {
      s.major = firstFood;
      firstFood = false;
    } else if (s.role !== 'intro') s.major = s.major !== false;
  }
  list.splice(0, list.length, ...sorted);
  return list;
}

/** 소제목에 사진 넣기: 다른 소제목에 있던 사진은 빼서 이 소제목 맨 뒤로 */
export function addPhotosToSection(list, secId, ids) {
  const set = new Set(ids);
  return list.map((s) => {
    if (s.id === secId) return { ...s, photoIds: [...(s.photoIds || []).filter((id) => !set.has(id)), ...ids] };
    if (!(s.photoIds || []).some((id) => set.has(id))) return s;
    return { ...s, photoIds: s.photoIds.filter((id) => !set.has(id)), photoRows: s.photoRows?.map((r) => r.filter((id) => !set.has(id))).filter((r) => r.length) };
  });
}

/** 깨비 글 순서와 다른 점 (소제목 구성 화면 안내용) */
export function sectionOrderIssues(list = [], photos = []) {
  const issues = [];
  if (list.length && !list.some((s) => s.kind === 'intro')) issues.push('👋 도입부(대표 사진·인사)가 없어요');
  const loc = list.find((s) => s.role === 'location');
  if (list.length && !loc) issues.push('📍 위치정보 소제목이 없어요');
  if (loc?.photoIds?.length) issues.push('📍 위치정보에 사진이 들어가 있어요 (깨비 글은 지도만)');
  if (loc && /외관|외부|간판|입구/.test(loc.heading || '')) issues.push('📍 위치정보 소제목에 외관 이야기가 섞여 있어요');
  const rank = (s) => (ROLE_ORDER.indexOf(s.role) < 0 ? ROLE_ORDER.length : ROLE_ORDER.indexOf(s.role));
  if (list.some((s, i) => i > 0 && rank(s) < rank(list[i - 1]))) issues.push('순서가 위치 → 외부 → 내부 → 메뉴 → 기본 찬 → 음식이 아니에요');
  return issues;
}

/**
 * 소제목 합치기: idx 단락을 바로 위 단락에 합침 (사진·글 모두)
 * - 사진은 위 단락 사진 뒤에 이어 붙이고 2장씩 나란히 묶음 (사진 자리 편집기에서 바꿀 수 있음)
 * - 글은 위 단락 문단 뒤에 이어 붙임 (원하면 '이 소제목만 다시 쓰기'로 자연스럽게 다듬기)
 */
export function mergeSectionUp(list, idx) {
  if (idx <= 0 || idx >= list.length) return list;
  const a = list[idx - 1];
  const b = list[idx];
  const ids = [...(a.photoIds || []), ...(b.photoIds || []).filter((id) => !(a.photoIds || []).includes(id))];
  const rows = [];
  for (let i = 0; i < ids.length; i += 2) rows.push(ids.slice(i, i + 2));
  const merged = {
    ...a,
    photoIds: ids,
    photoRows: rows,
    description: [a.description, b.description].filter(Boolean).join(' / '),
    paragraphs: [...(a.paragraphs || []), ...(b.paragraphs || [])],
  };
  return [...list.slice(0, idx - 1), merged, ...list.slice(idx + 1)];
}

/** 문단을 위/아래 소제목으로 옮기기 (dir: -1 위, +1 아래) */
export function moveParagraph(sections, sIdx, pIdx, dir) {
  const t = sIdx + dir;
  if (t < 0 || t >= sections.length) return sections;
  const para = sections[sIdx].paragraphs[pIdx];
  return sections.map((s, i) => {
    if (i === sIdx) return { ...s, paragraphs: s.paragraphs.filter((_, j) => j !== pIdx) };
    if (i === t) return { ...s, paragraphs: dir < 0 ? [...s.paragraphs, para] : [para, ...s.paragraphs] };
    return s;
  });
}

// 4단계 소제목 구성
export async function runOutline(post, style) {
  const { result } = await api('outline', ctx(post, style));
  const idOf = (n) => post.photos[n - 1]?.id;
  const assigned = new Set();
  const outline = (result.sections || []).map((s, i) => {
    const photoIds = (s.photoNumbers || []).map(idOf).filter((id) => id && !assigned.has(id));
    photoIds.forEach((id) => assigned.add(id));
    const kind = s.kind === 'intro' || (i === 0 && s.kind !== 'section') ? 'intro' : 'section';
    const role = kind === 'intro' ? 'intro' : s.role || 'other';
    return { id: uid('sec'), kind, role, major: kind === 'intro' ? false : s.major !== false, emoji: kind === 'intro' ? '' : s.emoji, heading: kind === 'intro' && style.introHeading === false ? '도입부' : cleanHeading(s.heading), description: s.description, photoIds };
  });
  // 배정 안 된 사진은 바로 앞 사진이 속한 소제목에 붙임
  post.photos.forEach((p, i) => {
    if (assigned.has(p.id) || !outline.length) return;
    let target = outline[0];
    for (let j = i - 1; j >= 0; j--) {
      const found = outline.find((s) => s.photoIds.includes(post.photos[j].id));
      if (found) {
        target = found;
        break;
      }
    }
    target.photoIds.push(p.id);
    assigned.add(p.id);
  });
  orderSections(outline, post.photos);
  const order = (result.suggestedOrder || []).map(idOf).filter(Boolean);
  const isDifferent = order.length === post.photos.length && order.some((id, i) => id !== post.photos[i].id);
  return {
    ...post,
    outline,
    suggestedOrder: isDifferent ? { ids: order, reason: result.suggestedOrderReason || '' } : null,
    info: {
      placeEmoji: result.placeEmoji || '🍽️',
      features: (result.features || []).slice(0, 5),
      parkingLines: (result.parkingLines || []).slice(0, 2),
      reservationLines: (result.reservationLines || []).slice(0, 2),
    },
  };
}

/** 첫 문단을 실제 글처럼 '안녕하세요~!' 한 줄짜리 문단으로 */
function ensureGreeting(sections, greeting) {
  if (!sections.length || !greeting) return sections;
  const first = sections[0];
  const p0 = first.paragraphs[0];
  if (!p0) return sections;
  const trimmed = p0.text.trim();
  if (trimmed === greeting) return sections;
  const rest = trimmed.replace(/^안녕하세요[~!.\s]*/, '').trim();
  const g = { id: uid('para'), text: greeting, original: greeting, needsConfirm: false, confirmNote: '' };
  const paragraphs = rest ? [g, { ...p0, text: rest, original: rest }, ...first.paragraphs.slice(1)] : [g, ...first.paragraphs.slice(1)];
  return [{ ...first, paragraphs }, ...sections.slice(1)];
}

// 5단계 본문 작성
export async function runBody(post, style) {
  const base = post.outline?.length ? post.outline : post.sections;
  const withOutline = { ...post, sections: base.map((s) => ({ ...s, paragraphs: [] })) };
  const { result, writer } = await api('body', ctx(withOutline, style));
  let sections = base.map((s, i) => {
    const r = (result.sections || []).find((x) => x.index === i);
    return { ...s, paragraphs: (r?.paragraphs || []).map((p) => makeParagraph(p, style)) };
  });
  sections = ensureGreeting(sections, style.greeting);
  const answered = (post.questions || []).filter((q) => q.answer);
  const questions = [
    ...answered,
    ...(result.questions || []).map((q) => ({ id: uid('q'), question: q.question, sectionId: sections[q.sectionIndex]?.id || null, answer: '' })),
  ];
  return { ...post, sections, questions, writtenBy: writer === 'gpt' ? `GPT (${writerCfg.gptModel})` : 'Claude' };
}

// 6단계 총평 / 추천 / 해시태그
export async function runClosing(post, style) {
  const { result } = await api('closing', ctx(post, style));
  const text = polishParagraph(result.text || '', polishOpts(style));
  return {
    ...post,
    closing: { text, original: text, include: post.closing?.include ?? true, heading: post.closing?.heading || style.closingHeading, needsConfirm: !!result.needsConfirm, confirmNote: result.confirmNote || '' },
  };
}
export async function runRecommend(post, style) {
  const { result } = await api('recommend', ctx(post, style));
  const items = (result.items || []).map((s) => s.replace(/^✅\s*/, '').replace(/\.$/, '').trim()).filter(Boolean);
  return { ...post, recommend: { items, original: items, include: post.recommend?.include ?? true } };
}
export async function runHashtags(post, style) {
  const { result } = await api('hashtags', ctx(post, style));
  const items = normalizeHashtags(result.items || []).slice(0, style.hashtagMax || 30);
  return { ...post, hashtags: { items, include: post.hashtags?.include ?? true } };
}
export async function runFinishing(post, style) {
  const p1 = await runClosing(post, style);
  const [r, h] = await Promise.all([runRecommend(p1, style), runHashtags(p1, style)]);
  return { ...p1, recommend: r.recommend, hashtags: h.hashtags };
}

// 부분 수정
export async function regenerateSection(post, style, sectionIndex, instruction = '', override = {}) {
  const { result } = await api('section', ctx(post, style, { sectionIndex, instruction, ...override }));
  const sections = [...post.sections];
  const old = sections[sectionIndex];
  let next = {
    ...old,
    emoji: result.emoji || old.emoji,
    heading: result.heading ? cleanHeading(result.heading) : old.heading,
    paragraphs: (result.paragraphs || []).map((p) => makeParagraph(p, style)),
  };
  sections[sectionIndex] = next;
  return { ...post, sections: sectionIndex === 0 ? ensureGreeting(sections, style.greeting) : sections };
}

export async function regenerateParagraph(post, style, sectionIndex, paragraphIndex, instruction = '') {
  const { result } = await api('paragraph', ctx(post, style, { sectionIndex, paragraphIndex, instruction }));
  const sections = post.sections.map((s, i) => {
    if (i !== sectionIndex) return s;
    const paragraphs = s.paragraphs.map((p, j) => (j === paragraphIndex ? { ...makeParagraph(result, style), id: p.id } : p));
    return { ...s, paragraphs };
  });
  return { ...post, sections: sectionIndex === 0 && paragraphIndex === 0 ? ensureGreeting(sections, style.greeting) : sections };
}

export async function runKeywordFix(post, style) {
  const report = keywordReport(post, style.keywordDefaultCount, style).rows;
  if (!report.length || report.every((r) => r.status === '충족')) return post;
  const { result } = await api('keyword-fix', ctx(post, style, { report }));
  const sections = post.sections.map((s) => ({ ...s, paragraphs: [...s.paragraphs] }));
  for (const e of result.edits || []) {
    const sec = sections[e.sectionIndex];
    const para = sec?.paragraphs[e.paragraphIndex];
    if (!para || !e.text) continue;
    const text = polishParagraph(e.text, polishOpts(style));
    // 키워드 보정은 AI 수정이므로 original도 갱신 (깨비의 직접 수정과 구분)
    sec.paragraphs[e.paragraphIndex] = { ...para, text, original: para.text === para.original ? text : para.original };
  }
  return { ...post, sections };
}

/** 원클릭 자동 생성 */
export async function runAll(post, style, { onProgress, onStep } = {}) {
  let p = post;
  const step = async (label, fn) => {
    onProgress?.(label);
    p = await fn(p);
    onStep?.(p);
  };
  // 매장 정보 조사와 사진 분석은 서로 기다릴 필요가 없어서 동시에 진행
  await step('1~2/6 매장 정보 조사 + 사진 분석 동시에 진행 중', async (x) => {
    let researchMsg = '';
    let photoMsg = '';
    const show = () => onProgress?.(['1~2/6', researchMsg, photoMsg].filter(Boolean).join(' · '));
    const researchJob = x.research
      ? Promise.resolve(x)
      : runResearch(x, { onProgress: (m) => ((researchMsg = m), show()) }).catch((e) => ({ ...x, research: emptyResearch(x), researchMode: 'manual', researchError: e.message }));
    const photoJob = runPhotos(x, { onProgress: (m) => ((photoMsg = m), show()) });
    const [r, ph] = await Promise.all([researchJob, photoJob]);
    return { ...x, research: r.research, researchMode: r.researchMode, researchError: r.researchError, category: r.category || x.category, photos: ph.photos };
  });
  await step('3/6 제목 후보 만드는 중', (x) => runTitles(x, style));
  await step('4/6 소제목 구성 중', (x) => runOutline(x, style));
  await step('5/6 본문 작성 중 (1~3분 정도 걸려요)', (x) => runBody(x, style));
  // 키워드 횟수 자동 검사 → 다르면 고치고 다시 검사 (최대 2번)
  for (let round = 1; round <= 2; round++) {
    const rows = keywordReport(p, style.keywordDefaultCount, style).rows;
    if (!rows.length || rows.every((r) => r.status === '충족')) break;
    await step(`키워드 횟수 맞추는 중 (${round}/2)`, (x) => runKeywordFix(x, style));
  }
  await step('6/6 총평·추천·해시태그 작성 중', (x) => runFinishing(x, style));
  return { ...snapshot(p, '원클릭 자동 생성'), step: 6, status: 'review' };
}
