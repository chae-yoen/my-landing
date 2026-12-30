// 깨비 앱: 네이버 글 화면에서 댓글 창을 열고 AI 댓글을 입력칸에 넣는다.
// [등록] 버튼과 공감은 절대 누르지 않는다(사용자가 직접). 상태는 window.__kkState 에 남긴다:
//   opening(댓글 창 여는 중) → ok(넣음) → posted(목록에 내 댓글이 올라옴)
//   login(네이버 로그인 필요) / fail(입력칸을 못 찾음)
(function (t) {
  if (window.__kkFillRun) return;
  window.__kkFillRun = 1;
  window.__kkState = 'opening';
  var IN = "#naverComment__write_textarea, [contenteditable='true'].u_cbox_text, " +
           ".u_cbox_inbox [contenteditable='true'], textarea.u_cbox_text, .u_cbox_inbox textarea";
  function norm(s) { return (s || '').replace(/\s+/g, ' ').trim(); }
  function vis(e) { if (!e) return false; var r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }
  function boxText(b) { return norm(b.value !== undefined ? b.value : b.innerText); }
  var want = norm(t).slice(0, 30), n = 0, clicks = 0, okTicks = 0, done = false, started = Date.now();
  function listed() {
    var c = document.querySelectorAll('.u_cbox_contents');
    for (var i = 0; i < c.length; i++) { if (norm(c[i].innerText).indexOf(want) >= 0) return true; }
    return false;
  }
  function openComments() {
    var bs = document.querySelectorAll("[class*='Interact__comment_btn'], [class*='comment_btn'], .btn_comment");
    for (var i = 0; i < bs.length; i++) { if (vis(bs[i])) { bs[i].click(); return true; } }
    return false;
  }
  function put(b) {
    var g = document.querySelector('.u_cbox_write_box .u_cbox_guide');
    if (vis(g)) { try { g.click(); } catch (e) {} }
    b.focus();
    if (b.value !== undefined) { b.value = t; }
    else {
      var r = document.createRange(); r.selectNodeContents(b);
      var s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
      if (!document.execCommand('insertText', false, t)) b.innerText = t;
    }
    b.dispatchEvent(new Event('input', {bubbles: true}));
    b.dispatchEvent(new KeyboardEvent('keyup', {bubbles: true}));
  }
  var iv = setInterval(function () {
    n++;
    var b = document.querySelector(IN);
    if (done) {  // 넣은 뒤: 사용자가 [등록]을 누르면 목록에 올라오는지만 지켜봄
      if (listed() && (!b || boxText(b).indexOf(want) < 0)) { window.__kkState = 'posted'; clearInterval(iv); }
      if (Date.now() - started > 30 * 60 * 1000) clearInterval(iv);
      return;
    }
    if (n > 60) { window.__kkState = 'fail'; clearInterval(iv); return; }
    var lo = document.querySelector('.u_cbox_type_logged_out');
    if (lo && vis(lo)) { window.__kkState = 'login'; clearInterval(iv); return; }
    if (!b || !vis(b)) {
      if (clicks < 3 && n % 4 === 1 && openComments()) clicks++;
      return;
    }
    if (boxText(b).indexOf(want) >= 0) {
      // 넣은 직후 화면이 초기화되며 지우는 경우가 있어 1초 동안 그대로인지 보고 끝냄
      if (++okTicks >= 2) {
        done = true; window.__kkState = 'ok';
        try { b.scrollIntoView({block: 'center'}); } catch (e) {}
      }
      return;
    }
    okTicks = 0;
    try { put(b); } catch (e) {}
  }, 500);
})(__KK_TEXT__);
