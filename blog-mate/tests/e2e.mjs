// 브라우저 E2E 테스트 (Playwright)
// 실행: npm run test:e2e   (서버를 자동으로 띄움, API 키 없이 동작)
// ⚠️ AI 응답은 이 테스트 안에서만 page.route 로 가짜 응답을 넣어 UI 동작을 검증함.
//    앱 코드에는 가짜 결과를 만드는 경로가 없음.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const PORT = 5199;
const BASE = `http://127.0.0.1:${PORT}`;
const results = [];
const step = async (name, fn) => {
  try {
    await fn();
    results.push(['✅', name]);
    console.log('✅', name);
  } catch (e) {
    results.push(['❌', name, e.message]);
    console.log('❌', name, '\n   ', e.message.split('\n').slice(0, 4).join('\n    '));
  }
};

const server = spawn('node', ['server/index.js', '--dev'], {
  env: { ...process.env, PORT: String(PORT), ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d));
server.stderr.on('data', (d) => (serverLog += d));
for (let i = 0; i < 60 && !serverLog.includes('블로그 메이트'); i++) await new Promise((r) => setTimeout(r, 250));

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1400, height: 950 }, permissions: ['clipboard-read', 'clipboard-write'] });
const page = await context.newPage();
page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? '조금 더 짧게' : undefined));
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));

// 테스트용 사진 파일 생성 (색깔 다른 PNG 4장)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-'));
const files = [];
{
  const p2 = await context.newPage();
  for (const [i, c] of ['#d9a066', '#7bb37b', '#6b8fd6', '#c65c5c'].entries()) {
    await p2.setContent(`<div style="width:300px;height:200px;background:${c};font-size:60px">${i + 1}</div>`);
    const f = path.join(tmp, `photo${i + 1}.png`);
    await p2.locator('div').screenshot({ path: f });
    files.push(f);
  }
  await p2.close();
}

await step('앱 로드 + API 미연결 안내 + 원클릭 버튼 비활성', async () => {
  await page.goto(BASE);
  await page.waitForSelector('[data-testid="input-name"]');
  await page.getByText('Claude API 키가 설정되지 않아').waitFor();
  assert.equal(await page.getByTestId('oneclick').isDisabled(), true);
  assert.ok(await page.getByText('AI 미연결').isVisible());
});

await step('필수 입력 + 사진 여러 장 업로드, 번호 부여', async () => {
  await page.getByTestId('input-name').fill('깨비식당');
  await page.getByTestId('input-address').fill('서울 강남구 테헤란로 1');
  await page.getByTestId('photo-input').setInputFiles(files);
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="photo-tile"]').length === 4);
  const nums = await page.locator('[data-testid="photo-tile"] .num').allTextContents();
  assert.deepEqual(nums, ['1', '2', '3', '4']);
});

const tileOrder = () => page.locator('[data-testid="photo-tile"] img').evaluateAll((imgs) => imgs.map((i) => i.src.slice(-40)));

await step('사진 순서 변경(버튼 + 드래그) 및 삭제', async () => {
  const before = await tileOrder();
  await page.getByLabel('사진 1 뒤로').click();
  let after = await tileOrder();
  assert.deepEqual(after, [before[1], before[0], before[2], before[3]]);
  // 드래그로 4번을 1번 자리로
  await page.locator('[data-testid="photo-tile"]').nth(3).dragTo(page.locator('[data-testid="photo-tile"]').nth(0));
  after = await tileOrder();
  assert.equal(after[0], before[3], '드래그 후 첫 사진이 바뀌어야 함');
  await page.getByLabel('사진 4 삭제').click();
  assert.equal(await page.locator('[data-testid="photo-tile"]').count(), 3);
  // 다시 추가
  await page.getByTestId('photo-input').setInputFiles([files[2]]);
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="photo-tile"]').length === 4);
});

await step('키워드 입력', async () => {
  await page.getByText('선택 입력 (안 써도').click();
  await page.getByTestId('add-kw').click();
  await page.getByTestId('kw-0').fill('강남역 맛집');
  await page.getByPlaceholder('예: 강남역 맛집').fill('강남역 맛집');
  await page.getByPlaceholder('예: 강남역 맛집').press('Enter');
});

await step('API 키 없을 때 조사 요청 → 구체적인 오류 표시 (가짜 결과 없음)', async () => {
  await page.getByRole('button', { name: '🪜 단계별 생성' }).click();
  await page.getByRole('button', { name: /웹에서 조사/ }).click();
  await page.getByText('Claude API 키가 설정되지 않았어요. 서버 .env').waitFor({ timeout: 10000 });
  assert.equal(await page.locator('table.tbl input').count(), 0, '조사 결과 표가 생기면 안 됨');
});

await step('매장 정보 직접 입력 모드', async () => {
  await page.getByRole('button', { name: /직접 입력할게요/ }).click();
  const phone = page.locator('tr', { hasText: '전화번호' }).locator('input');
  await phone.fill('02-123-4567');
  await page.getByTestId('approve').click();
  await page.getByText('2단계 · 사진 분석').waitFor();
});

// ── 이후는 AI 응답 스텁 (테스트 전용)
const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, ...body }) });
await page.route('**/api/health', (r) => r.fulfill(json({ configured: true, model: 'test-stub', webSearch: true })));
await page.route('**/api/photos/analyze', async (r) => {
  const n = JSON.parse(r.request().postData()).photos.length;
  const cats = ['매장 외관', '매장 인테리어', '메뉴판', '메인 메뉴'];
  r.fulfill(json({ photos: Array.from({ length: n }, (_, i) => ({ number: i + 1, category: cats[i % 4], description: `사진 설명 ${i + 1}`, visibleText: i === 2 ? [{ text: '한우 39,000', certain: false }] : [], menuItems: [], features: [], foodDetail: '' })) }));
});
await page.route('**/api/titles', (r) => r.fulfill(json({ result: { titles: ['강남역 맛집 깨비식당, 한우 데이트 코스?', '강남역 맛집 깨비식당 분위기 좋은 한우집', 'c', 'd', 'e'] } })));
await page.route('**/api/outline', (r) =>
  r.fulfill(json({ result: {
    sections: [
      { emoji: '🏠', heading: '찾아가기 편했던 위치', description: '외관', photoNumbers: [1] },
      { emoji: '✨', heading: '차분한 내부 분위기', description: '인테리어', photoNumbers: [2, 3] },
      { emoji: '🥩', heading: '메인 메뉴', description: '음식', photoNumbers: [4] },
    ],
    suggestedOrder: [2, 1, 3, 4], suggestedOrderReason: '내부 사진을 먼저', placeEmoji: '🥩',
    features: [{ emoji: '✨', text: '특징1' }, { emoji: '🍽️', text: '특징2' }, { emoji: '🏠', text: '특징3' }, { emoji: '🥂', text: '특징4' }, { emoji: '💡', text: '특징5' }],
    parkingLines: ['건물 지하 주차 가능'], reservationLines: ['네이버 예약 가능'],
  } })),
);
await page.route('**/api/body', (r) =>
  r.fulfill(json({ result: {
    sections: [
      { index: 0, paragraphs: [{ text: '오늘은 강남역 맛집으로 유명한 깨비식당을 다녀왔어요.', needsConfirm: false, confirmNote: '' }] },
      { index: 1, paragraphs: [{ text: '매장 안쪽으로 들어가니 테이블마다 은은한 조명이 설치되어 있었는데 전체적으로 차분하면서도 깔끔한 분위기였어요', needsConfirm: false, confirmNote: '' }] },
      { index: 2, paragraphs: [{ text: '한우가 가지런히\n담겨 나왔어요', needsConfirm: true, confirmNote: '고기 맛 확인' }] },
    ],
    questions: [{ sectionIndex: 2, question: '고기 맛은 어땠나요?' }],
  } })),
);
await page.route('**/api/closing', (r) => r.fulfill(json({ result: { text: '강남역 맛집 찾으신다면\n한 번쯤 괜찮을 듯해요.', needsConfirm: false, confirmNote: '' } })));
await page.route('**/api/recommend', (r) => r.fulfill(json({ result: { items: ['데이트 장소 찾는 분', '✅ 한우 좋아하는 분'] } })));
await page.route('**/api/hashtags', (r) => r.fulfill(json({ result: { items: ['강남역 맛집', '#깨비식당', '깨비식당'] } })));
await page.route('**/api/section', (r) => r.fulfill(json({ result: { emoji: '✨', heading: '차분한 내부 분위기', paragraphs: [{ text: '다시 쓴 문단이에요', needsConfirm: false, confirmNote: '' }] } })));

await step('단계별: 사진 분석 → 제목 → 소제목 → 본문 → 총평까지 승인 진행', async () => {
  await page.getByRole('button', { name: /사진 분석/ }).first().click();
  await page.getByText('4/4').waitFor();
  await page.locator('.badge.warn', { hasText: '한우 39,000' }).waitFor({ timeout: 5000 });
  await page.getByTestId('approve').click();
  await page.getByRole('button', { name: /제목 생성/ }).click();
  await page.locator('input[name="title"]').first().waitFor();
  await page.getByTestId('approve').click();
  await page.getByRole('button', { name: /소제목 구성/ }).click();
  await page.getByText('AI 추천 사진 순서').waitFor();
  const orderBefore = await tileOrder();
  await page.getByRole('button', { name: '지금 순서 유지' }).click();
  assert.deepEqual(await tileOrder(), orderBefore, '동의 없이 사진 순서가 바뀌면 안 됨');
  await page.getByTestId('approve').click();
  await page.getByRole('button', { name: '🔄 본문 작성' }).click();
  await page.locator('[data-testid="section"]').nth(2).waitFor();
  await page.getByTestId('approve').click();
  await page.getByRole('button', { name: '총평·추천·해시태그 한 번에 만들기' }).click();
  await page.getByText('#️⃣ 해시태그').waitFor();
  await page.waitForFunction(() => document.querySelector('[data-testid="phone-preview"]').innerText.includes('#깨비식당'));
  await page.getByTestId('approve').click();
  await page.getByText('7단계 · 최종 검토').waitFor();
});

await step('후처리: 인사말·마침표 제거·모바일 줄바꿈·특수기호 제목 정리', async () => {
  const p0 = await page.getByTestId('para-0-0').inputValue();
  assert.ok(p0.startsWith('안녕하세요~!\n'), p0);
  assert.ok(!p0.includes('.'), p0);
  const p1 = await page.getByTestId('para-1-0').inputValue();
  for (const l of p1.split('\n')) assert.ok([...l].length <= 16, `긴 줄: ${l}`);
  const title = await page.getByTestId('final-title').inputValue();
  assert.ok(!/[,?|]/.test(title), title);
});

await step('키워드 현황 실시간 집계 + 글자 수', async () => {
  const row = page.getByTestId('kw-table').locator('tbody tr').first();
  const cells = await row.locator('td').allTextContents();
  assert.equal(cells[0], '강남역 맛집');
  assert.equal(cells[1], '4');
  assert.equal(cells[2], '1');
  assert.equal(cells[3], '부족');
  // 본문 직접 수정 → 즉시 재집계
  const para = page.getByTestId('para-1-0');
  await para.fill((await para.inputValue()) + '\n강남역 맛집 강남역 맛집');
  await page.waitForFunction(() => document.querySelector('[data-testid="kw-table"] tbody tr td:nth-child(3)').innerText === '3');
  const cnt = await page.getByTestId('count-table').innerText();
  assert.match(cnt, /본문 공백 제외\s+\d+자/);
});

await step('부분 재생성: 한 소제목만 바뀌고 나머지 유지', async () => {
  const s0 = await page.getByTestId('para-0-0').inputValue();
  const s2 = await page.getByTestId('para-2-0').inputValue();
  await page.locator('[data-testid="section"]').nth(1).getByRole('button', { name: /이 소제목만 다시 쓰기/ }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="para-1-0"]').value.includes('다시 쓴 문단이에요'));
  assert.equal(await page.getByTestId('para-0-0').inputValue(), s0);
  assert.equal(await page.getByTestId('para-2-0').inputValue(), s2);
  const cells = await page.getByTestId('kw-table').locator('tbody tr').first().locator('td').allTextContents();
  assert.equal(cells[2], '1', '재생성 후 키워드 재집계');
});

await step('사진 순서 변경 → 미리보기/사진 안내 번호 즉시 반영', async () => {
  const marker = () => page.locator('[data-testid="section"]').nth(2).locator('.marker').innerText();
  assert.equal(await marker(), '[사진 4 삽입]');
  await page.getByLabel('사진 4 앞으로').click();
  assert.equal(await marker(), '[사진 3 삽입]');
  // 소제목 배정은 유지되고, 같은 소제목 안에서는 현재 사진 순서대로 미리보기에 표시
  const previewSrcs = await page.locator('[data-testid="phone-preview"] img').evaluateAll((a) => a.map((i) => i.src));
  const tiles = await page.locator('[data-testid="photo-tile"] img').evaluateAll((a) => a.map((i) => i.src));
  assert.equal(previewSrcs[3], tiles[2], '메인 메뉴 사진이 3번으로 표시');
  await page.getByLabel('사진 2 뒤로').click(); // 내부 분위기 소제목 안의 두 사진 순서 바꾸기... (2↔3)
  const after = await page.locator('[data-testid="phone-preview"] img').evaluateAll((a) => a.map((i) => i.src));
  const tiles2 = await page.locator('[data-testid="photo-tile"] img').evaluateAll((a) => a.map((i) => i.src));
  const expected = [];
  for (const sec of [[tiles[0]], [tiles[1], tiles[3]], [tiles[2]]]) expected.push(...sec.sort((x, y) => tiles2.indexOf(x) - tiles2.indexOf(y)));
  assert.deepEqual(after, expected, '미리보기 사진 순서 즉시 반영');
});

await step('전체 복사: 마크다운·분석 내용 없이, 줄바꿈 유지', async () => {
  await page.getByRole('button', { name: /전체 복사/ }).click();
  await page.locator('.toast', { hasText: '복사했어요' }).waitFor();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(clip.includes('🏠 찾아가기 편했던 위치\n\n안녕하세요~!'), clip.slice(0, 200));
  assert.ok(clip.includes('📋 기본 정보'));
  assert.ok(clip.includes('📞 연락처: 02-123-4567'));
  assert.ok(clip.includes('🙋 이런 분들에게 추천합니다\n✅ 데이트 장소 찾는 분\n✅ 한우 좋아하는 분'));
  assert.ok(clip.includes('#강남역맛집 #깨비식당'));
  assert.ok(!clip.includes('[사진'), '사진 안내는 기본 제외');
  assert.ok(!/\*\*|확인 필요 ·|confirmNote|사진 설명/.test(clip), '내부 분석 내용 제외');
  assert.ok(!/(요|다)\.$/m.test(clip), '마침표 없음');
});

if (process.env.SHOT_DIR) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'editor-top.png') });
  await page.locator('#body').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'editor-body.png') });
}

await step('자동 저장 → 새로고침 후에도 유지', async () => {
  const p2 = page.getByTestId('para-2-0');
  await p2.fill((await p2.inputValue()).replace('담겨 나왔어요', '담겨 나왔구요 양도 넉넉했어요'));
  await page.waitForTimeout(1200);
  await page.reload();
  await page.getByTestId('para-1-0').waitFor();
  assert.ok((await page.getByTestId('para-1-0').inputValue()).includes('다시 쓴 문단이에요'));
  assert.equal(await page.locator('[data-testid="photo-tile"]').count(), 4);
});

await step('텍스트 파일 내보내기', async () => {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /텍스트 파일로 내보내기/ }).click()]);
  const txt = fs.readFileSync(await dl.path(), 'utf8');
  assert.ok(txt.includes('📋 기본 정보') && txt.includes('안녕하세요~!'));
  // 헤드리스 리눅스 크로미움은 한글 파일명을 'download'로 바꿔서 내용만 검증
  assert.ok(txt.startsWith(await page.getByTestId('final-title').inputValue()));
});

await step('상태 변경 → 작성 완료 목록에서 검색', async () => {
  await page.getByTestId('status').selectOption('done');
  await page.waitForTimeout(1000);
  await page.goto(`${BASE}/#/done`);
  await page.getByTestId('post-row').first().waitFor();
  await page.getByPlaceholder(/매장명, 제목/).fill('깨비');
  assert.equal(await page.getByTestId('post-row').count(), 1);
  await page.getByPlaceholder(/매장명, 제목/).fill('없는가게');
  assert.equal(await page.getByTestId('post-row').count(), 0);
});

await step('스타일 페이지: 원고 등록 → 로컬 통계, 수정 비교 표시', async () => {
  await page.goto(`${BASE}/#/style`);
  await page.getByTestId('ref-text').fill('🏠 찾아가기 편했던 위치\n\n안녕하세요~!\n오늘은 분위기가 예쁜\n식당을 소개해 보려고 해요\n\n매장 안쪽으로 들어가니\n조명이 은은했구요');
  await page.getByRole('button', { name: '＋ 원고 등록' }).click();
  await page.getByText('분석한 원고').waitFor();
  assert.ok(await page.getByText('1개 · ').first().isVisible());
  assert.ok(await page.locator('.diff').first().isVisible(), '직접 고친 문단 비교가 보여야 함');
});

await step('키워드 분석 페이지: 붙여넣은 원고 검사', async () => {
  await page.goto(`${BASE}/#/keywords`);
  await page.getByTestId('kw-text').fill('강남 맛집 좋았답니다\n강남맛집');
  await page.getByTestId('kw-list').fill('강남 맛집');
  const t = await page.getByTestId('kw-check').innerText();
  assert.match(t, /강남 맛집\s+2회/);
  assert.ok(await page.getByText('사용하지 않는 표현: 답니다').isVisible());
});

await step('모바일 화면: 사이드바 메뉴 + 편집/미리보기 전환', async () => {
  const m = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mp = await m.newPage();
  await mp.goto(`${BASE}/#/drafts`);
  await mp.getByLabel('메뉴 열기').click();
  await mp.getByRole('button', { name: /나의 블로그 스타일/ }).click();
  await mp.getByRole('heading', { name: /나의 블로그 스타일/ }).waitFor();
  if (process.env.SHOT_DIR) {
    await mp.screenshot({ path: path.join(process.env.SHOT_DIR, 'mobile-style.png') });
  }
  const overflow = await mp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert.equal(overflow, false, '가로 스크롤 없어야 함');
  await m.close();
});

await page.goto(`${BASE}/#/drafts`);
await page.screenshot({ path: path.join(tmp, 'x.png') });
await step('페이지 런타임 오류 없음', async () => {
  assert.deepEqual(pageErrors, []);
});

await browser.close();
server.kill();
const failed = results.filter((r) => r[0] === '❌');
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);
