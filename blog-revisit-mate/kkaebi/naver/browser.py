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
from urllib.parse import parse_qs, urlparse
from pathlib import Path

from ..config import browser_profile_dir, data_dir, debug_dir
from . import urls
from .errors import STEP_STOPS, BlockedByNaver, BrowserUnavailable

log = logging.getLogger(__name__)

_NO_POPUP_JS = "try { window.__kkOpen = window.open; window.open = function () { return null; }; } catch (e) {}"
# 분석용 창은 화면에 안 보이게 작게 접어 둔다(사용자 창에는 안내 탭과 댓글 창만 보이게)
_WORK_WINDOW_STATE = "minimized"

_SELECTORS_FILE = Path(__file__).with_name("selectors.json")


_WORK_TAB_HTML = """<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>깨비 분석용 탭</title>
<style>body{font-family:sans-serif;margin:0;display:flex;align-items:center;justify-content:center;height:90vh;color:#555;background:#f7faf8}
div{text-align:center;line-height:1.7}b{color:#03C75A;font-size:20px}</style></head>
<body><div><b>🔎 깨비 분석용 창</b><br>프로그램이 이웃 글을 읽을 때 쓰는 창이에요. 작게 접어 둔 채로 두면 돼요.<br>신경 쓰지 않아도 돼요. (닫으면 필요할 때 다시 열려요)</div></body></html>"""
_OPENING_HTML = """<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>⏳ 블로그 여는 중…</title>
<style>body{font-family:sans-serif;margin:0;display:flex;align-items:center;justify-content:center;height:90vh;color:#444;background:#f7faf8}
div{text-align:center;line-height:1.8}b{color:#03C75A;font-size:22px}</style></head>
<body><div><b>⏳ 깨비가 블로그를 여는 중이에요…</b><br>곧 댓글 창이 뜨고 댓글이 써져요. 잠깐만 기다려 주세요!</div></body></html>"""
_HOME_DEFAULT_MSG = ("깨비 프로그램에서 '검토 대기' 이웃을 고르고 [승인하고 등록하러 가기]를 누르면 "
                     "여기에 그 이웃 글의 댓글 창이 열리고 댓글이 써져요.")
_HOME_HTML = """<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>깨비 답방 메이트</title>
<style>body{font-family:'Malgun Gothic','Apple SD Gothic Neo',sans-serif;background:#fff;color:#222;
display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
.box{max-width:560px;padding:36px 40px;border:2px solid #03C75A;border-radius:18px;text-align:center}
h1{color:#03C75A;font-size:24px;margin:0 0 16px}p{font-size:16px;line-height:1.7;margin:8px 0}
.sub{color:#888;font-size:13px}</style></head><body><div class="box">
<h1>🧡 깨비의 블로그 답방 메이트</h1><p>{msg}</p>
<p class="sub">이웃 글 분석은 작게 접어 둔 '깨비 분석용 창'에서 따로 해요. 이 창에는 안내 탭과 내가 답방할 댓글 창만 열려요.</p>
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


def _no_session_restore(profile: Path):
    """브라우저를 켤 때 지난번 탭이 되살아나 쌓이지 않게 프로필 설정을 맞춘다(깨비 전용 프로필만)."""
    f = Path(profile) / "Default" / "Preferences"
    try:
        if not f.exists():
            return
        data = json.loads(f.read_text(encoding="utf-8"))
        prof = data.setdefault("profile", {})
        sess = data.setdefault("session", {})
        if prof.get("exit_type") == "Normal" and prof.get("exited_cleanly") is True and sess.get("restore_on_startup") == 5:
            return
        prof["exit_type"] = "Normal"  # '비정상 종료' 뒤 탭 복원 안내/자동 복원 안 함
        prof["exited_cleanly"] = True
        sess["restore_on_startup"] = 5  # 시작할 때 새 탭만(지난 탭 복원 안 함)
        tmp = f.with_suffix(".kkaebi.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, f)
    except Exception as e:
        log.debug("session restore pref skipped: %s", e)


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
        self.urgent_fn = None  # 엔진이 넣어 줌: 사용자가 댓글 창을 기다리는 중이면 True(분석 쪽 기다림을 짧게)
        self.cut_short = False  # 위 이유로 분석 쪽 기다림을 짧게 끊은 적이 있음
        self._blank_seen: dict = {}  # 주인 없는 빈 탭을 처음 본 시각(오래 비어 있으면 닫음)
        self.last_beat = 0.0  # 분석 쪽이 브라우저를 기다리며 마지막으로 '살아 있음'을 알린 시각
        self._ahead_page = None
        self.work_tab_renewals = 0  # 멈춘 분석용 탭을 새로 바꾼 횟수
        self._own: dict[int, str] = {}  # 프로그램이 연 탭: id(page) → 'home'/'work'/'user'
        self._making_own = False  # 지금 프로그램이 탭을 여는 중(새 창 막기 목록에 넣지 않게)
        self._started_at = 0.0
        self._last_tidy = 0.0
        self.tabs_tidied = 0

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
        _no_session_restore(profile)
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
        self._started_at = time.time()
        first = self.ctx.pages[0] if self.ctx.pages else self.ctx.new_page()
        # 지난번에 열려 있던 탭이 되살아나 쌓이지 않게(창이 지저분해지던 원인) 첫 탭 하나만 남긴다
        for extra in list(self.ctx.pages):
            if extra is not first:
                try:
                    extra.close(run_before_unload=False)
                    self.tabs_tidied += 1
                except Exception:
                    pass
        self._home_page = first
        self._own[id(first)] = "home"
        self.show_home(front=False)
        self.log(f"브라우저 실행 완료 ({self.channel_used}{', 데모' if self.demo else ''})")

    def _on_closed(self):
        self._own.clear()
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
        """탭이 살아서 대답하는지(엣지가 재운 탭·멈춘 탭은 대답이 없음). 시간 제한이 있어 여기서 멈추지 않는다.
        0.3초씩 끊어 보다가 건너뛰기·댓글 창 우선이면 '괜찮음'으로 치고 바로 돌아간다(여기서 몇 초씩 붙잡지 않게)."""
        end = time.time() + ms / 1000
        while True:
            try:
                p.wait_for_function("() => true", timeout=max(50, int(min(300, (end - time.time()) * 1000))))
                return True
            except Exception as e:
                if "closed" in str(e).lower():
                    raise
                if time.time() >= end:
                    return False
                if self.is_work_tab(p) and self._ev_stop():
                    return True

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

    def settle_work_tabs(self):
        """한 이웃이 10초를 넘겼을 때: 대답하는 분석용 탭은 하던 걸 멈추고 그대로 다시 쓰고(창이 새로 안 생김),
        멈춘 탭만 닫아서 다음에 새로 연다."""
        # 먼저 두 탭 모두 기다리지 않고 바로 비운다(무거운 화면이 하던 일을 멈추게) → 그다음 대답하는지 짧게 본다
        self.stop_tab_loading(self._work_page, self._ahead_page)
        for name in ("_work_page", "_ahead_page"):
            p = getattr(self, name)
            if p is None or p.is_closed():
                continue
            if self._tab_responds(p, 1500):
                continue
            setattr(self, name, None)
            try:
                p.close(run_before_unload=False)
            except Exception:
                pass
        self.work_tab_renewals += 1

    def stop_work_loading(self):
        """분석용 탭들이 띄워 둔 무거운 블로그 화면을 비운다(사용자 댓글 창이 네트워크·CPU를 다 쓰도록).

        불러오기만 멈추면 이미 뜬 화면의 스크립트(움직이는 그림·광고 등)는 계속 돌아서 CPU를 먹으므로
        가벼운 안내 화면으로 바꿔 둔다. 기다리지 않는다(분석은 다음 이웃 때 어차피 새로 연다).
        """
        self.stop_tab_loading(self._work_page, self._ahead_page)

    def stop_tab_loading(self, *pages):
        """주어진 분석용 탭의 화면을 기다리지 않고 바로 비운다(건너뛴 블로그가 뒤에서 계속 뜨며
        컴퓨터·인터넷을 붙잡아 다음 이웃 분석이 버벅이지 않게). 화면이 멈춰 있어도 브라우저 쪽에서 바꾼다."""
        blank = self._local_page("work.html", _WORK_TAB_HTML)
        for p in pages:
            s = None
            try:
                if p is None or p.is_closed():
                    continue
                s = self.ctx.new_cdp_session(p)
                s.send("Page.stopLoading")
                s.send("Page.navigate", {"url": blank})
            except Exception as e:
                log.debug("stop loading failed: %s", e)
            finally:
                try:
                    if s is not None:
                        s.detach()
                except Exception:
                    pass

    def ensure_work_tabs_ok(self) -> str:
        """분석 전에 분석용 탭이 대답하는지 본다. 멈춰 있으면 깨우고, 그래도 안 되면 새 탭으로 바꾼다.

        반환: '' (괜찮음) / 'woke' (깨워서 해결) / 'renewed' (새 탭으로 바꿈)
        """
        if not self.alive or self._urgent():
            return ""  # 사용자가 댓글 창을 기다리는 중이면 점검은 다음에(여기서 몇 초씩 붙잡지 않게)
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
        """분석용 탭을 사용자 창이 아닌 '분석용 창'에 만든다(작게 접어 둠).

        사용자 창(안내 탭·댓글 창)에는 분석하느라 지나가는 블로그 탭이 하나도 생기지 않고,
        창이 저절로 앞으로 튀어나오지도 않는다.
        """
        p = None
        # 두 번째 분석용 탭은 첫 번째와 같은 분석용 창에 연다(창이 여러 개 생기지 않게)
        other = self._work_page if self._work_page is not None and not self._work_page.is_closed() else (
            self._ahead_page if self._ahead_page is not None and not self._ahead_page.is_closed() else None)
        if other is not None and self._tab_responds(other, 1500):
            p = self._open_from(other, "work")
        if p is None:
            p = self._open_window("work")
        if p is None:  # 창을 따로 못 만드는 브라우저: 예전처럼 탭으로
            p = self._track(self._plain_new_page(), "work")
        self._lighten(p)
        self._label_work_tab(p)
        self._tuck_away(p)
        return p

    def _plain_new_page(self):
        self._making_own = True
        try:
            return self.ctx.new_page()
        finally:
            self._making_own = False

    def _track(self, p, role: str):
        self._own[id(p)] = role
        try:
            p.on("close", lambda *_: self._own.pop(id(p), None))
        except Exception:
            pass
        return p

    def _cdp_any(self):
        for p in [self._home_page, self._front_page, self._work_page, self._ahead_page] + list(self.ctx.pages):
            try:
                if p is not None and not p.is_closed():
                    return self.ctx.new_cdp_session(p)
            except Exception:
                continue
        return None

    def _open_window(self, role: str, background: bool = True):
        """새 창을 하나 만들어 그 첫 탭을 돌려준다(분석용 창은 바로 작게 접음). 못 만들면 None."""
        s = self._cdp_any()
        if s is None:
            return None
        params = {"url": "about:blank", "newWindow": True, "background": background}
        if role == "work":
            params["windowState"] = _WORK_WINDOW_STATE
        self._making_own = True
        try:
            with self.ctx.expect_page(timeout=10000) as info:
                try:
                    s.send("Target.createTarget", params)
                except Exception:
                    params.pop("windowState", None)  # 옛 브라우저는 이 값을 모름
                    s.send("Target.createTarget", params)
            return self._track(info.value, role)
        except Exception as e:
            log.debug("open window failed: %s", e)
            return None
        finally:
            self._making_own = False
            try:
                s.detach()
            except Exception:
                pass

    def _open_from(self, anchor, role: str):
        """anchor 탭과 같은 창에 새 탭을 연다. 못 열면 None."""
        self._making_own = True
        before = {id(q) for q in self.ctx.pages}
        try:
            with self.ctx.expect_page(timeout=3000) as info:
                anchor.evaluate("() => { const o = window.__kkOpen || window.open; o.call(window, 'about:blank', '_blank', 'noopener'); }")
            return self._track(info.value, role)
        except Exception as e:
            log.debug("open tab from anchor failed: %s", e)
            # 탭은 열렸는데 늦게 알려진 경우: 또 하나 만들지 않고 그 탭을 쓴다(빈 탭이 남지 않게)
            late = [q for q in self.ctx.pages if id(q) not in before and id(q) not in self._own
                    and (q.url or "about:blank") == "about:blank"]
            if late:
                return self._track(late[-1], role)
            return None
        finally:
            self._making_own = False

    def _tuck_away(self, p):
        """분석용 창을 작게 접어 둔다(이미 접혀 있거나 접을 수 없으면 그대로)."""
        if os.environ.get("KKAEBI_HEADLESS") == "1":
            return
        s = None
        try:
            s = self.ctx.new_cdp_session(p)
            w = s.send("Browser.getWindowForTarget")
            if (w.get("bounds") or {}).get("windowState") != _WORK_WINDOW_STATE:
                s.send("Browser.setWindowBounds", {"windowId": w["windowId"], "bounds": {"windowState": _WORK_WINDOW_STATE}})
        except Exception as e:
            log.debug("tuck away failed: %s", e)
        finally:
            try:
                if s is not None:
                    s.detach()
            except Exception:
                pass

    def _new_user_tab(self):
        """사용자가 볼 탭(댓글 창·로그인 등)을 사용자 창(안내 탭이 있는 창)에 연다. 분석용 창에는 절대 안 열림."""
        anchors = [self._home_page, self._front_page] + [
            q for q in self.ctx.pages if self._own.get(id(q)) in ("home", "user")]
        t0 = time.time()
        seen = set()
        for a in anchors:
            if time.time() - t0 > 1.5:
                break  # 깨어 있는 탭을 찾느라 오래 끌지 않고 새 창으로
            try:
                if a is None or id(a) in seen or a.is_closed() or self.is_work_tab(a):
                    continue
                seen.add(id(a))
                if not self._tab_responds(a, 500):
                    self._wake(a)  # 엣지가 재운 안내 탭이면 깨워서 그 창에 연다
                    if not self._tab_responds(a, 500):
                        continue
            except Exception:
                continue
            p = self._open_from(a, "user")
            if p is not None:
                return p
        p = self._open_window("user", background=False)
        if p is not None:
            return p
        return self._track(self._plain_new_page(), "user")

    def tidy_tabs(self) -> int:
        """중구난방으로 쌓인 탭을 정리한다(자주 불러도 가벼움).

        닫는 것: 이미 바뀐 옛 분석용 탭, 되살아난 지난 탭, 안내 탭 중복, 분석용 창에 생긴 다른 탭.
        사용자가 직접 연 탭(댓글 창에서 누른 링크 등)은 건드리지 않는다.
        """
        if not self.alive:
            return 0
        now = time.time()
        if now - self._last_tidy < 2.0:
            return 0
        self._last_tidy = now
        keep = {id(q) for q in (self._home_page, self._work_page, self._ahead_page) if q is not None}
        n = 0
        for q in list(self.ctx.pages):
            if id(q) in keep:
                continue
            role = self._own.get(id(q))
            close = False
            if role in ("work", "home"):
                close = True  # 이미 새로 바꾼 옛 분석용 탭 / 옛 안내 탭
            elif role is None and (q.url or "about:blank") == "about:blank":
                # 깨비가 만들다 만 빈 탭(늦게 열린 탭 등): 5초 넘게 비어 있으면 닫는다(사람이 연 새 탭은 about:blank 가 아님)
                first = self._blank_seen.setdefault(id(q), now)
                close = now - first > 5
                if not close:
                    continue
            elif role is None:
                url = q.url or ""
                try:
                    op = q.opener()
                except Exception:
                    op = None
                if op is not None and self.is_work_tab(op):
                    close = True  # 분석용 탭이 띄운 새 창
                elif "/pages/home.html" in url.replace("\\", "/") or "/pages/work.html" in url.replace("\\", "/"):
                    close = True  # 깨비 안내 탭 중복(지난번 창에서 되살아난 것)
                elif op is None and now - self._started_at < 30:
                    close = True  # 브라우저를 켜자마자 되살아난 지난 탭
            if close:
                try:
                    q.close(run_before_unload=False)
                    n += 1
                except Exception:
                    pass
        self.tabs_tidied += n
        return n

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
            return self.ev(page, self._API_FETCH_JS, [url, timeout_ms])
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
            return self.ev(page, self._API_FETCH_MANY_JS, [urls_, timeout_ms, conc], default_ms=timeout_ms + 3000)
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
            self._goto_sliced(self.page, urls.post_list_api_url(blog_id), "domcontentloaded",
                              self.wait_ms(self.page, 15000))
        except Exception as e:
            if "closed" in str(e).lower() and not self.alive:
                raise
            return False
        return self._api_tab() is not None

    def is_work_tab(self, p) -> bool:
        return p is not None and (p is self._work_page or p is self._ahead_page)

    def ev(self, page, js: str, arg=None, default_ms: int = 10000):
        """page.evaluate 와 같지만, 분석 중인 분석용 탭에서는 남은 시간(10초 제한) 안에 꼭 돌아온다.

        무거운 블로그 화면이 브라우저를 붙잡고 있어도 여기서 끝없이 기다리지 않는다
        (시간이 넘으면 Playwright TimeoutError → 엔진이 그 이웃을 이유와 함께 건너뜀).
        js 는 함수 모양 문자열이어야 한다(예: "(a) => ...").
        """
        if not self.is_work_tab(page):
            return page.evaluate(js, arg)
        left = None
        if self.deadline_fn is not None:
            try:
                left = self.deadline_fn()
            except Exception:
                left = None
        # 분석 중이 아니어도(뒤에서 등록 확인·목록 다시 읽기 등) 나눠서 기다린다: 그사이 [승인하고 등록하러 가기]를
        # 누르면 0.3초 안에 끊고 댓글 창부터 연다(전엔 이 확인이 끝날 때까지 수십 초씩 기다리기도 했음)
        return self._ev_sliced(page, js, arg, self.wait_ms(page, default_ms))

    _EV_START = """async ([__id, __kk]) => {
  window.__kkev = {id: __id};
  Promise.resolve().then(() => (%s)(__kk)).then(
    v => { if (window.__kkev && window.__kkev.id === __id) window.__kkev.r = {v: v}; },
    e => { if (window.__kkev && window.__kkev.id === __id) window.__kkev.r = {e: String(e && e.message || e)}; });
  return {ok: 1};
}"""
    _EV_POLL = """(__id) => {
  const s = window.__kkev;
  if (!s || s.id !== __id) return {lost: 1};
  return s.r || null;
}"""

    def _ev_stop(self) -> bool:
        """기다리는 도중 끊어야 하는지: 사용자가 [건너뛰기]를 눌렀거나 시간이 다 됐거나 댓글 창을 기다리는 중."""
        if self._urgent():
            self.cut_short = True
            return True
        if self.deadline_fn is None:
            return False
        try:
            left = self.deadline_fn()
        except Exception:
            return False
        return left is not None and left <= 0

    def _ev_sliced(self, page, js: str, arg, total_ms: int):
        """화면 안에서 js 를 돌려 두고, 0.3초씩 끊어서 결과를 확인한다.

        한 번에 오래 기다리면 그사이 [건너뛰기]를 눌러도 기다림이 끝날 때까지(몇 초) 못 끊었다.
        이제는 무거운 화면이 브라우저를 붙잡고 있어도 0.3초 안에 알아채고 끊는다.
        (네이버가 화면을 다른 주소로 바꿔서 결과가 사라지면 새 화면에서 다시 돌린다)
        """
        from playwright.sync_api import TimeoutError as PWTimeout

        end = time.time() + total_ms / 1000
        start_js = self._EV_START % js

        def wait(fn: str, a):
            while True:
                self.last_beat = time.time()  # 기다리는 중이어도 살아 있음(멈춤 감시가 브라우저를 끄지 않게)
                ms = int(min(300, (end - time.time()) * 1000))
                if ms <= 0:
                    raise PWTimeout(f"evaluate: {total_ms}ms 안에 화면이 답하지 않음")
                try:
                    h = page.wait_for_function(fn, arg=a, timeout=max(50, ms), polling=50)
                except PWTimeout:
                    if time.time() >= end or self._ev_stop():
                        raise
                    self._run_hook()
                    continue
                try:
                    return h.json_value() or {}
                finally:
                    try:
                        h.dispose()
                    except Exception:
                        pass

        while True:
            ev_id = random.random()
            wait(start_js, [ev_id, arg])
            r = wait(self._EV_POLL, ev_id)
            if r.get("lost"):
                continue  # 화면이 바뀌었음 → 새 화면에서 다시
            if "e" in r:
                raise RuntimeError(f"evaluate failed: {r['e']}")
            return r.get("v")

    def _urgent(self) -> bool:
        if self.urgent_fn is None:
            return False
        try:
            return bool(self.urgent_fn())
        except Exception:
            return False

    def wait_ms(self, page, default_ms: int) -> int:
        """분석용 탭에서 기다릴 최대 시간.

        - 사용자가 [승인하고 등록하러 가기]를 눌러 댓글 창을 기다리는 중이면: 분석이든 뒤에서 하는 등록 확인이든
          0.3초 안에 끊고 양보한다(그 일은 나중에 다시 함)
        - 이웃 분석 중이면 10초 제한에 남은 시간을 넘지 않게
        """
        if not self.is_work_tab(page):
            return default_ms
        if self._urgent():
            self.cut_short = True
            return int(min(default_ms, 300))
        if self.deadline_fn is None:
            return default_ms
        try:
            left = self.deadline_fn()
        except Exception:
            left = None
        if left is None:
            return default_ms
        if left <= 0:
            return int(min(default_ms, 250))  # 건너뛰기를 눌렀거나 시간 초과 → 거의 기다리지 않고 바로 끊음
        return int(max(1500, min(default_ms, left * 1000)))

    _WORK_BLOCK = [
        "*.jpg*", "*.jpeg*", "*.png*", "*.gif*", "*.webp*", "*.bmp*", "*.ico*",
        "*.woff*", "*.ttf*", "*.otf*", "*.mp4*", "*.m3u8*", "*.webm*",
        "*://*phinf.pstatic.net/*", "*://postfiles.pstatic.net/*", "*://blogfiles.pstatic.net/*",
        "*://blogthumb.pstatic.net/*",
        # 광고·통계·외부 영상/위젯: 글자와 댓글을 읽는 데는 필요 없는데, 무거운 글에선 이것들이 화면이
        # 다 뜨는 걸 몇 초씩 붙잡는다(분석이 10초를 넘던 주된 원인). 분석용 탭에서만 막고, 사용자가 보는
        # 댓글 창·원본 글은 그대로 다 보여 준다. (이 주소들이 막힌 환경에서도 댓글·본문 읽기는 똑같이 됨을 확인)
        "*://*.veta.naver.com/*", "*://ssl.pstatic.net/tveta/*", "*://ssl.pstatic.net/adimg3.search/*",
        "*://ntm.pstatic.net/*", "*NtmBaLog*", "*://lcs.naver.com/*", "*://nelo2-col.navercorp.com/*",
        "*://fe-collector-pinpoint.navercorp.com/*", "*://scv-blog.io.naver.com/*", "*://camp-api.naver.com/*",
        "*://simg.pstatic.net/static.map/*", "*prismplayer*", "*://apis.naver.com/rmcnmv/*",
        "*://serviceapi.nmv.naver.com/*", "*://tv.naver.com/embed/*",
        "*://*.youtube.com/*", "*://*.youtube-nocookie.com/*", "*://*.ytimg.com/*", "*://*.googlevideo.com/*",
        "*://*.doubleclick.net/*", "*://*.googlesyndication.com/*", "*://*.google-analytics.com/*",
        "*://*.googletagmanager.com/*", "*://connect.facebook.net/*", "*://*.facebook.com/*",
        "*://*.instagram.com/*", "*://*.tiktok.com/*",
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
        if self._making_own:
            return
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
        return n

    def _respect_gap(self):
        gap = max(0.5, float(self.settings.nav_gap_sec))
        end = self._last_nav + gap + random.uniform(0, gap * 0.6)
        while True:
            left = end - time.time()
            if left <= 0:
                break
            time.sleep(min(left, 0.15))
            self.last_beat = time.time()
            if self.wait_hook:
                try:
                    self.wait_hook()  # 기다리는 동안에도 사용자가 등록했는지 계속 살핀다
                except STEP_STOPS:
                    raise  # 10초 제한·사용자 건너뛰기는 삼키지 않고 바로 끊는다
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
        if self.is_work_tab(page):
            resp = self._goto_sliced(page, url, wait, self.wait_ms(page, 15000), **kw)
        else:
            resp = page.goto(url, wait_until=wait, timeout=30000, **kw)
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

    _NAV_MARK = "() => { window.__kkold = 1; return true; }"
    _NAV_DONE = {
        "commit": "() => !window.__kkold",
        "domcontentloaded": "() => !window.__kkold && document.readyState !== 'loading'",
        "load": "() => !window.__kkold && document.readyState === 'complete'",
    }

    def _run_hook(self):
        """나눠 기다리는 틈에 엔진의 사용자 작업([승인하고 등록하러 가기]·[▶ 다음 블로그로]·공감 안내 등)을 먼저 처리."""
        if not self.wait_hook:
            return
        try:
            self.wait_hook()
        except STEP_STOPS:
            raise  # 10초 제한·사용자 건너뛰기는 삼키지 않고 바로 끊는다
        except Exception as e:
            if "closed" in str(e).lower():
                raise

    def _goto_sliced(self, page, url: str, wait: str, total_ms: int, stop=None, **kw):
        """분석용 탭 화면 이동을 0.3초씩 끊어서 기다린다.

        한 번에 기다리면(page.goto) 네이버가 느릴 때 그 화면이 뜰 때까지 10초 넘게 프로그램이 붙잡혀서
        그사이 [건너뛰기]·[승인하고 등록하러 가기]를 눌러도 아무 반응이 없었다(실제로 10.5초 걸림을 확인).
        이제는 이동만 시작해 두고 0.3초마다 '끊어야 하는지'를 보며 기다린다 → 누르면 0.3초 안에 끊김.
        반환: 바로 뜬 경우 응답, 나눠 기다린 경우 None.
        """
        from playwright.sync_api import TimeoutError as PWTimeout

        stop = stop or self._ev_stop
        hooks = stop == self._ev_stop  # 분석용 탭일 때만 기다리는 틈에 사용자 작업을 처리
        end = time.time() + total_ms / 1000
        try:
            # 지금 화면에 표시를 해 둔다: 표시가 사라지면 새 화면으로 바뀐 것(주소가 바뀌어도 알아챔)
            page.wait_for_function(self._NAV_MARK, timeout=800)
        except Exception as e:
            if "closed" in str(e).lower():
                raise
            # 지금 화면이 대답이 없음(멈춘 탭 등): 예전처럼 한 번에 기다린다
            return page.goto(url, wait_until=wait, timeout=total_ms, **kw)
        if stop():
            raise PWTimeout("goto: 건너뛰기/시간 초과/댓글 창 우선")
        try:
            resp = page.goto(url, wait_until=wait, timeout=max(50, min(300, total_ms)), **kw)
            return resp
        except PWTimeout:
            pass  # 이동은 계속 진행 중. 아래에서 나눠 기다림
        done = self._NAV_DONE.get(wait, self._NAV_DONE["domcontentloaded"])
        while True:
            self.last_beat = time.time()
            if hooks:
                self._run_hook()
            if stop():
                raise PWTimeout("goto: 건너뛰기/시간 초과/댓글 창 우선")
            ms = int(min(300, (end - time.time()) * 1000))
            if ms <= 0:
                raise PWTimeout(f"goto: {total_ms}ms 안에 화면이 뜨지 않음")
            try:
                page.wait_for_function(done, timeout=max(50, ms), polling=50)
                return None
            except PWTimeout:
                continue
            except Exception as e:
                if "closed" in str(e).lower():
                    raise
                page.wait_for_timeout(50)  # 화면이 바뀌는 순간(실행 환경이 사라짐) → 다시 확인

    def check_block_url(self, page):
        u = (page.url or "").lower()
        for part in self.sel["block_url_parts"]:
            if part.lower() in u:
                raise BlockedByNaver("네이버 보안 확인/접근 제한 화면이 나타났어요. 브라우저 창에서 직접 확인해 주세요.")

    def check_block_text(self, page):
        try:
            text = self.ev(page, "() => document.body ? document.body.innerText.slice(0, 4000) : ''")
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
        p = self._new_user_tab()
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
            p = self._new_user_tab()
            self._own[id(p)] = "home"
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
        except (BlockedByNaver, *STEP_STOPS):
            raise
        except Exception:
            pass
        return None

    def open_for_user(self, url: str):
        """사용자가 직접 보고 작업할 수 있도록 새 탭으로 연다(자동 입력/클릭 없음)."""
        if not self.alive:
            self.start()
        p = self._new_user_tab()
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
    # 댓글 창에서도 광고·통계·외부 영상 위젯은 막는다: 댓글 쓰는 데 필요 없는데 화면이 뜨는 걸 몇 초씩 붙잡음
    # (깨비 브라우저 안에서만. 평소 쓰는 브라우저는 그대로)
    _AD_URLS = [
        "*://*.veta.naver.com/*", "*://ssl.pstatic.net/tveta/*", "*://ssl.pstatic.net/adimg3.search/*",
        "*://ntm.pstatic.net/*", "*NtmBaLog*", "*://lcs.naver.com/*", "*://nelo2-col.navercorp.com/*",
        "*://fe-collector-pinpoint.navercorp.com/*", "*://scv-blog.io.naver.com/*", "*://camp-api.naver.com/*",
        "*prismplayer*", "*://serviceapi.nmv.naver.com/*", "*://tv.naver.com/embed/*",
        "*://*.youtube.com/*", "*://*.youtube-nocookie.com/*", "*://*.ytimg.com/*", "*://*.googlevideo.com/*",
        "*://*.doubleclick.net/*", "*://*.googlesyndication.com/*", "*://*.google-analytics.com/*",
        "*://*.googletagmanager.com/*", "*://connect.facebook.net/*", "*://*.facebook.com/*",
        "*://*.instagram.com/*", "*://*.tiktok.com/*",
    ]

    def _light_comment_tab(self, p):
        if self.demo:
            return
        try:
            cdp = self.ctx.new_cdp_session(p)
            cdp.send("Network.enable")
            cdp.send("Network.setBlockedURLs", {"urls": self._HEAVY_URLS + self._AD_URLS})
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
            self._quick_eval(p, "() => " + WATCH_JS)  # 화면이 바쁘면 기다리지 않음(새로 그려질 때 init script 가 다시 넣음)
        except Exception:
            pass

    def _new_comment_tab(self, url: str, show: bool = False):
        """새 댓글 창 탭.

        show=True ([승인하고 등록하러 가기]): 네이버가 답하기 시작하자마자(화면을 다 받기 전에) 바로 앞에 보여 준다
          → 다 뜰 때까지 멍하니 기다리지 않고, 글이 그려지는 게 바로 보인다.
        show=False (뒤에서 미리 열기): 다 불러온 다음에 쓴다(빈 탭이 앞에 보이지 않게).
        끝내 못 열면 빈 탭을 남기지 않고 닫은 뒤 오류를 낸다.
        """
        t0 = time.time()
        p = self._new_user_tab()
        t_tab = time.time() - t0
        if not show:
            self._restore_front()  # 새 탭은 빈 화면으로 앞에 튀어나오므로, 보던 탭을 다시 앞으로
        self._light_comment_tab(p)
        try:
            p.add_init_script(WATCH_JS)
            p._kkaebi_init = True
        except Exception:
            pass
        last = None
        if show:
            # 빈 탭(하얀 화면) 대신 '여는 중' 안내를 바로 앞에 띄우고 창도 맨 앞으로 꺼낸 뒤 네이버를 연다
            # (전엔 네이버가 답할 때까지 빈 창이 보이거나, 창이 뒤에 숨어 안 열린 것처럼 보였음)
            try:
                p.goto(self._local_page("opening.html", _OPENING_HTML), wait_until="commit", timeout=3000)
            except Exception as e:
                if "closed" in str(e).lower() and p.is_closed():
                    raise
            self.front(p)
            self.raise_window(p)
        t_shown = time.time() - t0
        # 네이버가 답하기 시작하면(commit) 바로 돌아온다. 화면이 다 뜨기는 기다리지 않고 입력칸이 보이는 즉시 써 넣는다.
        # 한 번에 20초씩 기다리지 않는다: 몇 초 안에 답이 없으면 그 요청은 멈춘 것으로 보고(연결이 걸려 있는 경우가 많음)
        # 멈추고 바로 다시 요청한다(전엔 20초 + 25초를 기다려서 1분 가까이 걸리기도 했음).
        # 뒤에서 미리 여는 탭(show=False)은 그사이 [승인하고 등록하러 가기]를 누르면 바로 양보한다.
        stop = (lambda: False) if show else self._urgent
        tries = 0
        for t in ((4000, 5000, 8000, 12000) if show else (6000, 10000)):
            tries += 1
            try:
                self._goto_sliced(p, url, "commit", t, stop=stop)
                if show:
                    self.front(p)
                    # 느릴 때 어느 단계였는지 로그 파일에서 바로 알 수 있게
                    log.info("comment tab timing: new tab %.1fs, shown %.1fs, naver answered %.1fs (try %d)",
                             t_tab, t_shown, time.time() - t0, tries)
                return p
            except Exception as e:
                if "closed" in str(e).lower() and p.is_closed():
                    raise
                last = e
                if stop():
                    break  # 사용자 댓글 창이 먼저
                self._stop_loading(p)
        try:
            p.close()
        except Exception:
            pass
        raise RuntimeError(f"네이버 댓글 창을 열지 못했어요(네이버 응답 지연): {str(last).splitlines()[0][:80] if last else ''}")

    def _quick_eval(self, p, js: str, arg=None, ms: int = 1500):
        """사용자 탭에서 잠깐만 확인(화면이 무거워 대답이 늦으면 기다리지 않고 None)."""
        try:
            h = p.wait_for_function("async (__kk) => ({v: await (" + js + ")(__kk)})", arg=arg, timeout=ms)
            try:
                return (h.json_value() or {}).get("v")
            finally:
                try:
                    h.dispose()
                except Exception:
                    pass
        except Exception as e:
            if "closed" in str(e).lower():
                raise
            return None

    def _goto_quick(self, p, url: str):
        """사용자 댓글 탭을 다시 열 때: 몇 초 안에 답이 없으면 멈추고 다시 요청(한 번에 오래 기다리지 않게)."""
        last = None
        for t in (4000, 5000, 8000):
            try:
                return self._goto_sliced(p, url, "commit", t, stop=lambda: False)
            except Exception as e:
                if "closed" in str(e).lower() and p.is_closed():
                    raise
                last = e
                self._stop_loading(p)
        raise last

    def _stop_loading(self, p):
        """탭이 불러오던 것을 멈춘다(다시 요청하기 전에)."""
        s = None
        try:
            s = self.ctx.new_cdp_session(p)
            s.send("Page.stopLoading")
        except Exception as e:
            log.debug("stop loading failed: %s", e)
        finally:
            try:
                if s is not None:
                    s.detach()
            except Exception:
                pass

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

    def usable_comment_tab(self, p, url: str):
        """전에 열어 둔 댓글 탭을 다시 써도 되는지 본다([✍ 다시 써 넣기]·승인 때).

        - 닫혔거나 멈춰서 대답이 없으면(깨워 봐도) 닫고 None → 새 탭으로 다시 연다
        - 다른 화면으로 가 있거나, 다 떴는데 댓글 입력칸이 없으면(오류·안내 화면) 그 탭에서 댓글 창을 새로 연다
        """
        try:
            if p is None or p.is_closed():
                return None
            want = (parse_qs(urlparse(url).query).get("logNo") or [""])[0]
            cur = p.url or ""
            if bool(want) and want in cur and ("CommentList" in cur or "modal=comment" in cur or "PostView" in cur):
                # 미리 열어 둔 그 글 댓글 창(아직 그리는 중이어도 됨) → 바로 앞에 보여 주고 이어서 써 넣는다
                if not self._tab_responds(p, 600):
                    self._wake(p)
                if self._tab_responds(p, 900):
                    st = self._quick_eval(p, "(sel) => ({rs: document.readyState, has: !!document.querySelector(sel)})",
                                          ", ".join(self.sel["comment_input"]))
                    if not (st and st.get("rs") == "complete" and not st.get("has")):
                        return p
                    self._goto_quick(p, url)  # 다 떴는데 입력칸 없음(오류 화면 등)
                    return p
            if not self._tab_responds(p, 1200):
                self._wake(p)
                if not self._tab_responds(p, 1200):
                    try:
                        p.close()
                    except Exception:
                        pass
                    return None
            want = (parse_qs(urlparse(url).query).get("logNo") or [""])[0]
            cur = p.url or ""
            # 네이버는 CommentList 주소를 '글 화면 + 댓글 창(PostView…modal=comment)'으로 바꿔 보여 준다
            ok = bool(want) and want in cur and ("CommentList" in cur or "modal=comment" in cur)
            if ok:
                st = self._quick_eval(p, "(sel) => ({rs: document.readyState, has: !!document.querySelector(sel)})",
                                      ", ".join(self.sel["comment_input"]))
                if st and st.get("rs") == "complete" and not st.get("has"):
                    ok = False
            if not ok:
                self._goto_quick(p, url)
            return p
        except Exception as e:
            if "closed" in str(e).lower() and not self.alive:
                raise
            log.info("old comment tab not usable: %s", e)
            try:
                if p is not None and not p.is_closed():
                    p.close()
            except Exception:
                pass
            return None

    def comment_page(self, url: str, page=None):
        """댓글 창 탭을 준비해서 맨 앞에 세운다(미리 열어 둔 탭이 있으면 그걸 그대로)."""
        if not self.alive:
            self.start()
        if page is not None and not page.is_closed():
            p = page
            self.front(p)
            self.raise_window(p)
        else:
            p = self._new_comment_tab(url, show=True)  # 열리는 즉시 앞에 보여 줌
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
            if state == "minimized":
                s.send("Browser.setWindowBounds", {"windowId": wid, "bounds": {"windowState": "maximized"}})
            p.bring_to_front()
            # 윈도우: 깨비 프로그램이 직접 그 브라우저 창을 맨 앞으로 꺼낸다(브라우저 혼자서는 윈도우가 막음)
            from .winfront import bring_to_front

            try:
                bounds = s.send("Browser.getWindowBounds", {"windowId": wid}).get("bounds") or {}
            except Exception:
                bounds = {}
            if bring_to_front(bounds):
                return
            try:
                focused = self._quick_eval(p, "() => document.hasFocus()", ms=800) is not False
            except Exception:
                focused = True
            if not focused:
                # 그래도 깨비 프로그램 창 뒤에 숨어 있으면: 최소화했다가 되살려서 맨 앞으로(이때만 한 번 깜빡임)
                back = state if state in ("normal", "maximized", "fullscreen") else "maximized"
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
                    self._goto_quick(p, url)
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
                self._quick_eval(p, _MARK_SUBMIT_JS, [self.sel.get("comment_submit_button", []), int(hold_sec or 0)])
            except Exception:
                pass
        elif not filled:
            self.log("댓글 칸에 미리 써 두지 못했어요" + (f"({last_err})" if last_err else "")
                     + ". 로그인 상태를 확인해 주세요. 프로그램의 [✍ 다시 써 넣기]를 누르거나, 복사해 둔 댓글을 붙여넣기(Ctrl+V)해 주세요.")
        return filled

    def _box_text(self, box) -> str:
        return box.evaluate("e => (e.value !== undefined ? e.value : e.innerText) || ''", timeout=2000)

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
                    if self._quick_eval(p, "() => document.readyState") == "complete":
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
                box.evaluate("e => e.focus()", timeout=2000)
            # 이전에 남아 있던 글자만 지우고 새로 입력 (입력칸 안에서만 전체 선택)
            box.evaluate("""e => { e.focus();
                if (e.value !== undefined) { e.value = ''; }
                else { const r = document.createRange(); r.selectNodeContents(e);
                       const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); } }""", timeout=2000)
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
                text, timeout=2000,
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
