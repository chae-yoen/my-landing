"""Playwright 브라우저 관리.

- 실제 설치된 Edge/Chrome 을 '보이는 창'으로 띄운다(사용자가 무엇을 하는지 항상 볼 수 있음).
- 로그인은 사용자가 그 창에서 직접 한다. 아이디/비밀번호를 프로그램이 다루지 않는다.
- 로그인 세션은 사용자 데이터 폴더의 브라우저 프로필에 저장되어 다음 실행에도 유지된다.
- 자동화 탐지 회피 옵션, User-Agent 위장, CAPTCHA 우회 등은 일절 사용하지 않는다.
"""
from __future__ import annotations

import html
import json
import logging
import os
import random
import re
import sys
import time
from pathlib import Path

from ..config import browser_profile_dir, data_dir, debug_dir
from . import urls
from .errors import BlockedByNaver, BrowserUnavailable

log = logging.getLogger(__name__)

_NO_POPUP_JS = "try { window.open = function () { return null; }; } catch (e) {}"

_SELECTORS_FILE = Path(__file__).with_name("selectors.json")


_WORK_TAB_HTML = """<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>깨비 분석용 탭</title>
<style>body{font-family:sans-serif;margin:0;display:flex;align-items:center;justify-content:center;height:90vh;color:#555;background:#f7faf8}
div{text-align:center;line-height:1.7}b{color:#03C75A;font-size:20px}</style></head>
<body><div><b>🔎 깨비 분석용 탭</b><br>프로그램이 이웃 글을 읽을 때 쓰는 탭이에요.<br>신경 쓰지 않아도 돼요. (닫으면 필요할 때 다시 열려요)</div></body></html>"""
_HOME_DEFAULT_MSG = ("깨비 프로그램에서 '검토 대기' 이웃을 고르고 [승인하고 등록하러 가기]를 누르면 "
                     "여기에 그 이웃 글의 댓글 창이 열리고 댓글이 써져요.")
_HOME_HTML = """<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>깨비 답방 메이트</title>
<style>body{font-family:'Malgun Gothic','Apple SD Gothic Neo',sans-serif;background:#fff;color:#222;
display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
.box{max-width:560px;padding:36px 40px;border:2px solid #03C75A;border-radius:18px;text-align:center}
h1{color:#03C75A;font-size:24px;margin:0 0 16px}p{font-size:16px;line-height:1.7;margin:8px 0}
.sub{color:#888;font-size:13px}</style></head><body><div class="box">
<h1>🧡 깨비의 블로그 답방 메이트</h1><p>{msg}</p>
<p class="sub">맨 왼쪽 탭은 프로그램이 이웃 글을 읽는 분석용 탭이에요. 건너뛸 블로그도 지나가니 신경 쓰지 않아도 돼요.</p>
</div></body></html>"""


_MARK_SUBMIT_JS = """([sels, hold]) => {
  let b = null;
  for (const s of sels) { b = document.querySelector(s); if (b) break; }
  if (!b) return;
  b.scrollIntoView({block: 'center'});
  b.style.outline = '4px solid #ff4d4f'; b.style.outlineOffset = '2px';
  const old = document.getElementById('kkaebi-hold'); if (old) old.remove();
  if (!(hold > 0)) return;
  const tag = document.createElement('div');
  tag.id = 'kkaebi-hold';
  tag.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);background:#03c75a;color:#fff;'
    + 'padding:10px 18px;border-radius:22px;font:bold 15px sans-serif;z-index:2147483647;box-shadow:0 3px 12px rgba(0,0,0,.25)';
  document.body.appendChild(tag);
  const pe = b.style.pointerEvents, op = b.style.opacity;
  b.style.pointerEvents = 'none'; b.style.opacity = '0.45';
  let n = hold;
  const tick = () => {
    if (n <= 0) { b.style.pointerEvents = pe; b.style.opacity = op; tag.remove(); return; }
    tag.textContent = '⏳ 스팸 방지: ' + n + '초 뒤에 [등록]을 누를 수 있어요';
    n -= 1; setTimeout(tick, 1000);
  };
  tick();
}"""


# 댓글 창 탭 안에서 '등록' 순간을 직접 알아채는 작은 감시 스크립트(읽기만 함, 아무것도 누르지 않음).
# 네이버가 등록 요청을 보내고 받은 '성공' 응답, [등록] 클릭 시각을 window.__kkaebi 에 적어 둔다.
WATCH_JS = r"""(() => {
  if (window.__kkaebiHooked) return true;
  window.__kkaebiHooked = true;
  const k = window.__kkaebi = {created: 0, ok: false, seen: 0, clicked: 0};
  const isCreate = (u) => { u = String(u || ''); return u.indexOf('commentBox') >= 0 && /create/i.test(u); };
  const mark = (txt) => {
    k.created = Date.now();
    try { const s = txt.indexOf('{'), e = txt.lastIndexOf('}');
          const d = JSON.parse(txt.slice(s, e + 1)); if (d && d.success === true) k.ok = true; } catch (e) {}
  };
  try {
    const XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u) { this.__kkU = u; return XO.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () {
      if (isCreate(this.__kkU)) this.addEventListener('load', () => { try { mark(this.responseText || ''); } catch (e) {} });
      return XS.apply(this, arguments);
    };
  } catch (e) {}
  try {
    if (window.fetch) {
      const F = window.fetch;
      window.fetch = function (r) {
        const u = typeof r === 'string' ? r : (r && r.url);
        const p = F.apply(this, arguments);
        if (isCreate(u)) p.then(res => res.clone().text().then(mark)).catch(() => {});
        return p;
      };
    }
  } catch (e) {}
  try {  // 스크립트 태그 방식 요청도 '보냈다'는 것만은 알 수 있게
    new PerformanceObserver(l => l.getEntries().forEach(en => { if (isCreate(en.name)) k.seen = Date.now(); }))
      .observe({type: 'resource', buffered: true});
  } catch (e) {}
  document.addEventListener('click', (e) => {
    const t = e.target && e.target.closest && e.target.closest('.u_cbox_btn_upload, [class*="btn_upload"]');
    if (t) k.clicked = Date.now();
  }, true);
  return true;
})()"""


def _norm(s: str) -> str:
    return re.sub(r"\s+", "", s or "")


def load_selectors() -> dict:
    sel = json.loads(_SELECTORS_FILE.read_text(encoding="utf-8"))
    override = data_dir() / "selectors.json"
    if override.exists():
        try:
            sel.update(json.loads(override.read_text(encoding="utf-8")))
        except Exception:
            pass
    return sel


class NaverBrowser:
    def __init__(self, settings, demo: bool = False, log=print):
        self.settings = settings
        self.demo = demo
        self.log = log
        self.sel = load_selectors()
        self._pw = None
        self.ctx = None
        self._work_page = None
        self._home_page = None  # 사용자에게 보여 주는 '안내 탭' (검토 대기 이웃이 없을 때 앞에 보임)
        self._closed = True
        self._last_nav = 0.0
        self.channel_used = ""
        self.demo_server = None
        self._cdp_keep = {}
        self._front_page = None  # 사용자에게 마지막으로 보여 준 탭
        self._popups = []  # 분석용 탭에서 네이버 화면이 스스로 띄운 새 창(빈 창) → 바로 닫음
        self.popups_closed = 0
        self._last_api = 0.0
        self.wait_hook = None  # 엔진이 넣어 줌: 기다리는 틈에 사용자 댓글 등록 확인
        self.deadline_fn = None  # 엔진이 넣어 줌: 이웃 한 명 분석에 남은 시간(초) 또는 None
        self._ahead_page = None
        self.work_tab_renewals = 0  # 멈춘 분석용 탭을 새로 바꾼 횟수

    # ------------------------------------------------------------------
    def _channels(self) -> list[str]:
        if self.channel_used:
            # 다시 열 때는 처음 쓴 브라우저 그대로(다른 브라우저가 같은 프로필을 쓰면 안 됨)
            return [self.channel_used]
        ch = (self.settings.browser_channel or "auto").lower()
        if ch != "auto":
            return [ch]
        if sys.platform == "win32":
            return ["msedge", "chrome", "chromium"]
        if sys.platform == "darwin":
            return ["chrome", "msedge", "chromium"]
        return ["chromium", "chrome", "msedge"]

    @property
    def alive(self) -> bool:
        return self.ctx is not None and not self._closed

    def start(self):
        if self.alive:
            return
        from playwright.sync_api import sync_playwright

        if self._pw is None:
            self._pw = sync_playwright().start()
        headless = os.environ.get("KKAEBI_HEADLESS") == "1"
        profile = browser_profile_dir(demo=self.demo)
        errors = []
        for ch in self._channels():
            kwargs = dict(
                user_data_dir=str(profile),
                headless=headless,
                locale="ko-KR",
                args=[],
            )
            if headless:
                kwargs["viewport"] = {"width": 1200, "height": 900}
            else:
                # 화면 크기를 고정하지 않고 실제 창 크기를 그대로 쓴다.
                # (고정하면 노트북처럼 화면이 작거나 배율이 큰 PC에서 아래쪽 [등록] 버튼이
                #  창 밖으로 잘려 스크롤해도 보이지 않는 문제가 있었음)
                kwargs["no_viewport"] = True
                kwargs["args"].append("--start-maximized")
            if self.demo:
                # 데모 모드: 모든 응답은 내장 샘플로 채우고, 브라우저의 '미리 연결' 같은
                # 부수적 연결도 실제 인터넷으로 나가지 않도록 존재하지 않는 로컬 프록시로 막는다.
                kwargs["proxy"] = {"server": "http://127.0.0.1:9"}
                kwargs["args"].append("--dns-prefetch-disable")
            if ch == "chromium":
                exe = os.environ.get("KKAEBI_CHROMIUM_PATH")
                if exe:
                    kwargs["executable_path"] = exe
            else:
                kwargs["channel"] = ch
            for attempt in range(3 if self.channel_used else 1):
                try:
                    self.ctx = self._pw.chromium.launch_persistent_context(**kwargs)
                    self.channel_used = ch
                    break
                except Exception as e:  # 해당 브라우저가 없음 / 방금 닫힌 창이 아직 정리 중
                    errors.append(f"{ch}: {str(e).splitlines()[0][:120]}")
                    time.sleep(1.5)
            if self.ctx is not None:
                break
        if self.ctx is None:
            raise BrowserUnavailable(
                "브라우저를 실행하지 못했어요. Microsoft Edge 또는 Chrome 이 설치되어 있는지 확인해 주세요.\n"
                + "\n".join(errors)
            )
        self._closed = False
        self.ctx.on("close", lambda *_: self._on_closed())
        self.ctx.set_default_timeout(30000)
        if self.demo:
            from ..demo.server import DemoNaver

            self.demo_server = DemoNaver()
            self.ctx.route("**/*", self.demo_server.handle)
            self.demo_server.install_login_cookie(self.ctx)
        self.ctx.on("page", self._on_new_page)
        self._work_page = self.ctx.pages[0] if self.ctx.pages else self.ctx.new_page()
        self._lighten(self._work_page)
        self._label_work_tab(self._work_page)
        self.log(f"브라우저 실행 완료 ({self.channel_used}{', 데모' if self.demo else ''})")

    def _on_closed(self):
        self._closed = True
        self.ctx = None
        self._work_page = None
        self._ahead_page = None
        self._home_page = None
        self._front_page = None

    def mark_closed(self):
        """창이 닫혔다는 것을 확실히 표시(Playwright 자체는 유지해서 다음에 바로 다시 열 수 있게)."""
        try:
            if self.ctx is not None:
                self.ctx.close()
        except Exception:
            pass
        self._on_closed()

    @property
    def ever_started(self) -> bool:
        return self.channel_used != ""

    def close(self):
        try:
            if self.ctx is not None:
                self.ctx.close()
        except Exception:
            pass
        self._on_closed()
        try:
            if self._pw is not None:
                self._pw.stop()
        except Exception:
            pass
        self._pw = None

    # ------------------------------------------------------------------
    @property
    def page(self):
        if not self.alive:
            self.start()
        if self._work_page is None or self._work_page.is_closed():
            self._work_page = self._new_work_tab()
        return self._work_page

    @property
    def ahead_page(self):
        """다음 이웃 댓글 창을 미리 띄워 두는 두 번째 작업 탭(사진 없이 가볍게)."""
        if not self.alive:
            self.start()
        if self._ahead_page is None or self._ahead_page.is_closed():
            self._ahead_page = self._new_work_tab()
        return self._ahead_page

    def _tab_responds(self, p, ms: int = 3000) -> bool:
        """탭이 살아서 대답하는지(엣지가 재운 탭·멈춘 탭은 대답이 없음). 시간 제한이 있어 여기서 멈추지 않는다."""
        try:
            p.wait_for_function("() => true", timeout=ms)
            return True
        except Exception as e:
            if "closed" in str(e).lower():
                raise
            return False

    def _wake(self, p):
        """엣지 '잠자는 탭' 등으로 얼어 있는 탭을 깨운다."""
        s = None
        try:
            s = self.ctx.new_cdp_session(p)
            s.send("Page.setWebLifecycleState", {"state": "active"})
        except Exception as e:
            log.debug("wake tab failed: %s", e)
        finally:
            try:
                if s is not None:
                    s.detach()
            except Exception:
                pass

    def renew_work_tabs(self):
        """분석용 탭(들)을 닫고 새로 연다(멈춘 탭 대신). 다음에 쓸 때 새 탭이 만들어진다."""
        for name in ("_work_page", "_ahead_page"):
            p = getattr(self, name)
            setattr(self, name, None)
            if p is not None:
                try:
                    if not p.is_closed():
                        p.close(run_before_unload=False)
                except Exception:
                    pass
        self.work_tab_renewals += 1

    def ensure_work_tabs_ok(self) -> str:
        """분석 전에 분석용 탭이 대답하는지 본다. 멈춰 있으면 깨우고, 그래도 안 되면 새 탭으로 바꾼다.

        반환: '' (괜찮음) / 'woke' (깨워서 해결) / 'renewed' (새 탭으로 바꿈)
        """
        if not self.alive:
            return ""
        bad = []
        for p in (self._work_page, self._ahead_page):
            if p is None or p.is_closed():
                continue
            if not self._tab_responds(p):
                bad.append(p)
        if not bad:
            return ""
        for p in bad:
            self._wake(p)
        if all(self._tab_responds(p, 2000) for p in bad):
            return "woke"
        self.renew_work_tabs()
        return "renewed"

    def _new_work_tab(self):
        """분석용 탭을 새로 만든다: 빈(about:blank) 탭으로 두지 않고, 사용자가 보던 탭이 계속 앞에 있게."""
        p = self.ctx.new_page()
        self._lighten(p)
        self._label_work_tab(p)
        self._restore_front()
        return p

    @staticmethod
    def _local_page(name: str, content: str) -> str:
        """안내 화면을 내 PC의 작은 파일로 만들어 그 주소를 돌려준다.

        빈 탭(about:blank)에 글자만 넣어 두면, 엣지가 안 보는 탭을 재웠다가 다시 열 때 내용이 사라져
        '빈 창'으로 보였다. 파일 주소로 열면 다시 열려도 그대로 보인다.
        """
        f = data_dir() / "pages" / name
        f.parent.mkdir(parents=True, exist_ok=True)
        if not f.exists() or f.read_text(encoding="utf-8") != content:
            f.write_text(content, encoding="utf-8")
        return f.resolve().as_uri()

    @classmethod
    def _label_work_tab(cls, p):
        try:
            if (p.url or "about:blank") == "about:blank":
                p.goto(cls._local_page("work.html", _WORK_TAB_HTML), wait_until="domcontentloaded", timeout=5000)
        except Exception:
            try:
                p.set_content(_WORK_TAB_HTML)
            except Exception:
                pass

    def front(self, p):
        """사용자가 볼 탭을 맨 앞에 세우고 기억해 둔다(새 탭이 생겨도 다시 이 탭을 앞으로)."""
        try:
            p.bring_to_front()
            self._front_page = p
        except Exception:
            pass

    def _restore_front(self):
        for p in (self._front_page, self._home_page):
            if p is not None and not p.is_closed():
                try:
                    p.bring_to_front()
                    return
                except Exception:
                    pass

    _API_FETCH_JS = """
async ([u, ms]) => {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(u, {credentials: 'include', cache: 'no-store', signal: ac.signal});
    return r.ok ? await r.text() : null;
  } catch (e) { return null; } finally { clearTimeout(t); }
}
"""

    def api_get(self, url: str, referer: str = "", timeout_ms: int = 10000) -> str | None:
        """탭을 새로 열거나 이동하지 않고, 이미 네이버 블로그 화면인 분석용 탭에서 네이버가 화면에서
        부르는 목록(글자만)을 그대로 받아 온다(로그인 쿠키 그대로). 댓글 창을 여는 것보다 훨씬 빠르다.

        쓸 수 있는 탭이 없거나 데모면 None → 원래 방식(댓글 창 열기)으로.
        """
        if self.demo or not self.alive:
            return None
        page = None
        for p in (self._work_page, self._ahead_page):
            try:
                if p is not None and not p.is_closed() and (p.url or "").startswith("https://m.blog.naver.com/"):
                    page = p
                    break
            except Exception:
                continue
        if page is None:
            return None
        gap = 0.35 - (time.time() - self._last_api)
        if gap > 0:
            time.sleep(gap)
        self._last_api = time.time()
        try:
            return page.evaluate(self._API_FETCH_JS, [url, timeout_ms])
        except Exception as e:
            if "closed" in str(e).lower() and page.is_closed() and not self.alive:
                raise
            return None

    _API_FETCH_MANY_JS = """
async ([urls, ms, conc]) => {
  const out = new Array(urls.length).fill(null);
  let i = 0;
  const one = async (u) => {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), ms);
    try {
      const r = await fetch(u, {credentials: 'include', cache: 'no-store', signal: ac.signal});
      return r.ok ? await r.text() : null;
    } catch (e) { return null; } finally { clearTimeout(t); }
  };
  const worker = async () => { while (i < urls.length) { const k = i++; out[k] = await one(urls[k]); } };
  await Promise.all(Array.from({length: Math.max(1, Math.min(conc, urls.length))}, worker));
  return out;
}
"""

    def _api_tab(self):
        for p in (self._work_page, self._ahead_page):
            try:
                if p is not None and not p.is_closed() and (p.url or "").startswith("https://m.blog.naver.com/"):
                    return p
            except Exception:
                continue
        return None

    def api_get_many(self, urls_: list[str], timeout_ms: int = 10000, conc: int = 4) -> list | None:
        """api_get 을 여러 개 한꺼번에(동시에 conc 개씩). 쓸 수 있는 탭이 없으면 None."""
        if self.demo or not self.alive or not urls_:
            return None
        page = self._api_tab()
        if page is None:
            return None
        self._last_api = time.time()
        try:
            return page.evaluate(self._API_FETCH_MANY_JS, [urls_, timeout_ms, conc])
        except Exception as e:
            if "closed" in str(e).lower() and page.is_closed() and not self.alive:
                raise
            return None

    def ensure_api_tab(self, blog_id: str) -> bool:
        """목록을 바로 읽을 수 있게 분석용 탭을 네이버 블로그 주소(글자만 있는 가벼운 글 목록)로 옮겨 둔다."""
        if self.demo or not self.alive:
            return False
        if self._api_tab() is not None:
            return True
        try:
            self.page.goto(urls.post_list_api_url(blog_id), wait_until="domcontentloaded", timeout=15000)
        except Exception as e:
            if "closed" in str(e).lower() and not self.alive:
                raise
            return False
        return self._api_tab() is not None

    def is_work_tab(self, p) -> bool:
        return p is not None and (p is self._work_page or p is self._ahead_page)

    def wait_ms(self, page, default_ms: int) -> int:
        """분석용 탭에서 기다릴 최대 시간: 이웃 한 명 분석 제한(20초)에 남은 시간을 넘지 않게."""
        if not self.is_work_tab(page) or self.deadline_fn is None:
            return default_ms
        try:
            left = self.deadline_fn()
        except Exception:
            left = None
        if left is None:
            return default_ms
        return int(max(1500, min(default_ms, left * 1000)))

    _WORK_BLOCK = [
        "*.jpg*", "*.jpeg*", "*.png*", "*.gif*", "*.webp*", "*.bmp*", "*.ico*",
        "*.woff*", "*.ttf*", "*.otf*", "*.mp4*", "*.m3u8*", "*.webm*",
        "*://*phinf.pstatic.net/*", "*://postfiles.pstatic.net/*", "*://blogfiles.pstatic.net/*",
        "*://blogthumb.pstatic.net/*",
    ]

    def _lighten(self, page):
        """프로그램이 글을 '읽기만' 하는 작업 탭에서는 사진·영상·글꼴을 내려받지 않는다.

        (글자와 댓글만 필요하므로 훨씬 빨라지고 데이터도 덜 쓴다.
         사용자가 보는 탭(댓글 창, 원본 글 열기)은 그대로 다 보여준다.)
        브라우저 안에서 바로 막아서(파이썬을 거치지 않음) 두 탭이 동시에 떠도 느려지지 않는다.
        """
        try:
            # 이 탭에서 네이버 화면이 새 창을 띄우지 못하게(사용자 눈엔 빈 창만 생김)
            page.add_init_script(_NO_POPUP_JS)
        except Exception:
            pass
        if not self.demo:
            try:
                cdp = self.ctx.new_cdp_session(page)
                cdp.send("Network.enable")
                cdp.send("Network.setBlockedURLs", {"urls": self._WORK_BLOCK})
                self._cdp_keep[id(page)] = cdp
                return
            except Exception:
                pass  # 크로뮴 계열이 아니면 아래 방식으로

        def handler(route, request):
            if request.resource_type in ("image", "media", "font"):
                return route.abort()
            return route.fallback()

        try:
            page.route("**/*", handler)
        except Exception:
            pass

    def _on_new_page(self, p):
        """분석용 탭(사용자가 안 보는 탭)에서 열린 새 창은 사용자에게 빈 창으로 보이기만 하므로 닫을 목록에 넣는다.
        (사용자가 댓글 창 등에서 직접 연 새 창은 건드리지 않음)"""
        try:
            op = p.opener()
        except Exception:
            return
        if op is not None and (op is self._work_page or op is self._ahead_page):
            self._popups.append(p)

    def reap_popups(self) -> int:
        """분석용 탭이 띄운 새 창을 닫는다(작업 스레드에서 자주 부름)."""
        n = 0
        while self._popups:
            p = self._popups.pop()
            try:
                if not p.is_closed():
                    p.close()
                    n += 1
            except Exception:
                pass
        if n:
            self.popups_closed += n
            self._restore_front()
        return n

    def _respect_gap(self):
        gap = max(0.5, float(self.settings.nav_gap_sec))
        end = self._last_nav + gap + random.uniform(0, gap * 0.6)
        while True:
            left = end - time.time()
            if left <= 0:
                break
            time.sleep(min(left, 0.15))
            if self.wait_hook:
                try:
                    self.wait_hook()  # 기다리는 동안에도 사용자가 등록했는지 계속 살핀다
                except Exception as e:
                    if "closed" in str(e).lower():
                        raise
        self._last_nav = time.time()

    def goto(self, url: str, page=None, settle: bool = True, referer: str | None = None,
             wait: str = "domcontentloaded"):
        """자동 페이지 이동(속도 제한 + 차단 감지 포함)."""
        page = page or self.page
        self._respect_gap()
        kw = {"referer": referer} if referer else {}
        # 분석용 탭은 네이버 화면이 보통 2~3초면 뜬다: 15초 넘게 안 뜨면 멈춘 걸로 보고 빨리 포기(→ 탭을 새로 바꿔 다시 시도)
        resp = page.goto(url, wait_until=wait, timeout=self.wait_ms(page, 15000) if self.is_work_tab(page) else 30000, **kw)
        status = resp.status if resp else 0
        if status == 429:
            raise BlockedByNaver("네이버가 요청이 너무 많다고 응답했어요(429). 한참 쉬었다가 다시 시도해 주세요.")
        self.check_block_url(page)
        if settle:
            try:
                page.wait_for_load_state("networkidle", timeout=self.wait_ms(page, 7000))
            except Exception:
                pass
        return resp

    def check_block_url(self, page):
        u = (page.url or "").lower()
        for part in self.sel["block_url_parts"]:
            if part.lower() in u:
                raise BlockedByNaver("네이버 보안 확인/접근 제한 화면이 나타났어요. 브라우저 창에서 직접 확인해 주세요.")

    def check_block_text(self, page):
        try:
            text = page.evaluate("() => document.body ? document.body.innerText.slice(0, 4000) : ''")
        except Exception:
            return
        for t in self.sel["block_texts"]:
            if t in text:
                raise BlockedByNaver(f"네이버 보안 확인 문구가 감지됐어요('{t}'). 브라우저 창에서 직접 확인해 주세요.")

    # ------------------------------------------------------------------
    def is_logged_in(self) -> bool:
        if not self.alive:
            return False
        try:
            names = {c["name"] for c in self.ctx.cookies(["https://nid.naver.com", "https://blog.naver.com"])}
        except Exception:
            return False
        return "NID_AUT" in names and "NID_SES" in names

    def open_login(self):
        # 로그인은 사진(보안 문자 등)이 다 보이는 일반 탭에서 한다
        if not self.alive:
            self.start()
        p = self.ctx.new_page()
        p.goto(urls.LOGIN_URL, wait_until="domcontentloaded")
        self.front(p)

    def show_home(self, msg: str = "", front: bool = True):
        """안내 탭을 보여 준다.

        이웃 글을 읽는 '분석용 탭'은 건너뛸 블로그도 지나가므로, 사용자가 볼 탭은
        이 안내 탭과 '검토 대기' 이웃의 댓글 창뿐이 되도록 앞에 세워 둔다.
        """
        if not self.alive:
            return None
        p = self._home_page
        if p is None or p.is_closed():
            p = self.ctx.new_page()
            self._home_page = p
        content = _HOME_HTML.replace("{msg}", html.escape(msg or _HOME_DEFAULT_MSG))
        try:
            p.goto(self._local_page("home.html", content), wait_until="domcontentloaded", timeout=5000)
        except Exception:
            try:
                p.set_content(content)
            except Exception:
                pass
        if front:
            self.front(p)
        return p

    def has_home(self) -> bool:
        return self._home_page is not None and not self._home_page.is_closed()

    def reveal(self, url: str):
        """보안 확인 화면처럼 사용자가 직접 봐야 하는 화면을 사진까지 다 보이는 탭으로 연다."""
        try:
            self.open_for_user(url)
        except Exception:
            pass

    def fetch_my_blog_id(self) -> str | None:
        if self.demo and self.demo_server:
            return self.demo_server.MY_ID
        try:
            self.goto(urls.MY_BLOG_URL, settle=False)
            bid = urls.blog_id_from_href(self.page.url)
            if bid:
                return bid
        except BlockedByNaver:
            raise
        except Exception:
            pass
        return None

    def open_for_user(self, url: str):
        """사용자가 직접 보고 작업할 수 있도록 새 탭으로 연다(자동 입력/클릭 없음)."""
        if not self.alive:
            self.start()
        p = self.ctx.new_page()
        p.goto(url, wait_until="domcontentloaded")
        self.front(p)
        return p

    # 댓글 창 탭에서는 글 본문 사진·영상은 받지 않는다(댓글 칸만 필요 → 훨씬 빨리 뜨고 덜 버벅임).
    # 프로필 사진·스티커·댓글 칸은 그대로 보인다. 브라우저 안에서 바로 막아서 지연이 없다.
    _HEAVY_URLS = [
        "*://postfiles.pstatic.net/*", "*://blogfiles.pstatic.net/*", "*://mblogthumb-phinf.pstatic.net/*",
        "*://blogthumb.pstatic.net/*", "*://mblogvideo-phinf.pstatic.net/*",
        "*.mp4*", "*.m3u8*",
    ]

    def _light_comment_tab(self, p):
        if self.demo:
            return
        try:
            cdp = self.ctx.new_cdp_session(p)
            cdp.send("Network.enable")
            cdp.send("Network.setBlockedURLs", {"urls": self._HEAVY_URLS})
            self._cdp_keep[id(p)] = cdp
            p.on("close", lambda _p=None, k=id(p): self._cdp_keep.pop(k, None))
        except Exception:
            pass

    def watch_tab(self, p):
        """댓글 창 탭에 등록 감시 스크립트를 넣는다(새로고침해도 다시 들어가게)."""
        try:
            if not getattr(p, "_kkaebi_init", False):
                p.add_init_script(WATCH_JS)
                p._kkaebi_init = True
        except Exception:
            pass
        try:
            p.evaluate(WATCH_JS)
        except Exception:
            pass

    def _new_comment_tab(self, url: str):
        """새 댓글 창 탭: 뒤에서 네이버 화면이 뜰 때까지 다 불러온 다음에 쓴다(빈 탭이 앞에 보이지 않게).

        끝내 못 열면 빈 탭을 남기지 않고 닫은 뒤 오류를 낸다.
        """
        p = self.ctx.new_page()
        self._restore_front()  # 새 탭은 빈 화면으로 앞에 튀어나오므로, 보던 탭을 다시 앞으로
        self._light_comment_tab(p)
        try:
            p.add_init_script(WATCH_JS)
            p._kkaebi_init = True
        except Exception:
            pass
        last = None
        for t in (20000, 25000):
            try:
                p.goto(url, wait_until="domcontentloaded", timeout=t)
                return p
            except Exception as e:
                if "closed" in str(e).lower() and p.is_closed():
                    raise
                last = e
        try:
            p.close()
        except Exception:
            pass
        raise RuntimeError(f"네이버 댓글 창을 열지 못했어요(네이버 응답 지연): {str(last).splitlines()[0][:80] if last else ''}")

    def preload_page(self, url: str, front: bool = True, keep=None):
        """다음에 답방할 이웃의 댓글 창을 미리 열어 둔다(입력은 하지 않음).

        front=True 면 이 탭을 맨 앞에 보여 준다(사용자가 바로 볼 수 있게).
        front=False 면 뒤에서만 열고 keep 탭(지금 쓰는 댓글 창)을 다시 앞으로.
        """
        if not self.alive:
            self.start()
        p = self._new_comment_tab(url)
        try:
            if front:
                self.front(p)
            elif keep is not None and not keep.is_closed():
                self.front(keep)
            elif self._front_page is not None and not self._front_page.is_closed() and self._front_page is not p:
                self._restore_front()
            else:
                for other in reversed(self.ctx.pages):
                    if other is not p and not self.is_work_tab(other) and not other.is_closed():
                        self.front(other)
                        break
        except Exception:
            pass
        return p

    def comment_page(self, url: str, page=None):
        """댓글 창 탭을 준비해서 맨 앞에 세운다(미리 열어 둔 탭이 있으면 그걸 그대로)."""
        if not self.alive:
            self.start()
        if page is not None and not page.is_closed():
            p = page
        else:
            p = self._new_comment_tab(url)
        self.front(p)
        self.raise_window(p)
        return p

    def raise_window(self, p):
        """브라우저 창이 깨비 프로그램 창 뒤에 숨어 있거나 최소화돼 있으면 화면 맨 앞으로 꺼낸다.

        (탭만 앞으로 세우면 창 자체는 뒤에 있어서 '안 열린 것처럼' 보였음)
        사용자가 [승인하고 등록하러 가기]를 눌렀을 때만 쓴다.
        """
        if os.environ.get("KKAEBI_HEADLESS") == "1" or self.ctx is None:
            return
        s = None
        try:
            s = self.ctx.new_cdp_session(p)
            wid = s.send("Browser.getWindowForTarget")["windowId"]
            state = (s.send("Browser.getWindowBounds", {"windowId": wid}).get("bounds") or {}).get("windowState")
            back = state if state in ("normal", "maximized", "fullscreen") else "maximized"
            # 최소화했다가 되살리면 운영체제가 그 창을 맨 앞으로 올려 준다
            s.send("Browser.setWindowBounds", {"windowId": wid, "bounds": {"windowState": "minimized"}})
            s.send("Browser.setWindowBounds", {"windowId": wid, "bounds": {"windowState": back}})
            p.bring_to_front()
        except Exception as e:
            log.debug("raise window failed: %s", e)
        finally:
            try:
                if s is not None:
                    s.detach()
            except Exception:
                pass

    def open_comment_draft(self, url: str, text: str, page=None, stop=None, hold_sec: int = 0):
        """댓글 창을 열고 입력칸에 댓글을 '미리 써 두기'만 한다. 반환: (page, filled)"""
        p = self.comment_page(url, page)
        return p, self.fill_draft(p, url, text, stop=stop, hold_sec=hold_sec)

    def fill_draft(self, p, url: str, text: str, stop=None, hold_sec: int = 0) -> bool:
        """이미 연 댓글 창 탭의 입력칸에 댓글을 써 둔다. [등록] 버튼은 절대 누르지 않는다.

        stop(): 사용자가 이미 [등록]을 눌렀으면 True → 더 이상 써 넣지 않는다(두 번 써지는 것 방지).
        hold_sec: 스팸 방지 간격이 남았으면 그동안 [등록] 버튼 위에 남은 초를 보여 주고 잠깐 막아 둔다.
        끝내 못 쓰면 False (클립보드 붙여넣기로 안내)
        """
        stop = stop or (lambda: False)
        filled = False
        last_err = ""
        for attempt in range(2):  # 오래 붙잡고 있지 않게(분석도 그동안 멈춤): 안 되면 복사해 둔 걸 붙여넣기
            if stop():
                return True
            if attempt:
                # 댓글 창이 닫혔거나(바깥을 눌러 시트가 내려감 등) 화면이 바뀌었으면 댓글 창을 새로 연다
                try:
                    p.goto(url, wait_until="domcontentloaded", timeout=20000)
                except Exception as e:
                    if "closed" in str(e).lower():
                        raise
                    last_err = type(e).__name__
                    continue
            try:
                filled = self._fill_comment(p, text, stop=stop)
            except Exception as e:
                if "closed" in str(e).lower():
                    raise
                last_err = type(e).__name__
                filled = False
            if filled:
                break
        if filled and not stop():
            try:
                # 사용자가 찾기 쉽도록 [등록] 버튼을 화면에 보이게 하고 강조만 한다(클릭하지 않음)
                p.evaluate(_MARK_SUBMIT_JS, [self.sel.get("comment_submit_button", []), int(hold_sec or 0)])
            except Exception:
                pass
        elif not filled:
            self.log("댓글 칸에 미리 써 두지 못했어요" + (f"({last_err})" if last_err else "")
                     + ". 로그인 상태를 확인해 주세요. 프로그램의 [✍ 다시 써 넣기]를 누르거나, 복사해 둔 댓글을 붙여넣기(Ctrl+V)해 주세요.")
        return filled

    def _box_text(self, box) -> str:
        return box.evaluate("e => (e.value !== undefined ? e.value : e.innerText) || ''")

    def _wait_input(self, p, sel: str, wait_ms: int, stop) -> bool:
        """입력칸이 보일 때까지 기다린다. 페이지는 다 떴는데 한참 안 보이면(댓글 시트가 닫힘 등) 빨리 포기."""
        t0 = time.time()
        loc = p.locator(sel).first
        while True:
            try:
                if loc.is_visible():
                    return True
            except Exception as e:
                if "closed" in str(e).lower():
                    raise
            el = time.time() - t0
            if el * 1000 >= wait_ms or stop():
                return False
            if el > 5:
                try:
                    if p.evaluate("document.readyState") == "complete":
                        return False
                except Exception as e:
                    if "closed" in str(e).lower():
                        raise
            p.wait_for_timeout(120)

    def _fill_comment(self, p, text: str, wait_ms: int = 15000, stop=None) -> bool:
        """입력칸을 찾아 댓글을 넣고, 실제로 들어갔는지 확인한다. (페이지가 늦게 초기화되며 지우는 경우 다시 넣음)"""
        stop = stop or (lambda: False)
        sel = ", ".join(self.sel["comment_input"])
        if not self._wait_input(p, sel, wait_ms, stop):
            return bool(stop())
        box = p.locator(sel).first
        try:
            box.scroll_into_view_if_needed(timeout=1500)
        except Exception:
            pass
        want = _norm(text)[:30]

        def has_text() -> bool:
            try:
                return want in _norm(self._box_text(box))
            except Exception:
                return False

        def type_in():
            # 입력칸 위를 덮는 안내 문구가 있으면 그걸 눌러 입력칸을 활성화
            for g in self.sel.get("comment_input_guide", []):
                gl = p.locator(g).first
                try:
                    if gl.count() and gl.is_visible():
                        gl.click(timeout=1000)
                        p.wait_for_timeout(80)
                        break
                except Exception:
                    pass
            try:
                box.click(timeout=1000)
            except Exception:
                box.evaluate("e => e.focus()")
            # 이전에 남아 있던 글자만 지우고 새로 입력 (입력칸 안에서만 전체 선택)
            box.evaluate("""e => { e.focus();
                if (e.value !== undefined) { e.value = ''; }
                else { const r = document.createRange(); r.selectNodeContents(e);
                       const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); } }""")
            p.keyboard.press("Backspace")
            p.keyboard.insert_text(text)

        def js_insert():
            # 키보드 입력이 안 먹을 때: 브라우저의 '글자 넣기' 기능으로 직접 넣기
            box.evaluate(
                """(e, t) => { e.focus();
                    if (e.value !== undefined) { e.value = t; }
                    else { const r = document.createRange(); r.selectNodeContents(e);
                           const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
                           if (!document.execCommand('insertText', false, t)) { e.innerText = t; } }
                    e.dispatchEvent(new Event('input', {bubbles: true}));
                    e.dispatchEvent(new KeyboardEvent('keyup', {bubbles: true})); }""",
                text,
            )

        for step in range(3):
            if stop():
                return True  # 사용자가 이미 등록함 → 다시 써 넣지 않음
            if step < 2:
                type_in()
            else:
                js_insert()
            # 넣은 직후 페이지가 초기화되며 지우는 경우가 있어 잠깐 지켜본다
            ok_since = None
            for _ in range(12):
                p.wait_for_timeout(100)
                if has_text():
                    ok_since = ok_since or time.time()
                    if time.time() - ok_since >= 0.45:
                        return True
                else:
                    if stop():
                        return True  # 입력칸이 비워진 건 사용자가 [등록]을 눌렀기 때문
                    ok_since = None
                    if step < 2:
                        break
        return has_text()

    def save_snapshot(self, page, name: str) -> Path | None:
        """구조 분석 실패 시 원인 확인용 HTML 저장(최근 20개만 보관)."""
        try:
            d = debug_dir()
            safe = re.sub(r"[^A-Za-z0-9_.-]", "_", name)[:80]
            path = d / f"{time.strftime('%Y%m%d-%H%M%S')}_{safe}.html"
            path.write_text(page.content(), encoding="utf-8")
            files = sorted(d.glob("*.html"))
            for old in files[:-20]:
                old.unlink(missing_ok=True)
            return path
        except Exception:
            return None
