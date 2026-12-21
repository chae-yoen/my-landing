import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  wrapParagraph, polishParagraph, stripPeriods, fixEndings, countChars, countKeyword, normalizeHashtags, cleanTitle,
  lintText, formatPhotoRange, lineLength, analyzeReferenceLocally,
} from '../src/lib/text.js';
import { buildFullText, buildInfoBlock, keywordReport, photoMarker, bodyCharCount, textToClipboardHtml } from '../src/lib/compose.js';
import { parseJsonLoose } from '../server/claude.js';
import { extractSmartEditorText, parseNaverUrl } from '../server/naver.js';
import * as P from '../server/prompts.js';
import { DEFAULT_STYLE } from '../src/lib/defaults.js';

test('모바일 줄바꿈: 단어를 자르지 않고 13자 이하로', () => {
  const text = '매장 안쪽으로 들어가니 테이블마다 은은한 조명이 설치되어 있었는데 전체적으로 차분하면서도 깔끔한 분위기였어요';
  const lines = wrapParagraph(text, { min: 10, max: 13 });
  assert.equal(lines.join(' '), text, '내용이 바뀌면 안 됨');
  for (const l of lines) assert.ok(lineLength(l) <= 13, `너무 긴 줄: ${l}`);
  assert.ok(lines.length >= 4);
});

test('polish: 마침표 제거, 고요→구요, ㅎㅎ 제거, 긴 문단 분할', () => {
  const out = polishParagraph('정말 좋았고요. 분위기도 괜찮았어요ㅎㅎ.\n다음에 또 오고 싶었어요.');
  assert.ok(!/\./.test(out), out);
  assert.ok(out.includes('좋았구요'), out);
  assert.ok(!out.includes('ㅎ'), out);
  const long = polishParagraph('가'.repeat(5) + ' ' + Array.from({ length: 30 }, (_, i) => `단어${i}`).join(' '));
  const paras = long.split('\n\n');
  assert.ok(paras.length >= 2, '긴 문단은 나뉘어야 함');
  for (const p of paras) assert.ok(p.split('\n').length <= 5);
});

test('polish: AI가 이미 잘 끊은 줄은 유지', () => {
  const t = '안녕하세요~!\n오늘은 분위기가 예쁜\n식당을 소개해 보려고 해요';
  assert.equal(polishParagraph(t), t);
});

test('stripPeriods: 소수점과 말줄임표는 유지', () => {
  assert.equal(stripPeriods('가격은 3.5만원이었어요.'), '가격은 3.5만원이었어요');
  assert.equal(stripPeriods('음...그랬어요'), '음...그랬어요');
});

test('fixEndings', () => {
  assert.equal(fixEndings('맛있었고요 좋았고요!'), '맛있었구요 좋았구요!');
});

test('글자 수: 공백 포함(줄바꿈 제외)/제외', () => {
  assert.deepEqual(countChars('가 나\n다'), { withSpaces: 4, withoutSpaces: 3 });
});

test('키워드 집계: 띄어쓰기 변형 인정', () => {
  assert.equal(countKeyword('강남 맛집이에요 강남맛집 추천 강남  맛집', '강남 맛집'), 3);
  assert.equal(countKeyword('a.b a.b', 'a.b'), 2);
  assert.equal(countKeyword('', 'x'), 0);
});

test('해시태그 정리 / 제목 특수기호 제거', () => {
  assert.deepEqual(normalizeHashtags(['#강남 맛집', '강남맛집', '데이트']), ['#강남맛집', '#데이트']);
  assert.equal(cleanTitle('강남역 맛집, 깨비식당 | 한우 오마카세?'), '강남역 맛집 깨비식당 한우 오마카세');
});

test('lint: 금지 표현·반말·마침표 탐지', () => {
  const issues = lintText('정말 완벽 그 자체였답니다\n맛있었다\n좋았어요.');
  const types = issues.map((i) => i.type);
  assert.ok(types.includes('사용하지 않는 표현'));
  assert.ok(types.includes('반말 종결'));
  assert.ok(types.includes('마침표'));
});

test('사진 번호 범위', () => {
  assert.equal(formatPhotoRange([3, 1, 2]), '사진 1~3');
  assert.equal(formatPhotoRange([1, 4, 6, 7]), '사진 1, 4, 6~7');
  assert.equal(formatPhotoRange([]), '');
});

const samplePost = () => ({
  input: { name: '깨비식당', address: '서울 강남구', titleKeywords: ['강남역 맛집'], bodyKeywords: [{ kw: '강남역 맛집', count: '' }, { kw: '한우', count: 2 }], sponsored: 'none' },
  title: '강남역 맛집 깨비식당 한우 데이트',
  photos: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }],
  research: {
    exactName: { value: '깨비식당 강남점' }, roadAddress: { value: '서울 강남구 테헤란로 1' }, building: { value: '깨비빌딩' }, floor: { value: '2층' },
    phone: { value: '확인 필요' }, hours: { value: '11:00~22:00' }, breakTime: { value: '15:00~17:00' }, lastOrder: { value: '확인 필요' }, closedDays: { value: '' },
  },
  info: { placeEmoji: '🥩', features: [{ emoji: '✨', text: '특징1' }, { emoji: '🍽️', text: '특징2' }, { emoji: '🏠', text: '특징3' }, { emoji: '🥂', text: '특징4' }, { emoji: '💡', text: '특징5' }], parkingLines: ['건물 지하 주차'], reservationLines: ['네이버 예약'] },
  sections: [
    { id: 's0', kind: 'intro', emoji: '', heading: '도입부', photoIds: ['a'], paragraphs: [{ id: 'p0', text: '안녕하세요~!' }, { id: 'p0b', text: '오늘은 강남역 맛집\n깨비식당이에요' }] },
    { id: 's1', kind: 'section', major: true, emoji: '📍', heading: '찾아가기 편했던 위치', photoIds: ['b'], paragraphs: [{ id: 'p1', text: '역에서 가까웠어요' }] },
    { id: 's2', kind: 'section', major: true, emoji: '🥩', heading: '한우 구성', photoIds: ['c', 'd'], paragraphs: [{ id: 'p2', text: '한우가 가득\n담겨 나왔어요\n\n한우 색감이 좋았어요' }] },
    { id: 's3', kind: 'section', major: false, emoji: '🍲', heading: '된장찌개', photoIds: [], paragraphs: [{ id: 'p3', text: '찌개도 나왔어요' }] },
  ],
  closing: { text: '강남역 맛집 찾는다면\n괜찮을 듯해요', include: true, heading: '' },
  recommend: { items: ['데이트 장소를 찾는 분', '✅ 한우 좋아하는 분'], include: true },
  hashtags: { items: ['#강남역맛집', '깨비식당'], include: true },
});

test('키워드 현황: 영역별 분리 집계, 기본 4회', () => {
  const { rows, titleRows } = keywordReport(samplePost(), 4);
  const r1 = rows.find((r) => r.kw === '강남역 맛집');
  assert.equal(r1.target, 4);
  assert.equal(r1.counts.body, 1);
  assert.equal(r1.counts.title, 1);
  assert.equal(r1.counts.closing, 1);
  assert.equal(r1.counts.hashtags, 1);
  assert.equal(r1.status, '부족');
  const r2 = rows.find((r) => r.kw === '한우');
  assert.equal(r2.target, 2);
  assert.equal(r2.counts.body, 3); // 소제목 '한우 구성' 포함
  assert.equal(r2.status, '초과');
  assert.deepEqual(titleRows, [{ kw: '강남역 맛집', inTitle: true }]);
});

test('본문 글자 수는 기본정보/총평 제외', () => {
  const post = samplePost();
  const a = bodyCharCount(post).withoutSpaces;
  const b = bodyCharCount({ ...post, closing: { text: '아주 긴 총평'.repeat(50) } }).withoutSpaces;
  assert.equal(a, b);
});

test('클립보드 HTML: 빈 줄 보존', () => {
  assert.equal(textToClipboardHtml('가\n\n<나>'), '<p>가</p><p><br></p><p>&lt;나&gt;</p>');
});

test('JSON 추출', () => {
  assert.deepEqual(parseJsonLoose('조사 결과입니다\n```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('앞 {"b":[1,2]} 뒤'), { b: [1, 2] });
  assert.equal(parseJsonLoose('없음'), undefined);
});

test('네이버 URL 파싱과 스마트에디터 본문 추출', () => {
  assert.deepEqual(parseNaverUrl('https://blog.naver.com/ggaeb_ee/224498291441'), { blogId: 'ggaeb_ee', logNo: '224498291441' });
  assert.deepEqual(parseNaverUrl('https://m.blog.naver.com/PostView.naver?blogId=x&logNo=1'), { blogId: 'x', logNo: '1' });
  assert.throws(() => parseNaverUrl('https://example.com/a/1'));
  const html = `<meta property="og:title" content="깨비 &amp; 맛집"/><div class="se-main-container">
  <p class="se-text-paragraph se-text-paragraph-align-center"><span>안녕하세요~!</span></p>
  <p class="se-text-paragraph"><span>&#8203;</span></p>
  <div class="se-component se-image se-l-default"></div>
  <p class="se-text-paragraph"><span>오늘은 분위기가 예쁜</span><br><span>식당이에요</span></p></div>`;
  const r = extractSmartEditorText(html);
  assert.equal(r.title, '깨비 & 맛집');
  assert.equal(r.imageCount, 1);
  assert.equal(r.text, '안녕하세요~!\n\n[사진]\n오늘은 분위기가 예쁜\n식당이에요');
});

test('참고 원고 로컬 통계', () => {
  const s = analyzeReferenceLocally(['🏠 위치\n\n안녕하세요~!\n오늘은 분위기가 예쁜\n식당을 소개해요\n\n좋았구요\n괜찮았어요']);
  assert.equal(s.postCount, 1);
  assert.ok(s.topEmojis.some(([e]) => e === '🏠'));
  assert.ok(s.avgLineLength > 0);
});

test('프롬프트: 스타일 규칙·사실성 규칙·키워드 횟수 포함, 스키마 유효', () => {
  const post = { ...samplePost(), outline: samplePost().sections, photos: samplePost().photos.map((p) => ({ ...p, analysis: { category: '메인 메뉴', description: '한우', visibleText: [{ text: '메뉴', certain: false }] } })) };
  const sys = P.styleSystem({ ...DEFAULT_STYLE, learnedRules: [{ rule: '문단 첫머리에 뭔가를 자주 씀' }], referencePosts: [{ title: 't', text: '원고 본문' }] });
  assert.ok(sys.includes('~답니다'));
  assert.ok(sys.includes('문단 첫머리에 뭔가를 자주 씀'));
  assert.ok(sys.includes('원고 본문'));
  assert.ok(sys.includes('지어내지 말고'));
  const body = P.bodyTask({ post, style: DEFAULT_STYLE });
  const txt = body.content[0].text;
  assert.ok(txt.includes('"강남역 맛집" 4회'));
  assert.ok(txt.includes('"한우" 2회'));
  assert.ok(txt.includes('안녕하세요~!'));
  assert.ok(txt.includes('메뉴(확인 필요)'));
  // 구조화 출력 스키마: 모든 object 가 additionalProperties false + required 전체
  const check = (s) => {
    if (s.type === 'object') {
      assert.equal(s.additionalProperties, false);
      assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort());
      Object.values(s.properties).forEach(check);
    }
    if (s.type === 'array') check(s.items);
  };
  for (const t of [body, P.outlineTask({ post, style: DEFAULT_STYLE }), P.titlesTask({ post, style: DEFAULT_STYLE }), P.closingTask({ post, style: DEFAULT_STYLE }), P.photosTask({ photos: [{ data: 'x' }], startNumber: 1 }), P.styleAnalyzeTask({ posts: [{ text: 'a' }] }), P.editLearnTask({ pairs: [{ original: 'a', edited: 'b' }] }), P.keywordFixTask({ post, style: DEFAULT_STYLE, report: [] }), P.sectionTask({ post, style: DEFAULT_STYLE, sectionIndex: 0 }), P.paragraphTask({ post, style: DEFAULT_STYLE, sectionIndex: 0, paragraphIndex: 0 })]) check(t.schema);
  const r = P.researchTask({ name: 'a', address: 'b' });
  assert.equal(r.tools[0].type, 'web_search_20260209');
});


test('기본 정보 양식: 실제 글과 같은 순서·굵게·특징 사이 빈 줄 없음', async () => {
  const { buildInfoLines } = await import('../src/lib/compose.js');
  const lines = buildInfoLines(samplePost());
  const text = lines.map((l) => l.text).join('\n');
  assert.equal(lines[0].text, '📋 기본 정보');
  assert.equal(lines[0].bold, true);
  assert.ok(text.includes('🏢 장소명: 깨비식당 강남점\n📍 위치: 서울 강남구 테헤란로 1\n깨비빌딩 2층\n📞 연락처: 확인 필요\n🕒 영업시간:\n11:00~22:00\n브레이크타임 15:00~17:00\n라스트오더 확인 필요\n🚗 주차:\n건물 지하 주차\n🗓️ 예약 정보:\n네이버 예약'), text);
  assert.ok(text.includes('네이버 예약\n\n\n🥩 장소 특징:\n\n✨ 특징1\n🍽️ 특징2\n🏠 특징3\n🥂 특징4\n💡 특징5'), text);
  assert.ok(lines.find((l) => l.text === '🥩 장소 특징:').bold);
});

test('문서 구조: 대표사진→스티커→도입부(소제목 없음)→구분선→기본 정보→구분선→지도→사진→소제목', async () => {
  const { buildDocument } = await import('../src/lib/compose.js');
  const types = buildDocument(samplePost(), DEFAULT_STYLE).map((b) => b.type + (b.type === 'heading' ? `:${b.text}` : ''));
  assert.deepEqual(types.slice(0, 12), ['photos', 'sticker', 'text', 'divider', 'sticker', 'info', 'divider', 'sticker', 'map', 'photos', 'heading:📍 찾아가기 편했던 위치', 'text']);
  // 이어지는 음식 소제목(major false)은 구분선 없이
  const i = types.indexOf('heading:🍲 된장찌개');
  assert.notEqual(types[i - 1], 'sticker');
  // 총평(소제목 없음) → 추천 → 마무리 인사, 해시태그는 본문에 없음
  const tail = types.slice(-9);
  assert.deepEqual(tail, ['divider', 'sticker', 'text', 'divider', 'sticker', 'recommend', 'divider', 'sticker', 'outro']);
  assert.ok(!types.includes('hashtags'));
});

test('전체 원고 텍스트: 마크다운 없음, 자리 안내는 옵션, 마무리 인사·협찬 표시', async () => {
  const { buildFullText } = await import('../src/lib/compose.js');
  const post = samplePost();
  const plain = buildFullText(post, { style: DEFAULT_STYLE });
  assert.ok(plain.startsWith('안녕하세요~!\n\n오늘은 강남역 맛집'), plain.slice(0, 50));
  assert.ok(!plain.includes('도입부'));
  assert.ok(!plain.includes('[사진') && !plain.includes('[구분선]'));
  assert.ok(!/\*\*|^#{1,6}\s/m.test(plain));
  assert.ok(plain.includes('📍 찾아가기 편했던 위치\n\n역에서 가까웠어요'));
  assert.ok(plain.includes('🙋 이런 분들에게 추천합니다\n\n✅ 데이트 장소를 찾는 분\n✅ 한우 좋아하는 분'));
  assert.ok(plain.trim().endsWith('이상으로 내돈내산\n솔직후기였습니다\n공감&댓글 환영해요 ♡\n서이추 환영해요 ♡'), plain.slice(-80));
  const marked = buildFullText(post, { photoMarkers: true, style: DEFAULT_STYLE });
  assert.ok(marked.startsWith('[사진 1 삽입]\n\n[스티커]\n\n안녕하세요~!'), marked.slice(0, 60));
  assert.ok(marked.includes('[구분선]\n\n[스티커]\n\n[지도: 깨비식당 강남점]\n\n[사진 2 삽입]\n\n📍 찾아가기'));
  const sponsored = buildFullText({ ...post, input: { ...post.input, sponsored: 'sponsored' } }, { style: DEFAULT_STYLE });
  assert.ok(sponsored.startsWith('본 포스팅은 업체로부터'));
  assert.ok(sponsored.includes('이상으로 내돈내산 (아니지만)'));
  const tagsInBody = buildFullText(post, { style: { ...DEFAULT_STYLE, hashtagsInBody: true } });
  assert.ok(tagsInBody.trim().endsWith('#강남역맛집 #깨비식당'));
});

test('사진 2장 묶기와 순서 변경 즉시 반영', async () => {
  const { buildDocument, photoMarker } = await import('../src/lib/compose.js');
  const post = samplePost();
  const food = buildDocument(post, DEFAULT_STYLE).find((b) => b.type === 'photos' && b.sectionId === 's2');
  assert.deepEqual(food.rows, [['c', 'd']]);
  const single = buildDocument(post, { ...DEFAULT_STYLE, design: { ...DEFAULT_STYLE.design, photoLayout: 'single' } }).find((b) => b.sectionId === 's2' && b.type === 'photos');
  assert.deepEqual(single.rows, [['c'], ['d']]);
  const reordered = { ...post, photos: [post.photos[3], post.photos[0], post.photos[1], post.photos[2]] };
  assert.equal(photoMarker(['c', 'd'], reordered.photos), '[사진 1, 4 삽입]');
  assert.deepEqual(buildDocument(reordered, DEFAULT_STYLE).find((b) => b.sectionId === 's2' && b.type === 'photos').ids, ['d', 'c']);
});

test('네이버 블록: 서식 HTML(가운데·굵은 소제목), 구분선·스티커·지도 블록', async () => {
  const { buildNaverBlocks } = await import('../src/lib/compose.js');
  const blocks = buildNaverBlocks(samplePost(), DEFAULT_STYLE);
  const types = blocks.map((b) => b.type);
  assert.deepEqual(types.slice(0, 5), ['photos', 'sticker', 'text', 'divider', 'sticker']);
  assert.ok(types.includes('map'));
  const withHeading = blocks.find((b) => b.type === 'text' && b.text.includes('찾아가기 편했던 위치'));
  assert.ok(withHeading.html.includes('<p style="text-align:center;"><b>📍 찾아가기 편했던 위치</b></p>'), withHeading.html.slice(0, 200));
  assert.ok(blocks.find((b) => b.type === 'text' && b.text.includes('📋 기본 정보')).html.includes('<b>📋 기본 정보</b>'));
});

test('키워드 보호: 필수 키워드는 줄바꿈으로 나누지 않음', async () => {
  const { polishParagraph, findSplitKeywords } = await import('../src/lib/text.js');
  const out = polishParagraph('콜키지 프리로도 알려진 압구정역\n맛집이라 술 한잔 곁들이면서 식사하기에도 좋을 듯했어요', { keywords: ['압구정역 맛집'] });
  assert.equal(findSplitKeywords(out, ['압구정역 맛집']).length, 0, out);
  assert.ok(out.includes('압구정역 맛집'));
  assert.ok(out.includes('좋을 듯했어요'), out);
});

test('스타일 마이그레이션: 예전 저장값의 참고 원고·학습 규칙 유지 + 새 분석값 적용', async () => {
  const { migrateStyle } = await import('../src/lib/defaults.js');
  const old = { version: 1, referencePosts: [{ id: 'r', text: 'x' }], learnedRules: [{ id: 'l', rule: 'r' }], bannedExpressions: ['나만의 금지어'], closingHeading: '📝 마무리 총평' };
  const m = migrateStyle(old);
  assert.equal(m.version, 2);
  assert.equal(m.referencePosts.length, 1);
  assert.equal(m.learnedRules.length, 1);
  assert.ok(m.bannedExpressions.includes('나만의 금지어') && m.bannedExpressions.includes('~는데요'));
  assert.equal(m.closingHeading, '');
  assert.equal(m.design.align, 'center');
});

test('기본 정보: "별도 브레이크타임 없음" 같은 값은 이름을 두 번 붙이지 않음', async () => {
  const { buildInfoBlock } = await import('../src/lib/compose.js');
  const post = samplePost();
  post.research = { ...post.research, breakTime: { value: '별도 브레이크타임 없음 (방문 전 확인 권장)' }, lastOrder: { value: '라스트오더 22:00' } };
  const b = buildInfoBlock(post);
  assert.ok(b.includes('\n별도 브레이크타임 없음\n'), b);
  assert.ok(b.includes('\n라스트오더 22:00 (방문 전 확인 권장)\n') && !b.includes('라스트오더 라스트오더'), b);
});

test('기본 정보: "(방문 전 확인 권장)"은 영업시간 쪽에 출처끼리 다를 때 라스트오더 줄에 한 번만', async () => {
  const { buildInfoBlock } = await import('../src/lib/compose.js');
  const post = samplePost();
  post.research = {
    ...post.research,
    hours: { value: '매일 12:00 - 23:00 (방문 전 확인 권장)', confidence: '확인 권장' },
    breakTime: { value: '별도 브레이크타임 없음 (방문 전 확인 권장)' },
    lastOrder: { value: '22:00' },
    closedDays: { value: '정기 휴무 표기 없음, 매일 영업' },
  };
  const b = buildInfoBlock(post);
  assert.equal((b.match(/방문 전 확인 권장/g) || []).length, 1, b);
  assert.ok(b.includes('\n매일 12:00 - 23:00\n별도 브레이크타임 없음\n라스트오더 22:00 (방문 전 확인 권장)\n'), b);
  assert.ok(!b.includes('정기휴무'));
  post.research.hours = { value: '매일 12:00 - 23:00', confidence: '확인됨' };
  post.research.breakTime = { value: '별도 브레이크타임 없음' };
  assert.ok(!buildInfoBlock(post).includes('방문 전 확인 권장'));
});

test('미리보기: 본문 전에도 사진·기본 정보, 소제목 구성안이 보임', async () => {
  const { buildDocument } = await import('../src/lib/compose.js');
  const base = { ...samplePost(), sections: [], outline: [], info: null };
  const t1 = buildDocument(base, DEFAULT_STYLE).map((b) => b.type);
  assert.deepEqual(t1.slice(0, 5), ['photos', 'sticker', 'divider', 'sticker', 'info']);
  const withOutline = { ...base, outline: [{ id: 'o0', kind: 'intro', heading: '도입부', photoIds: ['a'] }, { id: 'o1', kind: 'section', emoji: '📍', heading: '위치', photoIds: ['b'] }] };
  const t2 = buildDocument(withOutline, DEFAULT_STYLE);
  assert.ok(t2.some((b) => b.type === 'heading' && b.text === '📍 위치'));
  assert.ok(t2.some((b) => b.type === 'info'));
});

test('기본 정보: 주차·예약 요약이 없으면 조사 표 값 그대로', async () => {
  const { buildInfoBlock } = await import('../src/lib/compose.js');
  const post = { ...samplePost(), info: { ...samplePost().info, parkingLines: [], reservationLines: [] } };
  post.research = { ...post.research, parking: { value: '건물 지하 주차' }, parkingSupport: { value: '2시간 무료' }, reservation: { value: '예약 가능' }, reservationMethod: { value: '캐치테이블' } };
  const b = buildInfoBlock(post);
  assert.ok(b.includes('🚗 주차:\n건물 지하 주차\n2시간 무료\n🗓️ 예약 정보:\n예약 가능\n캐치테이블'), b);
});

test('기본 정보: AI 요약이 "확인 필요"여도 조사 표에 값이 있으면 조사 표 값', async () => {
  const { buildInfoBlock } = await import('../src/lib/compose.js');
  const post = { ...samplePost(), info: { ...samplePost().info, parkingLines: ['확인 필요'], reservationLines: ['예약 방법 확인 필요', '메뉴판 기준 예약 시 해체 안내'] } };
  post.research = { ...post.research, parking: { value: '주차 가능' }, reservation: { value: '예약 가능' } };
  const b = buildInfoBlock(post);
  assert.ok(b.includes('🚗 주차:\n주차 가능\n🗓️ 예약 정보:\n메뉴판 기준 예약 시 해체 안내'), b);
});

test('단락 순서: 도입부 → 위치정보(없으면 추가) → 외부 → 내부 → 메뉴 → 기본 찬 → 음식', async () => {
  const { orderSections } = await import('../src/lib/pipeline.js').catch(() => ({}));
  if (!orderSections) return assert.fail('orderSections 를 불러오지 못함');
  const list = [
    { id: 'i', kind: 'intro', role: 'intro' },
    { id: 'f1', kind: 'section', role: 'food', major: true },
    { id: 'm', kind: 'section', role: 'menu' },
    { id: 'in', kind: 'section', role: 'interior' },
    { id: 'f2', kind: 'section', role: 'food', major: true },
    { id: 'ex', kind: 'section', role: 'exterior' },
  ];
  orderSections(list);
  assert.deepEqual(list.map((s) => s.role), ['intro', 'location', 'exterior', 'interior', 'menu', 'food', 'food']);
  assert.deepEqual(list.filter((s) => s.role === 'food').map((s) => [s.id, s.major]), [['f1', true], ['f2', false]]);
  assert.equal(list[1].emoji, '📍');
});

test('사진 자리: 직접 묶은 줄 유지, 새 사진은 설정대로, 빠진 사진은 제외', async () => {
  const { sectionPhotoRows } = await import('../src/lib/compose.js');
  const photos = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }));
  const sec = { photoIds: ['a', 'b', 'c', 'd'], photoRows: [['c', 'a'], ['b']] };
  assert.deepEqual(sectionPhotoRows(sec, photos, 'pairs'), [['c', 'a'], ['b'], ['d']]);
  assert.deepEqual(sectionPhotoRows({ photoIds: ['a', 'b', 'c'] }, photos, 'pairs'), [['a', 'b'], ['c']]);
  assert.deepEqual(sectionPhotoRows({ photoIds: ['a', 'b'], photoRows: [['a', 'x', 'b']] }, photos, 'single'), [['a', 'b']]);
  assert.deepEqual(sectionPhotoRows({ photoIds: ['a', 'b'] }, photos, 'pairs', { cover: true }), [['a'], ['b']]);
});

test('문서: 단락 이름 스티커, 지도는 위치정보 단락 맨 앞', async () => {
  const { buildDocument, buildFullText } = await import('../src/lib/compose.js');
  const post = samplePost();
  post.sections = [
    post.sections[0],
    { id: 'ex', kind: 'section', role: 'exterior', major: true, emoji: '🏠', heading: '외관', photoIds: ['b'], paragraphs: [{ id: 'e1', text: '외관이에요' }] },
    { id: 'lo', kind: 'section', role: 'location', major: true, emoji: '📍', heading: '위치', photoIds: [], paragraphs: [{ id: 'l1', text: '역 근처예요' }] },
  ];
  const doc = buildDocument(post, DEFAULT_STYLE);
  const labels = doc.filter((b) => b.type === 'sticker').map((b) => b.label);
  assert.deepEqual(labels.slice(0, 4), ['', '상세정보', '외부모습', '위치정보']);
  const iMap = doc.findIndex((b) => b.type === 'map');
  assert.equal(doc[iMap + 1].text, '📍 위치', '지도 다음에 위치정보 소제목');
  const marked = buildFullText(post, { photoMarkers: true, style: DEFAULT_STYLE });
  assert.ok(marked.includes('[스티커: 위치정보]\n\n[지도: 깨비식당 강남점]\n\n📍 위치'), marked);
});

test('소제목 합치기: 사진·글을 위 소제목에 합치고 사진은 2장씩 나란히', async () => {
  const { mergeSectionUp, moveParagraph } = await import('../src/lib/pipeline.js');
  const list = [
    { id: 'i', kind: 'intro', photoIds: ['a'], paragraphs: [{ id: 'p0', text: '안녕하세요~!' }] },
    { id: 't', kind: 'section', role: 'interior', heading: '창가 테이블석', description: '홀', photoIds: ['b'], paragraphs: [{ id: 'p1', text: '테이블' }] },
    { id: 'r', kind: 'section', role: 'interior', heading: '좌식 룸', description: '룸', photoIds: ['c'], paragraphs: [{ id: 'p2', text: '룸' }] },
  ];
  const m = mergeSectionUp(list, 2);
  assert.equal(m.length, 2);
  assert.equal(m[1].heading, '창가 테이블석');
  assert.deepEqual(m[1].photoIds, ['b', 'c']);
  assert.deepEqual(m[1].photoRows, [['b', 'c']]);
  assert.deepEqual(m[1].paragraphs.map((p) => p.text), ['테이블', '룸']);
  assert.equal(m[1].description, '홀 / 룸');
  assert.equal(mergeSectionUp(list, 0), list, '맨 위는 합칠 수 없음');
  const moved = moveParagraph(list, 2, 0, -1);
  assert.deepEqual(moved[1].paragraphs.map((p) => p.text), ['테이블', '룸']);
  assert.equal(moved[2].paragraphs.length, 0);
});

test('소제목: 한 줄 한 구절로 정리, 길이는 이모지 빼고 계산', async () => {
  const { cleanHeading, headingLength } = await import('../src/lib/text.js');
  assert.equal(cleanHeading('넓고 쾌적한 내부. 룸도 있어요'), '넓고 쾌적한 내부');
  assert.equal(cleanHeading('창가 테이블석\n좌식 룸까지'), '창가 테이블석 좌식 룸까지');
  assert.equal(cleanHeading('**제일 맛있던 배꼽살.**'), '제일 맛있던 배꼽살');
  assert.equal(cleanHeading('가격은 3.5만원대 코스'), '가격은 3.5만원대 코스');
  assert.equal(headingLength('📍 압구정역 근처 발렛파킹'), 12);
  assert.equal(headingLength('🪑 담금주 병이 진열된 아늑한 창가 테이블석'), 22);
});

test('네이버 문서용 문단 변환: 정렬·굵게·빈 줄·특수문자', async () => {
  const { htmlToParas } = await import('../src/lib/naverBridge.js');
  const paras = htmlToParas('<p style="text-align:center;color:#555555;"><b>✨ A &amp; B</b></p><p style="text-align:center"><br></p><p style="text-align:left">&lt;가나&gt;</p>');
  assert.deepEqual(paras, [
    { text: '✨ A & B', bold: true, align: 'center', color: '#555555' },
    { text: '', bold: false, align: 'center', color: '' },
    { text: '<가나>', bold: false, align: 'left', color: '' },
  ]);
});

test('깨비 순서 정리: 위치 단락 사진은 외부로, 위치 소제목에서 외관 표현 빼기, 순서·이모지', async () => {
  const { orderSections, sectionOrderIssues } = await import('../src/lib/pipeline.js');
  const photos = [{ id: 'p1', analysis: { category: '매장 외관' } }, { id: 'p2', analysis: { category: '주차장' } }, { id: 'p3', analysis: { category: '메뉴판' } }, { id: 'p4', analysis: { category: '매장 내부' } }];
  const list = [
    { id: 'i', kind: 'intro', role: 'intro', heading: '도입부', photoIds: [] },
    { id: 'l', kind: 'section', role: 'location', emoji: '🚇', heading: '길동역에서 도보 3분 거리의 골드참치 외관과 주차 정보', photoIds: ['p1', 'p2', 'p3'] },
    { id: 'in', kind: 'section', role: 'interior', emoji: '✨', heading: '원목 인테리어의 아늑한 홀과 좌식 개별룸', photoIds: ['p4'] },
    { id: 'f', kind: 'section', role: 'food', emoji: '🍣', heading: '두툼했던 참치', photoIds: [] },
  ];
  assert.ok(sectionOrderIssues(list, photos).length >= 2);
  orderSections(list, photos);
  assert.deepEqual(list.map((s) => s.role), ['intro', 'location', 'exterior', 'interior', 'menu', 'food']);
  const loc = list[1];
  assert.deepEqual(loc.photoIds, []);
  assert.equal(loc.heading, '길동역에서 도보 3분 거리의 골드참치 주차 정보');
  assert.equal(loc.emoji, '📍');
  assert.deepEqual(list[2].photoIds, ['p1', 'p2']);
  assert.equal(list[2].emoji, '🏠');
  assert.deepEqual(list[4].photoIds, ['p3']);
  assert.equal(list[3].emoji, '🪑');
  assert.deepEqual(sectionOrderIssues(list, photos), []);
});

test('문서 순서: 대표 사진 → 도입 인사 → 상세정보 → 위치(지도) → 외부, 대표 사진은 한 번만', async () => {
  const { buildDocument, coverPhotoId } = await import('../src/lib/compose.js');
  const photos = [{ id: 'f1', analysis: { category: '주문한 음식' } }, { id: 'ex', analysis: { category: '매장 외관' } }, { id: 'th', analysis: { category: '대표 이미지 후보', titleOverlay: true } }];
  const post = {
    input: { name: '걸리버막창' }, research: { exactName: { value: '걸리버막창 본점' } }, photos,
    sections: [
      { id: 'i', kind: 'intro', role: 'intro', heading: '도입부', photoIds: ['f1'], paragraphs: [{ id: 'a', text: '안녕하세요~!' }] },
      { id: 'l', kind: 'section', role: 'location', major: true, emoji: '📍', heading: '북구청역 인근에 위치한 매장 및 주차', photoIds: [], paragraphs: [{ id: 'b', text: '역에서 가까워요' }] },
      { id: 'e', kind: 'section', role: 'exterior', major: true, emoji: '🏠', heading: '동네 노포 맛집', photoIds: ['ex', 'th'], paragraphs: [{ id: 'c', text: '외관이에요' }] },
    ],
  };
  assert.equal(coverPhotoId(post), 'th', '제목 글자 넣은 썸네일을 자동으로 대표 사진');
  assert.equal(coverPhotoId({ ...post, coverPhotoId: 'ex' }), 'ex', '깨비가 고른 사진이 우선');
  const doc = buildDocument(post);
  const seq = doc.map((b) => (b.type === 'photos' ? `photos:${b.ids.join(',')}` : b.type === 'sticker' ? `sticker:${b.label || ''}` : b.type === 'heading' ? `h:${b.text}` : b.type)).filter((x) => x !== 'divider');
  assert.deepEqual(seq.slice(0, 13), [
    'photos:th', 'sticker:', 'photos:f1', 'text', 'sticker:상세정보', 'info',
    'sticker:위치정보', 'map', 'h:📍 북구청역 인근에 위치한 매장 및 주차', 'text',
    'sticker:외부모습', 'photos:ex', 'h:🏠 동네 노포 맛집',
  ]);
  assert.equal(doc.filter((b) => b.type === 'photos' && b.ids.includes('th')).length, 1);
});

test('도입부가 없으면 맨 앞에 만들어 줌, 위치가 첫 단락이어도 상세정보는 위치 앞', async () => {
  const { orderSections } = await import('../src/lib/pipeline.js');
  const { buildDocument } = await import('../src/lib/compose.js');
  const list = [{ id: 'l', kind: 'section', role: 'location', heading: '주차 정보', photoIds: [] }];
  orderSections(list, []);
  assert.equal(list[0].kind, 'intro');
  const doc = buildDocument({ input: { name: '골드참치' }, photos: [], sections: [{ id: 'l', kind: 'section', role: 'location', major: true, emoji: '📍', heading: '주차 정보', photoIds: [], paragraphs: [] }] });
  const types = doc.map((b) => b.type);
  assert.ok(types.indexOf('info') < types.indexOf('map'), types.join(','));
});
