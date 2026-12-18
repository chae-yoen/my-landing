// 클라우드 버전 화면 테스트: 로그인 → 글 쓰기 → 다른 기기에서 보임 → 공유 링크(로그인 없이)
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const PORT = 5321;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-e2ecloud-'));
const server = spawn('node', ['server/index.js'], { env: { ...process.env, ANTHROPIC_API_KEY: '', PORT: String(PORT), CLOUD: '1', DATA_DIR: DATA, USERS: '깨비:pw1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 60 && !log.includes('블로그 메이트'); i++) await new Promise((r) => setTimeout(r, 250));

const results = [];
const step = async (name, fn) => {
  try {
    await fn();
    results.push(true);
    console.log('✅', name);
  } catch (e) {
    results.push(false);
    console.log('❌', name, '\n   ', e.message.split('\n').slice(0, 3).join('\n    '));
  }
};
const browser = await chromium.launch();
const errors = [];
const laptop = await browser.newContext({ viewport: { width: 1300, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
const page = await laptop.newPage();
page.on('pageerror', (e) => errors.push(e.message));
let shareUrl = '';

await step('로그인 화면 → 틀린 비밀번호 거절 → 로그인', async () => {
  await page.goto(BASE);
  await page.getByTestId('login-password').waitFor();
  await page.getByTestId('login-password').fill('nope');
  await page.getByTestId('login-submit').click();
  await page.getByText('이름이나 비밀번호가 맞지 않아요').waitFor();
  await page.getByTestId('login-password').fill('pw1');
  await page.getByTestId('login-submit').click();
  await page.getByRole('heading', { name: /대시보드/ }).waitFor();
  await page.getByText('👤 깨비').waitFor();
});

await step('글 쓰기 → 서버에 자동 저장', async () => {
  await page.getByTestId('dash-new').click();
  await page.getByTestId('input-name').fill('골드참치');
  await page.getByTestId('input-address').fill('서울 강동구 양재대로 1500');
  await page.waitForTimeout(1500);
  const files = fs.readdirSync(path.join(DATA, 'users', '깨비', 'posts'));
  assert.equal(files.length, 1);
  assert.match(fs.readFileSync(path.join(DATA, 'users', '깨비', 'posts', files[0]), 'utf8'), /골드참치/);
});

await step('다른 기기(폰)에서 로그인하면 같은 글이 보임', async () => {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const pp = await phone.newPage();
  await pp.goto(`${BASE}/#/drafts`);
  await pp.getByTestId('login-password').fill('pw1');
  await pp.getByTestId('login-submit').click();
  await pp.getByText('골드참치').first().waitFor();
  await phone.close();
});

await step('공유 링크 만들기 → 로그인 없이 미리보기', async () => {
  await page.getByTestId('tab-preview').click();
  await page.getByTestId('share-create').click();
  shareUrl = await page.getByTestId('share-url').inputValue();
  assert.match(shareUrl, /\/share\/[\w-]{12,}$/);
  assert.ok(await page.getByText('깨비 PC에서 켠 버전').isVisible(), '클라우드에서는 네이버 자동 입력 대신 안내');
  const guest = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
  const gp = await guest.newPage();
  gp.on('pageerror', (e) => errors.push(e.message));
  await gp.goto(shareUrl);
  await gp.getByText('깨비의 블로그 원고 미리보기').waitFor();
  await gp.getByTestId('phone-preview').waitFor();
  assert.equal(await gp.getByTestId('login-password').count(), 0);
  await guest.close();
});

await step('공유 취소하면 링크가 안 열림', async () => {
  await page.getByRole('button', { name: '공유 취소' }).click();
  await page.getByTestId('share-create').waitFor();
  const gp = await (await browser.newContext()).newPage();
  await gp.goto(shareUrl);
  await gp.getByText('공유가 취소됐거나 없는 링크예요').waitFor();
});

await step('페이지 런타임 오류 없음', async () => assert.deepEqual(errors, []));
await browser.close();
server.kill();
console.log(`\n${results.filter(Boolean).length}/${results.length} 통과`);
process.exit(results.every(Boolean) ? 0 : 1);
