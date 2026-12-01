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
  photos: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
  research: {
    exactName: { value: '깨비식당 강남점' }, roadAddress: { value: '서울 강남구 테헤란로 1' }, building: { value: '깨비빌딩' }, floor: { value: '2층' },
    phone: { value: '확인 필요' }, hours: { value: '11:00~22:00' }, breakTime: { value: '15:00~17:00' }, lastOrder: { value: '확인 필요' }, closedDays: { value: '' },
  },
  info: { placeEmoji: '🥩', features: [{ emoji: '✨', text: '특징1' }, { emoji: '🍽️', text: '특징2' }, { emoji: '🏠', text: '특징3' }, { emoji: '🥂', text: '특징4' }, { emoji: '💡', text: '특징5' }], parkingLines: ['건물 지하 주차'], reservationLines: ['네이버 예약'] },
  sections: [
    { id: 's1', emoji: '🏠', heading: '찾아가기 편했던 위치', photoIds: ['a', 'b'], paragraphs: [{ id: 'p1', text: '안녕하세요~!\n오늘은 강남역 맛집\n깨비식당이에요' }] },
    { id: 's2', emoji: '🥩', heading: '한우 구성', photoIds: ['c'], paragraphs: [{ id: 'p2', text: '한우가 가득\n담겨 나왔어요\n\n한우 색감이 좋았어요' }] },
  ],
  closing: { text: '강남역 맛집 찾는다면\n괜찮을 듯해요', include: true, heading: '📝 마무리 총평' },
  recommend: { items: ['데이트 장소를 찾는 분', '✅ 한우 좋아하는 분'], include: true },
  hashtags: { items: ['#강남역맛집', '깨비식당'], include: true },
});

test('기본 정보 양식: 순서와 확인 필요 표시, 특징 사이 빈 줄 없음', () => {
  const block = buildInfoBlock(samplePost());
  const lines = block.split('\n');
  assert.equal(lines[0], '📋 기본 정보');
  assert.ok(block.includes('🏢 장소명: 깨비식당 강남점'));
  assert.ok(block.includes('📍 위치\n서울 강남구 테헤란로 1\n깨비빌딩 2층'));
  assert.ok(block.includes('📞 연락처: 확인 필요'));
  assert.ok(block.includes('라스트오더 확인 필요'));
  assert.ok(block.includes('정기휴무 확인 필요'));
  assert.ok(block.includes('🥩 장소 특징:\n✨ 특징1\n🍽️ 특징2\n🏠 특징3\n🥂 특징4\n💡 특징5'));
});

test('전체 원고 조립: 번호 없는 소제목, 마크다운 없음, 사진 안내는 옵션', () => {
  const post = samplePost();
  const plain = buildFullText(post);
  assert.ok(!plain.includes('[사진'));
  assert.ok(!/\*\*|^#{1,6}\s/m.test(plain));
  assert.ok(plain.includes('🏠 찾아가기 편했던 위치\n\n안녕하세요~!'));
  assert.ok(plain.indexOf('📋 기본 정보') > plain.indexOf('찾아가기 편했던 위치'), '첫 소제목 뒤에 기본 정보');
  assert.ok(plain.includes('🙋 이런 분들에게 추천합니다\n✅ 데이트 장소를 찾는 분\n✅ 한우 좋아하는 분'));
  assert.ok(plain.trim().endsWith('#강남역맛집 #깨비식당'));
  const marked = buildFullText(post, { photoMarkers: true });
  assert.ok(marked.includes('[사진 1~2 삽입]\n🏠 찾아가기'));
  assert.ok(marked.includes('[사진 3 삽입]'));
  const noClosing = buildFullText({ ...post, closing: { ...post.closing, include: false } });
  assert.ok(!noClosing.includes('마무리 총평'));
});

test('사진 순서 변경 시 번호 즉시 반영', () => {
  const post = samplePost();
  assert.equal(photoMarker(['c'], post.photos), '[사진 3 삽입]');
  const reordered = [post.photos[2], post.photos[0], post.photos[1]];
  assert.equal(photoMarker(['c'], reordered), '[사진 1 삽입]');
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

test('네이버 블록: 소제목마다 사진 → 글 순서, 기본 정보 위치, 해시태그 마지막', async () => {
  const { buildNaverBlocks } = await import('../src/lib/compose.js');
  const post = samplePost();
  const blocks = buildNaverBlocks(post);
  assert.deepEqual(blocks.map((b) => b.type), ['photos', 'text', 'photos', 'text']);
  assert.deepEqual(blocks[0].ids, ['a', 'b']);
  assert.ok(blocks[1].text.startsWith('🏠 찾아가기 편했던 위치\n\n안녕하세요~!'));
  assert.ok(blocks[1].text.includes('📋 기본 정보'), '첫 소제목 뒤 기본 정보');
  assert.ok(blocks[3].text.trim().endsWith('#강남역맛집 #깨비식당'));
  const reordered = buildNaverBlocks({ ...post, photos: [post.photos[1], post.photos[0], post.photos[2]] });
  assert.deepEqual(reordered[0].ids, ['b', 'a'], '현재 사진 순서 반영');
});
