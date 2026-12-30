"""서버판 휴대폰 화면. 외부 사이트(글꼴·스크립트) 없이 서버가 직접 보낸다.

화면에 보이는 글자는 모두 textContent 로 넣는다(이웃 닉네임·글 제목에 섞인 코드가 실행되지 않게).
"""
from .. import __version__

ICON_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" rx="22" fill="#03C75A"/>
<path d="M48 76s-26-15-26-33a14 14 0 0 1 26-7 14 14 0 0 1 26 7c0 18-26 33-26 33z" fill="#fff"/></svg>"""

MANIFEST = """{"name":"깨비 답방 메이트","short_name":"깨비 답방","start_url":"/","display":"standalone",
"background_color":"#f6f7f9","theme_color":"#03C75A","icons":[{"src":"/icon.svg","sizes":"any","type":"image/svg+xml"}]}"""

_HEAD = """<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#03C75A"><link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/icon.svg"><link rel="apple-touch-icon" href="/icon.svg">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="깨비 답방">
<title>깨비 답방 메이트</title><link rel="stylesheet" href="/app.css?v=%(v)s"></head>"""

LOGIN_HTML = (_HEAD % {"v": __version__}) + """<body class="login">
<main><div class="card center">
<h1>🧡 깨비 답방 <b>메이트</b></h1>
<p class="muted">서버 비밀번호를 넣어 주세요. (네이버 비밀번호가 아니에요)</p>
<form id="lf"><input id="pw" type="password" autocomplete="current-password" placeholder="서버 비밀번호" required>
<button class="primary" type="submit">들어가기</button></form>
<p id="err" class="err"></p></div></main>
<script src="/app.js?v=%(v)s"></script></body></html>""".replace("%(v)s", __version__)


def app_html() -> str:
    return (_HEAD % {"v": __version__}) + """<body class="app">
<header><div class="top"><h1>깨비 답방 <b>메이트</b></h1><span id="chip" class="chip">연결 중…</span></div>
<div id="sub" class="sub">불러오는 중…</div></header>
<main id="main"></main>
<nav id="tabs">
<button data-t="home" class="on">🏠<span>홈</span></button>
<button data-t="review">✍️<span>답방</span><em id="badge"></em></button>
<button data-t="records">📒<span>기록</span></button>
<button data-t="settings">⚙️<span>설정</span></button>
</nav><div id="toast"></div>
<script src="/app.js?v=""" + __version__ + """"></script></body></html>"""


def msg_page(msg: str) -> bytes:
    import html
    return ((_HEAD % {"v": __version__}) + "<body class='login'><main><div class='card center'>"
            "<h1>🧡 깨비 답방 <b>메이트</b></h1><p>" + html.escape(msg) + "</p></div></main></body></html>").encode("utf-8")


APP_CSS = r"""
:root{--g:#03C75A;--gd:#02a94c;--gl:#E8F9EF;--t:#1f2328;--m:#6b7280;--b:#e5e7eb;--o:#f59e0b;--r:#ef4444}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;font-family:-apple-system,'Apple SD Gothic Neo','Noto Sans KR','Malgun Gothic',sans-serif;background:#f6f7f9;color:var(--t);font-size:16px}
header{position:sticky;top:0;z-index:5;background:#fff;border-bottom:1px solid var(--b);padding:10px 14px 8px}
.top{display:flex;align-items:center;gap:8px}.top h1{font-size:17px;margin:0;flex:1}h1 b{color:var(--g)}
.chip{font-size:12px;padding:3px 9px;border-radius:99px;background:#eef0f3;color:var(--m);white-space:nowrap}
.chip.on{background:var(--gl);color:var(--gd)}.chip.off{background:#fee2e2;color:var(--r)}.chip.test{background:#fff7ed;color:#c2410c}
.sub{margin-top:6px;font-size:13px;color:var(--m);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
main{padding:12px 12px calc(96px + env(safe-area-inset-bottom))}
.login main{max-width:420px;margin:12vh auto 0}
.card{background:#fff;border:1px solid var(--b);border-radius:16px;padding:14px;margin-bottom:12px}
.center{text-align:center}.muted{color:var(--m);font-size:14px;line-height:1.6}.err{color:var(--r);min-height:1.4em}
.who{font-weight:700;font-size:17px}.who small{font-weight:400;color:var(--m);font-size:13px;margin-left:4px}
a.title{display:block;margin:6px 0 2px;color:var(--t);font-size:15px;line-height:1.45;text-decoration:none;border-bottom:1px dashed #cbd5e1}
.pill{display:inline-block;font-size:12px;padding:2px 9px;border-radius:99px;color:#fff;background:#9ca3af;margin-left:6px;vertical-align:2px}
.pill.review{background:#3b82f6}.pill.approved{background:var(--o)}.pill.generating,.pill.analyzing{background:#8b5cf6}
.pill.done{background:var(--g)}.pill.error{background:var(--r)}
details{margin:8px 0 2px;font-size:14px;color:#4b5563}details p{white-space:pre-wrap;line-height:1.55;margin:6px 0 0;max-height:220px;overflow:auto}
textarea,input,select{width:100%;font:inherit;font-size:16px;border:1px solid var(--b);border-radius:12px;padding:11px;background:#fff;color:var(--t)}
textarea{line-height:1.5;min-height:90px;resize:vertical}textarea.big{min-height:180px;font-size:14px}
input[type=checkbox]{width:auto;transform:scale(1.3);margin-right:8px}
label{display:block;font-size:14px;color:#374151;margin:12px 0 5px}label.ck{display:flex;align-items:center}
.hint{font-size:12.5px;color:var(--m);margin-top:4px;line-height:1.5}
.warn{color:#b45309;font-size:13px;margin-top:6px;line-height:1.5}
.btns{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}.btns button,.btns a.btn{flex:1 1 30%}
button,a.btn{font:inherit;font-size:15px;border-radius:12px;border:1px solid var(--b);background:#fff;padding:12px 10px;color:var(--t);text-align:center;text-decoration:none;display:inline-block}
button:active{transform:scale(.98)}button:disabled{opacity:.45}
.primary{background:var(--g)!important;border-color:var(--g)!important;color:#fff!important;font-weight:700;font-size:17px;padding:15px;width:100%;margin-top:10px}
.ghost{background:#f3f4f6;border-color:#f3f4f6}.danger{color:var(--r)}
.msg{font-size:14px;color:#14532d;background:var(--gl);border-radius:10px;padding:9px 11px;margin-top:10px;line-height:1.55}
.msg.o{background:#fff7ed;color:#9a3412}
.final{white-space:pre-wrap;line-height:1.55;background:#f9fafb;border-radius:12px;padding:10px;margin-top:10px}
h2{font-size:14px;color:var(--m);margin:18px 4px 8px;font-weight:600}
.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:10px}
.stats div{background:#f9fafb;border-radius:10px;padding:8px 4px;text-align:center;font-size:12px;color:var(--m)}
.stats b{display:block;font-size:18px;color:var(--t)}
.row{display:flex;align-items:center;gap:8px;background:#fff;border:1px solid var(--b);border-radius:12px;padding:11px 12px;margin-bottom:6px}
.row.cur{border-color:var(--g);background:#fbfffc}.row .grow{flex:1;min-width:0}
.row .grow div{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.row small{color:var(--m);font-size:12.5px}
.row button{padding:7px 10px;font-size:13px}
.rec{background:#fff;border:1px solid var(--b);border-radius:12px;padding:11px 12px;margin-bottom:6px;font-size:14px}
.rec .c{white-space:pre-wrap;color:#374151;margin-top:6px;line-height:1.5}.rec small{color:var(--m)}
.log{font-size:12.5px;color:#4b5563;line-height:1.6;max-height:300px;overflow:auto;white-space:pre-wrap}
.empty{text-align:center;color:var(--m);padding:28px 10px;line-height:1.7}
nav{position:fixed;left:0;right:0;bottom:0;display:flex;background:#fff;border-top:1px solid var(--b);padding-bottom:env(safe-area-inset-bottom);z-index:6}
nav button{flex:1;border:none;border-radius:0;background:none;padding:8px 0 9px;font-size:20px;color:var(--m);position:relative}
nav button span{display:block;font-size:11.5px;margin-top:2px}nav button.on{color:var(--gd)}nav button.on span{font-weight:700}
nav em{position:absolute;top:4px;left:56%;background:var(--r);color:#fff;font-style:normal;font-size:11px;border-radius:99px;padding:1px 6px;min-width:18px}
nav em:empty{display:none}
#toast{position:fixed;left:50%;bottom:86px;transform:translateX(-50%);background:#111827;color:#fff;padding:10px 16px;border-radius:12px;font-size:14px;opacity:0;transition:opacity .2s;pointer-events:none;max-width:90%;z-index:9;text-align:center;line-height:1.5}
#toast.show{opacity:.95}
.gray{background:#6b7280!important;border-color:#6b7280!important}.full{width:100%;margin-top:8px}.sp{height:8px}.tc{text-align:center}
.msg,.muted{white-space:pre-line}
.seg{display:flex;gap:6px;margin-top:6px}.seg.wrap{flex-wrap:wrap}.seg.wrap button{flex:1 1 40%}.seg button{flex:1;padding:9px 4px;font-size:14px}.seg button.on{border-color:var(--g);color:var(--gd);font-weight:700;background:var(--gl)}
"""

APP_JS = r"""
'use strict';
const $ = s => document.querySelector(s);
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'cls') e.className = v;
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) { if (c === null || c === undefined || c === false) continue; e.append(c instanceof Node ? c : document.createTextNode(String(c))); }
  return e;
}
function toast(t, ms) { const e = $('#toast'); e.textContent = t; e.classList.add('show'); clearTimeout(toast._t); toast._t = setTimeout(() => e.classList.remove('show'), ms || 2600); }
async function api(path, body) {
  const opt = body === undefined ? {credentials: 'same-origin'} :
    {method: 'POST', credentials: 'same-origin', headers: {'Content-Type': 'application/json', 'X-Kkaebi': '1'}, body: JSON.stringify(body)};
  const r = await fetch(path, opt);
  if (r.status === 401 && !path.endsWith('/login')) { location.reload(); throw new Error('auth'); }
  const j = await r.json().catch(() => ({ok: false, error: '서버 응답을 읽지 못했어요.'}));
  return j;
}
const act = (action, extra) => api('/api/act', Object.assign({action}, extra || {}));

// ------------------------------------------------------------------ 로그인 화면
if (document.body.classList.contains('login')) {
  const f = $('#lf');
  if (f) f.addEventListener('submit', async ev => {
    ev.preventDefault();
    $('#err').textContent = '';
    const j = await api('/api/login', {password: $('#pw').value});
    if (j.ok) location.reload(); else $('#err').textContent = j.error || '들어가지 못했어요.';
  });
}

// ------------------------------------------------------------------ 앱
let TAB = 'home', S = null, drafts = {};
const isAndroid = /Android/i.test(navigator.userAgent), isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
// 네이버 글·댓글 창을 어디서 열지: app(네이버 앱) / chrome / samsung / browser(휴대폰에 맡기기)
let openPref = localStorage.getItem('kk_open2') || (localStorage.getItem('kk_open') === 'browser' && !isAndroid ? 'browser' : 'app');
if (openPref === 'samsung' && !isAndroid) openPref = 'browser';
// 안드로이드 '깨비 답방' 앱 안에서 열렸으면: 네이버 글은 앱 안에서 열고, AI 댓글을 입력칸에 자동으로 넣어 줘요
// ([등록]·공감은 사용자가 직접). 앱이 아니면 이 값은 false 이고 예전과 똑같이 동작해요.
const APP = !!(window.KkaebiApp && typeof window.KkaebiApp.openNaver === 'function');
let lastApproved = JSON.parse(sessionStorage.getItem('kk_last') || 'null');

function setTab(t) {
  TAB = t;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === t));
  render(true);
  window.scrollTo(0, 0);
}
if (document.body.classList.contains('app')) {
  document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => setTab(b.dataset.t)));
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 3000);
  // 네이버에서 등록하고 깨비로 돌아오면 바로 등록 확인 → 확인된 블로그는 곧장 대기열에서 빠져요
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { refresh(); checkNow(); } });
  window.addEventListener('focus', () => checkNow());
  window.kkResume = () => { refresh(); checkNow(); };  // 앱: 네이버 화면에서 돌아왔을 때
}

let checking = false;
async function checkNow() {
  if (checking || !S || !S.items.some(i => i.status === 'approved')) return;
  checking = true;
  try { const j = await act('verify_all'); if (j.ok && j.done) refresh(); } catch (e) {} finally { checking = false; }
}

async function refresh() {
  try {
    const j = await api('/api/state');
    if (!j.ok) return;
    const prev = S; S = j;
    $('#chip').textContent = j.server.mode + (j.server.running ? ' · 분석 중' : '');
    $('#chip').className = 'chip ' + (j.server.mode === '테스트' ? 'test' : 'on');
    $('#sub').textContent = (j.server.busy || (j.run ? '작업: ' + j.run.source.replace('https://blog.naver.com/', '') : '작업을 골라 주세요')) +
      ' · 오늘 승인 ' + j.today.approved + '/' + j.today.limit;
    const n = j.items.filter(i => i.status === 'review').length;
    $('#badge').textContent = n ? String(n) : '';
    // 방금 승인한 댓글이 등록 확인되면 알려 주기
    if (lastApproved && !j.items.some(i => i.id === lastApproved.id && i.status === 'approved')) {
      if ((j.done_recent || []).some(d => d.id === lastApproved.id)) showDone(lastApproved);
      lastApproved = null; sessionStorage.setItem('kk_last', 'null');
    }
    if (TAB === 'home' || TAB === 'review') render(false, prev);
  } catch (e) { $('#chip').textContent = '연결 끊김'; $('#chip').className = 'chip off'; }
}

function showDone(item) {
  toast('✅ ' + item.nick + '님 답방 완료! 공감 ♡ 도 눌러 주세요', 4000);
  window._justDone = item;
}

function render(force, prev) {
  const m = $('#main');
  // 글을 고치는 중에는(입력칸에 커서) 화면을 다시 그리지 않음
  if (!force && document.activeElement && ['TEXTAREA', 'INPUT', 'SELECT'].includes(document.activeElement.tagName)) return;
  if (TAB === 'home') return renderHome(m);
  if (TAB === 'review') return renderReview(m, force, prev);
  if (force && TAB === 'records') return renderRecords(m);
  if (force && TAB === 'settings') return renderSettings(m);
}

// ---------------- 홈
function renderHome(m) {
  if (!S) return;
  const st = S.stats || {}, sv = S.server;
  const kids = [];
  if (!sv.my_blog_id || (!sv.has_key && sv.mode !== '테스트')) {
    kids.push(h('div', {cls: 'card'}, h('div', {cls: 'who'}, '👋 처음 준비'),
      h('div', {cls: 'msg o'}, !sv.my_blog_id ? '① [설정]에서 내 블로그 아이디를 적어 주세요.' : '',
        !sv.has_key ? (sv.my_blog_id ? '' : '\n') + '② [설정]에서 AI API 키를 넣어 주세요(테스트 모드는 없어도 돼요).' : ''),
      h('button', {cls: 'primary', onclick: () => setTab('settings')}, '설정으로 가기')));
  }
  const runCard = h('div', {cls: 'card'},
    h('div', {cls: 'who'}, S.run ? '지금 작업' : '작업 없음', S.run ? h('small', {}, S.run.mode) : null),
    S.run ? nLink(S.run.source, {cls: 'title'}, S.run.source.replace('https://', '')) :
      h('p', {cls: 'muted'}, '아래에 내 글 주소를 넣고 [댓글 작성자 불러오기]를 눌러 주세요.'),
    S.run ? h('div', {cls: 'stats'}, h('div', {}, h('b', {}, st.total || 0), '전체'), h('div', {}, h('b', {}, (st.waiting || 0)), '남음'),
      h('div', {}, h('b', {}, st.review || 0), '검토'), h('div', {}, h('b', {}, st.done || 0), '완료')) : null,
    S.run ? (sv.running ? h('button', {cls: 'primary gray', onclick: async () => { await act('pause'); refresh(); }}, '⏸ 분석 멈추기')
      : h('button', {cls: 'primary', onclick: async () => { const j = await act('start'); toast(j.ok ? j.msg : j.error, 5000); refresh(); }}, '▶ 이웃 분석 시작')) : null,
    S.run && (st.review || 0) > 0 ? h('button', {cls: 'ghost full', onclick: () => setTab('review')}, '✍️ 검토할 댓글 ' + st.review + '개 보러 가기') : null,
    S.run ? h('button', {cls: 'ghost full', onclick: () => deleteRun(S.run.id, S.run.source)}, '🗑 이 작업 지우기') : null,
    sv.laptop_sync ? h('small', {cls: 'muted'}, '💻 노트북 깨비와 자동 연동 중 · 마지막 ' + sv.laptop_sync) : null);
  kids.push(runCard);
  const url = h('input', {type: 'url', placeholder: 'https://blog.naver.com/내아이디/글번호', id: 'newurl', value: localStorage.getItem('kk_url') || ''});
  kids.push(h('div', {cls: 'card'}, h('div', {cls: 'who'}, '➕ 새 답방 작업'),
    h('p', {cls: 'muted'}, '내 글 주소를 넣으면 그 글에 댓글 단 이웃들을 불러와요. (네이버 앱에서 내 글 → 공유 → 링크 복사)'),
    url, h('button', {cls: 'primary', disabled: sv.collecting, onclick: async () => {
      localStorage.setItem('kk_url', url.value.trim());
      const j = await act('collect', {url: url.value.trim()});
      toast(j.ok ? '댓글 작성자를 불러오는 중이에요…' : j.error, 3500); refresh();
    }}, sv.collecting ? '불러오는 중…' : '댓글 작성자 불러오기'),
    h('button', {cls: 'ghost full', onclick: showRuns}, '📂 예전 작업 고르기')));
  const box = h('div', {id: 'runs'});
  if (RUNS) fillRuns(box);
  kids.push(box);
  if (S.queue && S.queue.length) {
    kids.push(h('h2', {}, '분석 대기 (앞쪽 ' + S.queue.length + '명)'));
    kids.push(...S.queue.slice(0, 8).map(q => h('div', {cls: 'row'}, h('div', {cls: 'grow'}, h('div', {}, q.nick), h('small', {}, q.blog_id)),
      h('button', {onclick: async () => { await act('skip', {id: q.id}); refresh(); }}, '건너뛰기'))));
  }
  kids.push(h('h2', {}, '진행 기록'), h('div', {cls: 'card log'}, (S.logs || []).join('\n') || '아직 기록이 없어요.'));
  m.replaceChildren(...kids);
}

// 작업 목록(3초마다 화면을 다시 그려도 열어 둔 목록이 사라지지 않게 기억)
let RUNS = null;
async function showRuns() {
  RUNS = await api('/api/runs');
  const box = $('#runs'); if (box) fillRuns(box);
}
function closeRuns() { RUNS = null; const box = $('#runs'); if (box) box.replaceChildren(); }
function fillRuns(box) {
  const j = RUNS;
  if (!j.runs.length) { box.replaceChildren(h('div', {cls: 'empty'}, '예전 작업이 없어요.'), h('button', {cls: 'ghost full', onclick: closeRuns}, '닫기')); return; }
  box.replaceChildren(h('h2', {}, '작업 목록'), ...j.runs.map(r => h('div', {cls: 'row' + (r.id === j.current ? ' cur' : '')},
    h('div', {cls: 'grow'}, h('div', {}, r.source.replace('https://blog.naver.com/', '')), h('small', {}, r.mode + ' · 전체 ' + r.total + ' · 남음 ' + r.waiting)),
    h('button', {onclick: async () => { await act('select_run', {id: r.id}); toast('작업을 바꿨어요'); closeRuns(); refresh(); }}, '고르기'),
    h('button', {cls: 'danger', onclick: () => deleteRun(r.id, r.source)}, '지우기'))),
    h('button', {cls: 'ghost full', onclick: closeRuns}, '목록 닫기'));
}
async function deleteRun(id, source) {
  if (!confirm('이 작업을 지울까요?\n' + source.replace('https://', '') + '\n\n이웃 목록·AI 댓글·답방 완료 기록이 함께 지워져요(되돌릴 수 없어요).\n지운 뒤 같은 글 주소로 처음부터 다시 분석할 수 있어요.\n노트북 깨비와 자동 연동 중이면 노트북에서도 지워져요.')) return;
  const j = await act('delete_run', {id});
  toast(j.ok ? '🗑 지웠어요. 같은 주소로 다시 불러올 수 있어요' : j.error, 4000);
  if (j.ok && RUNS) await showRuns();
  refresh();
}

// ---------------- 답방(검토)
// 고른 앱을 직접 지정해서 열어요. (안드로이드는 intent 주소에 앱 패키지를 적으면 '열기: Chrome / NAVER' 선택 창이 뜨지 않아요.
// 그 앱이 없으면 browser_fallback_url 로 보통 주소를 열어요.)
function naverUrl(u) {
  if (APP || !u || !/^https?:\/\//.test(u)) return u;  // 앱: 보통 주소 그대로(앱이 자기 화면에서 열어요)
  const enc = encodeURIComponent(u), rest = u.replace(/^https?:\/\//, '');
  const intent = (path, scheme, pkg) => 'intent://' + path + '#Intent;scheme=' + scheme + ';package=' + pkg + ';S.browser_fallback_url=' + enc + ';end';
  if (openPref === 'app') {
    const inner = 'inappbrowser?url=' + enc + '&target=new&version=6';
    return isAndroid ? intent(inner, 'naversearchapp', 'com.nhn.android.search') : 'naversearchapp://' + inner;
  }
  if (openPref === 'chrome') return isAndroid ? intent(rest, 'https', 'com.android.chrome') : (isIOS ? 'googlechromes://' + rest : u);
  if (openPref === 'samsung') return isAndroid ? intent(rest, 'https', 'com.sec.android.app.sbrowser') : u;
  return u;
}
function openNaver(u) {
  if (APP) KkaebiApp.openNaver(u, ''); else if (openPref === 'browser') window.open(u, '_blank', 'noopener'); else location.href = naverUrl(u);
}
function nLink(u, attrs, ...kids) {
  return h('a', Object.assign({href: naverUrl(u)}, openPref === 'browser' && !APP ? {target: '_blank', rel: 'noopener'} : {}, attrs || {}), ...kids);
}
function renderReview(m, force, prev) {
  if (!S) return;
  if (!S.run) { m.replaceChildren(h('div', {cls: 'empty'}, '작업이 없어요. [홈]에서 새 작업을 만들어 주세요.')); return; }
  const sig = JSON.stringify(S.items.map(i => [i.id, i.status, i.cands.length, i.reason]));
  if (!force && m.dataset.sig === sig) return;
  m.dataset.sig = sig;
  const kids = [];
  if (window._justDone) {
    const d = window._justDone;
    kids.push(h('div', {cls: 'card'}, h('div', {cls: 'who'}, '✅ ', d.nick, '님 답방 완료!'),
      h('p', {cls: 'muted'}, '네이버 댓글 목록에서 내 댓글을 확인했어요. 공감 ♡ 은 글 화면 아래에서 직접 눌러 주세요.'),
      h('div', {cls: 'btns'}, nLink(d.mobile_url, {cls: 'btn'}, '♡ 공감하러 가기'),
        h('button', {onclick: () => { window._justDone = null; render(true); }}, '닫기'))));
  }
  const approved = S.items.filter(i => i.status === 'approved');
  const review = S.items.filter(i => i.status === 'review');
  const working = S.items.filter(i => i.status === 'analyzing' || i.status === 'generating');
  const errors = S.items.filter(i => i.status === 'error');
  approved.forEach(i => kids.push(approvedCard(i)));
  if (review.length) kids.push(reviewCard(review[0]));
  else if (!approved.length) kids.push(h('div', {cls: 'empty'}, S.server.running ? '🔎 이웃 글을 읽고 AI 댓글을 만드는 중이에요…\n잠시만 기다려 주세요.' :
      ((S.stats.waiting || 0) > 0 ? '검토할 댓글이 없어요. [홈]에서 [▶ 이웃 분석 시작]을 눌러 주세요.' : '🎉 이 작업의 답방을 모두 마쳤어요!')));
  if (review.length > 1) {
    kids.push(h('h2', {}, '다음 차례 ' + (review.length - 1) + '명'));
    review.slice(1).forEach(i => kids.push(h('div', {cls: 'row'}, h('div', {cls: 'grow'}, h('div', {}, i.nick), h('small', {}, i.title)),
      h('button', {onclick: async () => { await act('skip', {id: i.id}); refresh(); }}, '건너뛰기'))));
  }
  if (working.length) {
    kids.push(h('h2', {}, '준비 중'));
    working.forEach(i => kids.push(h('div', {cls: 'row'}, h('div', {cls: 'grow'}, h('div', {}, i.nick), h('small', {}, i.label)),
      h('button', {onclick: async () => { await act('skip', {id: i.id}); refresh(); }}, '건너뛰기'))));
  }
  if (errors.length) {
    kids.push(h('h2', {}, '문제가 생긴 이웃'));
    errors.forEach(i => kids.push(h('div', {cls: 'rec'}, h('b', {}, i.nick), ' ', h('small', {}, i.reason),
      h('div', {cls: 'btns'}, h('button', {onclick: async () => { const j = await act('regen', {id: i.id}); if (!j.ok) toast(j.error); refresh(); }}, '다시 만들기'),
        h('button', {onclick: async () => { await act('reanalyze', {id: i.id}); refresh(); }}, '다시 분석'),
        h('button', {onclick: async () => { await act('skip', {id: i.id}); refresh(); }}, '건너뛰기')))));
  }
  m.replaceChildren(...kids);
}

function reviewCard(i) {
  const c = i.cands[0] || {text: '', warnings: []};
  const ta = h('textarea', {rows: 4, value: drafts[i.id] !== undefined ? drafts[i.id] : c.text, oninput: e => { drafts[i.id] = e.target.value; }});
  const go = async (force) => {
    const text = ta.value.trim();
    if (!text) { toast('댓글 내용이 비어 있어요'); return; }
    if (!APP) { try { await navigator.clipboard.writeText(text); } catch (e) {} }
    const win = (S.run.mode === '테스트' || openPref !== 'browser' || APP) ? null : window.open('about:blank', '_blank');
    const j = await act('approve', {id: i.id, text, force: !!force});
    if (j.ok && j.test) { if (win) win.close(); toast('테스트 모드: 기록만 저장했어요(실제 등록 안 함)'); delete drafts[i.id]; refresh(); return; }
    if (!j.ok) {
      if (win) win.close();
      if (j.confirm) { if (confirm('확인해 주세요:\n- ' + j.confirm.join('\n- ') + '\n\n그래도 승인할까요?')) go(true); return; }
      if (j.wait) { toast('스팸으로 보이지 않게 ' + j.wait + '초 뒤에 승인할 수 있어요', 3500); return; }
      toast(j.error || '승인하지 못했어요', 4000); return;
    }
    delete drafts[i.id];
    lastApproved = Object.assign({}, i, {comment_text: text}); sessionStorage.setItem('kk_last', JSON.stringify(lastApproved));
    if (APP) {
      KkaebiApp.openNaver(j.url, text);
      toast('✍ 댓글을 입력칸에 넣어 줄게요! [등록]이랑 공감만 눌러 주세요', 5000);
    } else {
      if (win) win.location.href = j.url; else location.href = naverUrl(j.url);
      toast('📋 댓글을 복사했어요! 네이버 댓글 칸을 길게 눌러 붙여넣고 [등록]을 눌러 주세요', 6000);
    }
    refresh();
  };
  return h('div', {cls: 'card'},
    h('div', {cls: 'who'}, i.nick, h('small', {}, i.blog_id), h('span', {cls: 'pill review'}, '검토 대기')),
    nLink(i.mobile_url, {cls: 'title'}, '「' + i.title + '」'),
    i.preview ? h('details', {}, h('summary', {}, '글 내용 미리 보기'), h('p', {}, i.preview)) : null,
    h('label', {}, 'AI 댓글 (고쳐도 돼요)'), ta,
    ...(c.warnings || []).map(w => h('div', {cls: 'warn'}, '⚠ ' + w)),
    i.reason ? h('div', {cls: 'warn'}, 'ℹ ' + i.reason) : null,
    h('button', {cls: 'primary', onclick: () => go(false)}, S.run.mode === '테스트' ? '✅ 승인(테스트: 기록만)' : '📋 복사하고 네이버 댓글 창 열기'),
    h('div', {cls: 'btns'},
      h('button', {onclick: async () => { const j = await act('regen', {id: i.id}); delete drafts[i.id]; toast(j.ok ? 'AI 가 새로 만드는 중…' : j.error); refresh(); }}, '🔄 다시 만들기'),
      h('button', {onclick: async () => { await act('skip', {id: i.id}); delete drafts[i.id]; toast('건너뛰었어요'); refresh(); }}, '⏭ 건너뛰기')),
    h('p', {cls: 'hint'}, '등록은 네이버 앱(내 계정 로그인)에서 직접 눌러 주세요. 등록하면 서버가 댓글 목록에서 확인하고 자동으로 답방 완료로 바꿔요.'));
}

function approvedCard(i) {
  return h('div', {cls: 'card'},
    h('div', {cls: 'who'}, i.nick, h('span', {cls: 'pill approved'}, '등록 확인 대기')),
    nLink(i.mobile_url, {cls: 'title'}, '「' + i.title + '」'),
    h('div', {cls: 'final'}, i.comment_text),
    h('div', {cls: 'msg o'}, (APP ? '네이버 화면에서 [등록]을 누르면' : '네이버 댓글 칸에 붙여넣고 [등록]을 누르면') + ' 몇 초 안에 자동으로 확인돼요. 깨비로 돌아오면 바로 확인해요.'),
    h('div', {cls: 'btns'},
      h('button', {onclick: async () => { try { await navigator.clipboard.writeText(i.comment_text); } catch (e) {} openNaver(i.comment_url); }}, '📋 다시 복사·열기'),
      h('button', {onclick: async () => { const j = await act('verify', {id: i.id}); if (j.done) { showDone(i); } else toast(j.msg || j.error, 4000); refresh(); }}, '✔ 등록했어요')),
    h('div', {cls: 'btns'},
      h('button', {cls: 'ghost', onclick: async () => { await act('unapprove', {id: i.id}); refresh(); }}, '승인 취소'),
      h('button', {cls: 'ghost', onclick: async () => {
        if (!confirm('네이버에서 내 댓글이 올라간 걸 직접 확인했나요?\n(자동 확인이 안 될 때만 써 주세요)')) return;
        await act('mark_done', {id: i.id}); showDone(i); refresh(); }}, '직접 확인했어요'),
      h('button', {cls: 'ghost', onclick: async () => { await act('skip', {id: i.id}); refresh(); }}, '건너뛰기')));
}

// ---------------- 기록
async function renderRecords(m) {
  const q = h('input', {type: 'search', placeholder: '닉네임·아이디·제목·댓글 검색', value: sessionStorage.getItem('kk_q') || ''});
  const sel = h('select', {}, ...[['', '전체'], ['done', '답방 완료'], ['approved', '등록 확인 대기'], ['review', '검토 대기'], ['skipped', '건너뜀'], ['error', '오류'], ['pending', '대기']]
    .map(([v, t]) => h('option', {value: v}, t)));
  sel.value = sessionStorage.getItem('kk_st') || 'done';
  const list = h('div', {});
  const load = async () => {
    sessionStorage.setItem('kk_q', q.value); sessionStorage.setItem('kk_st', sel.value);
    const j = await api('/api/records?q=' + encodeURIComponent(q.value) + '&status=' + sel.value);
    list.replaceChildren(h('h2', {}, '모두 ' + j.total + '개' + (j.total > j.rows.length ? ' (앞쪽 ' + j.rows.length + '개만 보여요)' : '')),
      ...(j.rows.length ? j.rows.map(r => h('div', {cls: 'rec'},
        h('b', {}, r.nick), ' ', h('small', {}, r.blog_id), h('span', {cls: 'pill ' + r.status}, r.label), r.test ? h('span', {cls: 'pill'}, '테스트') : null,
        r.title ? h('div', {}, r.post_url ? nLink(r.post_url, {}, '「' + r.title + '」') : r.title) : null,
        r.comment_text ? h('div', {cls: 'c'}, r.comment_text) : null,
        r.reason && r.status !== 'done' ? h('small', {}, r.reason) : null,
        h('div', {}, h('small', {}, (r.when || '').replace('T', ' ').slice(0, 16))),
        ['skipped', 'error'].includes(r.status) && r.blog_id ? h('div', {cls: 'btns'}, h('button', {onclick: async () => { const k = await act('reanalyze', {id: r.id}); toast(k.ok ? '대기로 돌렸어요. [홈]에서 분석을 시작해 주세요' : k.error); load(); }}, '다시 분석')) : null))
        : [h('div', {cls: 'empty'}, '기록이 없어요.')]));
  };
  q.addEventListener('change', load); sel.addEventListener('change', load);
  m.replaceChildren(h('div', {cls: 'card'}, q, h('div', {cls: 'sp'}), sel,
    h('div', {cls: 'btns'}, h('a', {cls: 'btn', href: '/api/export?fmt=xlsx'}, '📊 엑셀로 받기'), h('a', {cls: 'btn', href: '/api/export?fmt=csv'}, 'CSV'),
      h('a', {cls: 'btn', href: '/api/backup'}, '💾 백업 파일'))), list);
  load();
}

// ---------------- 설정
async function renderSettings(m) {
  const [j, u] = await Promise.all([api('/api/settings'), api('/api/usage')]);
  const v = j.values, F = {};
  const num = (k, label, hint, step) => { F[k] = h('input', {type: 'number', inputmode: 'decimal', step: step || '1', value: v[k]}); return [h('label', {}, label), F[k], hint ? h('div', {cls: 'hint'}, hint) : null]; };
  F.my_blog_id = h('input', {value: v.my_blog_id, placeholder: '예) kkaebi123 (blog.naver.com/ 뒤에 오는 글자)', autocapitalize: 'off', autocomplete: 'off'});
  F.test_mode = h('input', {type: 'checkbox'}); F.test_mode.checked = !!v.test_mode;
  F.model = h('select', {}, ...j.models.map(([k, t]) => h('option', {value: k}, t))); F.model.value = v.model;
  F.effort = h('select', {}, ...j.efforts.map(k => h('option', {value: k}, {low: '빠르게(추천)', medium: '보통', high: '꼼꼼히'}[k] || k))); F.effort.value = v.effort;
  F.style_rules = h('textarea', {cls: 'big', value: v.style_rules}); F.style_examples = h('textarea', {cls: 'big', value: v.style_examples});
  const save = async () => {
    const vals = {};
    for (const [k, e] of Object.entries(F)) vals[k] = e.type === 'checkbox' ? e.checked : (e.type === 'number' ? Number(e.value) : e.value);
    const r = await act('settings', {values: vals});
    toast(r.ok ? '저장했어요 ✨' : r.error, 3500); refresh();
  };
  const key = h('input', {type: 'password', placeholder: 'sk-ant-로 시작하는 키', autocomplete: 'off'});
  const won = x => Math.round((x || 0) * u.usd_krw).toLocaleString() + '원';
  const sm = u.summary;
  const openOpts = [['app', '네이버 앱'], ['chrome', '크롬']].concat(isAndroid ? [['samsung', '삼성 인터넷']] : []).concat([['browser', '휴대폰에 맡기기']]);
  const openSeg = h('div', {cls: 'seg wrap'}, ...openOpts.map(([k, t]) =>
    h('button', {cls: openPref === k ? 'on' : '', onclick: e => { openPref = k; localStorage.setItem('kk_open2', k); e.target.parentNode.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === e.target)); toast('이제 「' + t + '」' + (k === 'browser' ? '(휴대폰 기본 설정)으로 열어요' : '으로 바로 열어요'), 3000); }}, t)));
  m.replaceChildren(
    h('div', {cls: 'card'}, h('div', {cls: 'who'}, '👤 내 블로그'),
      h('label', {}, '내 블로그 아이디'), F.my_blog_id,
      h('div', {cls: 'hint'}, '내 댓글을 목록에서 빼고, 이웃 글에 내 댓글이 올라왔는지 확인할 때 써요. 네이버 비밀번호는 필요 없어요(받지도 저장하지도 않아요).'),
      h('label', {cls: 'ck'}, F.test_mode, '테스트 모드 (실제 등록 없이 기록만 남기기)'),
      h('label', {}, '댓글 창 여는 방법'), APP ? h('div', {cls: 'msg o'}, '📱 깨비 앱으로 쓰는 중: 네이버 글은 앱 안에서 열리고, AI 댓글이 입력칸에 자동으로 들어가요. [등록]과 공감만 직접 눌러 주세요. (네이버 로그인은 앱 안에서 처음 한 번만)') : openSeg,
      APP ? h('div', {cls: 'btns'}, h('button', {onclick: () => KkaebiApp.changeServer()}, '앱: 서버 주소 바꾸기')) : null,
      APP ? null : h('div', {cls: 'hint'}, '고른 앱으로 \'어느 앱으로 열까요?\' 묻지 않고 바로 열어요. 내 네이버 계정이 로그인된 앱을 골라 주세요(그래야 바로 [등록]할 수 있어요). 고른 앱이 휴대폰에 없으면 기본 브라우저로 열려요. [휴대폰에 맡기기]는 예전처럼 휴대폰이 정해요(고르는 창이 뜰 수 있어요). 이 설정은 이 휴대폰에만 저장돼요.'),
      h('button', {cls: 'primary', onclick: save}, '저장')),
    h('div', {cls: 'card'}, h('div', {cls: 'who'}, '🤖 AI 댓글'),
      h('label', {}, 'AI API 키 ' + (j.key.set ? '(등록됨: ' + j.key.masked + ')' : '(없음)')), key,
      j.key.from_env ? h('div', {cls: 'hint'}, '서버 설정(환경 변수)의 키를 쓰고 있어요.') : null,
      h('div', {cls: 'btns'}, h('button', {onclick: async () => { const r = await act('set_key', {key: key.value}); toast(r.ok ? '키를 저장했어요' : r.error, 3500); if (r.ok) renderSettings(m); }}, '키 저장'),
        j.key.set && !j.key.from_env ? h('button', {cls: 'danger', onclick: async () => { if (confirm('저장한 키를 지울까요?')) { await act('delete_key'); renderSettings(m); } }}, '키 지우기') : null),
      h('label', {}, '모델'), F.model, h('label', {}, '생각 정도'), F.effort,
      h('label', {}, '댓글 말투 규칙'), F.style_rules, h('label', {}, '내 댓글 예시'), F.style_examples,
      h('button', {cls: 'primary', onclick: save}, '저장')),
    h('div', {cls: 'card'}, h('div', {cls: 'who'}, '🛡 속도·한도 (스팸 방지)'),
      ...num('daily_comment_limit', '하루 최대 승인 댓글 수'),
      ...num('min_comment_interval_sec', '승인 사이 최소 간격(초)'),
      ...num('max_blogs_per_run', '분석 시작 1번에 분석할 최대 블로그 수'),
      ...num('min_post_comments', '이웃 최신 글 댓글이 이보다 적으면 건너뛰기 (0 = 확인 안 함)'),
      ...num('max_post_age_days', '최신 글이 이 날짜보다 오래됐으면 건너뛰기 (0 = 제한 없음)'),
      ...num('max_comment_pages', '댓글 목록 최대 쪽 수(100개씩)'),
      ...num('max_body_chars', '본문은 앞에서 몇 글자까지 읽을지'),
      ...num('min_delay_sec', '블로그 사이 쉬는 시간(최소, 초)', '', '0.1'),
      ...num('max_delay_sec', '블로그 사이 쉬는 시간(최대, 초)', '', '0.1'),
      ...num('similarity_threshold', '예전 댓글과 너무 비슷하면 경고(0.3~0.95)', '', '0.05'),
      ...num('usd_krw', '환율(원/달러, 비용 표시용)'),
      h('button', {cls: 'primary', onclick: save}, '저장')),
    h('div', {cls: 'card'}, h('div', {cls: 'who'}, '💰 AI 비용'),
      h('div', {cls: 'stats'}, h('div', {}, h('b', {}, won(sm.today.cost)), '오늘'), h('div', {}, h('b', {}, won(sm.month.cost)), '이번 달'),
        h('div', {}, h('b', {}, won(sm.total.cost)), '전체'), h('div', {}, h('b', {}, sm.total.calls), '호출'))),
    h('div', {cls: 'card'}, h('div', {cls: 'who'}, '📲 홈 화면에 추가'),
      h('p', {cls: 'muted'}, '아이폰: Safari 아래 [공유] → [홈 화면에 추가]\n안드로이드: Chrome 오른쪽 위 ⋮ → [홈 화면에 추가]\n앱처럼 아이콘을 눌러 바로 열 수 있어요.'),
      h('button', {cls: 'ghost full', onclick: async () => { await api('/api/logout', {}); location.reload(); }}, '이 휴대폰에서 로그아웃')),
    h('p', {cls: 'hint tc'}, '깨비 답방 메이트 서버판 ' + (S ? S.version : '')));
}
"""
