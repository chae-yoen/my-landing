import React from 'react';
import { Card } from './common.jsx';
import { bodyCharCount, buildBodyText, buildDocument, keywordReport, sponsorNoticeFor } from '../lib/compose.js';
import { countKeyword, findOddLines, findRepeatedLines, findSplitKeywords, headingLength, HEADING_MAX, lintText } from '../lib/text.js';

const PRICE = /(\d{1,3}(?:,\d{3})+|\d{4,6})\s*원/g;
const normPrice = (s) => s.replace(/[^\d]/g, '');

/** 최종 자동 검수 항목 목록 */
export function runQA(post, style) {
  const items = [];
  const add = (key, label, ok, detail, tab, anchor, level = 'warn') => items.push({ key, label, ok, detail, tab, anchor, level: ok ? 'ok' : level });
  const sections = post.sections || [];
  const body = buildBodyText(post, { style });
  const allText = [body, post.closing?.text || ''].join('\n');
  const kws = (post.input?.bodyKeywords || []).map((k) => k.kw).filter(Boolean);

  // 1. 제목 필수 키워드
  const missingTitle = (post.input?.titleKeywords || []).filter((k) => countKeyword(post.title || '', k) === 0);
  add('title', '제목 필수 키워드', post.title && !missingTitle.length, !post.title ? '제목을 정해 주세요' : missingTitle.length ? `누락: ${missingTitle.join(', ')}` : '모두 포함', 'edit', 'title', 'error');

  // 2. 본문 키워드 횟수
  const rows = keywordReport(post, style.keywordDefaultCount, style).rows;
  const bad = rows.filter((r) => r.status !== '충족');
  add('kw', '본문 필수 키워드 횟수', !bad.length, rows.length ? (bad.length ? bad.map((r) => `${r.kw} ${r.actual}/${r.target}회`).join(', ') : '모두 충족') : '지정한 키워드 없음', 'edit', 'keywords');

  // 3. 글자 수
  const n = bodyCharCount(post, style).withoutSpaces;
  const min = post.input?.targetMin || style.targetMin;
  const max = post.input?.targetMax || style.targetMax;
  add('chars', '공백 제외 본문 글자 수', n >= min && n <= max, `${n.toLocaleString()}자 (목표 ${min.toLocaleString()}~${max.toLocaleString()})`, 'edit', 'count');

  // 4. 금지 표현
  const banned = (style.bannedExpressions || []).map((b) => b.replace(/^~/, '')).filter((b) => b.length > 1 && !/(형태|감탄사)/.test(b));
  const lint = lintText(allText, { banned });
  const bannedHits = lint.filter((x) => x.type === '사용하지 않는 표현' || x.type === '반말 종결' || x.type === '마침표');
  add('banned', '금지 표현·반말·마침표', !bannedHits.length, bannedHits.length ? [...new Set(bannedHits.map((x) => x.text))].slice(0, 8).join(', ') : '없음', 'edit', 'body');

  // 5. 반복 문장·표현
  const rep = findRepeatedLines([body, post.closing?.text || '']);
  const repEnd = lint.filter((x) => x.type === '반복 종결');
  add('repeat', '반복 문장·반복 표현', !rep.length && !repEnd.length, [...rep.slice(0, 3).map((r) => `"${r.line}" ${r.count}번`), ...repEnd.map((x) => x.text)].join(', ') || '없음', 'edit', 'body');

  // 6. 부자연스러운 줄바꿈
  const odd = findOddLines(allText, { max: style.lineHardMax || 15 });
  const split = findSplitKeywords(allText, kws);
  add('lines', '부자연스러운 줄바꿈', !odd.length && !split.length, [...split.map((s) => `키워드 '${s.kw}'가 줄바꿈으로 나뉨`), ...odd.slice(0, 3).map((o) => o.why)].join(', ') || '없음', 'edit', 'body');

  // 6-1. 소제목 길이 (모바일 한 줄)
  const longHeads = sections.filter((x, i) => !(x.kind === 'intro' && style.introHeading === false) && headingLength(x.heading) > HEADING_MAX);
  add('headings', '소제목 한 줄', !longHeads.length, longHeads.length ? `두 줄로 넘어가는 소제목: ${longHeads.map((x) => `${x.heading}(${headingLength(x.heading)}자)`).slice(0, 3).join(', ')}` : `모두 ${HEADING_MAX}자 이내`, 'edit', 'body');

  // 7. 확인되지 않은 경험
  const unconfirmed = sections.reduce((a, s) => a + (s.paragraphs || []).filter((p) => p.needsConfirm).length, 0) + (post.closing?.needsConfirm ? 1 : 0);
  add('confirm', '확인되지 않은 방문 경험', unconfirmed === 0, unconfirmed ? `확인 필요 문단 ${unconfirmed}개` : '없음', 'edit', 'body');

  // 8. 메뉴명·가격 불일치 (본문 가격이 조사 결과·메뉴판·입력에 없는 경우)
  const known = new Set();
  for (const m of post.research?.signatureMenus || []) for (const x of `${m.price || ''}`.match(PRICE) || []) known.add(normPrice(x));
  for (const p of post.photos || []) for (const m of p.analysis?.menuItems || []) for (const x of `${m.price || ''} 원`.match(/\d[\d,]*/g) || []) known.add(normPrice(x));
  for (const x of `${post.input?.menus || ''} ${post.input?.experience || ''} ${post.input?.etc || ''}`.match(PRICE) || []) known.add(normPrice(x));
  const unknownPrices = [...new Set((allText.match(PRICE) || []).filter((x) => !known.has(normPrice(x))))];
  add('price', '메뉴명·가격 확인', !unknownPrices.length, unknownPrices.length ? `출처에 없는 가격: ${unknownPrices.join(', ')}` : '본문 가격이 모두 메뉴판·조사 결과와 일치', 'research', 'research');

  // 9·10. 사진과 본문 / 누락된 사진
  const placed = new Set(sections.flatMap((s) => s.photoIds || []));
  const unplaced = (post.photos || []).filter((p) => !placed.has(p.id));
  // 위치정보 단락은 지도가 들어가서 사진이 없어도 괜찮음
  const noPhoto = sections.filter((s, i) => i > 0 && !(s.photoIds || []).length && s.major !== false && s.role !== 'location');
  add('photo-match', '사진과 본문 배치', !noPhoto.length, noPhoto.length ? `사진 없는 단락: ${noPhoto.map((s) => s.heading).slice(0, 4).join(', ')}` : '단락마다 사진이 있어요', 'edit', 'outline');
  add('photo-missing', '누락된 사진', !unplaced.length, unplaced.length ? `배치 안 된 사진 ${unplaced.map((p) => post.photos.indexOf(p) + 1).join(', ')}번` : '모든 사진이 배치됐어요', 'edit', 'outline');

  // 11. 중복·흐린 사진
  const dup = (post.photos || []).filter((p) => p.dupOf);
  const blur = (post.photos || []).filter((p) => p.blurry);
  add('photo-dup', '중복·흐린 사진', !dup.length && !blur.length, [dup.length && `비슷한 사진 ${dup.map((p) => post.photos.indexOf(p) + 1).join(', ')}번`, blur.length && `흐린 사진 ${blur.map((p) => post.photos.indexOf(p) + 1).join(', ')}번`].filter(Boolean).join(' · ') || '없음', 'input', 'photos-upload');

  // 12. 체험단 미션
  if (post.input?.mission?.trim()) add('mission', '체험단 미션 충족', !!post.missionChecked, post.missionChecked ? '직접 확인 완료' : `미션: ${post.input.mission.slice(0, 60)}`, 'preview', 'qa');

  // 13. 협찬 표시
  if (post.input?.sponsored && post.input.sponsored !== 'none') {
    const doc = buildDocument(post, style);
    const ok = doc.some((b) => b.type === 'sponsor' && b.text) && sponsorNoticeFor(post.input, style.sponsorTemplates);
    add('sponsor', '협찬 표시', !!ok, ok ? '협찬 문구가 들어가 있어요' : '협찬 문구가 비어 있어요', 'input', 'input', 'error');
  }

  // 14~16
  add('closing', '총평 작성', !!(post.closing?.text && post.closing.include !== false), post.closing?.text ? '작성됨' : '아직 없음', 'edit', 'closing');
  add('recommend', '추천 대상 작성', !!(post.recommend?.items?.filter(Boolean).length && post.recommend.include !== false), post.recommend?.items?.length ? `${post.recommend.items.filter(Boolean).length}개` : '아직 없음', 'edit', 'recommend');
  const tagN = post.hashtags?.items?.length || 0;
  add('tags', '해시태그 개수', tagN >= style.hashtagMin && tagN <= Math.max(style.hashtagMax, style.hashtagMin), `${tagN}개 (목표 ${style.hashtagMin}~${style.hashtagMax}개${style.hashtagMax > 30 ? ', 네이버 태그 칸은 최대 30개' : ''})`, 'edit', 'hashtags');
  return items;
}

export default function QAPanel({ post, setPost, style, onJump }) {
  const items = runQA(post, style);
  const problems = items.filter((i) => !i.ok).length;
  return (
    <Card title="🔍 최종 자동 검수" id="qa" badge={<span className={`badge ${problems ? 'warn' : 'ok'}`}>{problems ? `확인 ${problems}개` : '모두 통과'}</span>}>
      {items.map((it) => (
        <div key={it.key} className="qa-row" data-testid={`qa-${it.key}`}>
          <span className="ico">{it.ok ? '✅' : it.level === 'error' ? '❌' : '⚠️'}</span>
          <div className="grow">
            <b>{it.label}</b>
            <div className="small">{it.detail}</div>
          </div>
          {it.key === 'mission' && (
            <label className="row small">
              <input type="checkbox" checked={!!post.missionChecked} onChange={(e) => setPost((p) => ({ ...p, missionChecked: e.target.checked }))} /> 충족 확인
            </label>
          )}
          {!it.ok && onJump && (
            <button className="btn sm" onClick={() => onJump(it.tab, it.anchor)}>
              고치러 가기
            </button>
          )}
        </div>
      ))}
    </Card>
  );
}
