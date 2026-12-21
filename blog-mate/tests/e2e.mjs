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

// 테스트용 사진 파일 생성 (색깔 다른 PNG 4장 + 1번과 같은 사진 1장)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-'));
const files = [];
{
  const p2 = await context.newPage();
  for (const [i, c] of ['#d9a066', '#7bb37b', '#6b8fd6', '#c65c5c'].entries()) {
    await p2.setContent(`<div style="width:300px;height:200px;background:linear-gradient(45deg,${c},#fff);font-size:60px">${i + 1} 사진</div>`);
    const f = path.join(tmp, `photo${i + 1}.png`);
    await p2.locator('div').screenshot({ path: f });
    files.push(f);
  }
  await p2.close();
}
const tab = (k) => page.getByTestId(`tab-${k}`).click();
const tileOrder = () => page.locator('[data-testid="photo-tile"] img').evaluateAll((imgs) => imgs.map((i) => i.src));

await step('대시보드 로드 + 새 포스팅 시작', async () => {
  await page.goto(BASE);
  await page.getByRole('heading', { name: /대시보드/ }).waitFor();
  assert.ok(await page.getByText('AI 미연결').isVisible());
  await page.getByTestId('dash-new').click();
  await page.waitForSelector('[data-testid="input-name"]');
  await page.getByText('Claude API 키가 없어서').waitFor();
  assert.equal(await page.getByTestId('oneclick').isDisabled(), true);
});

await step('필수 입력 + 사진 업로드, 번호 부여, 중복 사진 표시', async () => {
  await page.getByTestId('input-name').fill('깨비식당');
  await page.getByTestId('input-address').fill('서울 강남구 테헤란로 1');
  await page.getByTestId('photo-input').setInputFiles([...files, files[0]]);
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="photo-tile"]').length === 5);
  const nums = await page.locator('[data-testid="photo-tile"] .num').allTextContents();
  assert.deepEqual(nums, ['1', '2', '3', '4', '5']);
  await page.locator('[data-testid="photo-tile"]').nth(4).getByText('중복?').waitFor();
  await page.getByLabel('사진 5 삭제').click();
  assert.equal(await page.locator('[data-testid="photo-tile"]').count(), 4);
});

await step('사진 순서 변경(버튼 + 드래그), 삭제, 메모', async () => {
  const before = await tileOrder();
  await page.getByLabel('사진 1 뒤로').click();
  let after = await tileOrder();
  assert.deepEqual(after, [before[1], before[0], before[2], before[3]]);
  await page.locator('[data-testid="photo-tile"]').nth(3).dragTo(page.locator('[data-testid="photo-tile"]').nth(0), { sourcePosition: { x: 40, y: 40 }, targetPosition: { x: 40, y: 40 } });
  after = await tileOrder();
  assert.equal(after[0], before[3], '드래그 후 첫 사진이 바뀌어야 함');
  await page.getByLabel('사진 4 삭제').click();
  assert.equal(await page.locator('[data-testid="photo-tile"]').count(), 3);
  await page.getByTestId('photo-input').setInputFiles([files[2]]);
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="photo-tile"]').length === 4);
  await page.getByTestId('memo-3').fill('제일 맛있었던 메뉴');
});

await step('선택 입력: 유형·키워드·체험단', async () => {
  await page.getByText('선택 입력 (안 써도').click();
  await page.getByText('카페', { exact: true }).click();
  await page.getByText('맛집', { exact: true }).first().click();
  await page.getByTestId('add-kw').click();
  await page.getByTestId('kw-0').fill('강남역 맛집');
  await page.getByPlaceholder('예: 강남역 맛집').fill('강남역 맛집');
  await page.getByPlaceholder('예: 강남역 맛집').press('Enter');
  await page.getByTestId('experience').fill('고기가 촉촉했고 직원분이 구워주셨어요');
});

await step('API 키 없을 때 조사 요청 → 구체적인 오류 표시 (가짜 결과 없음)', async () => {
  await page.getByRole('button', { name: '🪜 단계별 확인' }).click();
  await tab('research');
  await page.getByRole('button', { name: /웹에서 조사/ }).click();
  await page.getByText('Claude API 키가 설정되지 않았어요. 서버 .env').waitFor({ timeout: 10000 });
  assert.equal(await page.locator('table.tbl input').count(), 0, '조사 결과 표가 생기면 안 됨');
});

await step('매장 정보 직접 입력 → 승인하면 사진 분석 탭으로', async () => {
  await page.getByRole('button', { name: /직접 입력할게요/ }).click();
  await page.locator('tr', { hasText: '전화번호' }).locator('input').fill('02-123-4567');
  await page.locator('tr', { hasText: '주차 가능 여부' }).locator('input').fill('건물 지하 주차 가능');
  // 미리보기에 바로 반영 (본문을 만들기 전에도)
  await page.waitForFunction(() => document.querySelector('[data-testid="phone-preview"]').innerText.includes('02-123-4567'));
  assert.ok((await page.getByTestId('phone-preview').innerText()).includes('건물 지하 주차 가능'));
  assert.ok((await page.locator('[data-testid="phone-preview"] img').count()) >= 4, '본문 전에도 사진이 보임');
  await page.getByTestId('approve').click();
  await page.getByText('2단계 · 사진 분석').waitFor();
  await page.getByRole('button', { name: /^🔍 사진 분석$/ }).waitFor();
});

// ── 이후는 AI 응답 스텁 (테스트 전용)
const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, usage: { model: 'claude-opus-5-5', input: 1000, output: 500, webSearches: 0 }, ...body }) });
let photoCalls = 0;
await page.route('**/api/health', (r) => r.fulfill(json({ configured: true, model: 'test-stub', webSearch: true, providers: { naverSearch: true, kakaoLocal: true, naverAd: true, openai: true } })));
let researchCalls = 0;
await page.route('**/api/research', async (r) => {
  researchCalls++;
  await new Promise((res) => setTimeout(res, 800));
  r.fulfill(json({ research: { exactName: { value: '원클릭식당', source: '네이버 지역 검색', confidence: '확인됨' }, roadAddress: { value: '서울 마포구 1', source: '네이버 지역 검색' }, phone: { value: '02-111-2222', source: '카카오' }, hours: { value: '11:00~22:00', source: '다이닝코드' }, category: '고깃집', region: { sigungu: '마포구', dong: '서교동', station: '홍대입구역' }, signatureMenus: [], features: [], sources: [], checkedAt: new Date().toISOString() } }));
});
await page.route('**/api/places', (r) => r.fulfill(json({ places: [{ provider: '네이버 지역 검색', name: '깨비식당 강남점', category: '한식>고기', phone: '02-999-0000', address: '', roadAddress: '서울 강남구 테헤란로 1', link: '', match: 1 }], errors: [], checkedAt: new Date().toISOString() })));
await page.route('**/api/keywords/volume', (r) => r.fulfill(json({ volumes: { '강남역맛집': { pc: 2400, mobile: 18100, total: 20500, approx: false } }, checkedAt: new Date().toISOString() })));
await page.route('**/api/photos/analyze', async (r) => {
  photoCalls++;
  const body = JSON.parse(r.request().postData());
  const cats = ['대표 이미지 후보', '매장 내부', '메뉴판', '주문한 음식'];
  r.fulfill(json({ photos: body.photos.map((_, i) => ({ number: i + 1, category: cats[i % 4], description: `사진 설명 ${i + 1}`, visibleText: i === 2 ? [{ text: '한우 39,000', certain: false }] : [], menuItems: i === 2 ? [{ name: '한우', price: '39,000원', origin: '국내산', note: '', certain: true }] : [], features: [], foodDetail: '', coverCandidate: i === 0, blurry: false, suggestedHeading: '' })) }));
});
await page.route('**/api/titles', (r) => r.fulfill(json({ result: { titles: ['강남역 맛집 깨비식당, 한우 데이트 코스?', '강남역 맛집 깨비식당 분위기 좋은 한우집', 'c', 'd', 'e'] } })));
await page.route('**/api/outline', (r) =>
  r.fulfill(json({ result: {
    sections: [
      { kind: 'intro', role: 'intro', major: false, emoji: '', heading: '도입부', description: '도입', photoNumbers: [1] },
      { kind: 'section', role: 'food', major: true, emoji: '🥩', heading: '메인 메뉴', description: '음식', photoNumbers: [4] },
      { kind: 'section', role: 'interior', major: true, emoji: '✨', heading: '차분한 내부 분위기', description: '인테리어', photoNumbers: [2, 3] },
    ],
    suggestedOrder: [2, 1, 3, 4], suggestedOrderReason: '내부 사진을 먼저', placeEmoji: '🥩',
    features: [{ emoji: '✨', text: '특징1' }, { emoji: '🍽️', text: '특징2' }, { emoji: '🏠', text: '특징3' }, { emoji: '🥂', text: '특징4' }, { emoji: '💡', text: '특징5' }],
    parkingLines: ['건물 지하 주차 가능'], reservationLines: ['네이버 예약 가능'],
  } })),
);
await page.route('**/api/body', (r) =>
  r.fulfill(json({ result: {
    sections: [
      { index: 0, paragraphs: [{ text: '안녕하세요~!\n오늘은 강남역 맛집으로 유명한 깨비식당을 다녀왔어요.', needsConfirm: false, confirmNote: '' }] },
      { index: 1, paragraphs: [{ text: '역에서 걸어서 3분 거리예요', needsConfirm: false, confirmNote: '' }] },
      { index: 2, paragraphs: [{ text: '매장 안쪽으로 들어가니 테이블마다 은은한 조명이 설치되어 있었는데 전체적으로 차분하면서도 깔끔한 분위기였어요', needsConfirm: false, confirmNote: '' }] },
      { index: 3, paragraphs: [{ text: '한우가 가지런히\n담겨 나왔어요\n가격은 39,000원이었어요', needsConfirm: true, confirmNote: '고기 맛 확인' }] },
    ],
    questions: [{ sectionIndex: 3, question: '고기 맛은 어땠나요?' }],
  } })),
);
await page.route('**/api/closing', (r) => r.fulfill(json({ result: { text: '강남역 맛집 찾으신다면\n한 번쯤 괜찮을 듯해요.', needsConfirm: false, confirmNote: '' } })));
await page.route('**/api/recommend', (r) => r.fulfill(json({ result: { items: ['데이트 장소 찾는 분', '✅ 한우 좋아하는 분'] } })));
await page.route('**/api/hashtags', (r) => r.fulfill(json({ result: { items: ['강남역 맛집', '#깨비식당', '깨비식당'] } })));
await page.route('**/api/section', (r) => {
  const gpt = JSON.parse(r.request().postData()).writer === 'gpt';
  r.fulfill(json({ writer: gpt ? 'gpt' : 'claude', result: { emoji: '✨', heading: '차분한 내부 분위기', paragraphs: [{ text: gpt ? 'GPT가 쓴 문단이에요' : '다시 쓴 문단이에요', needsConfirm: false, confirmNote: '' }] } }));
});
await page.route('**/api/openai/models', (r) => r.fulfill(json({ models: [{ id: 'gpt-test-new' }, { id: 'gpt-test-old' }] })));

await step('단계별: 사진 분석 → 제목 → 소제목 → 본문 → 총평까지 승인 진행', async () => {
  await page.getByRole('button', { name: /^🔍 사진 분석$/ }).click();
  await page.getByText('4/4').waitFor();
  await page.locator('.badge.warn', { hasText: '한우 39,000' }).waitFor({ timeout: 5000 });
  await page.getByTestId('approve').click();
  await page.getByRole('button', { name: /제목 생성/ }).click();
  await page.locator('input[name="title"]').first().waitFor();
  await page.getByTestId('approve').click();
  await page.getByRole('button', { name: /소제목 구성/ }).click();
  await page.getByText('AI 추천 사진 순서').waitFor();
  const orderBefore = await tileOrder().catch(() => null);
  await page.getByRole('button', { name: '지금 순서 유지' }).click();
  // 깨비 글 순서로 정렬: 도입부 → 📍 위치정보(자동 추가) → 내부 → 음식
  const heads = await page.locator('#outline .section-box input.grow').evaluateAll((els) => els.filter((e) => !e.placeholder).map((e) => e.value));
  assert.deepEqual(heads, ['도입부', '찾아가는 길과 주차 정보', '차분한 내부 분위기', '메인 메뉴'], JSON.stringify(heads));
  await page.getByTestId('approve').click();
  await page.getByRole('button', { name: '🔄 본문 작성' }).click();
  await page.locator('[data-testid="section"]').nth(3).waitFor();
  await page.getByTestId('approve').click();
  await page.getByRole('button', { name: '총평·추천·해시태그 한 번에 만들기' }).click();
  await page.getByText('#️⃣ 해시태그').waitFor();
  await page.getByTestId('approve').click();
  await page.getByText('7단계 · 최종 검수').waitFor();
  await page.getByText('🔍 최종 자동 검수').waitFor();
  void orderBefore;
});

await step('같은 사진은 다시 분석하지 않음 (캐시)', async () => {
  const before = photoCalls;
  await tab('photos');
  await page.getByRole('button', { name: /전체 다시 분석/ }).waitFor();
  assert.equal(photoCalls, before);
});

await step('후처리: 인사말 한 줄 문단·마침표 제거·줄바꿈·제목 특수기호 정리', async () => {
  await tab('edit');
  assert.equal(await page.getByTestId('para-0-0').inputValue(), '안녕하세요~!');
  const p01 = await page.getByTestId('para-0-1').inputValue();
  assert.ok(!p01.includes('.'), p01);
  assert.ok(p01.includes('강남역 맛집'), '키워드가 줄바꿈으로 쪼개지면 안 됨');
  const p1 = await page.getByTestId('para-2-0').inputValue();
  for (const l of p1.split('\n')) assert.ok([...l].length <= 16, `긴 줄: ${l}`);
  const title = await page.getByTestId('final-title').inputValue();
  assert.ok(!/[,?|]/.test(title), title);
  assert.ok(await page.getByText('📝 도입부 (실제 글처럼 소제목 없이 시작해요)').isVisible());
});

await step('키워드 현황 실시간 집계 + 글자 수', async () => {
  const row = page.getByTestId('kw-table').locator('tbody tr').first();
  const cells = await row.locator('td').allTextContents();
  assert.equal(cells[0], '강남역 맛집');
  assert.equal(cells[1], '4');
  assert.equal(cells[2], '1');
  assert.equal(cells[3], '부족');
  const para = page.getByTestId('para-2-0');
  await para.fill((await para.inputValue()) + '\n강남역 맛집 강남역 맛집');
  await page.waitForFunction(() => document.querySelector('[data-testid="kw-table"] tbody tr td:nth-child(3)').innerText === '3');
  assert.match(await page.getByTestId('count-table').innerText(), /본문 공백 제외\s+\d+자/);
});

await step('편집하면 미리보기에 실시간 반영 (제목·본문·소제목·장소 특징)', async () => {
  const preview = () => page.getByTestId('phone-preview').innerText();
  await page.getByTestId('final-title').fill('실시간 반영 확인 제목');
  assert.ok((await preview()).includes('실시간 반영 확인 제목'));
  const p1 = page.getByTestId('para-2-0');
  await p1.fill((await p1.inputValue()) + '\n방금 고친 문장이에요');
  assert.ok((await preview()).includes('방금 고친 문장이에요'));
  const heading = page.locator('[data-testid="section"]').nth(2).locator('input.grow').first();
  await heading.fill('바뀐 소제목');
  assert.ok((await preview()).includes('바뀐 소제목'));
  await page.locator('#info input.grow').first().fill('새로 쓴 장소 특징');
  assert.ok((await preview()).includes('새로 쓴 장소 특징'));
  // 🔄 미리보기에 반영 버튼 → 해당 부분 반짝 표시, 새로고침 버튼
  await page.getByTestId('sync-info').first().click();
  await page.locator('[data-testid="phone-preview"] [data-sec="info"].p-flash').waitFor({ timeout: 3000 });
  await page.getByTestId('sync-title').click();
  await page.locator('[data-testid="phone-preview"] [data-sec="title"].p-flash').waitFor({ timeout: 3000 });
  await page.getByTestId('preview-refresh').click();
  assert.ok((await preview()).includes('새로 쓴 장소 특징'));
});

await step('부분 재생성: 한 소제목만 바뀌고 나머지 유지', async () => {
  const s0 = await page.getByTestId('para-0-1').inputValue();
  const s2 = await page.getByTestId('para-3-0').inputValue();
  await page.locator('[data-testid="section"]').nth(2).getByRole('button', { name: /이 소제목만 다시 쓰기/ }).click();
  await page.waitForFunction(() => document.querySelector('[data-testid="para-2-0"]').value.includes('다시 쓴 문단이에요'));
  assert.equal(await page.getByTestId('para-0-1').inputValue(), s0);
  assert.equal(await page.getByTestId('para-3-0').inputValue(), s2);
  const cells = await page.getByTestId('kw-table').locator('tbody tr').first().locator('td').allTextContents();
  assert.equal(cells[2], '1', '재생성 후 키워드 재집계');
});

await step('글쓰기 AI: GPT 모델 고르기 → 단락 Claude·GPT 비교 → GPT 글 선택', async () => {
  const editUrl = page.url();
  await page.waitForTimeout(1000); // 자동 저장이 끝날 시간
  await page.goto(`${BASE}/#/settings`);
  await page.reload(); // 서버 상태(OpenAI 연결)를 다시 받아오기
  await page.getByTestId('gpt-models-load').click();
  await page.getByTestId('gpt-model').selectOption('gpt-test-new');
  await page.getByTestId('writer-gpt').check();
  await page.goto(editUrl);
  await page.getByTestId('para-2-0').waitFor();
  await page.getByTestId('compare-2').click();
  await page.getByTestId('compare-box').waitFor();
  const box = await page.getByTestId('compare-box').innerText();
  assert.ok(box.includes('다시 쓴 문단이에요') && box.includes('GPT가 쓴 문단이에요'), box);
  await page.getByTestId('pick-gpt').click();
  assert.equal(await page.getByTestId('para-2-0').inputValue(), 'GPT가 쓴 문단이에요');
  // 다시 Claude 로 돌려 두기 (뒤 테스트용)
  await page.goto(`${BASE}/#/settings`);
  await page.getByTestId('writer-claude').check();
  await page.goto(editUrl);
  await page.getByTestId('para-2-0').waitFor();
});

await step('고치자마자 다른 메뉴로 가도 저장됨', async () => {
  const editUrl = page.url();
  await page.getByTestId('final-title').fill('바로 떠나도 저장되는 제목');
  await page.getByRole('button', { name: /임시 저장 글/ }).click();
  await page.goto(editUrl);
  await page.getByTestId('final-title').waitFor();
  assert.equal(await page.getByTestId('final-title').inputValue(), '바로 떠나도 저장되는 제목');
});

await step('사진 순서 변경 → 사진 안내·미리보기 즉시 반영 (2장 묶기 포함)', async () => {
  const marker = () => page.locator('[data-testid="section"]').nth(3).locator('.marker').innerText();
  assert.equal(await marker(), '[사진 4 삽입]');
  await tab('input');
  await page.getByLabel('사진 4 앞으로').click();
  await tab('edit');
  await page.locator('[data-testid="section"]').first().waitFor();
  assert.equal(await marker(), '[사진 3 삽입]');
  const tiles = await page.locator('.phone img').evaluateAll((a) => a.map((i) => i.src));
  await tab('input');
  await page.locator('[data-testid="photo-tile"]').first().waitFor();
  const t = await tileOrder();
  await tab('edit');
  // 도입부 1장 → 내부 2장(한 줄에 나란히) → 메인 메뉴 1장
  assert.deepEqual(tiles.map((x) => t.indexOf(x) + 1), [1, 2, 4, 3]);
  assert.equal(await page.locator('.phone .p-row').nth(1).locator('img').count(), 2, '2장 나란히');
});

await step('사진 자리 편집: 2장 나란히 → 나누기 → 다시 합치기, 미리보기 반영', async () => {
  const pairRows = () => page.locator('.phone .p-row').evaluateAll((rows) => rows.map((r) => r.querySelectorAll('img').length));
  assert.deepEqual(await pairRows(), [1, 2, 1], '도입부 1장, 내부 2장 나란히, 음식 1장');
  await page.getByTestId('rows-2-split-0').click();
  assert.deepEqual(await pairRows(), [1, 1, 1, 1]);
  await page.getByTestId('rows-2-merge-1').click();
  assert.deepEqual(await pairRows(), [1, 2, 1]);
  const sticker = await page.locator('.phone .p-sticker-label').allInnerTexts();
  assert.ok(sticker.includes('위치정보') && sticker.includes('내부모습') && sticker.includes('상세정보'), JSON.stringify(sticker));
});

await step('미리보기: 구분선·스티커·지도 자리, PC 미리보기 전환', async () => {
  assert.ok((await page.locator('.phone .p-divider').count()) >= 4);
  assert.ok((await page.locator('.phone .p-sticker').count()) >= 4);
  await page.locator('.phone .p-map').waitFor();
  await page.getByRole('button', { name: '🖥️ PC' }).click();
  await page.getByTestId('pc-preview').waitFor();
  await page.getByRole('button', { name: '📱 모바일' }).click();
});

await step('최종 검수: 항목별 결과와 고치러 가기', async () => {
  await tab('preview');
  await page.getByTestId('qa-title').waitFor();
  assert.ok((await page.getByTestId('qa-confirm').innerText()).includes('확인 필요 문단 1개'));
  assert.ok((await page.getByTestId('qa-price').innerText()).includes('일치'), await page.getByTestId('qa-price').innerText());
  assert.ok((await page.getByTestId('qa-tags').innerText()).includes('2개'));
  await page.getByTestId('qa-kw').getByRole('button', { name: '고치러 가기' }).click();
  await page.getByTestId('kw-table').waitFor();
});

await step('전체 복사: 실제 글 구성, 마크다운·분석 내용 없이, 줄바꿈 유지', async () => {
  await tab('preview');
  await page.getByRole('button', { name: /전체 원고 복사/ }).click();
  await page.locator('.toast', { hasText: '복사했어요' }).waitFor();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  assert.ok(clip.startsWith('안녕하세요~!\n\n오늘은 강남역 맛집'), clip.slice(0, 80));
  assert.ok(!clip.includes('도입부'));
  assert.ok(clip.includes('📋 기본 정보'));
  assert.ok(clip.includes('📞 연락처: 02-123-4567'));
  assert.ok(clip.includes('🙋 이런 분들에게 추천합니다\n\n✅ 데이트 장소 찾는 분\n✅ 한우 좋아하는 분'));
  assert.ok(clip.trim().endsWith('서이추 환영해요 ♡'), clip.slice(-60));
  assert.ok(!clip.includes('#깨비식당'), '태그는 본문에 넣지 않음');
  assert.ok(!clip.includes('[사진') && !clip.includes('[구분선]'), '자리 안내는 기본 제외');
  assert.ok(!/\*\*|확인 필요 ·|confirmNote|사진 설명/.test(clip), '내부 분석 내용 제외');
  assert.ok(!/(요|다)\.$/m.test(clip), '마침표 없음');
});

await step('자동 저장 → 새로고침 후에도 유지, 작성 이력', async () => {
  await tab('edit');
  const p2 = page.getByTestId('para-3-0');
  await p2.fill((await p2.inputValue()).replace('담겨 나왔어요', '담겨 나왔구요 양도 넉넉했어요'));
  await page.getByRole('button', { name: /지금 상태 임시 저장/ }).click();
  await page.waitForTimeout(1200);
  await page.reload();
  await page.getByTestId('para-2-0').waitFor();
  assert.ok((await page.getByTestId('para-2-0').inputValue()).includes('GPT가 쓴 문단이에요'), '비교에서 고른 GPT 글이 저장돼 있어야 함');
  assert.ok((await page.locator('#versions').innerText()).includes('직접 임시 저장'));
});

await step('소제목 합치기: 음식 단락을 내부 단락에 합침 (사진·글 같이), AI로 자연스럽게 다시 쓰기', async () => {
  await page.getByTestId('tab-edit').click();
  assert.equal(await page.locator('[data-testid="section"]').count(), 4);
  await page.getByTestId('body-merge-3').click(); // 확인 창 2개(합치기, AI 다시 쓰기)는 자동으로 '확인'
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="section"]').length === 3);
  await page.waitForFunction(() => document.querySelector('[data-testid="para-2-0"]').value.includes('다시 쓴 문단이에요'));
  const rows = await page.locator('.phone .p-row').evaluateAll((r) => r.map((x) => x.querySelectorAll('img').length));
  assert.deepEqual(rows, [1, 2, 1], '합친 단락에 사진 3장 (2장 나란히 + 1장)');
  assert.equal(await page.locator('[data-testid="section"]').nth(2).locator('[data-testid="rows-2-row"]').count(), 2);
  // 직접 고친 문단 (스타일 학습 비교용)
  const p01 = page.getByTestId('para-0-1');
  await p01.fill((await p01.inputValue()) + '\n직접 덧붙인 문장이에요');
  await page.waitForTimeout(1000);
});

await step('원고 편집: 소제목에 사진 더 넣기(다른 소제목에서 옮겨오기)·새 사진 올려서 넣기·빼기', async () => {
  const imgs = (i) => page.locator('[data-testid="section"]').nth(i).locator('.photo-row-img').count();
  assert.equal(await imgs(1), 0, '위치정보는 사진 없음');
  assert.equal(await imgs(2), 3);
  await page.getByTestId('add-1-toggle').click();
  const fromOther = page.getByTestId('add-1-pick').filter({ hasNotText: '대표' }).first();
  await fromOther.click();
  assert.equal(await imgs(1), 1, '위치정보에 1장 들어감');
  assert.equal(await imgs(2), 2, '원래 있던 소제목에서는 빠짐');
  // 다시 원래 소제목으로
  await page.getByTestId('add-2-toggle').click();
  await page.getByTestId('add-2-pick').filter({ hasText: '📍' }).first().click();
  assert.equal(await imgs(1), 0);
  assert.equal(await imgs(2), 3);
  // 새 사진 올려서 바로 넣기 → 빼기
  await page.getByTestId('add-1-file').setInputFiles(files[1]);
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="section"]')[1].querySelectorAll('.photo-row-img').length === 1);
  await page.getByTestId('rows-1-row').getByLabel('사진 5 빼기').click();
  assert.equal(await imgs(1), 0);
});

await step('텍스트 파일 내보내기', async () => {
  await tab('preview');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /텍스트 파일/ }).click()]);
  const txt = fs.readFileSync(await dl.path(), 'utf8');
  assert.ok(txt.includes('📋 기본 정보') && txt.includes('안녕하세요~!') && txt.includes('#깨비식당'));
});

await step('상태 변경 → 작성 이력에서 검색', async () => {
  await page.getByTestId('status').selectOption('done');
  await page.waitForTimeout(1000);
  await page.goto(`${BASE}/#/history`);
  await page.getByTestId('post-row').first().waitFor();
  await page.getByPlaceholder(/매장명, 제목/).fill('깨비');
  assert.equal(await page.getByTestId('post-row').count(), 1);
  await page.getByPlaceholder(/매장명, 제목/).fill('없는가게');
  assert.equal(await page.getByTestId('post-row').count(), 0);
});

await step('대시보드: API 비용 추정 표시', async () => {
  await page.goto(`${BASE}/#/dashboard`);
  await page.getByText('전체 API 비용(추정)').waitFor();
  await page.waitForFunction(() => !document.querySelectorAll('.stat')[3]?.innerText.includes('$0.000'), null, { timeout: 5000 });
});

await step('추가 API: 네이버·카카오 장소 확인 → 정보 채우기, 월간 검색량', async () => {
  await page.goto(`${BASE}/#/dashboard`);
  await page.getByRole('button', { name: /매장 정보 조사/ }).click();
  await page.getByTestId('places-run').click();
  await page.getByTestId('places-table').waitFor();
  await page.getByRole('button', { name: '이 정보로 채우기' }).click();
  assert.equal(await page.locator('tr', { hasText: '전화번호' }).locator('input').inputValue(), '02-999-0000');
  await page.getByTestId('tab-edit').click();
  await page.getByTestId('volume-run').click();
  await page.getByTestId('volume-table').waitFor();
  assert.match(await page.getByTestId('volume-table').innerText(), /강남역 맛집\s+필수 키워드\s+2,400\s+18,100\s+20,500/);
});

await step('원클릭: 매장 조사·사진 분석 동시 진행 → 미리보기, 같은 매장은 다시 조사 안 함', async () => {
  await page.goto(`${BASE}/#/dashboard`);
  await page.getByTestId('dash-new').click();
  await page.getByTestId('input-name').fill('원클릭식당');
  await page.getByTestId('input-address').fill('서울 마포구 1');
  await page.getByTestId('photo-input').setInputFiles([files[1]]);
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="photo-tile"]').length === 1);
  await page.getByTestId('oneclick').click();
  await page.getByText('🔍 최종 자동 검수').waitFor({ timeout: 30000 });
  assert.equal(researchCalls, 1);
  await page.getByTestId('tab-research').click();
  assert.equal(await page.locator('tr', { hasText: '전화번호' }).locator('input').inputValue(), '02-111-2222');
  // 같은 매장으로 새 글 → 원클릭 → 저장된 조사 결과 사용
  await page.goto(`${BASE}/#/dashboard`);
  await page.getByTestId('dash-new').click();
  await page.getByTestId('input-name').fill('원클릭식당');
  await page.getByTestId('input-address').fill('서울 마포구 1');
  await page.getByTestId('photo-input').setInputFiles([files[1]]);
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="photo-tile"]').length === 1);
  await page.getByTestId('oneclick').click();
  await page.getByText('🔍 최종 자동 검수').waitFor({ timeout: 30000 });
  assert.equal(researchCalls, 1, '7일 안에 조사한 매장은 다시 조사하지 않음');
});

await step('스타일 관리: 분석 반영 안내·디자인 프리셋·원고 등록·수정 비교', async () => {
  await page.goto(`${BASE}/#/style`);
  await page.getByText('깨비 맛집 글 9개').first().waitFor();
  await page.getByText('🖌️ 디자인 프리셋').waitFor();
  await page.getByTestId('ref-text').fill('🏠 찾아가기 편했던 위치\n\n안녕하세요~!\n오늘은 분위기가 예쁜\n식당을 소개해 보려고 해요\n\n매장 안쪽으로 들어가니\n조명이 은은했구요');
  await page.getByRole('button', { name: '＋ 원고 등록' }).click();
  await page.getByText('분석한 원고').waitFor();
  assert.ok(await page.locator('.diff').first().isVisible(), '직접 고친 문단 비교가 보여야 함');
});

await step('키워드 검사 페이지: 붙여넣은 원고 검사', async () => {
  await page.goto(`${BASE}/#/keywords`);
  await page.getByTestId('kw-text').fill('강남 맛집 좋았답니다\n강남맛집');
  await page.getByTestId('kw-list').fill('강남 맛집');
  assert.match(await page.getByTestId('kw-check').innerText(), /강남 맛집\s+2회/);
  assert.ok(await page.getByText('사용하지 않는 표현: 답니다').isVisible());
});

await step('사이드바 "포스팅 미리보기" → 작업 중인 글의 미리보기 탭', async () => {
  await page.goto(`${BASE}/#/dashboard`);
  await page.getByRole('button', { name: /포스팅 미리보기/ }).click();
  await page.getByText('🔍 최종 자동 검수').waitFor();
});

await step('모바일 화면: 사이드바 메뉴 + 가로 스크롤 없음', async () => {
  const m = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mp = await m.newPage();
  await mp.goto(`${BASE}/#/drafts`);
  await mp.getByLabel('메뉴 열기').click();
  await mp.getByRole('button', { name: /블로그 스타일 관리/ }).click();
  await mp.getByRole('heading', { name: /블로그 스타일 관리/ }).waitFor();
  if (process.env.SHOT_DIR) await mp.screenshot({ path: path.join(process.env.SHOT_DIR, 'mobile-style.png') });
  const overflow = await mp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert.equal(overflow, false, '가로 스크롤 없어야 함');
  await m.close();
});

if (process.env.SHOT_DIR) {
  await page.goto(`${BASE}/#/dashboard`);
  await page.getByRole('button', { name: /포스팅 미리보기/ }).click();
  await page.getByText('🔍 최종 자동 검수').waitFor();
  await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'preview-tab.png') });
  await page.getByTestId('tab-edit').click();
  await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'edit-tab.png') });
}

await step('페이지 런타임 오류 없음', async () => {
  assert.deepEqual(pageErrors, []);
});

await browser.close();
server.kill();
const failed = results.filter((r) => r[0] === '❌');
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);
