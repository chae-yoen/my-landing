// 포스팅 데이터 → 네이버 블로그 붙여넣기용 텍스트 조립 + 키워드/글자 수 집계
import { countChars, countKeyword, formatPhotoRange, normalizeHashtags } from './text.js';

export const UNKNOWN = '확인 필요';

const v = (field) => {
  if (field == null) return '';
  if (typeof field === 'string') return field.trim();
  return (field.value || '').toString().trim();
};
const has = (field) => {
  const s = v(field);
  return s && s !== UNKNOWN && !/^(정보 없음|미확인|알 수 없음|null|undefined)$/i.test(s);
};
const show = (field) => (has(field) ? v(field) : UNKNOWN);

/** 사진 id → 현재 순서 기준 번호(1부터) */
export function photoNumberMap(photos) {
  const m = new Map();
  (photos || []).forEach((p, i) => m.set(p.id, i + 1));
  return m;
}

export function photoMarker(photoIds, photos) {
  const map = photoNumberMap(photos);
  const nums = (photoIds || []).map((id) => map.get(id)).filter(Boolean);
  const r = formatPhotoRange(nums);
  return r ? `[${r} 삽입]` : '';
}

/** 📋 기본 정보 블록 (깨비 양식 고정) */
export function buildInfoBlock(post) {
  const r = post.research || {};
  const info = post.info || {};
  const name = has(r.exactName) ? v(r.exactName) : post.input?.name || UNKNOWN;
  const addr = has(r.roadAddress) ? v(r.roadAddress) : post.input?.address || UNKNOWN;
  const building = [v(r.building), v(r.floor)].filter((x) => x && x !== UNKNOWN).join(' ');
  const lines = [];
  lines.push('📋 기본 정보');
  lines.push('');
  lines.push(`🏢 장소명: ${name}`);
  lines.push('');
  lines.push('📍 위치');
  lines.push(addr);
  lines.push(building || UNKNOWN);
  lines.push('');
  lines.push(`📞 연락처: ${show(r.phone)}`);
  lines.push('');
  lines.push('🕒 영업시간');
  lines.push(show(r.hours));
  const extra = [];
  if (has(r.breakTime)) extra.push(`브레이크타임 ${v(r.breakTime)}`);
  else extra.push(`브레이크타임 ${UNKNOWN}`);
  if (has(r.lastOrder)) extra.push(`라스트오더 ${v(r.lastOrder)}`);
  else extra.push(`라스트오더 ${UNKNOWN}`);
  if (has(r.closedDays)) extra.push(`정기휴무 ${v(r.closedDays)}`);
  else extra.push(`정기휴무 ${UNKNOWN}`);
  lines.push(...extra);
  lines.push('');
  lines.push('🚗 주차');
  lines.push(...(info.parkingLines?.length ? info.parkingLines : [show(r.parking)]).slice(0, 2));
  lines.push('');
  lines.push('🗓️ 예약 정보');
  lines.push(...(info.reservationLines?.length ? info.reservationLines : [show(r.reservation)]).slice(0, 2));
  lines.push('');
  const feats = (info.features || []).filter((f) => f && f.text);
  lines.push(`${info.placeEmoji || '🥩'} 장소 특징:`);
  for (const f of feats.slice(0, 5)) lines.push(`${f.emoji || '✨'} ${f.text}`);
  return lines.join('\n');
}

export function buildRecommendBlock(post) {
  const items = (post.recommend?.items || []).filter(Boolean);
  if (!items.length) return '';
  return ['🙋 이런 분들에게 추천합니다', ...items.map((i) => `✅ ${i.replace(/^✅\s*/, '')}`)].join('\n');
}

export function buildHashtagLine(post) {
  return normalizeHashtags(post.hashtags?.items || []).join(' ');
}

export function sectionText(section) {
  return (section.paragraphs || []).map((p) => (p.text || '').trim()).filter(Boolean).join('\n\n');
}

/** 본문(소제목+문단)만. 글자 수 집계 대상 */
export function buildBodyText(post, { photoMarkers = false, headings = true } = {}) {
  const out = [];
  for (const s of post.sections || []) {
    const block = [];
    if (photoMarkers) {
      const m = photoMarker(s.photoIds, post.photos);
      if (m) block.push(m);
    }
    if (headings) block.push(`${s.emoji ? `${s.emoji} ` : ''}${s.heading}`.trim(), '');
    block.push(sectionText(s));
    out.push(block.join('\n'));
  }
  return out.join('\n\n\n');
}

/**
 * 네이버 블로그 붙여넣기용 전체 원고
 * opts: { includeTitle, photoMarkers, infoPosition: 'top'|'afterFirstSection'|'bottom' }
 */
export function buildFullText(post, opts = {}) {
  const { includeTitle = false, photoMarkers = false, infoPosition = 'afterFirstSection', sponsorNotice } = opts;
  const parts = [];
  if (includeTitle && post.title) parts.push(post.title);
  const info = post.research || post.info ? buildInfoBlock(post) : '';
  const sections = post.sections || [];
  if (info && infoPosition === 'top') parts.push(info);
  sections.forEach((s, i) => {
    const block = [];
    if (photoMarkers) {
      const m = photoMarker(s.photoIds, post.photos);
      if (m) block.push(m);
    }
    block.push(`${s.emoji ? `${s.emoji} ` : ''}${s.heading}`.trim(), '');
    block.push(sectionText(s));
    parts.push(block.join('\n'));
    if (i === 0 && info && infoPosition === 'afterFirstSection') parts.push(info);
  });
  if (info && infoPosition === 'bottom') parts.push(info);
  if (post.closing?.include !== false && post.closing?.text) {
    const heading = post.closing.heading || '📝 마무리 총평';
    parts.push(`${heading}\n\n${post.closing.text.trim()}`);
  }
  if (post.recommend?.include !== false) {
    const r = buildRecommendBlock(post);
    if (r) parts.push(r);
  }
  if (sponsorNotice) parts.push(sponsorNotice);
  if (post.hashtags?.include !== false) {
    const h = buildHashtagLine(post);
    if (h) parts.push(h);
  }
  return parts.join('\n\n\n').replace(/\n{4,}/g, '\n\n\n').trim();
}

/** 붙여넣기용 HTML (네이버 스마트에디터가 줄/빈 줄을 문단으로 인식하도록) */
export function textToClipboardHtml(text) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return text
    .split('\n')
    .map((l) => (l.trim() ? `<p>${esc(l)}</p>` : '<p><br></p>'))
    .join('');
}

export function sponsorNoticeFor(input, templates) {
  if (!input?.sponsored || input.sponsored === 'none') return '';
  if (input.sponsored === 'ad') return templates?.ad || '본 포스팅은 광고를 포함하고 있으며 업체로부터 원고료를 지원받아 작성되었어요';
  return templates?.sponsored || '본 포스팅은 업체로부터 제품 및 서비스를 무상으로 제공받아 작성되었어요';
}

/** 키워드 목표 목록 (본문 키워드 + 지정 횟수) */
export function keywordTargets(post, defaultCount = 4) {
  return (post.input?.bodyKeywords || [])
    .filter((k) => k.kw && k.kw.trim())
    .map((k) => ({ kw: k.kw.trim(), target: Number(k.count) > 0 ? Number(k.count) : defaultCount }));
}

/** 영역별 키워드 집계 */
export function keywordReport(post, defaultCount = 4) {
  const areas = {
    title: post.title || '',
    info: post.research || post.info ? buildInfoBlock(post) : '',
    body: buildBodyText(post),
    closing: post.closing?.include !== false ? post.closing?.text || '' : '',
    recommend: post.recommend?.include !== false ? buildRecommendBlock(post) : '',
    hashtags: post.hashtags?.include !== false ? buildHashtagLine(post) : '',
  };
  const titleKws = (post.input?.titleKeywords || []).filter(Boolean);
  const rows = keywordTargets(post, defaultCount).map(({ kw, target }) => {
    const counts = Object.fromEntries(Object.entries(areas).map(([k, t]) => [k, countKeyword(t, kw)]));
    const body = counts.body;
    return {
      kw,
      target,
      counts,
      actual: body,
      status: body === target ? '충족' : body < target ? '부족' : '초과',
    };
  });
  const titleRows = titleKws.map((kw) => ({ kw, inTitle: countKeyword(areas.title, kw) > 0 }));
  return { rows, titleRows };
}

/** 본문 글자 수 (제목/기본정보/총평/추천/해시태그 제외) */
export function bodyCharCount(post) {
  return countChars(buildBodyText(post));
}

/**
 * 네이버 글쓰기 화면에 넣을 순서대로 블록 만들기 (사진 → 소제목+본문 → … → 총평 → 추천 → 해시태그)
 * @returns {({type:'text', text:string}|{type:'photos', ids:string[]})[]}
 */
export function buildNaverBlocks(post, { infoPosition = 'afterFirstSection', sponsorNotice } = {}) {
  const blocks = [];
  const pushText = (t) => {
    if (!t) return;
    const last = blocks[blocks.length - 1];
    if (last?.type === 'text') last.text += `\n\n\n${t}`;
    else blocks.push({ type: 'text', text: t });
  };
  const order = photoNumberMap(post.photos);
  const info = post.research || post.info ? buildInfoBlock(post) : '';
  if (info && infoPosition === 'top') pushText(info);
  (post.sections || []).forEach((s, i) => {
    const ids = [...(s.photoIds || [])].filter((id) => order.has(id)).sort((a, b) => order.get(a) - order.get(b));
    if (ids.length) blocks.push({ type: 'photos', ids });
    pushText(`${s.emoji ? `${s.emoji} ` : ''}${s.heading}`.trim() + `\n\n${sectionText(s)}`);
    if (i === 0 && info && infoPosition === 'afterFirstSection') pushText(info);
  });
  if (info && infoPosition === 'bottom') pushText(info);
  if (post.closing?.include !== false && post.closing?.text) pushText(`${post.closing.heading || '📝 마무리 총평'}\n\n${post.closing.text.trim()}`);
  if (post.recommend?.include !== false) pushText(buildRecommendBlock(post));
  if (sponsorNotice) pushText(sponsorNotice);
  if (post.hashtags?.include !== false) pushText(buildHashtagLine(post));
  return blocks;
}
