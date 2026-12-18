// 네이버 블로그 글쓰기 자동화 (깨비 PC에서 실제 크롬/엣지 창을 띄워 조작)
// - 비밀번호를 저장하지 않음: 처음 한 번 열린 창에서 사용자가 직접 로그인 → 로그인 상태는 전용 프로필 폴더에 유지
// - 캡차/보안 우회 기능 없음
// - 제목·본문·사진만 넣고 '발행'은 사용자가 확인 후 직접 누름
//
// ⚠️ 네이버 스마트에디터 화면 구조(선택자)는 네이버가 바꾸면 달라질 수 있어요.
//    실패하면 사용자 폴더 .ggaebi-blog-mate/naver-debug.png 에 화면을 저장하니 그걸 보고 선택자를 고쳐요.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SEL = {
  frame: 'mainFrame',
  editorReady: ['.se-content', '.se-components-wrap', '.se-documentTitle'],
  popupCancel: ['.se-popup-button-cancel', 'button.se-popup-button-cancel'],
  helpClose: ['.se-help-panel-close-button', 'button.se-help-panel-close-button'],
  title: ['.se-documentTitle .se-text-paragraph', '.se-title-text .se-text-paragraph', '.se-documentTitle'],
  body: ['.se-components-wrap .se-component.se-text .se-text-paragraph', '.se-section-text .se-text-paragraph'],
  content: ['.se-components-wrap', '.se-content'],
  imageButton: ['button.se-image-toolbar-button', 'button[data-name="image"]', '.se-toolbar-item-image button'],
  images: '.se-components-wrap .se-image-resource, .se-components-wrap .se-module-image img',
  dividerButton: ['button.se-insert-horizontal-line-default-toolbar-button', 'button[data-name="horizontal-line"]', 'button.se-horizontal-line-toolbar-button', 'button.se-insert-menu-button-horizontalLine'],
  dividers: '.se-components-wrap .se-component.se-horizontalLine, .se-components-wrap hr',
};

export const profileDir = () => process.env.NAVER_PROFILE_DIR || path.join(os.homedir(), '.ggaebi-blog-mate', 'naver-profile');

let ctx = null;
let busy = false;
let status = { state: 'idle', message: '' };
export const getStatus = () => status;
export const _context = () => ctx; // 테스트용
const setStatus = (state, message) => {
  status = { state, message, at: new Date().toISOString() };
  console.log(`[네이버] ${message}`);
};

export class PublishError extends Error {
  constructor(message, step) {
    super(message);
    this.step = step;
  }
}

async function getContext(root) {
  if (ctx) {
    try {
      ctx.pages();
      return ctx;
    } catch {
      ctx = null;
    }
  }
  let chromium;
  try {
    ({ chromium } = await import('playwright-core'));
  } catch {
    throw new PublishError('playwright-core 가 설치되지 않았어요. blog-mate 폴더에서 npm install 을 다시 실행해 주세요', 'setup');
  }
  // 앱 폴더 밖(사용자 홈)에 둬야 개발 서버 파일 감시와 OneDrive 동기화에 걸리지 않음
  const userDataDir = profileDir();
  fs.mkdirSync(userDataDir, { recursive: true });
  const base = { headless: false, viewport: null, args: ['--start-maximized'], permissions: ['clipboard-read', 'clipboard-write'] };
  const tries = process.env.NAVER_BROWSER_PATH ? [{ executablePath: process.env.NAVER_BROWSER_PATH }] : [{ channel: 'chrome' }, { channel: 'msedge' }];
  const errors = [];
  for (const t of tries) {
    try {
      ctx = await chromium.launchPersistentContext(userDataDir, { ...base, ...t });
      ctx.on('close', () => (ctx = null));
      return ctx;
    } catch (e) {
      errors.push(`${t.channel || t.executablePath}: ${e.message.split('\n')[0]}`);
    }
  }
  throw new PublishError(`크롬이나 엣지 브라우저를 실행하지 못했어요. 크롬을 설치하거나 .env 에 NAVER_BROWSER_PATH 를 지정해 주세요 (${errors.join(' / ')})`, 'browser');
}

async function first(frame, selectors, { timeout = 15000, state = 'visible' } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const s of selectors) {
      const loc = frame.locator(s).first();
      if (await loc.count().catch(() => 0)) {
        if (state !== 'visible' || (await loc.isVisible().catch(() => false))) return loc;
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return null;
}

async function editorFrame(page) {
  for (let i = 0; i < 40; i++) {
    const f = page.frame({ name: SEL.frame });
    if (f && (await first(f, SEL.editorReady, { timeout: 500, state: 'attached' }))) return f;
    if (await first(page.mainFrame(), SEL.editorReady, { timeout: 500, state: 'attached' })) return page.mainFrame();
    await page.waitForTimeout(500);
  }
  return null;
}

async function waitForLogin(page, writeUrl) {
  const isLogin = () => /nid\.naver\.com/.test(page.url());
  if (!isLogin()) return;
  setStatus('login', '열린 창에서 네이버에 로그인해 주세요 (최대 5분 기다려요)');
  const deadline = Date.now() + 5 * 60 * 1000;
  while (Date.now() < deadline) {
    await page.waitForTimeout(1500);
    if (!isLogin() && /naver\.com/.test(page.url())) {
      await page.goto(writeUrl, { waitUntil: 'domcontentloaded' });
      return;
    }
  }
  throw new PublishError('5분 안에 로그인이 확인되지 않았어요. 다시 시도해 주세요', 'login');
}

async function contentLength(frame) {
  const c = await first(frame, SEL.content, { timeout: 1000, state: 'attached' });
  return c ? (await c.innerText().catch(() => '')).replace(/\s/g, '').length : 0;
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const toHtml = (text) => text.split('\n').map((l) => (l.trim() ? `<p>${esc(l)}</p>` : '<p><br></p>')).join('');

/** 텍스트 넣기: ① 실제 붙여넣기 → ② 붙여넣기 이벤트 → ③ 한 줄씩 입력 순서로 시도 */
async function insertText(page, frame, text, htmlIn) {
  const htmlOut = htmlIn || toHtml(text);
  const before = await contentLength(frame);
  const expect = text.replace(/\s/g, '').length;
  const ok = async () => (await contentLength(frame)) - before >= Math.min(expect, 10) * 0.8;
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  try {
    await frame.evaluate(async ({ text, html }) => {
      await navigator.clipboard.write([
        new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) }),
      ]);
    }, { text, html: htmlOut });
    await page.keyboard.press(`${mod}+V`);
    await page.waitForTimeout(800);
    if (await ok()) return 'paste';
  } catch {
    /* 다음 방법 */
  }
  try {
    await frame.evaluate(({ text, html }) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      dt.setData('text/html', html);
      const target = document.activeElement || document.body;
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, { text, html: htmlOut });
    await page.waitForTimeout(800);
    if (await ok()) return 'paste-event';
  } catch {
    /* 다음 방법 */
  }
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]) await page.keyboard.insertText(lines[i]);
    if (i < lines.length - 1) await page.keyboard.press('Enter');
  }
  await page.waitForTimeout(300);
  return 'typing';
}

/** 구분선: 에디터 도구 버튼으로 넣고, 실제로 들어갔는지 개수로 확인 */
async function insertDivider(page, frame) {
  const before = await frame.locator(SEL.dividers).count();
  let btn = await first(frame, SEL.dividerButton, { timeout: 1500 });
  if (!btn) {
    const byName = frame.getByRole('button', { name: /구분선/ }).first();
    if (await byName.count().catch(() => 0)) btn = byName;
  }
  if (!btn) return false;
  await btn.click().catch(() => {});
  await page.waitForTimeout(500);
  const ok = (await frame.locator(SEL.dividers).count()) > before;
  if (ok) await page.keyboard.press('Enter').catch(() => {});
  return ok;
}

/** 넣은 뒤 에디터 내용을 다시 읽어서 서식이 얼마나 유지됐는지 확인 */
async function readBack(frame) {
  return frame
    .evaluate((imgSel) => {
      const wrap = document.querySelector('.se-components-wrap') || document.body;
      const paras = [...wrap.querySelectorAll('.se-text-paragraph, p')].filter((p) => p.textContent.trim());
      const centered = paras.filter((p) => /align-center/.test(p.className) || getComputedStyle(p).textAlign === 'center').length;
      const bold = wrap.querySelectorAll('b, strong, .se-bold, [style*="font-weight: bold"], [style*="font-weight:bold"]').length;
      const dividers = wrap.querySelectorAll('.se-component.se-horizontalLine, hr').length;
      const images = document.querySelectorAll(imgSel).length;
      return { paragraphs: paras.length, centered, bold, dividers, images };
    }, SEL.images)
    .catch(() => null);
}

/** 임시저장 버튼 누르기 (발행 아님) */
async function saveDraft(page, frame) {
  for (const f of [frame, page.mainFrame()]) {
    const btn = f.getByRole('button', { name: /^저장/ }).first();
    if (await btn.count().catch(() => 0)) {
      await btn.click().catch(() => {});
      await page.waitForTimeout(1500);
      return true;
    }
  }
  return false;
}

async function insertPhotos(page, frame, files) {
  const btn = await first(frame, SEL.imageButton, { timeout: 5000 });
  if (!btn) throw new PublishError('사진 추가 버튼을 찾지 못했어요', 'photo-button');
  const before = await frame.locator(SEL.images).count();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 10000 }), btn.click()]);
  await chooser.setFiles(files);
  // 여러 장일 때 나오는 배치 선택 팝업 → '개별사진'
  const single = frame.getByText('개별사진', { exact: true }).first();
  if (await single.isVisible({ timeout: 3000 }).catch(() => false)) await single.click();
  const deadline = Date.now() + 30000 + files.length * 8000;
  while (Date.now() < deadline) {
    if ((await frame.locator(SEL.images).count()) >= before + files.length) break;
    await page.waitForTimeout(700);
  }
  await page.waitForTimeout(800);
  // 사진 다음 줄로 커서 이동
  await page.keyboard.press('Enter').catch(() => {});
}

/**
 * @param {object} o
 * @param {string} o.root     blog-mate 폴더
 * @param {string} o.blogId   네이버 블로그 아이디
 * @param {string} o.title
 * @param {{type:'text',text:string}|{type:'photos',files:{name:string,dataUrl:string}[]}} o.blocks
 * @param {boolean} o.withPhotos
 */
export async function publishDraft({ root, blogId, title, blocks, withPhotos = true, saveAsDraft = true }) {
  if (busy) throw new PublishError('이미 네이버에 올리는 중이에요. 끝날 때까지 기다려 주세요', 'busy');
  busy = true;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blogmate-'));
  let page;
  try {
    setStatus('start', '브라우저 여는 중');
    const context = await getContext(root);
    page = await context.newPage();
    // NAVER_BASE_URL 은 테스트용 (가짜 에디터 페이지)
    const writeUrl = `${process.env.NAVER_BASE_URL || 'https://blog.naver.com'}/${encodeURIComponent(blogId)}?Redirect=Write&`;
    await page.goto(writeUrl, { waitUntil: 'domcontentloaded' });
    await waitForLogin(page, writeUrl);
    setStatus('editor', '글쓰기 화면 기다리는 중');
    const frame = await editorFrame(page);
    if (!frame) throw new PublishError('네이버 글쓰기 화면을 찾지 못했어요 (블로그 아이디를 확인해 주세요)', 'editor');
    // 작성 중인 글 이어쓰기 팝업 → 새로 쓰기, 도움말 닫기
    const cancel = await first(frame, SEL.popupCancel, { timeout: 2500 });
    if (cancel) await cancel.click().catch(() => {});
    const help = await first(frame, SEL.helpClose, { timeout: 1500 });
    if (help) await help.click().catch(() => {});

    setStatus('title', '제목 넣는 중');
    const titleEl = await first(frame, SEL.title);
    if (!titleEl) throw new PublishError('제목 입력칸을 찾지 못했어요', 'title');
    await titleEl.click();
    await page.keyboard.insertText(title || '');

    const bodyEl = await first(frame, SEL.body);
    if (!bodyEl) throw new PublishError('본문 입력칸을 찾지 못했어요', 'body');
    await bodyEl.click();

    let n = 0;
    const methods = new Set();
    const manual = { stickers: 0, maps: 0, dividersFailed: 0, pairs: 0 };
    const expected = { dividers: 0, images: 0, headings: 0 };
    for (const b of blocks) {
      n++;
      if (b.type === 'text') {
        setStatus('body', `본문 넣는 중 (${n}/${blocks.length})`);
        expected.headings += (b.html?.match(/<b>/g) || []).length;
        methods.add(await insertText(page, frame, b.text, b.html));
        await page.keyboard.press('Enter');
      } else if (b.type === 'divider') {
        expected.dividers++;
        if (!(await insertDivider(page, frame))) manual.dividersFailed++;
      } else if (b.type === 'sticker') {
        manual.stickers++;
      } else if (b.type === 'map') {
        manual.maps++;
      } else if (b.type === 'photos' && withPhotos && b.files.length) {
        expected.images += b.files.length;
        manual.pairs += (b.rows || []).filter((r) => r.length > 1).length;
        setStatus('photos', `사진 ${b.files.length}장 올리는 중 (${n}/${blocks.length})`);
        const paths = b.files.map((f, i) => {
          const p = path.join(tmp, `${String(n).padStart(2, '0')}_${i + 1}_${f.name.replace(/\.[a-z0-9]+$/i, '').replace(/[^\w가-힣-]/g, '_')}.jpg`);
          fs.writeFileSync(p, Buffer.from(f.dataUrl.split(',')[1] || '', 'base64'));
          return p;
        });
        await insertPhotos(page, frame, paths);
      }
    }
    setStatus('check', '서식이 잘 들어갔는지 확인하는 중');
    const after = await readBack(frame);
    let saved = false;
    if (saveAsDraft) {
      setStatus('save', '임시저장 중');
      saved = await saveDraft(page, frame);
    }
    setStatus('done', saved ? '다 넣고 임시저장했어요! 열린 창에서 확인하고 직접 발행해 주세요' : '다 넣었어요! 열린 창에서 확인하고 직접 저장·발행해 주세요');
    await page.bringToFront().catch(() => {});
    return { ok: true, methods: [...methods], report: { after, expected, manual, saved } };
  } catch (e) {
    const shot = path.join(path.dirname(profileDir()), 'naver-debug.png');
    fs.mkdirSync(path.dirname(shot), { recursive: true });
    if (page) await page.screenshot({ path: shot }).catch(() => {});
    const err = e instanceof PublishError ? e : new PublishError(e.message.split('\n')[0], 'unknown');
    setStatus('error', `${err.message} (단계: ${err.step})`);
    err.screenshot = fs.existsSync(shot) ? shot : null;
    throw err;
  } finally {
    busy = false;
    setTimeout(() => fs.rmSync(tmp, { recursive: true, force: true }), 10 * 60 * 1000);
  }
}

/** 로그인 창만 열기 (처음 설정용) */
export async function openLogin(root) {
  const context = await getContext(root);
  const page = await context.newPage();
  await page.goto('https://nid.naver.com/nidlogin.login', { waitUntil: 'domcontentloaded' });
  await page.bringToFront().catch(() => {});
  return { ok: true };
}
