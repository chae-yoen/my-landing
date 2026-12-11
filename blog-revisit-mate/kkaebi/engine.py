"""작업 엔진.

- 브라우저(Playwright)는 이 스레드 하나에서만 다룬다(Playwright 동기 API 규칙).
- 화면(GUI)은 submit() 으로 작업을 맡기고, 결과는 Qt 시그널로 받는다.
- 이웃 블로그 분석은 '파이프라인'으로 한 명씩 천천히(대기 시간 포함) 진행한다.
- AI 생성은 별도 스레드 풀에서 처리해 브라우저 작업과 겹쳐 진행된다.
"""
from __future__ import annotations

import logging
import queue
import random
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

from PySide6.QtCore import QObject, QThread, Signal

from . import secrets_store
from .ai.generator import AIError, CommentGenerator, MockGenerator
from .config import SettingsStore
from .db import Database, now
from .naver import urls
from .naver.browser import NaverBrowser
from .naver.comments import CommentReader, find_my_comment, html_to_text, parse_jsonp, unique_commenters
from .naver.errors import BlockedByNaver, BrowserUnavailable, SkipVisit, is_closed_error
from .naver.posts import PostReader, ref_url

log = logging.getLogger("kkaebi")

MODE_REAL, MODE_TEST, MODE_DEMO = 0, 1, 2
MODE_LABELS = {MODE_REAL: "실제", MODE_TEST: "테스트", MODE_DEMO: "데모"}


class EngineSignals(QObject):
    log = Signal(str)
    visit_changed = Signal(int)
    run_changed = Signal(int)
    login_changed = Signal(bool, str)
    alert = Signal(str, str)
    state_changed = Signal(str)  # idle / running / paused
    collect_done = Signal(int)
    verify_result = Signal(int, bool, str)
    draft_opened = Signal(int, bool)  # (visit_id, 입력칸에 미리 써 두기 성공 여부)
    usage_changed = Signal()
    busy = Signal(str)  # 현재 하는 일 (빈 문자열이면 한가함)


def _is_closed_error(e: Exception) -> bool:
    return is_closed_error(e)


class Engine(QThread):
    def __init__(self, db: Database, store: SettingsStore):
        super().__init__()
        self.db = db
        self.store = store
        self.sig = EngineSignals()
        self._q: queue.Queue = queue.Queue()
        self._quit = False
        self.browser: NaverBrowser | None = None
        self.my_blog_id: str = store.get().my_blog_id
        self.logged_in = False
        self._waiting_login = False
        self._last_login_poll = 0.0
        # 파이프라인 상태
        self.run_id: int | None = None
        self.pipeline_on = False
        self.paused = False
        self._next_step_at = 0.0
        self._processed = 0
        self._consecutive_errors = 0
        self._ai_errors = 0
        self._pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="ai")
        # 댓글 '미리 써 두기' 후 사용자의 [등록] 클릭을 지켜보는 상태
        self._watch: dict | None = None
        # 검토 중인 이웃의 댓글 창을 미리 열어 둔 탭 {"visit_id", "page", "t"}
        self._preload: dict | None = None
        # 승인했지만 아직 등록 확인이 안 된 항목을 뒤에서 가끔 다시 확인하는 일정 {visit_id: {...}}
        self._bg: dict[int, dict] = {}
        self._bg_sync_at = 0.0
        self._bg_last = 0.0
        # 미리 써 둔 댓글 탭 (등록 확인되면 자동으로 닫음) {visit_id: page}
        self._draft_pages: dict = {}
        self._draft_listeners: dict = {}
        # 휴대폰 리모컨에 보여 줄 짧은 안내 {visit_id: 메시지}
        self.phone_notes: dict[int, str] = {}

    # ================= 외부(GUI)에서 호출 =================
    def submit(self, name: str, *args):
        self._q.put((name, args))

    def shutdown(self):
        self._quit = True
        self._q.put(("noop", ()))

    def start_pipeline(self, run_id: int) -> str | None:
        s = self.store.get()
        run = self.db.get_run(run_id)
        if run is None:
            return "작업을 찾을 수 없어요."
        mode = run["is_test"]
        if mode == MODE_REAL and not secrets_store.get_api_key():
            return "AI API 키가 없어요. [설정 > AI API 키]에서 먼저 등록해 주세요.\n(키 없이 시험해 보려면 테스트 모드를 켜 주세요.)"
        if mode in (MODE_REAL, MODE_TEST) and not self.logged_in:
            return "먼저 [네이버 로그인]을 완료해 주세요. (이미 로그인했다면 [로그인 상태 확인]을 눌러 주세요)"
        self.run_id = run_id
        self.pipeline_on = True
        self.paused = False
        self._processed = 0
        self._consecutive_errors = 0
        self._ai_errors = 0
        self._next_step_at = 0.0
        self._emit_state()
        self._log(f"작업 시작 (최대 {s.max_blogs_per_run}개 블로그, {MODE_LABELS[mode]} 모드)")
        return None

    def pause(self):
        if self.pipeline_on:
            self.paused = True
            self._emit_state()
            self._log("일시정지했어요. 지금 하던 블로그까지만 마무리해요.")

    def resume(self):
        if self.pipeline_on and self.paused:
            self.paused = False
            self._consecutive_errors = 0
            self._ai_errors = 0
            self._next_step_at = time.time() + 1
            self._emit_state()
            self._log("다시 시작해요.")

    def stop(self, silent: bool = False):
        if self.pipeline_on:
            self.pipeline_on = False
            self.paused = False
            self._emit_state()
            if not silent:
                self._log("작업을 종료했어요. 남은 이웃은 '대기'로 남아 있어 나중에 이어서 할 수 있어요.")

    # ================= 내부 유틸 =================
    def _log(self, msg: str):
        log.info(msg)
        self.sig.log.emit(f"[{datetime.now().strftime('%H:%M:%S')}] {msg}")

    def _emit_state(self):
        st = "idle"
        if self.pipeline_on:
            st = "paused" if self.paused else "running"
        self.sig.state_changed.emit(st)

    def _ensure_browser(self) -> NaverBrowser:
        s = self.store.get()
        if self.browser is not None and self.browser.demo != s.demo_mode:
            self._log("모드가 바뀌어 브라우저를 다시 시작해요.")
            self.browser.close()
            self.browser = None
            self.logged_in = False
            self.sig.login_changed.emit(False, "")
        if self.browser is None:
            self.browser = NaverBrowser(s, demo=s.demo_mode, log=self._log)
        self.browser.settings = s
        if not self.browser.alive:
            reopened = self.browser.ever_started
            # 닫힌 브라우저의 탭은 더 이상 쓸 수 없으니 정리
            self._watch = None
            self._preload = None
            self._draft_pages.clear()
            self.browser.start()
            if reopened:
                self._log("브라우저 창이 닫혀 있어서 다시 열었어요. (로그인 상태는 그대로예요) 하던 작업을 이어서 할게요.")
        return self.browser

    def _browser_closed(self):
        """사용자가 브라우저 창을 닫았을 때: 다음 작업 때 자동으로 다시 열리도록 표시만 한다."""
        if self.browser is not None:
            self.browser.mark_closed()
        self._watch = None
        self._preload = None
        self._draft_pages.clear()
        now_t = time.time()
        self._closed_times = [t for t in getattr(self, "_closed_times", []) if now_t - t < 300] + [now_t]
        return len(self._closed_times)

    def _pause_with_alert(self, title: str, msg: str):
        if self.pipeline_on:
            self.paused = True
            self._emit_state()
        self._log(f"⚠ {title}: {msg}")
        self.sig.alert.emit(title, msg)

    # ================= 스레드 루프 =================
    def run(self):
        while not self._quit:
            try:
                job = self._q.get(timeout=0.25)
            except queue.Empty:
                job = None
            if self._quit:
                break
            try:
                if job:
                    self._run_job(*job)
                    continue
                if self._waiting_login and time.time() - self._last_login_poll > 2.5:
                    self._last_login_poll = time.time()
                    self._poll_login()
                if self._watch and time.time() - self._watch["last"] > 0.7:
                    self._poll_draft()
                if not self._user_is_posting():
                    self._bg_verify_tick()
                if (self.pipeline_on and not self.paused and time.time() >= self._next_step_at
                        and not self._user_is_posting()):
                    self._pipeline_step()
            except Exception as e:  # 루프는 절대 죽지 않게
                log.error("engine loop error: %s", traceback.format_exc())
                self.sig.busy.emit("")
                if _is_closed_error(e):
                    self._browser_closed()
                    self._log("브라우저 창이 닫혔어요. 필요할 때 자동으로 다시 열게요.")
                else:
                    self._log(f"내부 오류: {e}")
        try:
            if self.browser:
                self.browser.close()
        finally:
            self._pool.shutdown(wait=False, cancel_futures=True)

    def _run_job(self, name: str, args: tuple):
        fn = getattr(self, f"_job_{name}", None)
        if fn is None:
            return
        try:
            try:
                fn(*args)
            except Exception as e:
                if not _is_closed_error(e):
                    raise
                # 브라우저가 닫혀 있었으면 다시 열고 한 번 더 시도
                self._browser_closed()
                fn(*args)
        except BrowserUnavailable as e:
            self.sig.alert.emit("브라우저 실행 실패", str(e))
        except BlockedByNaver as e:
            self._reveal_block()
            self._pause_with_alert("네이버 보안 확인 감지", f"{e}\n\n프로그램은 보안 확인을 우회하지 않아요. 브라우저 창에서 직접 처리한 뒤 충분히 쉬었다가 다시 시도해 주세요.")
        except Exception as e:
            log.error("job %s failed: %s", name, traceback.format_exc())
            if _is_closed_error(e):
                self._browser_closed()
                self.sig.alert.emit("브라우저 종료", "브라우저 창이 닫혀서 이 작업을 하지 못했어요. 다시 한 번 눌러 주세요.")
            else:
                self.sig.alert.emit("오류", f"{e}")
        finally:
            self.sig.busy.emit("")

    # ================= 작업들 =================
    def _job_noop(self):
        pass

    def _job_login(self):
        self.sig.busy.emit("브라우저를 여는 중…")
        b = self._ensure_browser()
        if b.is_logged_in():
            self._on_logged_in()
            return
        b.open_login()
        self._waiting_login = True
        self._log("브라우저 창에서 네이버에 직접 로그인해 주세요. (2단계 인증·보안 확인도 직접 진행)")

    def _job_check_login(self):
        if self.browser and self.browser.alive:
            if self.browser.is_logged_in():
                self._on_logged_in()
            else:
                self.logged_in = False
                self.sig.login_changed.emit(False, "")

    def _poll_login(self):
        if not (self.browser and self.browser.alive):
            self._waiting_login = False
            return
        if self.browser.is_logged_in():
            self._on_logged_in()

    def _on_logged_in(self):
        self._waiting_login = False
        self.logged_in = True
        bid = None
        try:
            bid = self.browser.fetch_my_blog_id()
        except BlockedByNaver:
            raise
        except Exception:
            pass
        if bid:
            self.my_blog_id = bid
            self.store.update(my_blog_id=bid)
        self._log(f"로그인 확인 완료 (내 블로그: {self.my_blog_id or '확인 못 함'})")
        try:
            if self.browser and self.browser.alive and not self._user_tab_open():
                self.browser.show_home("로그인 완료! 이제 프로그램에서 [댓글 작성자 불러오기] → [작업 시작]을 눌러 주세요. "
                                       "'검토 대기' 이웃이 생기면 그 이웃의 댓글 창이 여기에 하나씩 열려요.", front=True)
        except Exception:
            pass
        self.sig.login_changed.emit(True, self.my_blog_id or "")

    def _job_open(self, url: str):
        b = self._ensure_browser()
        b.open_for_user(url)

    # ---------------- 사용자 작업 우선 처리 ----------------
    _USER_JOBS = ("draft", "open", "verify", "check_login", "preload", "phone_watch", "phone_verify")
    _LIGHT_JOBS = ("draft", "open", "preload")

    def _user_is_posting(self) -> bool:
        """사용자가 막 댓글 창을 열고 등록하는 중(최대 60초)에는 이웃 분석을 잠깐 쉬어 반응을 빠르게 한다."""
        w = self._watch
        return bool(w) and time.time() - w["started"] < 60

    def _service_user(self, light: bool = False):
        """이웃 분석 도중에도 사용자 작업(댓글 창 열기, 등록 확인)을 먼저 처리한다.

        light=True 는 분석이 작업 탭을 쓰는 중일 때: 새 탭만 쓰는 작업만 처리하고,
        작업 탭을 이동해야 하는 '목록 다시 읽기' 확인은 하지 않는다.
        """
        allowed = self._LIGHT_JOBS if light else self._USER_JOBS
        later = []
        while True:
            try:
                job = self._q.get_nowait()
            except queue.Empty:
                break
            if job[0] in allowed:
                self._run_job(*job)
            else:
                later.append(job)
        for job in later:
            self._q.put(job)
        if self._watch and time.time() - self._watch["last"] > 0.7:
            self._poll_draft(allow_reread=not light)

    # ---------------- 댓글 미리 써 두기 + 등록 감지 ----------------
    def _job_draft(self, visit_id: int, hold: int = 0, next_id: int | None = None):
        """승인한 댓글을 이웃 글 댓글 입력칸에 미리 써 두고, 사용자가 [등록]을 누르는지 지켜본다.

        프로그램은 [등록] 버튼을 누르지 않는다. 사용자가 직접 누르면 자동으로 확인해 완료 처리한다.
        hold: 스팸 방지 간격이 남은 초(그동안 [등록] 버튼을 잠가 둠)
        next_id: 써 둔 뒤 뒤에서 미리 열어 둘 다음 '검토 대기' 이웃
        """
        v = self.db.get_visit(visit_id)
        if v is None or v.status != "approved" or not v.target_log_no:
            return
        self.sig.busy.emit("댓글 칸에 써 두는 중…")
        b = self._ensure_browser()
        self._stop_watch()
        self._bg.pop(visit_id, None)
        pre = None
        old = self._draft_pages.get(visit_id)
        if old is not None and not old.is_closed():
            pre = old  # '다시 써 넣기': 전에 열어 둔 그 탭에 다시 쓴다
            if self._preload and self._preload["visit_id"] == visit_id:
                self._drop_preload()
        elif self._preload and self._preload["visit_id"] == visit_id and not self._preload["page"].is_closed():
            pre = self._preload["page"]
            self._preload = None
        url = urls.comment_list_url(v.blog_id, v.target_log_no)
        page = b.comment_page(url, page=pre)

        if pre is not None and pre is old:
            # 같은 탭을 다시 쓰는 경우 이전 감시자는 그대로 두면 두 번 등록될 수 있어 정리
            old_resp, old_close = self._draft_listeners.pop(visit_id, (None, None))
            for ev, fn in (("response", old_resp), ("close", old_close)):
                try:
                    if fn is not None:
                        page.remove_listener(ev, fn)
                except Exception:
                    pass

        w = {"visit_id": visit_id, "page": page, "created": False, "last": time.time(),
             "started": time.time(), "checks": 0, "closed": False, "create_resps": [], "listed_hits": 0}

        def on_response(resp):
            try:
                u = resp.url
                if "commentBox" in u and "create" in u.lower() and resp.status == 200:
                    w["created"] = True
                    w["create_resps"].append(resp)
            except Exception:
                pass

        def on_close(_p=None):
            w["closed"] = True

        # 써 넣기 '전에' 먼저 지켜보기 시작한다: 써 넣는 도중에 사용자가 [등록]을 눌러도 놓치지 않게
        page.on("response", on_response)
        page.on("close", on_close)
        self._draft_listeners[visit_id] = (on_response, on_close)
        self._watch = w
        self._draft_pages[visit_id] = page
        text = v.comment_text or ""

        def user_posted() -> bool:
            if w["created"] or w["closed"]:
                return True
            try:
                r = page.evaluate(self._LISTED_JS, text)
                return bool(r and r.get("listed") and r.get("empty"))
            except Exception:
                return False

        try:
            filled = b.fill_draft(page, url, text, stop=user_posted, hold_sec=hold)
        finally:
            self.sig.busy.emit("")
        if w["created"] or w["closed"]:
            self.sig.draft_opened.emit(visit_id, True)
            return  # 이미 등록했거나 탭을 닫음 → 지켜보기가 알아서 처리
        if next_id:
            self._preload_behind(next_id, keep=page)
        if filled:
            self._log(f"{v.nickname}님 글 댓글 칸에 써 뒀어요. 빨간 테두리 [등록]만 눌러 주세요!"
                      + (f" (스팸 방지로 {hold}초 동안은 [등록]이 잠겨 있어요)" if hold else ""))
        else:
            self._log(f"{v.nickname}님 글 댓글 창을 열었어요. 댓글이 복사돼 있으니 붙여넣기(Ctrl+V) 후 [등록]을 눌러 주세요.")
        self.sig.draft_opened.emit(visit_id, filled)

    def _preload_behind(self, visit_id: int, keep):
        """지금 댓글을 쓰는 동안 다음 '검토 대기' 이웃 댓글 창을 뒤에서 미리 열어 둔다 → 넘어갈 때 바로 써짐."""
        try:
            v = self.db.get_visit(visit_id)
            if v is None or v.status != "review" or not v.target_log_no or visit_id in self._draft_pages:
                return
            if self._preload and self._preload["visit_id"] == visit_id and not self._preload["page"].is_closed():
                return
            run = self.db.get_run(v.run_id)
            if run is None or run["is_test"] == MODE_TEST:
                return
            self._drop_preload()
            page = self.browser.preload_page(urls.comment_list_url(v.blog_id, v.target_log_no), front=False, keep=keep)
            self._preload = {"visit_id": visit_id, "page": page, "t": time.time()}
            keep.evaluate(self._REFOCUS_JS)
        except Exception as e:
            if _is_closed_error(e) and (keep is None or keep.is_closed()):
                return
            log.warning("preload behind failed: %s", e)

    _REFOCUS_JS = """() => { const e = document.querySelector('#naverComment__write_textarea, .u_cbox_text');
        if (!e) return; e.focus();
        if (e.value === undefined) { const r = document.createRange(); r.selectNodeContents(e); r.collapse(false);
            const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); } }"""

    def _mark_done(self, v, text: str | None, how: str):
        self.db.update_visit(
            v.id, status="done", completed_at=now(), verify_method="auto",
            comment_text=text or v.comment_text, target_body=None, error_reason=None,
        )
        self._log(f"✅ {v.nickname}님 글에 댓글이 등록됐어요({how}). 답방 완료!")
        if self._watch and self._watch["visit_id"] == v.id:
            self._watch = None
        self._bg.pop(v.id, None)
        self.phone_notes.pop(v.id, None)
        self._close_draft_page(v.id)
        self.sig.verify_result.emit(v.id, True, "등록 확인 완료")
        self.sig.visit_changed.emit(v.id)
        self.sig.run_changed.emit(v.run_id)

    _LISTED_JS = """(t) => { const n = s => (s || '').replace(/\\s+/g, '');
        const key = n(t).slice(0, 25);
        const box = document.querySelector('#naverComment__write_textarea, .u_cbox_text');
        const boxText = box ? n(box.value !== undefined ? box.value : box.innerText) : '';
        const listed = key.length > 0 && Array.from(document.querySelectorAll('.u_cbox_contents'))
          .some(e => n(e.innerText).includes(key));
        return {listed: listed, empty: boxText === ''}; }"""

    def _dom_listed(self, visit_id: int, text: str) -> bool | None:
        """열려 있는 댓글 탭 화면의 댓글 목록에 내 댓글이 올라왔는지 (탭이 없으면 None)."""
        page = self._draft_pages.get(visit_id)
        if page is None or page.is_closed() or not text:
            return None
        try:
            r = page.evaluate(self._LISTED_JS, text)
            return bool(r and r.get("listed"))
        except Exception as e:
            if _is_closed_error(e):
                return None
            return None

    def _confirm_by_create_response(self, v, w) -> bool:
        for resp in w.get("create_resps", []):
            try:
                data = parse_jsonp(resp.text())
            except Exception:
                continue
            if not (isinstance(data, dict) and data.get("success") is True):
                continue
            created = (data.get("result") or {}).get("comment") or {}
            text = created.get("contents") if isinstance(created, dict) else None
            self._mark_done(v, html_to_text(text) if text else None, "네이버 등록 성공 응답 확인")
            return True
        return False

    def _job_preload(self, visit_id: int):
        """검토 중인 이웃의 댓글 창을 뒤에서 미리 열어 둔다 → [승인]하면 바로 써 둘 수 있음."""
        old = self._draft_pages.get(visit_id)
        if old is not None and not old.is_closed():  # 이미 써 두던 탭이 있으면 그걸 앞으로
            try:
                old.bring_to_front()
            except Exception:
                pass
            return
        if self._watch:  # 사용자가 다른 댓글을 등록하는 중이면 방해하지 않음
            return
        if self._preload and self._preload["visit_id"] == visit_id and not self._preload["page"].is_closed():
            try:
                self._preload["page"].bring_to_front()
            except Exception:
                pass
            return
        v = self.db.get_visit(visit_id)
        if v is None or v.status != "review" or not v.target_log_no:
            return
        run = self.db.get_run(v.run_id)
        if run is None or run["is_test"] == MODE_TEST:
            return  # 테스트 모드는 실제 댓글 창이 필요 없음
        b = self._ensure_browser()
        self._drop_preload()
        page = b.preload_page(urls.comment_list_url(v.blog_id, v.target_log_no), front=True)
        self._preload = {"visit_id": visit_id, "page": page, "t": time.time()}

    def _drop_preload(self):
        pre, self._preload = self._preload, None
        if pre:
            try:
                if not pre["page"].is_closed():
                    pre["page"].close()
            except Exception:
                pass

    def _stop_watch(self):
        # 이전에 지켜보던 댓글 창은 그대로 두고(사용자가 아직 쓰는 중일 수 있음) 지켜보기만 멈춘다.
        # 그 댓글은 뒤에서 가끔 등록 여부를 확인한다.
        w, self._watch = self._watch, None
        if w:
            self._bg_schedule(w["visit_id"], 15)

    def _close_draft_page(self, visit_id: int):
        """등록이 확인된 이웃의 댓글 탭을 닫는다."""
        page = self._draft_pages.pop(visit_id, None)
        try:
            if page is not None and not page.is_closed():
                page.close()
                self._show_home_if_free()
        except Exception:
            pass

    def _user_tab_open(self) -> bool:
        """사용자가 볼 탭(등록 중인 댓글 창, 다음 이웃 댓글 창)이 열려 있는지."""
        if self._watch and not self._watch["closed"]:
            return True
        pre = self._preload
        try:
            return bool(pre) and not pre["page"].is_closed()
        except Exception:
            return False

    def _show_home_if_free(self):
        """보여 줄 '검토 대기' 댓글 창이 없으면 안내 탭을 앞에 세운다(분석용 탭이 보이지 않게)."""
        if self.browser and self.browser.alive and not self._user_tab_open():
            self.browser.show_home(front=True)

    def _reveal_block(self):
        """보안 확인 화면은 사용자가 직접 처리해야 하니, 사진까지 다 보이는 탭으로 앞에 띄운다."""
        try:
            if self.browser and self.browser.alive and self.browser._work_page is not None:
                self.browser.reveal(self.browser._work_page.url)
        except Exception:
            pass

    # ---------------- 휴대폰 리모컨 ----------------
    def _job_phone_watch(self, visit_id: int):
        """휴대폰에서 승인한 댓글: 사용자가 휴대폰으로 붙여넣고 등록할 때까지 몇 분 동안 자주 확인한다."""
        t = time.time()
        self._bg[visit_id] = {"next": t + 10, "n": 0, "old": False, "dense_until": t + 240}
        self.phone_notes[visit_id] = "휴대폰에서 등록하면 몇 초 안에 알아채요. 바로 확인하려면 [✅ 등록했어요]를 눌러 주세요."

    def _job_phone_verify(self, visit_id: int):
        """휴대폰의 [등록했어요] 또는 네이버에서 돌아왔을 때: 바로 확인."""
        v = self.db.get_visit(visit_id)
        if v is None or v.status != "approved":
            return
        self.phone_notes[visit_id] = "🔍 등록됐는지 확인하는 중이에요…"
        try:
            ok = self._job_verify(visit_id, auto=True, quiet=True)
        except BlockedByNaver:
            self.phone_notes[visit_id] = "네이버 보안 확인이 떠서 확인을 멈췄어요. PC 브라우저를 봐 주세요."
            raise
        if not ok:
            t = time.time()
            self.phone_notes[visit_id] = "아직 내 댓글이 안 보여요. 등록을 눌렀다면 잠깐만 기다려 주세요. 몇 초마다 다시 확인할게요."
            e = self._bg.get(visit_id) or {"n": 0, "old": False}
            e.update(next=t + 5, dense_until=max(e.get("dense_until", 0), t + 180))
            self._bg[visit_id] = e

    # ---------------- 뒤에서 등록 여부 확인 (탭을 닫아도 알아챔) ----------------
    # 확인 간격(초): 처음엔 자주, 점점 드물게. 24시간이 지나면 프로그램을 켤 때 한 번만 확인.
    _BG_DELAYS = (3, 8, 15, 30, 60, 120, 300, 600, 1200, 1800)
    _BG_MIN_GAP = 4.0

    def _bg_schedule(self, visit_id: int, delay: float = 3.0):
        self._bg[visit_id] = {"next": time.time() + delay, "n": 0, "old": False}

    @staticmethod
    def _age_sec(ts: str) -> float:
        try:
            return (datetime.now() - datetime.fromisoformat(ts)).total_seconds()
        except Exception:
            return 0.0

    def _bg_sync(self):
        t = time.time()
        approved = dict(self.db.approved_unconfirmed())
        for vid in list(self._bg):
            if vid not in approved:
                del self._bg[vid]
        for vid, at in approved.items():
            if vid not in self._bg:
                self._bg[vid] = {"next": t + 3, "n": 0, "old": self._age_sec(at) > 86400}

    def _bg_verify_tick(self):
        t = time.time()
        if t - self._bg_sync_at > 5:
            self._bg_sync_at = t
            self._bg_sync()
        if not self._bg or not self.logged_in or t - self._bg_last < self._BG_MIN_GAP:
            return
        watched = self._watch["visit_id"] if self._watch else None
        due = [(e["next"], vid) for vid, e in self._bg.items() if vid != watched and e["next"] <= t]
        if not due:
            return
        _, vid = min(due)
        e = self._bg[vid]
        e["n"] += 1
        v = self.db.get_visit(vid)
        if v is None:
            self._bg.pop(vid, None)
            return
        too_old = e["old"] or self._age_sec(v.approved_at or "") > 86400
        if e.get("dense_until", 0) > t:
            e["next"] = t + 6  # 휴대폰에서 등록하는 중: 처음 몇 분은 자주 확인
        else:
            e["next"] = float("inf") if too_old else t + self._BG_DELAYS[min(e["n"], len(self._BG_DELAYS) - 1)]
        try:
            ok = self._job_verify(vid, auto=True, quiet=True)
        except BlockedByNaver as ex:
            e["next"] = t + 1800
            self._reveal_block()
            self._pause_with_alert("네이버 보안 확인 감지", f"{ex}\n\n프로그램은 보안 확인을 우회하지 않아요. 브라우저 창에서 직접 처리해 주세요.")
            return
        except Exception as ex:
            if _is_closed_error(ex):
                raise  # 루프가 브라우저를 다시 열 준비를 한다
            log.error("bg verify failed: %s", traceback.format_exc())
            return
        finally:
            self._bg_last = time.time()
        if ok:
            self._bg.pop(vid, None)
            self._close_draft_page(vid)

    def _poll_draft(self, allow_reread: bool = True):
        w = self._watch
        w["last"] = time.time()
        v = self.db.get_visit(w["visit_id"])
        if v is None or v.status != "approved":  # 직접 확인/건너뛰기 등으로 이미 처리됨
            self._watch = None
            return
        if time.time() - w["started"] > 20 * 60:
            self._watch = None
            self._bg_schedule(v.id, 60)
            self._log(f"{v.nickname}님 댓글이 20분째 등록되지 않았어요. 탭은 그대로 둘게요. 등록하면 뒤에서 알아서 확인할게요.")
            return
        listed = False
        if not w["closed"]:
            try:
                # 이 호출이 브라우저 이벤트(등록 응답)도 함께 처리해 준다
                r = w["page"].evaluate(self._LISTED_JS, v.comment_text or "")
                hit = bool(r and r.get("listed"))
                w["listed_hits"] = w["listed_hits"] + 1 if hit else 0
                # 목록에 내 댓글이 보이고 입력칸이 비었으면 바로, 입력칸에 글이 남아 있어도 계속 보이면 완료
                listed = hit and (r.get("empty") or w["created"] or w["listed_hits"] >= 2)
            except Exception:
                listed = False
        # 1) 네이버 서버가 '댓글 등록 성공'이라고 응답했으면 그걸로 바로 확인(가장 빠름)
        if w["created"] and self._confirm_by_create_response(v, w):
            return
        # 2) 등록 직후 화면의 댓글 목록에 내 댓글이 올라왔으면 바로 확인 (입력칸도 비워짐)
        if listed:
            self._mark_done(v, None, "댓글 목록에 올라온 것 확인")
            return
        posted = w["created"]
        if w["closed"] and not posted:
            self._watch = None
            self._draft_pages.pop(v.id, None)
            self._bg_schedule(v.id, 2)
            self._show_home_if_free()
            self._log(f"{v.nickname}님 댓글 창이 닫혔어요. 등록했는지는 뒤에서 알아서 확인할게요 👀")
            return
        if not posted:
            return
        if not allow_reread:
            return  # 분석이 작업 탭을 쓰는 중: 목록 다시 읽기는 잠시 뒤에
        # 2) 아니면 댓글 목록을 다시 읽어서 내 댓글이 있는지 확인
        w["checks"] += 1
        try:
            ok = self._job_verify(v.id, auto=True)
        except BlockedByNaver as e:
            self._watch = None
            self._reveal_block()
            self._pause_with_alert("네이버 보안 확인 감지", f"{e}\n\n프로그램은 보안 확인을 우회하지 않아요. 브라우저 창에서 직접 처리해 주세요.")
            return
        except Exception as e:
            if _is_closed_error(e):
                raise
            log.error("auto verify failed: %s", traceback.format_exc())
            self._watch = None
            self._bg_schedule(v.id, 10)
            self._log(f"{v.nickname}님 등록 자동 확인 중 문제가 생겼어요({e}). 잠시 뒤 다시 확인해 볼게요.")
            return
        finally:
            self.sig.busy.emit("")
        if ok:
            self._watch = None
            self._close_draft_page(v.id)
        elif w["checks"] >= 4:
            self._watch = None
            self._bg_schedule(v.id, 10)
            self._log(f"{v.nickname}님 댓글 등록 신호는 받았는데 목록에서 아직 못 찾았어요. 잠시 뒤 다시 확인해 볼게요.")
        else:
            w["last"] = time.time() + 2  # 조금 기다렸다가 다시 확인

    # ---------------- 댓글 작성자 수집 ----------------
    def _job_collect(self, url: str):
        s = self.store.get()
        mode = MODE_DEMO if s.demo_mode else (MODE_TEST if s.test_mode else MODE_REAL)
        self.sig.busy.emit("댓글 작성자를 불러오는 중…")
        b = self._ensure_browser()
        if mode != MODE_DEMO and not b.is_logged_in():
            self.sig.alert.emit("로그인 필요", "내 댓글을 정확히 구분하려면 먼저 [네이버 로그인]을 완료해 주세요.")
            return
        parsed = urls.parse_post_url(url)
        if not parsed and "naver.me" in url:
            b.goto(url)
            parsed = urls.parse_post_url(b.page.url)
        if not parsed:
            self.sig.alert.emit("주소 확인", "네이버 블로그 게시글 주소가 아닌 것 같아요.\n예) https://blog.naver.com/내아이디/223123456789")
            return
        owner, log_no = parsed
        if mode == MODE_DEMO:
            self.my_blog_id = b.fetch_my_blog_id() or owner
            self.logged_in = True
            self.sig.login_changed.emit(True, self.my_blog_id)
        my_id = self.my_blog_id or owner
        if self.my_blog_id and owner != self.my_blog_id:
            self._log(f"⚠ 입력한 글({owner})이 로그인한 계정({self.my_blog_id})의 글이 아닌 것 같아요. 두 계정 모두 목록에서 제외해요.")
        self._log(f"댓글 목록을 읽는 중: {owner}/{log_no}")
        page = CommentReader(b).read(owner, log_no, s.max_comment_pages, owner_is_me=True)
        commenters, st = unique_commenters(page.comments, my_id)
        commenters = [c for c in commenters if c.blog_id not in (owner, my_id)]
        run_id = self.db.get_or_create_run(urls.canonical_post_url(owner, log_no), my_id, mode)
        added = skipped = 0
        for c in commenters:
            if c.blog_id:
                if self.db.add_visit(run_id, c.nickname, c.blog_id, c.blog_url):
                    added += 1
            else:
                if self.db.add_visit(run_id, c.nickname, f"?{c.nickname}", "", status="skipped",
                                     reason="블로그 주소를 확인할 수 없는 계정(비공개·탈퇴·익명 등)"):
                    skipped += 1
        self.db.touch_run(run_id)
        self._log(
            f"댓글 {st['comments']}개 확인(페이지 {page.pages_checked}개) → 새 이웃 {added}명 추가, "
            f"내 댓글 {st['mine']}개·삭제 {st['deleted']}개 제외, 접근 불가 {skipped}명 건너뜀"
        )
        self.sig.collect_done.emit(run_id)

    # ---------------- 파이프라인: 이웃 1명 분석 ----------------
    def _pipeline_step(self):
        s = self.store.get()
        if self.run_id is None:
            self.stop()
            return
        if self._processed >= s.max_blogs_per_run:
            self._log(f"이번 작업 한도({s.max_blogs_per_run}개)에 도달해서 멈췄어요. 필요하면 다시 [작업 시작]을 눌러 주세요.")
            self.stop(silent=True)
            return
        v = self.db.next_pending(self.run_id)
        if v is None:
            self._log("분석할 이웃을 모두 확인했어요. 검토 대기 중인 댓글을 확인해 주세요 🙌")
            self.stop(silent=True)
            return
        self._processed += 1
        self._next_step_at = time.time() + random.uniform(s.min_delay_sec, max(s.min_delay_sec, s.max_delay_sec))
        self.db.update_visit(v.id, status="analyzing", error_reason=None)
        self.sig.visit_changed.emit(v.id)
        self.sig.busy.emit(f"{v.nickname}님 블로그 분석 중…")
        try:
            b = self._ensure_browser()
            if not b.has_home():
                # 분석용 탭(건너뛸 블로그도 지나감) 대신 안내 탭이 보이게
                b.show_home(front=not self._user_tab_open())
            pr = PostReader(b)
            ref = pr.latest_ref(v.blog_id)
            if not v.is_test and self.db.target_already_done(ref_url(ref), exclude_visit=v.id):
                raise SkipVisit("이미 답방(댓글) 완료한 게시글이에요")
            self._service_user()
            # 댓글 창 화면에서 본문까지 한 번에 읽고, 안 되면 게시글 화면을 따로 연다
            cpage = CommentReader(b).read(ref.blog_id, ref.log_no, s.max_comment_pages, extract_post=True,
                                          hook=lambda: self._service_user(light=True))
            self._service_user()
            post = pr.post_from_data(ref, cpage.post_data) if cpage.post_data else pr.read_post(ref)
            mine = find_my_comment(cpage, self.my_blog_id)
            if mine:
                raise SkipVisit("이미 내가 댓글을 단 게시글이에요")
            if not cpage.can_write:
                raise SkipVisit(f"댓글을 쓸 수 없는 게시글이에요({cpage.disabled_reason})")
            self.db.update_visit(
                v.id, status="generating", target_title=post.title, target_url=post.url,
                target_log_no=post.log_no, target_body=post.body,
            )
            self.sig.visit_changed.emit(v.id)
            self._log(f"{v.nickname}님 최신 글: 「{post.title}」 → AI 댓글 생성 중")
            self._consecutive_errors = 0
            self._pool.submit(self._generate, v.id)
        except SkipVisit as e:
            self.db.update_visit(v.id, status="skipped", error_reason=str(e), target_body=None)
            self._log(f"{v.nickname}님 건너뜀: {e}")
            self._consecutive_errors = 0
        except BlockedByNaver as e:
            self.db.update_visit(v.id, status="pending")
            self._processed -= 1
            self._reveal_block()
            self._pause_with_alert(
                "네이버 보안 확인 감지",
                f"{e}\n\n프로그램은 보안 확인을 우회하지 않고 작업을 멈췄어요. 브라우저 창에서 직접 처리하고, 충분히 쉬었다가 [재개]를 눌러 주세요.",
            )
        except Exception as e:
            closed = _is_closed_error(e)
            reason = "브라우저 창이 닫혔어요" if closed else f"{type(e).__name__}: {str(e).splitlines()[0][:150]}"
            self.db.update_visit(v.id, status="pending" if closed else "error", error_reason=reason)
            log.error("pipeline error: %s", traceback.format_exc())
            if closed:
                # 사용자가 브라우저를 닫아도 멈추지 않고, 다시 열어서 이 이웃부터 이어서 한다
                self._processed -= 1
                self.db.update_visit(v.id, status="pending", error_reason=None)
                n = self._browser_closed()
                if n >= 4:
                    self._pause_with_alert(
                        "브라우저가 자꾸 닫혀요",
                        "5분 안에 브라우저가 여러 번 닫혀서 잠깐 멈췄어요. 브라우저를 그대로 두고 [재개]를 눌러 주세요.\n"
                        "(브라우저 창은 최소화해 둬도 괜찮아요)")
                else:
                    self._log("브라우저 창이 닫혔어요. 다시 열어서 이어서 할게요.")
                    self._next_step_at = time.time() + 1
            else:
                self._consecutive_errors += 1
                self._log(f"{v.nickname}님 처리 중 오류: {reason}")
                if self._consecutive_errors >= s.max_consecutive_errors:
                    self._pause_with_alert("연속 오류", f"오류가 {self._consecutive_errors}번 연속 발생해서 안전을 위해 일시정지했어요.\n마지막 오류: {reason}")
        finally:
            self.sig.visit_changed.emit(v.id)
            self.sig.run_changed.emit(self.run_id)
            self.sig.busy.emit("")

    # ---------------- AI 생성 (스레드 풀) ----------------
    def _make_generator(self, mode: int):
        s = self.store.get()
        key = secrets_store.get_api_key()
        if key:
            return CommentGenerator(key, s)
        if mode in (MODE_TEST, MODE_DEMO):
            return MockGenerator(s)
        raise AIError("AI API 키가 없어요. [설정 > AI API 키]에서 등록해 주세요.")

    def _generate(self, visit_id: int):
        v = self.db.get_visit(visit_id)
        if v is None or not v.target_body:
            return
        run = self.db.get_run(v.run_id)
        s = self.store.get()
        self.db.update_visit(visit_id, status="generating")
        self.sig.visit_changed.emit(visit_id)
        try:
            gen = self._make_generator(run["is_test"])
            recent = self.db.recent_comments(s.recent_compare_count)
            res = gen.generate(v.target_title or "", v.target_body, recent)
            for u in res.usage:
                self.db.add_usage(u, visit_id)
            cands = [{"text": c.text, "warnings": c.warnings} for c in res.candidates]
            self.db.update_visit(visit_id, status="review", candidates=cands, error_reason=res.note or None)
            self._ai_errors = 0
            cost = sum(u.cost_usd for u in res.usage)
            self._log(f"{v.nickname}님 댓글 후보 준비 완료" + (f" (비용 약 ${cost:.4f})" if res.usage else " (모의 생성)"))
        except AIError as e:
            self.db.update_visit(visit_id, status="error", error_reason=str(e))
            self._log(f"{v.nickname}님 AI 생성 실패: {e}")
            self._ai_errors += 1
            if self._ai_errors >= max(2, s.max_consecutive_errors):
                self._pause_with_alert("AI 오류", f"AI 생성이 연속으로 실패해서 일시정지했어요.\n{e}")
        except Exception as e:
            log.error("generate error: %s", traceback.format_exc())
            self.db.update_visit(visit_id, status="error", error_reason=f"AI 생성 오류: {e}")
        finally:
            self.sig.visit_changed.emit(visit_id)
            self.sig.run_changed.emit(v.run_id)
            self.sig.usage_changed.emit()

    def regenerate(self, visit_id: int) -> str | None:
        v = self.db.get_visit(visit_id)
        if v is None:
            return "항목을 찾을 수 없어요."
        if not v.target_body:
            return "게시글 본문 정보가 없어 다시 생성할 수 없어요. (건너뛴 항목은 '다시 분석'을 이용해 주세요.)"
        if v.status in ("done", "approved"):
            return "이미 승인한 댓글이에요."
        self._pool.submit(self._generate, visit_id)
        return None

    # ---------------- 등록 확인 ----------------
    def _job_verify(self, visit_id: int, auto: bool = False, quiet: bool = False) -> bool:
        s = self.store.get()
        v = self.db.get_visit(visit_id)
        if v is None or not v.target_log_no or v.status != "approved":
            return False
        # 댓글 탭이 열려 있으면 그 화면의 목록부터 본다(페이지 이동 없이 즉시)
        if self._dom_listed(visit_id, v.comment_text or ""):
            self._mark_done(v, None, "댓글 목록에 올라온 것 확인")
            return True
        if not quiet:
            self.sig.busy.emit("댓글 등록 여부 확인 중…")
        b = self._ensure_browser()
        cpage = CommentReader(b).read(v.blog_id, v.target_log_no, s.max_comment_pages)
        mine = find_my_comment(cpage, self.my_blog_id)
        if mine:
            self._mark_done(v, mine.text or None, "댓글 목록에서 내 댓글 확인")
            return True
        if not auto:
            self.sig.verify_result.emit(
                visit_id, False,
                "아직 내 댓글을 찾지 못했어요. 브라우저에서 댓글 [등록] 버튼을 눌렀는지 확인한 뒤 다시 확인해 주세요.",
            )
        self.sig.visit_changed.emit(visit_id)
        self.sig.run_changed.emit(v.run_id)
        return bool(mine)
