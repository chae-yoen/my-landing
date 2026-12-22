// 클라우드 버전 화면 테스트: 로그인 → 글 쓰기 → 다른 기기에서 보임 → 공유 링크(로그인 없이)
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import http from 'node:http';

// 가짜 네이버 글쓰기 화면 (스마트에디터 구조 흉내: iframe mainFrame 안에 에디터, 붙여넣기 이벤트로 글·사진 받기)
// 실제 네이버 에디터가 같은 방식으로 받는지는 이 테스트로 검증되지 않아요. 북마크↔블로그 메이트 연결과 넣는 순서만 확인해요.
const fakeEditor = `<!doctype html><meta charset="utf-8"><body>
<div class="se-content">
 <button class="se-insert-horizontal-line-default-toolbar-button">구분선</button>
 <button id="save">저장</button>
 <div class="se-components-wrap"></div>
 <div class="se-popup-button-cancel">취소</div>
</div>
<script>
 // 진단 정보로 확인한 실제 에디터 동작 흉내:
 //  - 문서는 components 모델(documentTitle/text/image/horizontalLine)로 관리, SmartEditor._editors.blogpc001 에 getDocumentData/setDocumentData/setDocumentTitle
 //  - 사진 붙여넣기는 이벤트가 온 자리 뒤에 image 컴포넌트로 들어감 (제목에 붙이면 제목 배경)
 //  - 본문 글자 붙여넣기 이벤트는 무시됨 (실제로 실패했음)
 const wrap = document.querySelector('.se-components-wrap');
 let n = 0; const id = () => 'SE-' + (++n);
 const textComp = (t) => ({ id: id(), layout: 'default', value: [{ id: id(), nodes: [{ id: id(), value: t, '@ctype': 'textNode' }], '@ctype': 'paragraph' }], '@ctype': 'text' });
 let model = [{ id: id(), layout: 'default', title: [{ id: id(), nodes: [{ id: id(), value: '', '@ctype': 'textNode' }], '@ctype': 'paragraph' }], subTitle: null, align: 'left', '@ctype': 'documentTitle' }, textComp('')];
 const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;');
 function render() {
   wrap.innerHTML = '';
   for (const c of model) {
     const el = document.createElement('div'); el.dataset.id = c.id;
     if (c['@ctype'] === 'documentTitle') { el.className = 'se-component se-documentTitle'; el.innerHTML = '<p class="se-text-paragraph">' + esc(c.title[0].nodes.map((x) => x.value).join('')) + '</p>'; }
     else if (c['@ctype'] === 'text') { el.className = 'se-component se-text'; el.innerHTML = c.value.map((p) => '<p class="se-text-paragraph" style="text-align:' + ((p.style && p.style.align) || 'left') + '">' + (p.nodes.map((x) => (x.style && x.style.bold ? '<b>' + esc(x.value) + '</b>' : esc(x.value))).join('') || '<br>') + '</p>').join(''); }
     else if (c['@ctype'] === 'image') { el.className = 'se-component se-image'; el.innerHTML = '<div class="se-component-content' + (c.contentMode === 'extend' ? ' se-component-content-extend' : '') + '"><img class="se-image-resource"></div>'; el.querySelector('img').alt = c.fileName; }
     else if (c['@ctype'] === 'imageStrip') { el.className = 'se-component se-imageStrip se-imageStrip' + c.images.length; el.innerHTML = '<div class="se-component-content' + (c.contentMode === 'extend' ? ' se-component-content-extend' : '') + '">' + c.images.map(() => '<img class="se-image-resource">').join('') + '</div>'; el.querySelectorAll('img').forEach((im, k) => (im.alt = c.images[k].fileName)); }
     else if (c['@ctype'] === 'horizontalLine') { el.className = 'se-component se-horizontalLine se-l-' + c.layout; el.innerHTML = '<div class="se-section se-section-horizontalLine' + (c.align === 'center' ? ' se-section-align-center' : ' se-section-align-left') + '"><hr></div>'; }
     wrap.appendChild(el);
   }
 }
 render();
 window.SmartEditor = { _editors: { blogpc001: {
   getDocumentData: () => JSON.parse(JSON.stringify({ document: { version: '2.8.0', components: model }, documentId: '' })),
   setDocumentData: (d) => { model = JSON.parse(JSON.stringify(d.document.components)); render(); },
   setDocumentTitle: (t) => { model[0].title[0].nodes[0].value = t; render(); },
   focusFirstText: () => {},
 } } };
 document.querySelector('.se-popup-button-cancel').onclick = (e) => e.target.remove();
 document.getElementById('save').onclick = () => { window.__saved = true; };
 document.querySelector('.se-insert-horizontal-line-default-toolbar-button').onclick = () => { model.push({ id: id(), layout: 'default', '@ctype': 'horizontalLine' }, textComp('')); render(); };
 document.addEventListener('paste', (e) => {
   e.preventDefault();
   const files = [...e.clipboardData.files];
   if (!files.length) return; // 글자 붙여넣기는 무시
   const comp = e.target.closest && e.target.closest('.se-component');
   if (comp && comp.classList.contains('se-documentTitle')) { window.__cover = files[0].name; return; }
   let at = comp ? model.findIndex((c) => c.id === comp.dataset.id) : model.length - 1;
   setTimeout(() => {
     for (const f of files) model.splice(++at, 0, { id: id(), layout: 'default', src: 'blob:x', internalResource: true, fileName: f.name, '@ctype': 'image' });
     model.splice(++at, 0, textComp(''));
     render();
   }, 200);
 }, true);
</script>`;
const naverSrv = http.createServer((req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8');
  if (req.url.startsWith('/editor')) return res.end(fakeEditor);
  res.end('<iframe id="mainFrame" name="mainFrame" src="/editor" style="width:900px;height:700px"></iframe>');
});
await new Promise((r) => naverSrv.listen(0, '127.0.0.1', r));
const NAVER = `http://127.0.0.1:${naverSrv.address().port}`;

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const PORT = 5321;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-e2ecloud-'));
const server = spawn('node', ['server/index.js'], { env: { ...process.env, ANTHROPIC_API_KEY: '', PORT: String(PORT), CLOUD: '1', DATA_DIR: DATA, USERS: '깨비:pw1', NAVER_BASE_URL: NAVER }, stdio: ['ignore', 'pipe', 'pipe'] });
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
  assert.ok(await page.getByTestId('naver-bridge-start').isVisible(), '클라우드에서는 북마크 방식 자동입력');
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

await step('클라우드: 네이버 자동입력 시작 → 북마크 클릭 → 제목·본문·구분선·사진이 들어감', async () => {
  // 원고를 채운 글로 바꿔 저장 (AI 없이)
  const px = 'data:image/jpeg;base64,' + fs.readFileSync(new URL('./fixtures/pixel.jpg', import.meta.url)).toString('base64');
  const id = await page.evaluate(async () => (await (await fetch('/api/store/posts')).json()).posts[0].id);
  await page.evaluate(async ({ id, px }) => {
    const { post } = await (await fetch(`/api/store/posts/${id}`)).json();
    Object.assign(post, {
      title: '천호역 맛집 골드참치',
      photos: [{ id: 'a', name: 'a.jpg', dataUrl: px }, { id: 'b', name: 'b.jpg', dataUrl: px }, { id: 'c', name: 'c.jpg', dataUrl: px }],
      sections: [
        { id: 's0', kind: 'intro', emoji: '', heading: '도입부', photoIds: ['a'], paragraphs: [{ id: 'p0', text: '안녕하세요~!\n오늘은 골드참치' }] },
        { id: 's1', kind: 'section', role: 'food', major: true, emoji: '🍣', heading: '두툼했던 참치 코스', photoIds: ['b', 'c'], photoRows: [['b', 'c']], paragraphs: [{ id: 'p1', text: '참치가 정말\n두툼했구요' }] },
      ],
    });
    await fetch(`/api/store/posts/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ post }) });
  }, { id, px });
  await page.reload();
  await page.getByTestId('tab-preview').click();
  const href = await page.getByTestId('naver-bookmarklet').getAttribute('href');
  assert.match(href, /^javascript:/);
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByTestId('naver-bridge-start').click()]);
  await popup.waitForLoadState();
  await popup.frame({ name: 'mainFrame' }).waitForSelector('.se-components-wrap');
  popup.on('pageerror', (e) => errors.push('네이버 탭: ' + e.message));
  // 북마크 클릭 = 주소의 코드를 그 탭에서 실행
  await popup.evaluate(decodeURIComponent(href.slice('javascript:'.length)));
  await page.getByTestId('naver-bridge-status').getByText('다 넣었어요').waitFor({ timeout: 15000 });
  const f = popup.frame({ name: 'mainFrame' });
  assert.equal((await f.locator('.se-documentTitle').innerText()).trim(), '천호역 맛집 골드참치');
  const seq = await f.locator('.se-components-wrap').evaluate((w) => {
    const out = [];
    const walk = (n) => { for (const c of n.childNodes) { if (c.nodeName === 'IMG') out.push(`[${c.alt}]`); else if (c.nodeName === 'HR') out.push('---'); else if (c.nodeType === 3 && c.textContent.trim()) out.push(c.textContent.trim()); else walk(c); } };
    walk(w);
    return out.join('|');
  });
  assert.match(seq, /^천호역 맛집 골드참치\|\[a\.jpg\]\|안녕하세요~!.*---.*\[b\.jpg\]\|\[c\.jpg\]\|🍣 두툼했던 참치 코스\|참치가 정말\|두툼했구요/, seq);
  assert.ok(await f.locator('.se-horizontalLine.se-l-line2').count() >= 1, '구분선 모양 line2');
  assert.equal(await f.locator('.se-horizontalLine .se-section-align-center').count(), await f.locator('.se-horizontalLine').count(), '구분선 모두 가운데 정렬');
  assert.equal(await f.locator('.se-imageStrip2').count(), 1, 'b·c 사진 2장 나란히');
  assert.equal(await f.locator('.se-component-content-extend').count(), 2, '사진 모두 옆트임 (대표 1 + 나란히 1)');
  // 사진 다음 글은 빈 줄 2개 뒤 소제목, 사진 앞 글은 빈 줄 2개로 끝남
  const gaps = await f.locator('.se-components-wrap').evaluate((w) => {
    const comps = [...w.children];
    const out = [];
    comps.forEach((c, i) => {
      if (!c.classList.contains('se-text')) return;
      const ps = [...c.querySelectorAll('p')].map((p) => p.textContent.trim());
      const lead = ps.findIndex((t) => t);
      const trail = [...ps].reverse().findIndex((t) => t);
      if (lead < 0) return;
      out.push({ prev: comps[i - 1]?.className.split(' ')[1], next: comps[i + 1]?.className.split(' ')[1], lead, trail, first: ps[lead] });
    });
    return out;
  });
  const head = gaps.find((g) => g.first.includes('두툼했던 참치 코스'));
  assert.equal(head.prev, 'se-imageStrip');
  assert.equal(head.lead, 2, JSON.stringify(gaps));
  const intro = gaps.find((g) => g.first.includes('안녕하세요'));
  assert.equal(intro.prev, 'se-image');
  assert.equal(intro.lead, 2, JSON.stringify(gaps));
  assert.ok(await f.locator('.se-text b', { hasText: '두툼했던 참치 코스' }).count(), '소제목 굵게');
  assert.equal(await f.locator('.se-text-paragraph[style*="center"]', { hasText: '두툼했구요' }).count(), 1, '가운데 정렬');
  assert.equal(await f.evaluate(() => window.__saved), true, '임시저장 눌러야 함');
  assert.equal(await f.evaluate(() => window.__cover || ''), '', '사진이 제목 배경으로 들어가면 안 됨');
  assert.equal(await f.locator('.se-popup-button-cancel').count(), 0, '이어쓰기 팝업 닫기');
  await page.getByTestId('naver-report').getByText('사진: 3장 / 3장').waitFor();
  await popup.close();
});

await step('네이버 탭을 따로 열어둔 경우: 자동입력 데이터 복사 → 북마크가 클립보드에서 읽음', async () => {
  const href = await page.getByTestId('naver-bookmarklet').getAttribute('href');
  await page.getByRole('button', { name: /자동입력 데이터 복사/ }).click();
  const tab = await laptop.newPage();
  await tab.goto(NAVER);
  await tab.frame({ name: 'mainFrame' }).waitForSelector('.se-components-wrap');
  await tab.evaluate(decodeURIComponent(href.slice('javascript:'.length)));
  const f = tab.frame({ name: 'mainFrame' });
  await f.locator('.se-image-resource').nth(2).waitFor({ timeout: 15000 });
  assert.equal((await f.locator('.se-documentTitle').innerText()).trim(), '천호역 맛집 골드참치');
  await tab.getByText('다 넣었어요!').waitFor();
  await tab.close();
});

let savedHref = '';
await step('북마크 설치 확인: 블로그 메이트 화면에서 북마크 누르면 "설치 완료"', async () => {
  savedHref = await page.getByTestId('naver-bookmarklet').getAttribute('href');
  assert.ok(savedHref.length < 600, '짧은 불러오기 북마크');
  page.once('dialog', (d) => d.accept());
  await page.evaluate(decodeURIComponent(savedHref.slice('javascript:'.length)));
  await page.getByText('북마크 설치 확인됨').waitFor();
  assert.equal(await page.getByTestId('naver-install-guide').count(), 0);
});

await step('🧪 연습으로 먼저 해보기 → 연습 글·구분선·사진 들어가고 성공 표시 (임시저장 안 함)', async () => {
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByTestId('naver-practice').click()]);
  await popup.waitForLoadState();
  await popup.frame({ name: 'mainFrame' }).waitForSelector('.se-components-wrap');
  await popup.evaluate(decodeURIComponent(savedHref.slice('javascript:'.length)));
  await page.getByTestId('naver-practice-report').getByText('연습 성공').waitFor({ timeout: 15000 });
  const f = popup.frame({ name: 'mainFrame' });
  assert.equal((await f.locator('.se-documentTitle').innerText()).trim(), '[연습] 깨비 자동입력 테스트');
  assert.equal(await f.locator('.se-image-resource').count(), 1);
  assert.notEqual(await f.evaluate(() => window.__saved), true, '연습은 임시저장 안 함');
  await popup.close();
});

await step('페이지 런타임 오류 없음', async () => assert.deepEqual(errors, []));
await browser.close();
server.kill();
naverSrv.close();
console.log(`\n${results.filter(Boolean).length}/${results.length} 통과`);
process.exit(results.every(Boolean) ? 0 : 1);
