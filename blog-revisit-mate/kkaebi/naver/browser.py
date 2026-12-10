"""Playwright 브라우저 관리.

- 실제 설치된 Edge/Chrome 을 '보이는 창'으로 띄운다(사용자가 무엇을 하는지 항상 볼 수 있음).
- 로그인은 사용자가 그 창에서 직접 한다. 아이디/비밀번호를 프로그램이 다루지 않는다.
- 로그인 세션은 사용자 데이터 폴더의 브라우저 프로필에 저장되어 다음 실행에도 유지된다.
- 자동화 탐지 회피 옵션, User-Agent 위장, CAPTCHA 우회 등은 일절 사용하지 않는다.
"""
from __future__ import annotations

import json
import os
import random
import re
import sys
import time
from pathlib import Path

from ..config import browser_profile_dir, data_dir, debug_dir
from . import urls
from .errors import BlockedByNaver, BrowserUnavailable

_SELECTORS_FILE = Path(__file__).with_name("selectors.json")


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
        self._closed = True
        self._last_nav = 0.0
        self.channel_used = ""
        self.demo_server = None

    # ------------------------------------------------------------------
    def _channels(self) -> list[str]:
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
                viewport={"width": 1200, "height": 900},
            )
            if self.demo:
                # 데모 모드: 모든 응답은 내장 샘플로 채우고, 브라우저의 '미리 연결' 같은
                # 부수적 연결도 실제 인터넷으로 나가지 않도록 존재하지 않는 로컬 프록시로 막는다.
                kwargs["proxy"] = {"server": "http://127.0.0.1:9"}
                kwargs["args"] = ["--dns-prefetch-disable"]
            if ch == "chromium":
                exe = os.environ.get("KKAEBI_CHROMIUM_PATH")
                if exe:
                    kwargs["executable_path"] = exe
            else:
                kwargs["channel"] = ch
            try:
                self.ctx = self._pw.chromium.launch_persistent_context(**kwargs)
                self.channel_used = ch
                break
            except Exception as e:  # 해당 브라우저가 설치되어 있지 않음
                errors.append(f"{ch}: {str(e).splitlines()[0][:120]}")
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
        self._work_page = self.ctx.pages[0] if self.ctx.pages else self.ctx.new_page()
        self.log(f"브라우저 실행 완료 ({self.channel_used}{', 데모' if self.demo else ''})")

    def _on_closed(self):
        self._closed = True
        self.ctx = None
        self._work_page = None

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
            self._work_page = self.ctx.new_page()
        return self._work_page

    def _respect_gap(self):
        gap = max(0.5, float(self.settings.nav_gap_sec))
        wait = self._last_nav + gap + random.uniform(0, gap * 0.6) - time.time()
        if wait > 0:
            time.sleep(wait)
        self._last_nav = time.time()

    def goto(self, url: str, page=None, settle: bool = True):
        """자동 페이지 이동(속도 제한 + 차단 감지 포함)."""
        page = page or self.page
        self._respect_gap()
        resp = page.goto(url, wait_until="domcontentloaded", timeout=30000)
        status = resp.status if resp else 0
        if status == 429:
            raise BlockedByNaver("네이버가 요청이 너무 많다고 응답했어요(429). 한참 쉬었다가 다시 시도해 주세요.")
        self.check_block_url(page)
        if settle:
            try:
                page.wait_for_load_state("networkidle", timeout=7000)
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
        p = self.page
        p.goto(urls.LOGIN_URL, wait_until="domcontentloaded")
        p.bring_to_front()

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
        p.bring_to_front()
        return p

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
