// 생성 파이프라인: 각 단계는 post를 받아 새 post를 돌려줌 (불변 업데이트)
import { api, slimPost, slimStyle } from './api.js';
import { dataUrlToPayload } from './image.js';
import { cleanTitle, normalizeHashtags, polishParagraph } from './text.js';
import { keywordReport } from './compose.js';
import { uid } from './defaults.js';

const polishOpts = (style) => ({ min: style.lineMin, max: style.lineMax, paraMax: style.paraMax });

function makeParagraph(p, style) {
  const text = polishParagraph(p.text || '', polishOpts(style));
  return { id: uid('para'), text, original: text, needsConfirm: !!p.needsConfirm, confirmNote: p.confirmNote || '' };
}

function ctx(post, style, extra = {}) {
  return { post: slimPost(post), style: slimStyle(style), ...extra };
}

// 1단계 매장 정보 조사
export async function runResearch(post) {
  const { research } = await api('research', { name: post.input.name, address: post.input.address });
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
    });
    for (const r of results || []) {
      const target = chunk[r.number - 1];
      if (!target) continue;
      photos[target.i] = { ...photos[target.i], analysis: { ...r, number: undefined, analyzedAt: new Date().toISOString() } };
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

// 4단계 소제목 구성
export async function runOutline(post, style) {
  const { result } = await api('outline', ctx(post, style));
  const idOf = (n) => post.photos[n - 1]?.id;
  const assigned = new Set();
  const outline = (result.sections || []).map((s) => {
    const photoIds = (s.photoNumbers || []).map(idOf).filter((id) => id && !assigned.has(id));
    photoIds.forEach((id) => assigned.add(id));
    return { id: uid('sec'), emoji: s.emoji, heading: s.heading, description: s.description, photoIds };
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

function ensureGreeting(sections, greeting) {
  if (!sections.length || !greeting) return sections;
  const first = sections[0];
  const p0 = first.paragraphs[0];
  if (!p0 || p0.text.trim().startsWith(greeting)) return sections;
  const fixed = p0.text.replace(/^안녕하세요[~!.\s]*/, '');
  const text = `${greeting}\n${fixed}`.trim();
  const paragraphs = [{ ...p0, text, original: text }, ...first.paragraphs.slice(1)];
  return [{ ...first, paragraphs }, ...sections.slice(1)];
}

// 5단계 본문 작성
export async function runBody(post, style) {
  const base = post.outline?.length ? post.outline : post.sections;
  const withOutline = { ...post, sections: base.map((s) => ({ ...s, paragraphs: [] })) };
  const { result } = await api('body', ctx(withOutline, style));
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
  return { ...post, sections, questions };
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
export async function regenerateSection(post, style, sectionIndex, instruction = '') {
  const { result } = await api('section', ctx(post, style, { sectionIndex, instruction }));
  const sections = [...post.sections];
  const old = sections[sectionIndex];
  let next = {
    ...old,
    emoji: result.emoji || old.emoji,
    heading: result.heading || old.heading,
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
  const report = keywordReport(post, style.keywordDefaultCount).rows;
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
  if (!p.research) {
    await step('1/6 매장 정보 조사 중 (웹 검색)', async (x) => {
      try {
        return await runResearch(x);
      } catch (e) {
        // 검색 실패 시 사용자 입력만으로 진행하고 알림
        return { ...x, research: emptyResearch(x), researchMode: 'manual', researchError: e.message };
      }
    });
  }
  await step('2/6 사진 분석 중', (x) => runPhotos(x, { onProgress }));
  await step('3/6 제목 후보 만드는 중', (x) => runTitles(x, style));
  await step('4/6 소제목 구성 중', (x) => runOutline(x, style));
  await step('5/6 본문 작성 중 (1~3분 정도 걸려요)', (x) => runBody(x, style));
  await step('6/6 총평·추천·해시태그 작성 중', (x) => runFinishing(x, style));
  return { ...p, step: 6, status: 'review' };
}
