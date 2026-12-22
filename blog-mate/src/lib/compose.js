// 포스팅 데이터 → 깨비 블로그 구조의 '문서'로 조립 → 복사용 텍스트 / 미리보기 / 네이버 입력에 공통 사용
// 구조(실제 글 9개 분석): 대표사진 → 스티커 → 도입부(소제목 없음) → 구분선·스티커 → 기본 정보 →
// 구분선·스티커 → 지도 → [사진 → 소제목 → 본문] 반복 → 구분선·스티커 → 총평 → 추천 → 마무리 인사
import { countChars, countKeyword, formatPhotoRange, normalizeHashtags } from './text.js';
import { DEFAULT_DESIGN, DEFAULT_STYLE } from './defaults.js';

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
const CHECK_NOTE = /\s*\(방문 전 확인 권장\)/g;
const clean = (field) => v(field).replace(CHECK_NOTE, '').trim();
const needsCheck = (field) => field && typeof field === 'object' && (field.confidence === '확인 권장' || /방문 전 확인 권장/.test(field.value || ''));
const show = (field) => (has(field) ? clean(field) : UNKNOWN);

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

const isIntro = (s, i) => s.kind === 'intro' || (i === 0 && s.kind !== 'section');
const headingVisible = (s, i, style) => !(isIntro(s, i) && style.introHeading === false);
export const headingText = (s) => `${s.emoji ? `${s.emoji} ` : ''}${s.heading || ''}`.trim();

/** 📋 기본 정보 블록 줄 목록 ({text, bold}) - 실제 글 양식 */
export function buildInfoLines(post) {
  const r = post.research || {};
  const info = post.info || {};
  const name = has(r.exactName) ? clean(r.exactName) : post.input?.name || UNKNOWN;
  const addr = has(r.roadAddress) ? clean(r.roadAddress) : post.input?.address || UNKNOWN;
  const building = [clean(r.building), clean(r.floor)].filter((x) => x && x !== UNKNOWN).join(' ');
  const L = (text, bold = false) => ({ text, bold });
  const lines = [L('📋 기본 정보', true), L(''), L(`🏢 장소명: ${name}`), L(`📍 위치: ${addr}`)];
  lines.push(L(building || UNKNOWN));
  lines.push(L(`📞 연락처: ${show(r.phone)}`));
  lines.push(L('🕒 영업시간:'));
  lines.push(L(show(r.hours)));
  const labeled = (label, f) => (has(f) ? (clean(f).includes(label) ? clean(f) : `${label} ${clean(f)}`) : `${label} ${UNKNOWN}`);
  // 영업시간 쪽에 출처끼리 다른 값이 있으면 실제 글처럼 라스트오더 줄에 한 번만 "(방문 전 확인 권장)"
  const timeCheck = [r.hours, r.breakTime, r.lastOrder].some(needsCheck);
  lines.push(L(labeled('브레이크타임', r.breakTime)));
  lines.push(L(`${labeled('라스트오더', r.lastOrder)}${timeCheck ? ' (방문 전 확인 권장)' : ''}`));
  if (has(r.closedDays) && !/없음|매일/.test(clean(r.closedDays))) lines.push(L(`정기휴무 ${clean(r.closedDays)}`));
  lines.push(L('🚗 주차:'));
  // 요약 문장(소제목 구성 때 만든 것)이 없거나 조사 표를 직접 고친 경우에는 조사 표 값으로 바로 보여줌
  const known = (...fs) => fs.filter((f) => has(f)).map(clean);
  const parkingFallback = [show(r.parking), known(r.parkingLocation, r.parkingSupport).join(' · ')].filter(Boolean);
  const reservationFallback = [show(r.reservation), known(r.reservationMethod).join(' · ')].filter(Boolean);
  // AI 요약 문장 중 '확인 필요'만 적힌 줄은, 조사 표에 값이 생겼으면 버리고 조사 표 값을 씀
  const pickLines = (aiLines, fallback, field) => {
    const ai = (aiLines || []).filter(Boolean);
    const usable = has(field) ? ai.filter((l) => !/확인 필요/.test(l)) : ai;
    return usable.length ? usable : fallback;
  };
  for (const l of pickLines(info.parkingLines, parkingFallback, r.parking).slice(0, 2)) lines.push(L(l.replace(CHECK_NOTE, '')));
  lines.push(L('🗓️ 예약 정보:'));
  for (const l of pickLines(info.reservationLines, reservationFallback, r.reservation).slice(0, 2)) lines.push(L(l.replace(CHECK_NOTE, '')));
  lines.push(L(''), L(''));
  lines.push(L(`${info.placeEmoji || '🥩'} 장소 특징:`, true), L(''));
  for (const f of (info.features || []).filter((f) => f && f.text).slice(0, 5)) {
    const parts = f.text.split('\n');
    lines.push(L(`${f.emoji || '✨'} ${parts[0]}`));
    for (const p of parts.slice(1)) lines.push(L(p));
  }
  return lines;
}
export const buildInfoBlock = (post) => buildInfoLines(post).map((l) => l.text).join('\n');

export function recommendItems(post) {
  return (post.recommend?.items || []).map((i) => i.replace(/^✅\s*/, '').trim()).filter(Boolean);
}
export function buildRecommendBlock(post) {
  const items = recommendItems(post);
  if (!items.length) return '';
  return ['🙋 이런 분들에게 추천합니다', '', ...items.map((i) => `✅ ${i}`)].join('\n');
}

export function buildHashtagLine(post) {
  return normalizeHashtags(post.hashtags?.items || []).join(' ');
}

export function sectionText(section) {
  return (section.paragraphs || []).map((p) => (p.text || '').trim()).filter(Boolean).join('\n\n');
}

export function sponsorNoticeFor(input, templates) {
  if (!input?.sponsored || input.sponsored === 'none') return '';
  if (input.sponsorText?.trim()) return input.sponsorText.trim();
  if (input.sponsored === 'ad') return templates?.ad || '본 포스팅은 업체로부터 원고료를 지원받아 작성된 광고 포스팅이에요';
  return templates?.sponsored || '본 포스팅은 업체로부터 제품 및 서비스를 무상으로 제공받아 작성되었어요';
}

export function outroText(post, style) {
  const t = style.outro ?? DEFAULT_STYLE.outro;
  if (!t) return '';
  const sponsored = post.input?.sponsored && post.input.sponsored !== 'none';
  return t.replace('{sponsored}', sponsored ? style.outroSponsoredMark ?? ' (아니지만)' : '');
}

/** 사진 묶음 → 줄 단위 (pairs: 2장씩 나란히, 홀수 남으면 1장) */
export function photoRows(ids, layout) {
  if (layout !== 'pairs') return ids.map((id) => [id]);
  const rows = [];
  for (let i = 0; i < ids.length; i += 2) rows.push(ids.slice(i, i + 2));
  return rows;
}

/** 단락 종류별 스티커 이름 (깨비 실제 글: 위치정보·외부모습·내부모습 글자 스티커) */
export const STICKER_LABELS = { info: '상세정보', location: '위치정보', exterior: '외부모습', interior: '내부모습', menu: '메뉴', sides: '기본찬', food: '음식', closing: '총평', recommend: '추천' };

/**
 * 단락 사진 줄 (한 줄에 1~3장)
 * - 깨비가 직접 배치한 줄(section.photoRows)이 있으면 그대로 (지금 단락에 있는 사진만)
 * - 없거나 새로 추가된 사진은 디자인 설정(2장씩/1장씩)대로
 */
export function sectionPhotoRows(section, photos, layout, { cover = false } = {}) {
  const order = photoNumberMap(photos);
  const ids = [...(section.photoIds || [])].filter((id) => order.has(id));
  const set = new Set(ids);
  const used = new Set();
  const rows = [];
  for (const row of section.photoRows || []) {
    const r = row.filter((id) => set.has(id) && !used.has(id));
    r.forEach((id) => used.add(id));
    if (r.length) rows.push(r);
  }
  const rest = ids.filter((id) => !used.has(id)).sort((a, b) => order.get(a) - order.get(b));
  if (cover && !rows.length && rest.length) return photoRows(rest, 'single');
  return [...rows, ...photoRows(rest, layout)];
}

/**
 * 대표 사진 (글 맨 위)
 * 깨비가 ★로 고른 사진 → AI가 찾은 '제목 글자를 넣어 편집한 썸네일' → 도입부 첫 사진 → 대표 후보 → 첫 사진
 */
export function coverPhotoId(post) {
  const photos = post.photos || [];
  const ok = (id) => !!id && photos.some((p) => p.id === id);
  if (ok(post.coverPhotoId)) return post.coverPhotoId;
  const thumb = photos.find((p) => p.analysis?.titleOverlay);
  if (thumb) return thumb.id;
  const secs = post.sections?.length ? post.sections : post.outline || [];
  const introId = secs.find((x) => x.kind === 'intro')?.photoIds?.find(ok);
  if (introId) return introId;
  return (photos.find((p) => p.analysis?.coverCandidate) || photos[0])?.id || null;
}

/**
 * 문서 블록 목록
 * type: sponsor | photos | sticker | divider | map | heading | text | info | recommend | outro | hashtags
 */
export function buildDocument(post, style = DEFAULT_STYLE) {
  const design = { ...DEFAULT_DESIGN, ...(style.design || {}) };
  const order = photoNumberMap(post.photos);
  const sortIds = (ids) => [...(ids || [])].filter((id) => order.has(id)).sort((a, b) => order.get(a) - order.get(b));
  const doc = [];
  const sep = (label = '') => {
    if (design.divider) doc.push({ type: 'divider' });
    if (design.sticker) doc.push({ type: 'sticker', label });
  };
  const sponsor = sponsorNoticeFor(post.input, style.sponsorTemplates);
  if (sponsor && design.sponsorPosition === 'top') doc.push({ type: 'sponsor', text: sponsor });
  const hasInfo = !!(post.research || post.info || post.input?.name);
  const infoPos = style.infoPosition || 'afterFirstSection';
  // 본문 전이면 소제목 구성안을, 그것도 없으면 올린 사진만이라도 미리보기에 보여줌
  const sections = post.sections?.length ? post.sections : post.outline?.length ? post.outline : [];
  let mapPending = hasInfo && design.mapAfterInfo;
  const pushInfo = () => {
    sep(STICKER_LABELS.info);
    doc.push({ type: 'info', lines: buildInfoLines(post) });
  };
  // 지도는 위치정보 단락 맨 앞 (위치정보 단락이 없으면 기본 정보 다음 첫 단락)
  const hasLocation = sections.some((s) => s.role === 'location');
  if (hasInfo && infoPos === 'top') pushInfo();
  if (!sections.length) {
    const ids = sortIds((post.photos || []).map((p) => p.id));
    if (ids.length) doc.push({ type: 'photos', ids, rows: photoRows(ids, design.photoLayout) });
    if (design.sticker && ids.length) doc.push({ type: 'sticker' });
    if (hasInfo && infoPos !== 'top') pushInfo();
  }
  // 깨비 글 순서: 대표 사진 → 스티커 → 도입부 인사 → 상세정보 → 위치(지도) → 외부 → 내부 → 메뉴 → …
  if (sections.length) {
    const cid = coverPhotoId(post);
    const intros = sections.filter((s, i) => isIntro(s, i));
    const rest = sections.filter((s, i) => !isIntro(s, i));
    const without = (s) => ({ ...s, photoIds: (s.photoIds || []).filter((id) => id !== cid), photoRows: s.photoRows?.map((r) => r.filter((id) => id !== cid)) });
    if (cid) doc.push({ type: 'photos', ids: [cid], rows: [[cid]], sectionId: intros[0]?.id || 'cover' });
    if (design.sticker && (cid || intros.length)) doc.push({ type: 'sticker', label: '' });
    intros.forEach((s0) => {
      const s = without(s0);
      const rows = sectionPhotoRows(s, post.photos, design.photoLayout);
      if (rows.length) doc.push({ type: 'photos', ids: rows.flat(), rows, sectionId: s.id });
      if (style.introHeading !== false) doc.push({ type: 'heading', text: headingText(s), sectionId: s.id });
      const body = sectionText(s);
      if (body) doc.push({ type: 'text', text: body, sectionId: s.id });
    });
    if (hasInfo && infoPos !== 'top' && infoPos !== 'bottom') pushInfo();
    rest.forEach((s0) => {
      const s = without(s0);
      const rows = sectionPhotoRows(s, post.photos, design.photoLayout);
      const ids = rows.flat();
      if (s.major !== false) sep(STICKER_LABELS[s.role] || '');
      if (mapPending && infoPos !== 'bottom' && (!hasLocation || s.role === 'location')) {
        doc.push({ type: 'map', name: v(post.research?.exactName) || post.input?.name || '' });
        mapPending = false;
      }
      if (ids.length) doc.push({ type: 'photos', ids, rows, sectionId: s.id });
      doc.push({ type: 'heading', text: headingText(s), sectionId: s.id });
      const body = sectionText(s);
      if (body) doc.push({ type: 'text', text: body, sectionId: s.id });
    });
  }
  if (hasInfo && infoPos === 'bottom') pushInfo();
  if (post.closing?.include !== false && post.closing?.text) {
    sep(STICKER_LABELS.closing);
    if (post.closing.heading) doc.push({ type: 'heading', text: post.closing.heading, sectionId: 'closing' });
    doc.push({ type: 'text', text: post.closing.text.trim(), sectionId: 'closing' });
  }
  if (post.recommend?.include !== false && recommendItems(post).length) {
    sep(STICKER_LABELS.recommend);
    doc.push({ type: 'recommend', title: '🙋 이런 분들에게 추천합니다', items: recommendItems(post) });
  }
  if (sponsor && design.sponsorPosition !== 'top') doc.push({ type: 'sponsor', text: sponsor });
  const outro = outroText(post, style);
  if (outro) {
    sep();
    doc.push({ type: 'outro', text: outro });
  }
  if (style.hashtagsInBody && post.hashtags?.include !== false && buildHashtagLine(post)) doc.push({ type: 'hashtags', text: buildHashtagLine(post) });
  return doc;
}

/** 문서 → 붙여넣기용 텍스트 (markers: 사진·구분선·스티커·지도 자리 안내 포함) */
export function documentToText(doc, post, { markers = false } = {}) {
  const map = photoNumberMap(post.photos);
  const out = [];
  for (const b of doc) {
    if (b.type === 'photos') {
      if (markers) out.push(`[${formatPhotoRange(b.ids.map((id) => map.get(id)))} 삽입]`);
    } else if (b.type === 'divider') {
      if (markers) out.push('[구분선]');
    } else if (b.type === 'sticker') {
      if (markers) out.push(b.label ? `[스티커: ${b.label}]` : '[스티커]');
    } else if (b.type === 'map') {
      if (markers) out.push(`[지도: ${b.name}]`);
    } else if (b.type === 'info') out.push(b.lines.map((l) => l.text).join('\n'));
    else if (b.type === 'recommend') out.push([b.title, '', ...b.items.map((i) => `✅ ${i}`)].join('\n'));
    else out.push(b.text);
  }
  return out.join('\n\n').replace(/\n{4,}/g, '\n\n\n').trim();
}

export function buildFullText(post, opts = {}) {
  const style = opts.style || { ...DEFAULT_STYLE, infoPosition: opts.infoPosition || DEFAULT_STYLE.infoPosition };
  const text = documentToText(buildDocument(post, style), post, { markers: opts.photoMarkers });
  return opts.includeTitle && post.title ? `${post.title}\n\n${text}` : text;
}

/** 본문(소제목+문단)만. 글자 수·키워드 집계 대상 (보이지 않는 도입부 소제목은 제외) */
export function buildBodyText(post, { photoMarkers = false, style = DEFAULT_STYLE } = {}) {
  const out = [];
  (post.sections || []).forEach((s, i) => {
    const block = [];
    if (photoMarkers) {
      const m = photoMarker(s.photoIds, post.photos);
      if (m) block.push(m);
    }
    if (headingVisible(s, i, style)) block.push(headingText(s), '');
    block.push(sectionText(s));
    out.push(block.join('\n'));
  });
  return out.join('\n\n\n');
}

/** 붙여넣기용 HTML (복사용: 줄마다 문단) */
export function textToClipboardHtml(text) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return text
    .split('\n')
    .map((l) => (l.trim() ? `<p>${esc(l)}</p>` : '<p><br></p>'))
    .join('');
}

/** 디자인 프리셋을 적용한 HTML (네이버 입력용: 정렬·굵게·구분선) */
export function blockToHtml(b, design = DEFAULT_DESIGN) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const align = design.align || 'center';
  const color = design.textColor && design.textColor !== '#333333' ? `color:${design.textColor};` : '';
  const p = (t, bold) => (t.trim() ? `<p style="text-align:${align};${color}">${bold ? `<b>${esc(t)}</b>` : esc(t)}</p>` : `<p style="text-align:${align}"><br></p>`);
  if (b.type === 'heading') return p(b.text, design.headingBold !== false);
  if (b.type === 'info') return b.lines.map((l) => p(l.text, l.bold)).join('');
  if (b.type === 'recommend') return [p(b.title, true), p(''), ...b.items.map((i) => p(`✅ ${i}`))].join('');
  if (b.type === 'divider') return '<hr>';
  return (b.text || '').split('\n').map((l) => p(l)).join('');
}

/** 키워드 목표 목록 (본문 키워드 + 지정 횟수) */
export function keywordTargets(post, defaultCount = 4) {
  return (post.input?.bodyKeywords || [])
    .filter((k) => k.kw && k.kw.trim())
    .map((k) => ({ kw: k.kw.trim(), target: Number(k.count) > 0 ? Number(k.count) : defaultCount }));
}

/** 영역별 키워드 집계 (본문 충족 여부는 본문만 기준) */
export function keywordReport(post, defaultCount = 4, style = DEFAULT_STYLE) {
  const areas = {
    title: post.title || '',
    info: post.research || post.info ? buildInfoBlock(post) : '',
    body: buildBodyText(post, { style }),
    closing: post.closing?.include !== false ? post.closing?.text || '' : '',
    recommend: post.recommend?.include !== false ? buildRecommendBlock(post) : '',
    hashtags: post.hashtags?.include !== false ? buildHashtagLine(post) : '',
  };
  const titleKws = (post.input?.titleKeywords || []).filter(Boolean);
  const rows = keywordTargets(post, defaultCount).map(({ kw, target }) => {
    const counts = Object.fromEntries(Object.entries(areas).map(([k, t]) => [k, countKeyword(t, kw)]));
    const body = counts.body;
    return { kw, target, counts, actual: body, status: body === target ? '충족' : body < target ? '부족' : '초과' };
  });
  const titleRows = titleKws.map((kw) => ({ kw, inTitle: countKeyword(areas.title, kw) > 0 }));
  return { rows, titleRows };
}

export function bodyCharCount(post, style = DEFAULT_STYLE) {
  return countChars(buildBodyText(post, { style }));
}

/** 네이버 글쓰기 입력 순서 블록 (문서 그대로, 스티커·지도는 직접 추가 안내용으로만 남김) */
export function buildNaverBlocks(post, style = DEFAULT_STYLE) {
  const design = { ...DEFAULT_DESIGN, ...(style.design || {}) };
  const blocks = [];
  for (const b of buildDocument(post, style)) {
    if (b.type === 'photos') blocks.push({ type: 'photos', ids: b.ids, rows: b.rows });
    else if (b.type === 'sticker' || b.type === 'map') blocks.push({ type: b.type, name: b.name, label: b.label });
    else if (b.type === 'divider') blocks.push({ type: 'divider' });
    else {
      const html = blockToHtml(b, design);
      const text = b.type === 'info' ? b.lines.map((l) => l.text).join('\n') : b.type === 'recommend' ? [b.title, '', ...b.items.map((i) => `✅ ${i}`)].join('\n') : b.text;
      const last = blocks[blocks.length - 1];
      if (last?.type === 'text') {
        last.text += `\n\n${text}`;
        last.html += `<p style="text-align:${design.align}"><br></p>${html}`;
      } else blocks.push({ type: 'text', text, html });
    }
  }
  // 깨비 실제 글 줄 간격: 사진(지도) 다음 글은 빈 줄 2개 뒤에 시작, 사진 앞 글은 빈 줄 2개로 끝남
  //                     스티커 다음 글은 빈 줄 1개, 구분선 앞 글은 빈 줄 1개
  const blank = `<p style="text-align:${design.align}"><br></p>`;
  const isPic = (b) => b && (b.type === 'photos' || b.type === 'map');
  blocks.forEach((b, i) => {
    if (b.type !== 'text') return;
    // 스티커는 깨비가 직접 넣는 자리라, 바로 옆이 스티커면 그 너머가 사진인지 봄
    let p = i - 1;
    while (blocks[p]?.type === 'sticker') p--;
    let n = i + 1;
    while (blocks[n]?.type === 'sticker') n++;
    const prev = blocks[p];
    const next = blocks[n];
    const lead = isPic(prev) ? 2 : blocks[i - 1]?.type === 'sticker' ? 1 : 0;
    const trail = isPic(next) ? 2 : next?.type === 'divider' ? 1 : 0;
    b.text = '\n'.repeat(lead) + b.text + '\n'.repeat(trail);
    b.html = blank.repeat(lead) + b.html + blank.repeat(trail);
  });
  return blocks;
}
