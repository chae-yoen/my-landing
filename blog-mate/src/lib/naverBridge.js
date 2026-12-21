// 클라우드(폰·노트북 어디서나 쓰는 버전)에서 네이버 자동입력
// 서버는 깨비 컴퓨터의 크롬을 조작할 수 없어서, 깨비 브라우저 안에서 도는 "북마크 버튼"(북마클릿)으로 넣어요.
//  1) 블로그 메이트에서 [네이버 자동입력 시작] → 네이버 글쓰기 창을 새 탭으로 열어둠
//  2) 그 탭에서 북마크바의 [깨비 자동입력] 클릭 → 북마크가 블로그 메이트 탭에 원고를 달라고 요청(postMessage)
//  3) 받은 원고로 제목·본문(서식)·구분선·사진을 글쓰기 화면에 넣고, 원하면 임시저장 (발행은 하지 않음)
// 로그인은 깨비가 직접, 비밀번호는 다루지 않고, 캡차·보안 인증은 건드리지 않아요.
// ⚠️ 네이버 화면 구조가 바뀌면 일부가 안 들어갈 수 있어요. 넣은 뒤 결과를 다시 읽어서 알려줘요.
import { buildNaverBlocks } from './compose.js';

export const NAVER_BASE = 'https://blog.naver.com';
export const CLIP_PREFIX = 'GGAEBI1:';

export const naverWriteUrl = (blogId, base = NAVER_BASE) => `${base}/${encodeURIComponent(blogId)}?Redirect=Write&`;

/** 북마크로 보낼 원고 (제목, 서식 있는 본문 덩어리, 구분선, 사진) */
export function buildBridgePayload(post, style, { withPhotos = true, saveAsDraft = true } = {}) {
  const byId = new Map((post.photos || []).map((p) => [p.id, p]));
  const blocks = buildNaverBlocks(post, style).map((b) =>
    b.type === 'photos'
      ? {
          type: 'photos',
          rows: b.rows,
          files: withPhotos ? b.ids.map((id) => byId.get(id)).filter((p) => p?.dataUrl).map((p) => ({ name: p.name || 'photo.jpg', dataUrl: p.dataUrl })) : [],
        }
      : b,
  );
  return { v: 1, title: post.title || '', blocks, saveAsDraft };
}

// ── 블로그 메이트 쪽: 열어둔 네이버 탭이 원고를 달라고 하면 보내줌
let pending = null; // { win, origin, payload, onStatus }
let listening = false;
function onMessage(ev) {
  if (!pending || ev.source !== pending.win || ev.origin !== pending.origin || !ev.data?.ggaebi) return;
  if (ev.data.ggaebi === 'ready') {
    pending.win.postMessage({ ggaebi: 'payload', payload: pending.payload }, pending.origin);
    pending.onStatus?.({ state: 'working', message: '북마크 연결됐어요! 네이버 탭에서 넣는 중…' });
  }
  else if (ev.data.ggaebi === 'status') pending.onStatus?.(ev.data);
}

/** 네이버 글쓰기 탭을 열고, 북마크가 요청하면 원고를 넘겨줄 준비 */
export function startNaverBridge({ url, payload, onStatus }) {
  if (!listening) {
    window.addEventListener('message', onMessage);
    listening = true;
  }
  const win = window.open(url, 'ggaebi-naver');
  if (!win) throw new Error('새 탭이 차단됐어요. 주소창 오른쪽의 팝업 차단 아이콘에서 "항상 허용"을 눌러 주세요');
  pending = { win, origin: new URL(url).origin, payload, onStatus };
  return win;
}
export const setBridgeStatusHandler = (fn) => pending && (pending.onStatus = fn);

/** 네이버 탭을 이미 열어뒀을 때: 원고를 클립보드에 넣어두면 북마크가 읽어감 */
export const bridgeClipboardText = (payload) => CLIP_PREFIX + JSON.stringify(payload);

/** 북마크 주소: 짧은 불러오기 코드 (실제 코드는 블로그 메이트 서버에서 받아서 업데이트가 바로 반영됨) */
export function bookmarkletHref(appOrigin) {
  const src = `${appOrigin}/api/public/naver-bridge.js?app=${encodeURIComponent(appOrigin)}`;
  const code =
    `(function(){var s=document.createElement('script');s.src=${JSON.stringify(src)}+'&t='+Date.now();` +
    `s.onerror=function(){alert('깨비 자동입력을 불러오지 못했어요. 인터넷 연결과 블로그 메이트 주소를 확인해 주세요')};` +
    `(document.head||document.documentElement).appendChild(s)})();void 0`;
  return 'javascript:' + code.replace(/ /g, '%20');
}
/** 예비용: 코드 전체가 들어간 북마크 (네이버가 외부 코드 불러오기를 막을 때) */
export function bookmarkletFullHref(appOrigin) {
  return 'javascript:' + encodeURIComponent(`(${bridgeMain.toString()})(${JSON.stringify(appOrigin)});void 0`);
}

/** 연습용 원고 (짧은 글 + 구분선 + 분홍 사진 1장, 임시저장 안 함) */
export function practicePayload() {
  let dataUrl = '';
  try {
    const c = document.createElement('canvas');
    c.width = 480;
    c.height = 320;
    const g = c.getContext('2d');
    g.fillStyle = '#f6c9d6';
    g.fillRect(0, 0, 480, 320);
    g.fillStyle = '#7a3e52';
    g.font = 'bold 34px sans-serif';
    g.textAlign = 'center';
    g.fillText('🐰 깨비 자동입력 연습', 240, 170);
    dataUrl = c.toDataURL('image/jpeg', 0.9);
  } catch {
    /* 캔버스 없음 */
  }
  const c = 'text-align:center';
  return {
    v: 1,
    practice: true,
    title: '[연습] 깨비 자동입력 테스트',
    saveAsDraft: false,
    blocks: [
      { type: 'text', text: '✨ 자동입력 연습 중\n\n이 글은 연습용이라\n저장하지 말고 닫아 주세요', html: `<p style="${c}"><b>✨ 자동입력 연습 중</b></p><p style="${c}"><br></p><p style="${c}">이 글은 연습용이라</p><p style="${c}">저장하지 말고 닫아 주세요</p>` },
      { type: 'divider' },
      ...(dataUrl ? [{ type: 'photos', rows: [['p']], files: [{ name: 'ggaebi-test.jpg', dataUrl }] }] : []),
      { type: 'text', text: '사진이랑 구분선까지\n들어갔으면 성공이에요 💗', html: `<p style="${c}">사진이랑 구분선까지</p><p style="${c}">들어갔으면 성공이에요 💗</p>` },
    ],
  };
}

/**
 * 네이버 글쓰기 화면에서 실행되는 코드 (북마크). 바깥 변수를 쓰면 안 돼요 (문자열로 바뀌어 북마크에 들어감).
 * @param {string} APP 블로그 메이트 주소 (원고는 이 주소에서 온 것만 받음)
 */
export function bridgeMain(APP) {
  const W = window;
  if (location.origin === APP) {
    W.postMessage({ ggaebi: 'installed' }, APP);
    alert('✅ 깨비 자동입력 북마크 설치 완료!\n\n이제 [🟢 네이버 자동입력 시작]을 누르고, 열린 네이버 글쓰기 탭에서 이 북마크를 눌러 주세요');
    return;
  }
  if (W.__ggaebiRunning) {
    alert('깨비 자동입력이 이미 진행 중이에요');
    return;
  }
  let doc = document;
  const frameEl = document.querySelector('iframe#mainFrame, iframe[name="mainFrame"]');
  try {
    if (frameEl && frameEl.contentDocument && frameEl.contentDocument.querySelector('.se-content, .se-components-wrap')) doc = frameEl.contentDocument;
  } catch (e) {
    /* 다른 주소의 iframe */
  }
  const V = doc.defaultView || window;
  const q = (sels, root) => {
    for (const s of sels) {
      const el = (root || doc).querySelector(s);
      if (el) return el;
    }
    return null;
  };
  const SEL = {
    content: ['.se-components-wrap', '.se-content'],
    title: ['.se-documentTitle .se-text-paragraph', '.se-title-text .se-text-paragraph', '.se-documentTitle'],
    body: ['.se-components-wrap .se-component.se-text .se-text-paragraph', '.se-section-text .se-text-paragraph'],
    divider: ['button.se-insert-horizontal-line-default-toolbar-button', 'button[data-name="horizontal-line"]', 'button.se-horizontal-line-toolbar-button', 'button.se-insert-menu-button-horizontalLine'],
    dividers: '.se-components-wrap .se-component.se-horizontalLine, .se-components-wrap hr',
    images: '.se-components-wrap .se-image-resource, .se-components-wrap .se-module-image img',
    popupCancel: ['.se-popup-button-cancel', 'button.se-popup-button-cancel'],
    helpClose: ['.se-help-panel-close-button', 'button.se-help-panel-close-button'],
  };
  if (!q(SEL.content)) {
    alert('네이버 블로그 글쓰기 화면에서 눌러 주세요 🙏\n(블로그 메이트의 [🟢 네이버 자동입력 시작]을 누르면 열려요)');
    return;
  }
  W.__ggaebiRunning = true;

  const box = document.createElement('div');
  box.style.cssText =
    'position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:340px;padding:14px 16px;border-radius:14px;background:#fff6f8;border:2px solid #e8a5b8;color:#5a3a44;font:14px/1.55 sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.18);white-space:pre-line';
  document.body.appendChild(box);
  const close = document.createElement('button');
  close.textContent = '닫기';
  close.style.cssText = 'display:none;margin-top:8px;padding:4px 12px;border-radius:8px;border:1px solid #e8a5b8;background:#fff;cursor:pointer';
  close.onclick = () => box.remove();
  const msg = document.createElement('div');
  box.append(msg, close);
  const tell = (data) => {
    try {
      if (W.opener) W.opener.postMessage(Object.assign({ ggaebi: 'status' }, data), APP);
    } catch (e) {
      /* 블로그 메이트 탭이 닫힘 */
    }
  };
  const say = (m) => {
    msg.textContent = '🐰 깨비 자동입력\n' + m;
    tell({ state: 'working', message: m });
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (fn()) return true;
      await sleep(300);
    }
    return fn();
  };
  const contentLen = () => ((q(SEL.content) || {}).innerText || '').replace(/\s/g, '').length;
  const imgCount = () => doc.querySelectorAll(SEL.images).length;
  const click = (el) => {
    for (const t of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new V.MouseEvent(t, { bubbles: true, cancelable: true, view: V }));
  };
  const caretEnd = (el) => {
    const r = doc.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
    const s = doc.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  };
  const focusOn = (el) => {
    click(el);
    if (el.focus) el.focus();
    caretEnd(el);
  };
  const lastParagraph = () => {
    const all = doc.querySelectorAll('.se-components-wrap .se-text-paragraph');
    return all[all.length - 1] || null;
  };
  const pasteEvent = (dt) => {
    const target = doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : q(SEL.content);
    target.dispatchEvent(new V.ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  };
  const methods = {};

  async function insertText(text, html) {
    const before = contentLen();
    const want = Math.min(text.replace(/\s/g, '').length, 10) * 0.8;
    const dt = new V.DataTransfer();
    dt.setData('text/plain', text);
    dt.setData('text/html', html || '');
    pasteEvent(dt);
    if (await waitFor(() => contentLen() - before >= want, 1500)) return (methods.paste = (methods.paste || 0) + 1);
    // 붙여넣기가 안 먹으면 한 줄씩 입력 (서식은 빠짐)
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) doc.execCommand('insertText', false, lines[i]);
      if (i < lines.length - 1) doc.execCommand('insertParagraph', false);
    }
    await sleep(200);
    methods.typing = (methods.typing || 0) + 1;
  }

  async function insertDivider() {
    const before = doc.querySelectorAll(SEL.dividers).length;
    let btn = q(SEL.divider);
    if (!btn) btn = [...doc.querySelectorAll('button')].find((b) => /구분선/.test(b.textContent + (b.getAttribute('aria-label') || '')));
    if (!btn) return false;
    click(btn);
    const ok = await waitFor(() => doc.querySelectorAll(SEL.dividers).length > before, 1500);
    const p = lastParagraph();
    if (p) focusOn(p);
    return ok;
  }

  const toFile = (f, i) => {
    const [head, b64] = String(f.dataUrl).split(',');
    const type = (head.match(/data:([^;]+)/) || [])[1] || 'image/jpeg';
    const bin = atob(b64 || '');
    const bytes = new Uint8Array(bin.length);
    for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
    return new V.File([bytes], f.name || 'photo' + (i + 1) + '.jpg', { type });
  };
  const pickSingle = () => {
    const el = [...doc.querySelectorAll('button, span, label, a')].find((e) => e.textContent.trim() === '개별사진');
    if (el) click(el);
  };
  async function insertPhotos(list) {
    const files = list.map(toFile);
    const before = imgCount();
    const want = before + files.length;
    const make = () => {
      const dt = new V.DataTransfer();
      files.forEach((f) => dt.items.add(f));
      return dt;
    };
    const settle = async () => {
      // 올라가기 시작하면 다 올라갈 때까지 기다림
      let last = imgCount();
      let still = 0;
      while (imgCount() < want && still < 20) {
        await sleep(700);
        pickSingle();
        if (imgCount() === last) still++;
        else (still = 0), (last = imgCount());
      }
    };
    pasteEvent(make());
    await sleep(600);
    pickSingle();
    if (await waitFor(() => imgCount() > before, 4000)) {
      await settle();
      methods.photoPaste = (methods.photoPaste || 0) + 1;
    } else {
      const zone = q(SEL.content);
      const dt = make();
      for (const t of ['dragenter', 'dragover', 'drop']) zone.dispatchEvent(new V.DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true }));
      await sleep(600);
      pickSingle();
      if (await waitFor(() => imgCount() > before, 4000)) {
        await settle();
        methods.photoDrop = (methods.photoDrop || 0) + 1;
      }
    }
    const p = lastParagraph();
    if (p) focusOn(p);
    return imgCount() - before;
  }

  function readBack() {
    const wrap = q(SEL.content) || doc.body;
    const paras = [...wrap.querySelectorAll('.se-text-paragraph, p')].filter((p) => p.textContent.trim());
    const centered = paras.filter((p) => /align-center/.test(p.className) || V.getComputedStyle(p).textAlign === 'center').length;
    const bold = wrap.querySelectorAll('b, strong, .se-bold, [style*="font-weight: bold"], [style*="font-weight:bold"]').length;
    return { paragraphs: paras.length, centered, bold, dividers: doc.querySelectorAll(SEL.dividers).length, images: imgCount() };
  }

  function getPayload() {
    const fromOpener = () =>
      new Promise((resolve, reject) => {
        if (!W.opener) return reject(new Error('no-opener'));
        const timer = setTimeout(() => {
          W.removeEventListener('message', on);
          reject(new Error('no-opener'));
        }, 4000);
        function on(ev) {
          if (ev.origin !== APP || !ev.data || ev.data.ggaebi !== 'payload') return;
          clearTimeout(timer);
          W.removeEventListener('message', on);
          resolve(ev.data.payload);
        }
        W.addEventListener('message', on);
        try {
          W.opener.postMessage({ ggaebi: 'ready' }, APP);
        } catch (e) {
          clearTimeout(timer);
          reject(new Error('no-opener'));
        }
      });
    const fromClipboard = async () => {
      say('클립보드에서 원고 읽는 중…\n(클립보드 허용 창이 뜨면 [허용]을 눌러 주세요)');
      let t = '';
      try {
        t = await navigator.clipboard.readText();
      } catch (e) {
        throw new Error('원고를 받지 못했어요. 블로그 메이트에서 [🟢 네이버 자동입력 시작]을 눌러 연 탭에서 다시 눌러 주세요');
      }
      if (!t.startsWith('GGAEBI1:')) throw new Error('원고를 받지 못했어요. 블로그 메이트에서 [🟢 네이버 자동입력 시작]을 눌러 연 탭에서 다시 눌러 주세요 (또는 [자동입력 데이터 복사] 후 다시 누르기)');
      return JSON.parse(t.slice(8));
    };
    return fromOpener().catch(fromClipboard);
  }

  (async () => {
    const expected = { dividers: 0, images: 0, headings: 0 };
    const manual = { stickers: 0, maps: 0, dividersFailed: 0, pairs: 0, photosFailed: 0 };
    try {
      say('블로그 메이트에서 원고 받는 중…');
      const payload = await getPayload();
      if (!payload || !Array.isArray(payload.blocks)) throw new Error('원고 형식이 올바르지 않아요');
      const cancel = q(SEL.popupCancel);
      if (cancel) click(cancel);
      const help = q(SEL.helpClose);
      if (help) click(help);
      await sleep(300);

      say('제목 넣는 중…');
      const titleEl = q(SEL.title);
      if (!titleEl) throw new Error('제목 입력칸을 찾지 못했어요');
      focusOn(titleEl);
      if (!titleEl.textContent.trim()) doc.execCommand('insertText', false, payload.title || '');
      if (!titleEl.textContent.trim() && payload.title) {
        const dt = new V.DataTransfer();
        dt.setData('text/plain', payload.title);
        pasteEvent(dt);
        await sleep(300);
      }

      const bodyEl = q(SEL.body) || lastParagraph();
      if (!bodyEl) throw new Error('본문 입력칸을 찾지 못했어요');
      focusOn(bodyEl);
      const n = payload.blocks.length;
      for (let i = 0; i < n; i++) {
        const b = payload.blocks[i];
        if (b.type === 'text') {
          say(`본문 넣는 중 (${i + 1}/${n})`);
          expected.headings += ((b.html || '').match(/<b>/g) || []).length;
          await insertText(b.text, b.html);
        } else if (b.type === 'divider') {
          expected.dividers++;
          if (!(await insertDivider())) manual.dividersFailed++;
        } else if (b.type === 'sticker') manual.stickers++;
        else if (b.type === 'map') manual.maps++;
        else if (b.type === 'photos' && b.files && b.files.length) {
          expected.images += b.files.length;
          manual.pairs += (b.rows || []).filter((r) => r.length > 1).length;
          say(`사진 ${b.files.length}장 올리는 중 (${i + 1}/${n})`);
          const added = await insertPhotos(b.files);
          if (added < b.files.length) manual.photosFailed += b.files.length - added;
        }
      }
      const after = readBack();
      let saved = false;
      if (payload.saveAsDraft) {
        const btn = [...doc.querySelectorAll('button'), ...document.querySelectorAll('button')].find((x) => /^저장/.test(x.textContent.trim()));
        if (btn) {
          click(btn);
          saved = true;
          await sleep(1200);
        }
      }
      const report = { after, expected, manual, saved, methods, via: 'bookmarklet', practice: !!payload.practice };
      const lines = [
        '다 넣었어요! 확인하고 직접 발행해 주세요 💗',
        `사진 ${after.images}장 / 구분선 ${after.dividers}개`,
        manual.photosFailed ? `⚠️ 사진 ${manual.photosFailed}장은 직접 넣어 주세요` : '',
        methods.typing ? '⚠️ 일부 문단은 서식 없이 들어갔어요 (가운데 정렬·굵게 확인)' : '',
        `직접 할 것: 스티커 ${manual.stickers} · 지도 ${manual.maps} · 태그`,
        saved ? '임시저장 눌렀어요 ✅' : '임시저장은 직접 눌러 주세요',
      ].filter(Boolean);
      msg.textContent = '🐰 깨비 자동입력\n' + lines.join('\n');
      close.style.display = 'inline-block';
      tell({ state: 'done', message: lines[0], report });
    } catch (e) {
      msg.textContent = '🐰 깨비 자동입력\n⚠️ ' + e.message;
      close.style.display = 'inline-block';
      tell({ state: 'error', message: e.message });
    } finally {
      W.__ggaebiRunning = false;
    }
  })();
}
