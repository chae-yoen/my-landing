"""안드로이드 '깨비 답방' 앱: 서버 화면이 앱 기능을 쓰는지, 댓글 넣기 스크립트가 제대로 도는지(실제 Chromium).

앱의 네이버 화면(WebView)도 Chromium 이라, 앱이 주입하는 android/app/src/main/res/raw/kk_fill.js 를 그대로 돌려 본다.
스크립트는 글자만 넣고 [등록]·공감은 절대 누르지 않아야 한다.
"""
import json
import os
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

sync_api = pytest.importorskip("playwright.sync_api")
RAW = ROOT / "android" / "app" / "src" / "main" / "res" / "raw"
TEXT = "소금빵 겉바속촉 너무 맛있어 보여요! 저도 주말에 가 볼래요 😊"

NAVER_LIKE = """<!doctype html><html><body>
<div class="Interact__comment_area"><button class="Interact__comment_btn--x" onclick="openLayer()">댓글 3</button></div>
<div class="u_likeit_list_module"><a class="u_likeit_button" onclick="window.liked=1">공감</a></div>
<div id="layer" style="display:none">
  <ul><li class="u_cbox_comment"><span class="u_cbox_contents">다른 분 댓글</span></li></ul>
  <div class="u_cbox_write_box __LOGIN__"><div class="u_cbox_inbox">
    <div class="u_cbox_text" contenteditable="true"></div></div>
    <div class="u_cbox_guide">__GUIDE__</div>
    <button class="u_cbox_btn_upload" onclick="window.submitted=1">등록</button></div>
</div>
<script>
function openLayer(){ setTimeout(function(){ document.getElementById('layer').style.display='block';
  // 네이버처럼 처음 한 번은 화면이 초기화되며 입력칸을 비움
  setTimeout(function(){ document.querySelector('.u_cbox_text').innerText=''; }, 300); }, 400); }
</script></body></html>"""


@pytest.fixture(scope="module")
def browser():
    with sync_api.sync_playwright() as p:
        b = None
        for kw in ({}, {"executable_path": "/opt/pw-browsers/chromium"}):
            try:
                b = p.chromium.launch(**kw)
                break
            except Exception as e:  # noqa: BLE001
                err = e
        if b is None:  # 브라우저가 없는 환경(CI 등)
            pytest.skip(f"chromium 없음: {err}")
        yield b
        b.close()


def _fill(page, text=TEXT):
    js = (RAW / "kk_fill.js").read_text(encoding="utf-8").replace("__KK_TEXT__", json.dumps(text, ensure_ascii=False))
    page.evaluate(js)


def _state_until(page, want, sec=15):
    t = time.time()
    while time.time() - t < sec:
        if page.evaluate("window.__kkState || ''") == want:
            return True
        page.wait_for_timeout(100)
    return False


def test_fill_opens_comments_inserts_text_and_never_presses_register(browser):
    page = browser.new_page()
    page.set_content(NAVER_LIKE.replace("__LOGIN__", "u_cbox_type_logged_in").replace("__GUIDE__", ""))
    _fill(page)
    assert _state_until(page, "ok")  # 화면이 한 번 지워도 다시 넣고, 1초 동안 그대로인지 확인
    assert page.inner_text(".u_cbox_text").strip() == TEXT
    page.wait_for_timeout(1500)
    assert page.evaluate("!window.submitted && !window.liked")  # [등록]·공감은 누르지 않음
    # 사용자가 [등록]을 누르면 → 목록에 올라오고 입력칸이 비워짐 → 'posted'
    page.evaluate("""t => { window.submitted = 1; const li = document.createElement('li');
        li.innerHTML = '<span class="u_cbox_contents"></span>'; li.firstChild.innerText = t;
        document.querySelector('ul').prepend(li); document.querySelector('.u_cbox_text').innerText = ''; }""", TEXT)
    assert _state_until(page, "posted", 5)
    page.close()


def test_fill_reports_login_needed_when_logged_out(browser):
    page = browser.new_page()
    page.set_content(NAVER_LIKE.replace("__LOGIN__", "u_cbox_type_logged_out").replace("__GUIDE__", "댓글을 작성하려면 로그인 해주세요."))
    _fill(page)
    assert _state_until(page, "login")
    assert page.inner_text(".u_cbox_text").strip() == ""  # 로그인 안 했으면 넣지 않음
    page.close()


def test_server_page_uses_app_bridge(browser, tmp_path):
    from tests.test_server import ME, _setup, _wait
    from kkaebi.server.api import Api
    from kkaebi.server.web import Auth, WebServer

    db, store, w, http, gen = _setup(tmp_path)
    api = Api(db, store, w)
    web = WebServer(api, Auth("correct-horse-9", tmp_path), host="127.0.0.1", port=0)
    web.start(block=False)
    try:
        assert api.act({"action": "collect", "url": f"https://blog.naver.com/{ME}/223000001"})["ok"]
        assert _wait(lambda: w.run_id is not None and not w._jobs and not w.busy)
        assert api.act({"action": "start"})["ok"]
        assert _wait(lambda: not w.running and not w._gen_inflight, 60)
        ctx = browser.new_context(user_agent="Mozilla/5.0 (Linux; Android 14; SM-S911N; wv) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36")
        ctx.add_init_script("""window.__calls = []; window.KkaebiApp = {
            version: () => '1.0', openNaver: (u, t) => window.__calls.push([u, t]),
            copyText: () => {}, changeServer: () => window.__calls.push(['server']) };""")
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        base = f"http://127.0.0.1:{web.port}"
        page.goto(base + "/")
        page.fill("input[type=password]", "correct-horse-9")
        page.keyboard.press("Enter")
        page.wait_for_selector("#tabs")
        page.click("#tabs button[data-t=review]")
        btn = page.locator("button.primary", has_text="네이버 댓글 창 열기").first
        btn.wait_for()
        text = page.locator(".card textarea").first.input_value()
        btn.click()
        page.wait_for_function("() => window.__calls.length > 0")
        url, sent = page.evaluate("window.__calls[0]")
        assert "blog.naver.com" in url and sent == text and text
        # 글 제목 링크도 보통 주소(앱이 자기 화면에서 엶), intent:// 주소를 쓰지 않음
        hrefs = page.eval_on_selector_all("a.title", "as => as.map(a => a.getAttribute('href'))")
        assert hrefs and all(h.startswith("https://") for h in hrefs)
        page.click("#tabs button[data-t=settings]")
        page.locator("button", has_text="앱: 서버 주소 바꾸기").click()
        assert page.evaluate("window.__calls.some(c => c[0] === 'server')")
        assert not errors, errors
        ctx.close()
    finally:
        web.stop()
        w.stop_all()
