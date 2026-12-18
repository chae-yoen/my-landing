// 네이버 자동 입력 흐름 테스트 (실제 네이버가 아닌, 스마트에디터 구조를 흉내 낸 가짜 페이지 사용)
// 실제 네이버 화면 선택자는 이 테스트로 검증되지 않아요. 흐름(로그인 대기, 제목, 붙여넣기, 사진 업로드 순서)만 확인해요.
// 실행: NAVER_BROWSER_PATH=<크롬 경로> node tests/naver-fake.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const editorHtml = `<!doctype html><meta charset="utf-8"><body>
<div class="se-content">
 <div class="se-documentTitle"><p class="se-text-paragraph" contenteditable="true" style="min-height:20px;border:1px solid #ccc"></p></div>
 <button class="se-image-toolbar-button">사진</button><input type="file" id="f" multiple hidden>
 <button class="se-insert-horizontal-line-default-toolbar-button">구분선</button>
 <button id="save">저장</button>
 <div class="se-components-wrap" contenteditable="true" style="min-height:200px;border:1px solid #999">
   <div class="se-component se-text"><p class="se-text-paragraph"><br></p></div>
 </div>
 <div class="se-popup-button-cancel" style="display:block">취소</div>
</div>
<script>
 document.querySelector('.se-popup-button-cancel').onclick = (e) => e.target.remove();
 document.getElementById('save').onclick = () => { window.__saved = true; };
 document.querySelector('.se-insert-horizontal-line-default-toolbar-button').onclick = () => {
   const wrap = document.querySelector('.se-components-wrap');
   const hr = document.createElement('div'); hr.className = 'se-component se-horizontalLine'; hr.innerHTML = '<hr>';
   wrap.appendChild(hr);
   const p = document.createElement('p'); p.className = 'se-text-paragraph'; p.innerHTML = '<br>'; wrap.appendChild(p);
   const r = document.createRange(); r.setStart(p, 0); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r);
 };
 const f = document.getElementById('f');
 document.querySelector('.se-image-toolbar-button').onclick = () => f.click();
 f.onchange = () => {
   const wrap = document.querySelector('.se-components-wrap');
   const sel = getSelection();
   for (const file of f.files) {
     const img = document.createElement('img'); img.className = 'se-image-resource'; img.alt = file.name;
     if (sel.rangeCount && wrap.contains(sel.anchorNode)) { const r = sel.getRangeAt(0); r.collapse(false); r.insertNode(img); r.setStartAfter(img); }
     else wrap.appendChild(img);
   }
   f.value = '';
 };
</script>`;

let loggedIn = false;
const srv = http.createServer((req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8');
  if (req.url.startsWith('/editor')) return res.end(editorHtml);
  if (req.url.startsWith('/login')) {
    // 사용자가 로그인하는 것을 흉내: 2초 뒤 블로그로 이동
    loggedIn = true;
    return res.end('<p>로그인 페이지</p><script>setTimeout(()=>location.href="http://blog.naver.com.localhost:"+location.port+"/ok",2000)</script>');
  }
  if (req.url.startsWith('/ok')) return res.end('<p>로그인 완료</p>');
  if (!loggedIn) {
    res.writeHead(302, { location: `http://nid.naver.com.localhost:${port}/login` });
    return res.end();
  }
  res.end(`<iframe name="mainFrame" src="/editor" style="width:900px;height:700px"></iframe>`);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
process.env.NAVER_BASE_URL = `http://localhost:${port}`;

const { publishDraft } = await import('../server/naverPublisher.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naver-test-'));
const px = 'data:image/jpeg;base64,' + fs.readFileSync(new URL('./fixtures/pixel.jpg', import.meta.url)).toString('base64');

const r = await publishDraft({
  root,
  blogId: 'ggaeb_ee',
  title: '강남역 맛집 깨비식당',
  blocks: [
    { type: 'photos', files: [{ name: 'a.jpg', dataUrl: px }, { name: 'b.jpg', dataUrl: px }] },
    { type: 'sticker' },
    { type: 'text', text: '🏠 찾아가기 편했던 위치\n\n안녕하세요~!\n오늘은 강남역 맛집', html: '<p style="text-align:center"><b>🏠 찾아가기 편했던 위치</b></p><p style="text-align:center"><br></p><p style="text-align:center">안녕하세요~!</p><p style="text-align:center">오늘은 강남역 맛집</p>' },
    { type: 'divider' },
    { type: 'map', name: '깨비식당' },
    { type: 'photos', files: [{ name: 'c.jpg', dataUrl: px }] },
    { type: 'text', text: '✨ 내부 분위기\n\n조명이 은은했구요', html: '<p style="text-align:center"><b>✨ 내부 분위기</b></p><p style="text-align:center">조명이 은은했구요</p>' },
  ],
});
console.log('결과', JSON.stringify(r));
assert.equal(r.report.saved, true, '임시저장 버튼을 눌러야 함');
assert.equal(r.report.expected.dividers, 1);
assert.equal(r.report.manual.dividersFailed, 0);
assert.equal(r.report.manual.stickers, 1);
assert.equal(r.report.manual.maps, 1);
assert.equal(r.report.after.images, 3);

// 결과 확인: 같은 브라우저의 에디터 DOM 읽기
const mod = await import('../server/naverPublisher.js');
assert.equal(mod.getStatus().state, 'done');
const page = mod._context().pages().at(-1);
const frame = page.frame({ name: 'mainFrame' });
const title = await frame.locator('.se-documentTitle').innerText();
assert.equal(title.trim(), '강남역 맛집 깨비식당');
const seq = await frame.locator('.se-components-wrap').evaluate((w) => {
  const out = [];
  const walk = (n) => { for (const c of n.childNodes) { if (c.nodeName === 'IMG') out.push(`[${c.alt}]`); else if (c.nodeType === 3 && c.textContent.trim()) out.push(c.textContent.trim()); else walk(c); } };
  walk(w);
  return out;
});
console.log('에디터 내용 순서:', seq);
const joined = seq.join('|');
assert.ok(/a\.jpg.*b\.jpg.*찾아가기.*안녕하세요~!.*c\.jpg.*내부 분위기.*은은했구요/.test(joined), joined);
assert.equal(await frame.evaluate(() => window.__saved), true);
await mod._context().close();
srv.close();
console.log('✅ 가짜 에디터 흐름 통과 (실제 네이버 선택자는 미검증)');
process.exit(0);
