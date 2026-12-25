"""작업 엔진.

- 브라우저(Playwright)는 이 스레드 하나에서만 다룬다(Playwright 동기 API 규칙).
- 화면(GUI)은 submit() 으로 작업을 맡기고, 결과는 Qt 시그널로 받는다.
- 이웃 블로그 분석은 '파이프라인'으로 한 명씩 천천히(대기 시간 포함) 진행한다.
- AI 생성은 별도 스레드 풀에서 처리해 브라우저 작업과 겹쳐 진행된다.
"""
from __future__ import annotations

import json
import logging
import queue
import random
import sys
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from datetime import datetime

from PySide6.QtCore import QObject, QThread, Signal

from . import secrets_store
from .ai.generator import MODEL_SHORT, AIError, CommentGenerator, MockGenerator
from .config import SettingsStore
from .db import Database, now
from .naver import urls
from .naver.browser import NaverBrowser
from .naver.comments import (CommentReader, find_my_comment, html_to_text, parse_jsonp, read_comments_direct,
                             unique_commenters)
from .naver.errors import STEP_STOPS, BlockedByNaver, BrowserUnavailable, SkipVisit, StepTooSlow, UserSkipped, YieldToUser, is_closed_error
from .naver.posts import PostReader, ref_url
from .naver.postfetch import (MY_COMMENT_PAGES, REASON_LIKE, TooManyRequests, fetch_has_my_like, fetch_my_trace,
                               fetch_post_html, parse_post_html, trace_reason)
from .naver.prefetch import PostListPrefetcher, fetch_post_list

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
    next_requested = Signal()  # 브라우저 댓글 창의 [▶ 다음 블로그로]를 누름
    finished = Signal(str, str)  # 분석 작업이 끝남(제목, 내용) → 창을 닫아 둬도 알림으로 알려 줌


class _Timed:
    """댓글 목록 바로 읽기(read_comments_direct)에 넘기는 읽기 창구. 요청마다 시간 제한을 짧게 둔다
    (네이버가 늦게 답해도 [▶ 다음 블로그로]·승인이 그 뒤에서 오래 기다리지 않게)."""

    def __init__(self, src, ms: int):
        self._s, self._ms = src, ms

    def api_get(self, url, referer="", timeout_ms=None):
        return self._s.api_get(url, referer, self._ms)

    def api_get_many(self, urls_, timeout_ms=None, conc=4):
        f = getattr(self._s, "api_get_many", None)
        return f(urls_, timeout_ms=self._ms, conc=min(int(conc or 4), 4)) if f else None


def _ev_quick(page, js: str, arg=None, ms: int = 1500):
    """사용자 탭(답방을 마친 탭 등)에서 잠깐만 확인하는 스크립트. 화면이 무거워 대답이 늦으면
    기다리지 않고 None(그동안 승인·[다음 블로그로]가 막히지 않게)."""
    try:
        h = page.wait_for_function("async (__kk) => ({v: await (" + js + ")(__kk)})", arg=arg, timeout=ms)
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


def _is_closed_error(e: Exception) -> bool:
    return is_closed_error(e)


def _is_pw_timeout(e: Exception) -> bool:
    """Playwright 의 '제한 시간 초과'(화면이 안 뜸 등) 오류인지."""
    t = type(e)
    return t.__name__ == "TimeoutError" and "playwright" in (t.__module__ or "")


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
        self._slow_streak = 0  # 제한 시간(10초) 넘어 건너뛴 이웃이 연달아 몇 명인지
        self._cur_vid: int | None = None  # 지금 분석 중인 이웃
        self._in_user_job = False
        self._skip_req: int | None = None  # 사용자가 분석 도중 [건너뛰기]를 누른 이웃(화면 쪽에서 넣음)
        self._urgent_at = 0.0  # 사용자가 [승인하고 등록하러 가기]를 누른 시각(처리 시작하면 0)
        self._done_tab: dict | None = None  # 방금 답방을 마친 댓글 탭([▶ 다음 블로그로] 버튼을 띄워 둠)  # 멈춰서 다시 해 본 이웃(한 번만 다시)
        # AI 댓글 만들기는 여러 이웃을 동시에(6명까지) → 블로그 읽는 속도를 AI가 따라가게
        self._pool = ThreadPoolExecutor(max_workers=6, thread_name_prefix="ai")
        # 이웃 글 본문을 브라우저 없이 받는 일꾼(건너뛰면 기다리던 걸 버리고 바로 다음으로 가려고 따로 둠)
        self._http = ThreadPoolExecutor(max_workers=3, thread_name_prefix="post-http")
        self._http_off_until = 0.0  # 네이버가 쉬라고 하면 그동안은 원래 방식(브라우저)으로
        self._http_waiting = False
        self._browser_tid: int | None = None  # 브라우저를 다루는 엔진 스레드(돌기 시작하면 정해짐)
        self._an_box: dict | None = None  # 엔진이 지금 분석 스레드 대신 브라우저로 읽어 주는 일
        self._an_asked_browser = 0.0
        self._used_browser = False
        # 댓글 '미리 써 두기' 후 사용자의 [등록] 클릭을 지켜보는 상태
        self._watch: dict | None = None
        # 검토 중인 이웃의 댓글 창을 미리 열어 둔 탭 {"visit_id", "page", "t"}
        self._preload: dict | None = None
        # 승인했지만 아직 등록 확인이 안 된 항목을 뒤에서 가끔 다시 확인하는 일정 {visit_id: {...}}
        self._bg: dict[int, dict] = {}
        self._bg_sync_at = 0.0
        self._bg_last = 0.0
        # 뒤에서 하는 확인(등록 확인·검토 대기 확인)은 브라우저 없이 따로 된 일꾼이 공개 댓글 목록만 읽는다.
        # (전엔 브라우저를 다루는 엔진 스레드에서 읽다가, 빠른 읽기가 안 되면 댓글 창을 여는 느린 방식(쪽마다 최대 30초)으로
        #  넘어가서 그동안 [▶ 다음 블로그로]가 1분 넘게 기다리는 일이 있었음)
        self._bg_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="bg-check")
        self._bg_job: dict | None = None
        self._anon = None
        # 미리 써 둔 댓글 탭 (등록 확인되면 자동으로 닫음) {visit_id: page}
        self._draft_pages: dict = {}
        self._draft_listeners: dict = {}
        # 휴대폰 리모컨에 보여 줄 짧은 안내 {visit_id: 메시지}
        self.phone_notes: dict[int, str] = {}
        self._blog_nos: dict[str, str] = {}  # 블로그 아이디 → 블로그 번호(댓글 목록 바로 읽기용)
        self._step_deadline = 0.0  # 이웃 한 명 분석 제한 시각(넘으면 그 이웃은 넘어감)
        self._step_user = 0.0  # 이번 이웃 분석 도중 사용자 작업(댓글 창 열기·써 넣기)에 쓴 시간(분석 시간에서 뺌)
        self._beat = 0.0  # 엔진이 마지막으로 '살아 있음'을 알린 시각
        self._cur_page = None  # 지금 이웃을 읽고 있는 분석용 탭(건너뛰면 바로 비우려고)
        self._hurry_until = 0.0  # 직접 건너뛴 직후 몇 초는 뒤에서 하는 확인을 미루고 다음 이웃부터
        self._stage_comments = None  # 지금 분석하는 글의 댓글 수(알 때만, 느린 이유 설명용)
        self._stage = ""  # 지금 하고 있는 분석 단계(10초 안에 안 끝나면 어디서 막혔는지 알려 주려고)
        self._gen_inflight: set[int] = set()  # 지금 AI 가 만들고 있는 이웃
        self.refreshed_at = 0.0
        # 분석 속도: 다음 이웃들 글 목록 미리 받기 + 다음 이웃 댓글 창을 두 번째 작업 탭에 미리 띄우기
        self._prefetch: PostListPrefetcher | None = None
        self._prefetch_demo: bool | None = None
        self._ahead: dict | None = None
        self._in_hook = False
        self._recheck: list[int] = []
        self._recheck_turn = False

    # ================= 외부(GUI)에서 호출 =================
    def submit(self, name: str, *args):
        if name in ("draft", "collect"):
            self._urgent_at = time.time()  # 분석 중이면 분석 쪽 기다림을 끊고 바로 이 일부터
        self._q.put((name, args))

    def _urgent(self) -> bool:
        # 15초가 지나도 댓글 창 작업이 안 시작됐으면(무슨 이유로든) 분석을 계속 막지 않게 풀어 준다
        return bool(self._urgent_at) and not self._in_user_job and time.time() - self._urgent_at < 15

    def _yielded(self, v, e=None) -> bool:
        """사용자 댓글 창을 먼저 여느라 분석을 끊었으면: 그 이웃은 건너뛰지 않고 대기로 돌려 바로 다시 한다."""
        b = self.browser
        if b is None or isinstance(e, UserSkipped) or not (b.cut_short or isinstance(e, YieldToUser)):
            return False
        b.cut_short = False
        self._drop_ahead()
        try:
            b.stop_work_loading()  # 분석용 탭이 불러오던 화면을 멈춰서 댓글 창이 빨리 뜨게
        except Exception as ex:
            if _is_closed_error(ex):
                raise
        self.db.update_visit(v.id, status="pending", error_reason=None)
        self._processed = max(0, self._processed - 1)
        self._next_step_at = time.time() + 0.3
        log.info("yielded %s to user job (%s)", v.blog_id, type(e).__name__ if e else "")
        return True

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
        # 이미 '검토 대기'인 이웃도 다시 확인: 그사이 내가 직접 댓글을 달았으면 건너뜀
        self._recheck = self.db.review_ids(run_id)
        self._recheck_turn = False
        self._emit_state()
        self._log(f"작업 시작 (최대 {s.max_blogs_per_run}개 블로그, {MODE_LABELS[mode]} 모드)"
                  + (f" · 검토 대기 {len(self._recheck)}명도 내 댓글이 이미 있는지 다시 확인할게요" if self._recheck else ""))
        return None

    def request_refresh(self, restart: bool):
        """[🔄 새로고침]: 화면 스레드에서 부른다. 실제 정리는 작업 스레드에서(_job_refresh)."""
        self.submit("refresh", restart, self.run_id)

    def _job_refresh(self, restart: bool, run_id):
        """멈추거나 꼬였을 때: 하던 일을 정리하고 브라우저를 새로 띄운 뒤, 필요하면 작업을 다시 시작."""
        self.stop(silent=True)
        self._step_deadline = 0.0
        self._stop_watch()
        self._drop_preload()
        self._watch = None
        self._ahead = None
        self._draft_pages.clear()
        self._draft_listeners.clear()
        self._bg.clear()
        self._slow_streak = 0
        self._done_tab = None
        self._recheck = []
        if self._prefetch:
            self._prefetch.stop()
            self._prefetch = None
        if self.browser is not None:
            try:
                self.browser.close()
            except Exception:
                pass
            self.browser = None
        n = self.db.reset_stuck(keep=set(self._gen_inflight))
        self.refreshed_at = time.time()
        self._log("🔄 새로고침했어요. 브라우저를 새로 열고" + (f", 멈춰 있던 이웃 {n}명은 '대기'로 되돌렸어요." if n else " 깨끗하게 정리했어요."))
        if run_id is not None:
            self.sig.run_changed.emit(run_id)
        if restart and run_id is not None:
            err = self.start_pipeline(run_id)
            if err:
                self._log(f"다시 시작하지 못했어요: {err}")
        else:
            try:
                self._ensure_browser()
                self.browser.show_home(front=True)
            except Exception as e:
                self._log(f"브라우저를 여는 중 문제가 있었어요: {e}")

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
        self._drop_ahead()
        self._recheck = []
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
            self.browser.urgent_fn = self._urgent  # 사용자가 댓글 창을 기다리면 뒤에서 하던 기다림은 바로 끊기
        self.browser.settings = s
        self.browser.wait_hook = self._gap_hook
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
        self._ahead = None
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
        self._browser_tid = threading.get_ident()
        self._an_thread = threading.Thread(target=self._analyzer_loop, name="analyzer", daemon=True)
        self._an_thread.start()
        threading.Thread(target=self._user_wait_watch, name="user-wait-watch", daemon=True).start()
        while not self._quit:
            try:
                # 다음 이웃 분석 차례가 곧이면 그때까지만 기다린다(전엔 이웃마다 0.25초씩 그냥 쉬었음)
                wait = 0.25
                nxt = self._next_step_at - time.time()
                if self.pipeline_on and not self.paused and nxt > 0:
                    wait = min(0.25, max(0.01, nxt))
                job = self._q.get(timeout=wait)
            except queue.Empty:
                job = None
            if self._quit:
                break
            try:
                if job:
                    self._run_job(*job)
                    continue
                self._idle_tick()
                # 이웃 분석은 분석 스레드가 한다(여긴 사용자 작업·확인만 → 브라우저가 멈칫해도 분석은 안 밀림)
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
            if self._prefetch:
                self._prefetch.stop()

    def _user_wait_watch(self):
        """댓글 창을 기다리는데 4초가 넘도록 시작을 못 하면, 엔진이 그때 어디에 붙잡혀 있었는지 로그 파일에 남긴다
        (사용자 PC 에서만 생기는 느림도 로그 한 번으로 원인을 찾을 수 있게). 동작은 바꾸지 않는다."""
        noted = 0.0
        while not self._quit:
            time.sleep(1.0)
            u = self._urgent_at
            if not u or u == noted or time.time() - u < 4:
                continue
            noted = u
            try:
                log.warning("comment tab still waiting %.1fs after approve; engine thread is at:\n%s",
                            time.time() - u, self._engine_where())
            except Exception:
                pass

    def _engine_where(self) -> str:
        import gc

        out = []
        try:
            import greenlet  # Playwright 가 쓰는 것

            for g in gc.get_objects():
                if isinstance(g, greenlet.greenlet) and g.gr_frame is not None:
                    st = "".join(traceback.format_stack(g.gr_frame)[-12:])
                    if "kkaebi" in st and "_analyzer_loop" not in st:
                        out.append(st)
        except Exception as e:  # noqa: BLE001
            out.append(f"(stack unavailable: {e})")
        fr = sys._current_frames().get(self._browser_tid) if self._browser_tid else None
        if fr is not None:
            out.append("".join(traceback.format_stack(fr)[-8:]))
        return "\n---\n".join(out)[:6000]

    def _idle_tick(self):
        """할 일(작업 요청)이 없을 때 매번: 로그인·댓글 창·뒤에서 등록 확인."""
        if self.browser is not None and self.browser._popups:
            self.browser.reap_popups()
        if self.browser is not None and self.browser.alive:
            try:
                self.browser.tidy_tabs()
            except Exception as e:
                if _is_closed_error(e):
                    raise
        if self._waiting_login and time.time() - self._last_login_poll > 2.5:
            self._last_login_poll = time.time()
            self._poll_login()
        if self._watch and time.time() - self._watch["last"] > 0.7:
            self._poll_draft()
        if self._done_tab:
            self._poll_done_tab()
        if self._preload and time.time() - self._preload.get("last", 0) > 1.5:
            self._poll_preload()
        self._bg_collect()
        if not self._watch_active():
            # 사용자가 댓글 창에 있는 동안엔 다른 블로그 확인(몇 초씩 걸림)을 미뤄서
            # 지금 등록하는 댓글을 놓치지 않게 한다
            # 분석 중엔 '등록 확인 중' 이웃 확인을 조금 느긋하게(12초에 한 번) → 분석이 덜 끊긴다
            if time.time() >= self._hurry_until:
                self._bg_verify_tick(min_gap=12.0 if (self.pipeline_on and not self.paused) else None)
            # '검토 대기' 이웃 다시 보기(내 댓글·공감이 생겼으면 대기열에서 뺌): 브라우저 밖 일꾼이라 분석 중에도 OK
            self._bg_review_tick()
        else:
            # 휴대폰으로 등록하는 중인 댓글은 PC 댓글 창이 열려 있어도 자주 확인하고,
            # 지난 '등록 확인 중' 이웃들도 조금 느긋하게(8초에 한 번) 계속 확인한다.
            # (읽는 동안에도 지금 댓글 창은 계속 살핀다: hook + 탭 안 감시 스크립트)
            self._bg_verify_tick(phone_only=True)
            self._bg_verify_tick(min_gap=8.0)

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
                                       "'검토 대기' 이웃을 골라 [승인하고 등록하러 가기]를 누르면 그 이웃의 댓글 창이 여기에 하나씩 열려요.", front=True)
        except Exception:
            pass
        self.sig.login_changed.emit(True, self.my_blog_id or "")

    def _job_open(self, url: str):
        b = self._ensure_browser()
        b.open_for_user(url)

    # ---------------- 사용자 작업 우선 처리 ----------------
    _STEP_LIMIT = 10.0  # 이웃 한 명 분석 최대 시간(초: 본문을 읽어 AI 에 넘기기까지). 넘으면 그 이웃은 이유와 함께 건너뛰고 다음으로
    _USER_JOBS = ("draft", "open", "verify", "check_login", "preload", "phone_watch", "phone_verify", "close_draft",
                  "done_note")
    _LIGHT_JOBS = ("draft", "open", "preload", "close_draft", "done_note")

    def _watch_active(self) -> bool:
        w = self._watch
        return bool(w) and not w["closed"]

    def _gap_hook(self):
        """오래 걸리는 작업 중간중간 불러서, 사용자가 [등록]했는지 놓치지 않게 살핀다."""
        if self._in_hook:
            return
        self._in_hook = True
        try:
            # 뒤에서 다른 블로그를 확인하는 중이어도 [승인하고 등록하러 가기]는 기다리지 않고 바로 연다
            # (전엔 그 확인이 끝날 때까지 몇 초~수십 초 동안 '안 열리는' 것처럼 보였음)
            self._service_user(light=True)
            if self._done_tab:
                self._poll_done_tab()
            if self._preload and time.time() - self._preload.get("last", 0) > 1.5:
                self._poll_preload()
        finally:
            self._in_hook = False

    def _wait_with_hook(self, sec: float):
        end = time.time() + sec
        while time.time() < end and not self._quit:
            time.sleep(0.15)
            self._gap_hook()

    def _user_is_posting(self) -> bool:
        """사용자가 막 댓글 창을 열고 써 두는 순간(몇 초)에는 이웃 분석을 잠깐 쉬어 반응을 빠르게 한다.

        분석용 탭은 사진 없이 가볍게 돌아서, 그 뒤로는 등록하는 동안에도 분석을 계속한다.
        """
        w = self._watch
        return bool(w) and time.time() - w["started"] < 6

    def _service_user(self, light: bool = False):
        """이웃 분석 도중에도 사용자 작업(댓글 창 열기, 등록 확인)을 먼저 처리한다.

        light=True 는 분석이 작업 탭을 쓰는 중일 때: 새 탭만 쓰는 작업만 처리하고,
        작업 탭을 이동해야 하는 '목록 다시 읽기' 확인은 하지 않는다.
        """
        self._check_deadline()
        if self.browser is not None and self.browser._popups:
            self.browser.reap_popups()
        allowed = self._LIGHT_JOBS if light else self._USER_JOBS
        later = []
        while True:
            try:
                job = self._q.get_nowait()
            except queue.Empty:
                break
            if job[0] in allowed:
                t0 = time.time()
                was = self._in_user_job
                self._in_user_job = True
                try:
                    self._run_job(*job)
                finally:
                    self._in_user_job = was
                    # 10초 제한은 미루지 않는다(전엔 댓글 창 작업 시간만큼 미뤄 줘서 한 이웃이 30초 넘게
                    # 붙잡혀 있기도 했음). 쓴 시간은 로그에 따로 적기만 한다
                    if self._step_deadline:
                        self._step_user += time.time() - t0
            else:
                later.append(job)
        for job in later:
            self._q.put(job)
        if self._watch and time.time() - self._watch["last"] > 0.7:
            self._poll_draft(allow_reread=not light)
        if self._done_tab and not self._done_tab["asked"]:
            self._poll_done_tab()  # 분석 중에도 [▶ 다음 블로그로]·공감 안내를 챙긴다

    # ---------------- 댓글 미리 써 두기 + 등록 감지 ----------------
    def _job_draft(self, visit_id: int, hold: int = 0, next_id: int | None = None):
        """승인한 댓글을 이웃 글 댓글 입력칸에 미리 써 두고, 사용자가 [등록]을 누르는지 지켜본다.

        프로그램은 [등록] 버튼을 누르지 않는다. 사용자가 직접 누르면 자동으로 확인해 완료 처리한다.
        hold: 스팸 방지 간격이 남은 초(그동안 [등록] 버튼을 잠가 둠)
        next_id: 써 둔 뒤 뒤에서 미리 열어 둘 다음 '검토 대기' 이웃
        """
        queued = (time.time() - self._urgent_at) if self._urgent_at else 0.0
        self._urgent_at = 0.0
        v = self.db.get_visit(visit_id)
        if v is None or v.status != "approved" or not v.target_log_no:
            return
        t_start = time.time()
        log.info("draft %s: started %.1fs after approve", visit_id, queued)  # 느릴 때 원인 확인용(로그 파일에만)
        self.sig.busy.emit("댓글 칸에 써 두는 중…")
        b = self._ensure_browser()
        if self._cur_vid is None:
            # 분석용 탭이 (다음 이웃 댓글 창 미리 띄우기 등으로) 불러오던 화면을 멈춰서, 내 댓글 창이 네트워크·CPU를 다 쓰게
            self._drop_ahead()
            b.stop_work_loading()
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
            self._unlisten_preload(self._preload)
            self._preload = None
        url = urls.comment_list_url(v.blog_id, v.target_log_no)
        if pre is not None:
            # 전에 열어 둔 탭이 닫혔거나 멈췄거나 오류 화면이면 → 새로 열거나 그 탭에서 다시 연다
            was_old = pre is old
            pre = b.usable_comment_tab(pre, url)
            if pre is None and was_old:
                self._draft_pages.pop(visit_id, None)
                self._draft_listeners.pop(visit_id, None)
                old = None
        try:
            page = b.comment_page(url, page=pre)
        except RuntimeError as e:  # 네이버가 끝내 댓글 창을 안 열어 줌(빈 탭은 남기지 않음)
            self._log(f"{v.nickname}님 {e}. 잠시 뒤 [✍ 다시 써 넣기]를 눌러 주세요. (복사는 돼 있어요)")
            self._bg_schedule(visit_id, 5)
            self.sig.draft_opened.emit(visit_id, False)
            self._show_home_if_free()
            return
        log.info("draft %s: comment tab shown in %.1fs (%.1fs after approve)", visit_id,
                 time.time() - t_start, time.time() - t_start + queued)
        # 댓글 창은 한 번에 하나만: 새 댓글 창을 띄운 '다음에' 앞 이웃 탭을 닫는다(등록했는지는 뒤에서 계속 확인)
        # (전엔 먼저 닫아서, 새 탭이 뜰 때까지 엉뚱한 화면·빈 창이 잠깐 보였음)
        self._close_other_comment_tabs(visit_id)
        b.watch_tab(page)  # 탭 안에서도 [등록] 순간을 기록해 두게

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
             "started": time.time(), "checks": 0, "closed": False, "create_resps": [], "listed_hits": 0,
             "mine0": None, "mine_at": 0.0, "had_text": False, "empty_since": 0.0, "noted": "",
             "loads": 0, "loads_fill": 0, "refills": 0, "url": url}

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

        def on_load(_p=None):
            w["loads"] += 1  # 탭이 새로 불러와짐(엣지가 재웠다 깨움 등) → 써 둔 댓글이 사라졌을 수 있음

        # 써 넣기 '전에' 먼저 지켜보기 시작한다: 써 넣는 도중에 사용자가 [등록]을 눌러도 놓치지 않게
        page.on("response", on_response)
        page.on("close", on_close)
        page.on("domcontentloaded", on_load)
        self._draft_listeners[visit_id] = (on_response, on_close)
        self._watch = w
        self._draft_pages[visit_id] = page
        text = v.comment_text or ""

        def user_posted() -> bool:
            if w["created"] or w["closed"]:
                return True
            try:
                r = _ev_quick(page, self._LISTED_JS, text)
                return bool(r and r.get("listed") and r.get("empty"))
            except Exception:
                return False

        try:
            filled = b.fill_draft(page, url, text, stop=user_posted, hold_sec=hold)
        finally:
            self.sig.busy.emit("")
        w["loads_fill"] = w["loads"]
        if not (w["created"] or w["closed"]):
            r = self._tab_state(page, text)
            k = (r or {}).get("k") or {}
            if r and r.get("ready") and not (k.get("created") or k.get("seen")):
                w["mine0"] = r["mine"]  # 등록 전 '내 댓글' 수 → 늘어나면 등록한 것(글을 고쳐 써도 알아챔)
        if w["created"] or w["closed"]:
            self.sig.draft_opened.emit(visit_id, True)
            return  # 이미 등록했거나 탭을 닫음 → 지켜보기가 알아서 처리
        if filled:
            self._log(f"{v.nickname}님 글 댓글 칸에 써 뒀어요. 빨간 테두리 [등록]만 눌러 주세요!"
                      + (f" (스팸 방지로 {hold}초 동안은 [등록]이 잠겨 있어요)" if hold else ""))
        else:
            self._log(f"{v.nickname}님 글 댓글 창을 열었어요. 댓글이 복사돼 있으니 붙여넣기(Ctrl+V) 후 [등록]을 눌러 주세요.")
        self.sig.draft_opened.emit(visit_id, filled)

    def _refill_after_reload(self, v, w):
        """댓글 창 탭이 저절로 새로고침돼(엣지가 안 보던 탭을 재웠다 깨우는 등) 써 둔 댓글이 사라졌으면 다시 써 넣는다.

        [등록]은 여전히 사용자가 누른다. 등록 신호가 하나라도 있으면 다시 쓰지 않는다(두 번 등록 방지).
        """
        w["refills"] += 1
        w["loads_fill"] = w["loads"]
        page = w["page"]
        text = v.comment_text or ""

        def user_posted() -> bool:
            return bool(w["created"] or w["closed"])

        t0 = time.time()
        try:
            ok = self.browser.fill_draft(page, w["url"], text, stop=user_posted)
        except Exception as e:
            if _is_closed_error(e):
                w["closed"] = True
                return
            log.warning("refill after reload failed: %s", e)
            ok = False
        finally:
            w["loads_fill"] = w["loads"]
            if self._step_deadline:  # 10초 제한은 미루지 않고, 쓴 시간은 로그에 따로 적기만
                self._step_user += time.time() - t0
        w["had_text"] = False
        w["empty_since"] = 0.0
        if ok and not user_posted():
            self._log(f"{v.nickname}님 댓글 창이 새로고침돼서 댓글이 지워졌길래 다시 써 뒀어요. [등록]만 눌러 주세요!")
        elif not ok:
            self._log(f"{v.nickname}님 댓글 창이 새로고침돼서 댓글이 지워졌어요. 복사해 둔 댓글을 붙여넣기(Ctrl+V) 해 주세요.")

    def _close_other_comment_tabs(self, keep_visit: int):
        """지금 이웃 말고 다른 이웃 댓글 탭(미리 연 탭 포함)은 모두 닫는다 → 화면엔 댓글 창 하나만."""
        for vid in [x for x in self._draft_pages if x != keep_visit]:
            page = self._draft_pages.pop(vid, None)
            if self._done_tab and self._done_tab["visit_id"] == vid:
                self._done_tab = None  # 답방을 마친 탭도 다음 이웃을 열면서 닫는다
            resp_fn, close_fn = self._draft_listeners.pop(vid, (None, None))
            try:
                if page is not None and not page.is_closed():
                    if resp_fn is not None:
                        page.remove_listener("response", resp_fn)
                    page.close()
            except Exception:
                pass
            v = self.db.get_visit(vid)
            if v is not None and v.status == "approved":
                self._bg_schedule(vid, 5)  # 등록했으면 뒤에서 알아서 완료 처리
        if self._preload and self._preload["visit_id"] != keep_visit:
            self._drop_preload()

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
            self._set_preload(visit_id, page)
            _ev_quick(keep, self._REFOCUS_JS)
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
        if self._preload and self._preload["visit_id"] == v.id:
            self._drop_preload()
        # 탭은 바로 닫지 않고 그 화면에 [▶ 다음 블로그로] 버튼을 띄운다 → 사용자가 누르면 다음 이웃으로
        if not self._show_done_banner(v):
            self._close_draft_page(v.id)
        self._show_home_if_free()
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

    # 화면의 댓글 목록에서 '내 댓글' 개수 (내 댓글 표시·삭제 버튼·내 블로그 주소로 판단, 글 내용과 무관)
    _MINE_JS = r"""([sel, myId]) => {
        let nodes = [];
        for (const s of sel.comment_item) { try { nodes = Array.from(document.querySelectorAll(s)); } catch (e) {} if (nodes.length) break; }
        const re = myId ? new RegExp('blog\\.naver\\.com/(?:PostList\\.naver\\?blogId=)?' + myId + '(?![A-Za-z0-9_-])') : null;
        let n = 0;
        for (const li of nodes) {
          const cls = (li.className || '') + '';
          if (sel.comment_deleted_class.some(c => cls.includes(c))) continue;
          let links = Array.from(li.querySelectorAll('a.u_cbox_name, .u_cbox_info a[href], .u_cbox_name a[href], .u_cbox_nick_area a[href], a.u_cbox_thumb'));
          if (!links.length) links = Array.from(li.querySelectorAll('a[href]')).slice(0, 2);
          const mine = sel.comment_mine_class.some(c => cls.includes(c))
            || /mine\s*:\s*true/.test(li.getAttribute('data-info') || '')
            || sel.comment_delete_btn.some(s => { try { return !!li.querySelector(s); } catch (e) { return false; } })
            || (re && links.some(a => re.test(a.href || '')));
          if (mine) n++;
        }
        const ready = !!document.querySelector('#naverComment__write_textarea, .u_cbox_text, .u_cbox_list');
        return {mine: n, ready: ready}; }"""

    # 댓글 창 탭 한 번 살펴보기: 목록에 내 글이 있는지, 입력칸이 비었는지, '내 댓글' 수, 감시 스크립트 기록
    _TAB_JS = r"""([t, sel, myId]) => {
        const n = s => (s || '').replace(/\s+/g, '');
        const key = n(t).slice(0, 25);
        const box = document.querySelector('#naverComment__write_textarea, .u_cbox_text');
        const boxText = box ? n(box.value !== undefined ? box.value : box.innerText) : '';
        let nodes = [];
        for (const s of sel.comment_item) { try { nodes = Array.from(document.querySelectorAll(s)); } catch (e) {} if (nodes.length) break; }
        const re = myId ? new RegExp('blog\\.naver\\.com/(?:PostList\\.naver\\?blogId=)?' + myId + '(?![A-Za-z0-9_-])') : null;
        let mine = 0, listed = false;
        for (const li of nodes) {
          const cls = (li.className || '') + '';
          if (sel.comment_deleted_class.some(c => cls.includes(c))) continue;
          const txt = n((li.querySelector('.u_cbox_contents') || {}).innerText || '');
          if (key && txt.includes(key)) listed = true;
          let links = Array.from(li.querySelectorAll('a.u_cbox_name, .u_cbox_info a[href], .u_cbox_name a[href], .u_cbox_nick_area a[href], a.u_cbox_thumb_wrap'));
          if (!links.length) links = Array.from(li.querySelectorAll('a[href]')).slice(0, 2);
          if (/mine\s*:\s*true/.test(li.getAttribute('data-info') || '')
              || sel.comment_mine_class.some(c => cls.includes(c))
              || sel.comment_delete_btn.some(s => { try { return !!li.querySelector(s); } catch (e) { return false; } })
              || (re && links.some(a => re.test(a.href || '')))) mine++;
        }
        const ready = !!(box || document.querySelector('.u_cbox_list'));
        return {listed, empty: boxText === '', boxLen: boxText.length, mine, ready, items: nodes.length,
                k: window.__kkaebi || null}; }"""

    def _tab_state(self, page, text: str) -> dict | None:
        try:
            if page is None or page.is_closed():
                return None
            # 화면이 바쁘면 1.5초만 기다리고 다음 확인 때(전엔 끝없이 기다려 프로그램 전체가 멈출 수 있었음)
            return _ev_quick(page, self._TAB_JS, [text or "", self.browser.sel, self.my_blog_id or ""])
        except Exception:
            return None

    def _mine_on_tab(self, page) -> dict | None:
        try:
            if page is None or page.is_closed():
                return None
            return _ev_quick(page, self._MINE_JS, [self.browser.sel, self.my_blog_id or ""])
        except Exception:
            return None

    def _dom_listed(self, visit_id: int, text: str) -> bool | None:
        """열려 있는 댓글 탭 화면의 댓글 목록에 내 댓글이 올라왔는지 (탭이 없으면 None)."""
        page = self._draft_pages.get(visit_id)
        if page is None or page.is_closed() or not text:
            return None
        try:
            r = _ev_quick(page, self._LISTED_JS, text)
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
            self.browser.front(old)
            return
        if self._watch:  # 사용자가 다른 댓글을 등록하는 중이면 방해하지 않음
            return
        if self._preload and self._preload["visit_id"] == visit_id and not self._preload["page"].is_closed():
            self.browser.front(self._preload["page"])
            return
        v = self.db.get_visit(visit_id)
        if v is None or v.status != "review" or not v.target_log_no:
            return
        run = self.db.get_run(v.run_id)
        if run is None or run["is_test"] == MODE_TEST:
            return  # 테스트 모드는 실제 댓글 창이 필요 없음
        b = self._ensure_browser()
        self._close_other_comment_tabs(visit_id)
        self._drop_preload()
        try:
            page = b.preload_page(urls.comment_list_url(v.blog_id, v.target_log_no), front=True)
        except RuntimeError as e:
            self._log(f"{v.nickname}님 {e}")
            return
        self._set_preload(visit_id, page)

    def _set_preload(self, visit_id: int, page):
        """미리 연 댓글 창도 지켜본다: 승인 없이 거기서 직접 댓글을 써서 등록해도 알아채고 완료 처리."""
        pre = {"visit_id": visit_id, "page": page, "t": time.time(), "created": [], "mine0": None, "last": 0.0}

        def on_response(resp):
            try:
                u = resp.url
                if "commentBox" in u and "create" in u.lower() and resp.status == 200:
                    pre["created"].append(resp)
            except Exception:
                pass

        page.on("response", on_response)
        pre["listener"] = on_response
        self._preload = pre

    def _unlisten_preload(self, pre):
        try:
            if pre and pre.get("listener"):
                pre["page"].remove_listener("response", pre["listener"])
        except Exception:
            pass

    def _poll_preload(self):
        pre = self._preload
        pre["last"] = time.time()
        page = pre["page"]
        if page.is_closed():
            self._preload = None
            return
        v = self.db.get_visit(pre["visit_id"])
        if v is None or v.status not in ("review", "approved"):
            return
        for resp in pre["created"]:
            try:
                data = parse_jsonp(resp.text())
            except Exception:
                continue
            if isinstance(data, dict) and data.get("success") is True:
                c = (data.get("result") or {}).get("comment") or {}
                t = c.get("contents") if isinstance(c, dict) else None
                self._mark_done(v, html_to_text(t) if t else None, "네이버 등록 성공 응답 확인")
                return
        r = self._tab_state(page, "")
        if r and (r.get("k") or {}).get("ok"):
            self._mark_done(v, None, "네이버 등록 성공 응답 확인")
            return
        if r and r.get("ready"):
            if pre["mine0"] is None:
                pre["mine0"] = r["mine"]
            elif r["mine"] > pre["mine0"]:
                self._mark_done(v, None, "내 댓글이 목록에 올라온 것 확인")

    def _drop_preload(self):
        pre, self._preload = self._preload, None
        self._unlisten_preload(pre)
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

    def _job_close_draft(self, visit_id: int):
        """사용자가 [등록했어요]·[건너뛰기]로 끝낸 이웃의 댓글 탭을 닫는다."""
        if self._watch and self._watch["visit_id"] == visit_id:
            self._watch = None
        resp_fn, _close_fn = self._draft_listeners.pop(visit_id, (None, None))
        page = self._draft_pages.get(visit_id)
        try:
            if page is not None and resp_fn is not None and not page.is_closed():
                page.remove_listener("response", resp_fn)
        except Exception:
            pass
        if self._preload and self._preload["visit_id"] == visit_id:
            self._drop_preload()
        self._bg.pop(visit_id, None)
        self._close_draft_page(visit_id)
        self._show_home_if_free()

    _DONE_JS = """([n, note, st]) => {
  if (window.top !== window) return;  // 화면 안 작은 틀(iframe)에는 안 그림
  window.__kkaebiN = n; if (st) window.__kkaebiS = st;
  st = st || window.__kkaebiS || 'wait';
  let d = document.getElementById('kkaebi-done');
  if (!d) {
    d = document.createElement('div'); d.id = 'kkaebi-done';
    d.style.cssText = 'position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:2147483647;background:#fff;'
      + 'border:3px solid #03c75a;border-radius:18px;padding:12px 18px;box-shadow:0 6px 24px rgba(0,0,0,.28);'
      + 'font:15px sans-serif;color:#111;text-align:center;min-width:260px';
    const t = document.createElement('div');
    t.textContent = '✅ 답방 완료! 깨비가 등록을 확인했어요';
    t.style.cssText = 'font-weight:bold;margin-bottom:9px';
    const b = document.createElement('button'); b.id = 'kkaebi-next';
    b.style.cssText = 'background:#03c75a;color:#fff;border:0;border-radius:22px;padding:11px 22px;font:bold 16px sans-serif;cursor:pointer';
    b.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (b.disabled) return;
      window.__kkaebiNext = Date.now(); b.disabled = true; b.textContent = '⏳ 다음 블로그 여는 중…';
      try { console.debug('__kkaebi_next__'); } catch (err) {}  // 깨비가 바로 알아채게(분석 중이어도)
    });
    const m = document.createElement('div'); m.id = 'kkaebi-done-note';
    m.style.cssText = 'margin-top:7px;font-size:13px;color:#b45309';
    d.append(t, b, m); document.body.appendChild(d);
  }
  for (const e of document.querySelectorAll('[style*="outline"]')) {
    if ((e.style.outline || '').replace(/\\s/g, '').includes('255,77,79')) e.style.outline = '';  // [등록] 빨간 테두리 치우기
  }
  const b = document.getElementById('kkaebi-next'), m = document.getElementById('kkaebi-done-note');
  if (note !== null) { m.textContent = note; window.__kkaebiNext = 0; }
  else if (window.__kkaebiNext) return;
  if (n > 0) { b.disabled = false; b.style.opacity = '1'; b.style.display = ''; b.textContent = '▶ 다음 블로그로 (남은 ' + n + '명)'; }
  else if (st === 'all') { b.disabled = true; b.style.display = 'none'; m.style.color = '#03a04a';
    if (note === null) m.textContent = '🎉 검토 대기 이웃을 모두 답방했어요! 이 탭은 닫아도 돼요.'; }
  else if (st === 'paused') { b.disabled = true; b.style.opacity = '.55'; b.style.display = ''; b.textContent = '분석이 멈춰 있어요';
    if (note === null) m.textContent = '깨비에서 [재개]를 누르면 다음 이웃 댓글을 준비해요.'; }
  else { b.disabled = true; b.style.opacity = '.55'; b.style.display = ''; b.textContent = '다음 이웃 댓글 준비 중… 잠깐만요'; }
}"""

    # 답방을 마친 탭에 넣어 두는 스크립트: 그 탭에서 새 화면이 뜰 때마다(공감 안내로 글 화면으로 넘어갈 때 등)
    # 깨비를 기다리지 않고 화면이 스스로 [▶ 다음 블로그로] 배너를 바로 다시 그린다. 누가 지워도 0.5초 안에 다시 그림.
    _DONE_INIT = """(() => {
  if (window.top !== window) return;
  const draw = __DRAW__;
  const go = () => { try { if (document.body && !document.getElementById('kkaebi-done'))
    draw([window.__kkaebiN === undefined ? __N__ : window.__kkaebiN, null, window.__kkaebiS || __S__]); } catch (e) {} };
  document.addEventListener('DOMContentLoaded', go);
  setInterval(go, 500);
})();"""

    # 공감 안내: 프로그램은 [공감]을 누르지 않는다(네이버가 자동 공감을 허용하는 공식 방법이 없고,
    # 자동으로 누르는 건 어뷰징으로 제재받을 수 있음). 버튼을 찾아 보이게 하고 테두리로 알려 주기만 한다.
    _LIKE_JS = """() => {
  const btns = Array.from(document.querySelectorAll('.u_likeit_button._face, a.u_likeit_button, span.u_likeit_button'));
  const on = btns.some(b => b.classList.contains('on') || b.getAttribute('aria-pressed') === 'true');
  let target = null;
  for (const b of btns) {
    const r = b.getBoundingClientRect();
    if (r.width < 5 || r.height < 5 || r.bottom < 0 || r.top > innerHeight) continue;
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    if (top && (top === b || b.contains(top))) { target = b; break; }
  }
  if (!target && !window.__kkaebiLikeScrolled) {
    const b = btns.find(b => b.getBoundingClientRect().width > 5);
    if (b) { b.scrollIntoView({block: 'center'}); window.__kkaebiLikeScrolled = 1; target = b; }
  }
  for (const b of btns) if (b !== target || on) { b.style.outline = ''; }
  if (target && !on) { target.style.outline = '4px solid rgb(255,64,129)'; target.style.outlineOffset = '3px'; target.style.borderRadius = '22px'; }
  const d = document.getElementById('kkaebi-done');
  if (d) {
    let m = document.getElementById('kkaebi-like-note');
    if (!m) {
      m = document.createElement('div'); m.id = 'kkaebi-like-note';
      m.style.cssText = 'margin:-2px 0 10px;font:bold 15px sans-serif';
      const nb = document.getElementById('kkaebi-next'); d.insertBefore(m, nb);
    }
    m.style.color = on ? '#03a04a' : '#e91e63';
    m.textContent = on ? '💚 공감 완료!' : (btns.length ? '💗 분홍 테두리 [공감] 버튼을 직접 눌러 주세요' : '이 글은 공감 버튼을 찾지 못했어요');
  }
  return on ? 'on' : (btns.length ? 'off' : 'none');
}"""

    def _done_args(self, run_id, note=None) -> list:
        """배너에 보여 줄 것: [남은 검토 대기 수, 안내 문구, 상태(wait 준비 중 / all 모두 끝 / paused 멈춤)]."""
        n = len(self.db.review_ids(run_id))
        if n > 0:
            st = "wait"
        elif self.pipeline_on and self.paused:
            st = "paused"
        elif self.pipeline_on or self._gen_inflight:
            st = "wait"  # 아직 분석·AI 댓글 만드는 중 → 곧 생김
        else:
            st = "all"
        return [n, note, st]

    def _show_done_banner(self, v) -> bool:
        """답방을 마친 댓글 탭에 [▶ 다음 블로그로] 버튼을 띄운다. 탭이 없으면 False.

        전엔 이 순간 화면에 그리기가 한 번 실패하면(등록 직후 네이버가 댓글 창을 새로 그리는 중 등) 탭을 닫아 버려서
        버튼이 통째로 사라졌다. 이제는 탭에 '스스로 다시 그리는' 스크립트를 넣어 두고, 지금 못 그려도 탭은 그대로 둔다.
        """
        page = self._draft_pages.get(v.id)
        if page is None:
            return False
        try:
            if page.is_closed():
                return False
            args = self._done_args(v.run_id)
            if not getattr(page, "_kkaebi_done_init", False):
                page.add_init_script(self._DONE_INIT.replace("__DRAW__", self._DONE_JS)
                                      .replace("__N__", str(int(args[0]))).replace("__S__", json.dumps(args[2])))
                page._kkaebi_done_init = True
            if _ev_quick(page, self._DONE_JS, args) is None:
                log.info("done banner not drawn yet (page busy); the page will draw it itself")
        except Exception as e:
            if _is_closed_error(e):
                return False
            log.info("done banner setup failed: %s", e)
        self._listen_next_click(page)
        self._done_tab = {"visit_id": v.id, "run_id": v.run_id, "page": page, "last": time.time(),
                          "upd": time.time(), "asked": False, "nick": v.nickname,
                          # 공감 안내: 등록 확인 0.6초 뒤 같은 탭을 그 글 화면으로 옮겨 [공감] 버튼을 보여 줌
                          "like": "wait" if (self.store.get().like_guide and v.target_log_no) else "",
                          "like_at": time.time() + 0.6,
                          "post_url": urls.mobile_post_url(v.blog_id, v.target_log_no) if v.target_log_no else ""}
        return True

    def _listen_next_click(self, page):
        """[▶ 다음 블로그로] 클릭을 화면 안에서 보내는 신호로 바로 알아챈다.

        전엔 0.5초마다 화면에 물어봐서, 분석 중이면 그 한 단계(최대 10초)가 끝날 때까지 못 알아챘고,
        누른 순간 화면이 공감 안내로 넘어가면 클릭이 아예 사라져 다음 블로그가 안 뜨기도 했다.
        """
        if getattr(page, "_kkaebi_next_listen", False):
            return

        def on_console(msg):
            try:
                if msg.text != "__kkaebi_next__":
                    return
            except Exception:
                return
            self._next_clicked(page)

        try:
            page.on("console", on_console)
            page._kkaebi_next_listen = True
        except Exception:
            pass

    def _next_clicked(self, page):
        d = self._done_tab
        if not d or d["page"] is not page or d["asked"]:
            return
        d["asked"] = True
        d["asked_at"] = time.time()
        self.sig.next_requested.emit()

    def _like_step(self, d: dict):
        """공감 안내 진행: 글 화면으로 옮기고, 배너·테두리를 다시 띄우고, 사용자가 눌렀는지 본다(누르지는 않음)."""
        page = d["page"]
        if d["like"] == "wait":
            if time.time() < d["like_at"] or d["asked"]:
                return
            d["like"] = "guide"
            # 댓글 등록이 끝났으니 댓글 창을 닫고(같은 탭을 그 글 화면으로) [공감] 버튼을 보여 준다.
            # 이동은 시작만 하고 기다리지 않는다(네이버가 느려도 여기서 몇 초씩 붙잡혀 승인·다음 블로그가 막히지 않게).
            # 배너·테두리는 글 화면이 뜨면 다음 확인(0.5초 뒤) 때 그린다.
            # 브라우저 쪽에서 이동을 시작만 하고 1초 안에 돌아온다(화면이 바빠도 여기서 붙잡히지 않음).
            # (전엔 화면 스크립트로 옮기다 안 되면 '끝날 때까지 기다리는' 방식으로 옮겨서, 등록 직후 화면이 바쁘면
            #  40초 넘게 프로그램 전체가 멈추고 그동안 [▶ 다음 블로그로]를 눌러도 다음 블로그가 안 열렸다. 실제 네이버로 재현·확인)
            try:
                page.goto(d["post_url"], wait_until="commit", timeout=1000)
            except Exception as e:
                if _is_closed_error(e) and page.is_closed():
                    raise
                if not _is_pw_timeout(e) and "interrupted by another navigation" not in str(e):
                    log.info("like guide nav failed: %s", str(e).splitlines()[0][:200])
            d["nav_at"] = time.time()
            return
        if d["like"] in ("guide", "on"):
            # 화면이 바쁘면 각 확인은 0.7초만 기다리고, 그사이 [▶ 다음 블로그로]를 눌렀으면 바로 그만둔다
            # (다음 블로그 열기가 이 확인들 뒤에서 기다리지 않게)
            if not _ev_quick(page, "() => !!document.body", ms=700) or d["asked"]:
                return  # 글 화면이 아직 그려지는 중 → 다음 확인 때
            if not _ev_quick(page, "() => !!document.getElementById('kkaebi-done')", ms=700):
                if d["asked"]:
                    return
                _ev_quick(page, self._DONE_JS, self._done_args(d["run_id"]), ms=700)
            if d["asked"]:
                return
            st = _ev_quick(page, self._LIKE_JS, ms=700)
            if st == "on" and d["like"] != "on":
                d["like"] = "on"
                self._log(f"💚 {d.get('nick', '')}님 글에 공감도 눌렀어요.")

    def _done_tab_alive(self) -> bool:
        d = self._done_tab
        try:
            return bool(d) and not d["page"].is_closed()
        except Exception:
            return False

    def _poll_done_tab(self):
        """답방을 마친 탭에서 [▶ 다음 블로그로]를 눌렀는지 본다(0.5초마다). 남은 수도 3초마다 새로."""
        d = self._done_tab
        t = time.time()
        if not d or t - d["last"] < 0.5:
            return
        d["last"] = t
        page = d["page"]
        if not self._done_tab_alive():
            self._done_tab = None
            self._draft_pages.pop(d["visit_id"], None)
            return
        if d["asked"] and d.get("asked_at") and t - d["asked_at"] > 12:
            # 눌렀는데 12초가 지나도 다음 블로그 창이 안 열렸으면(드물게 중간에 막힘) 다시 누를 수 있게 되돌린다
            d["asked"] = False
            d["asked_at"] = 0
            log.warning("next blog did not open after click; re-arming the button")
            try:
                _ev_quick(page, self._DONE_JS,
                          self._done_args(d["run_id"], "다음 블로그를 아직 못 열었어요. 버튼을 한 번 더 눌러 주세요."))
            except Exception:
                pass
            return
        try:
            clicked = _ev_quick(page, "() => { const t = window.__kkaebiNext; window.__kkaebiNext = 0; return !!t; }",
                                ms=700)
            if clicked:
                self._next_clicked(page)  # (보통은 화면 신호로 이미 알아챘음)
                return
            if not d["asked"] and t - d["upd"] > 3:
                d["upd"] = t
                _ev_quick(page, self._DONE_JS, self._done_args(d["run_id"]), ms=700)
            if d.get("like") and not d["asked"]:
                self._like_step(d)
        except Exception as e:
            if _is_closed_error(e) and page.is_closed():
                self._done_tab = None
                self._draft_pages.pop(d["visit_id"], None)

    def _job_done_note(self, msg: str):
        """[▶ 다음 블로그로]를 눌렀는데 바로 열 수 없을 때, 그 탭에 이유를 보여 준다."""
        d = self._done_tab
        if not self._done_tab_alive():
            return
        d["asked"] = False
        try:
            _ev_quick(d["page"], self._DONE_JS, self._done_args(d["run_id"], msg))
        except Exception:
            pass

    def _close_draft_page(self, visit_id: int):
        """등록이 확인된 이웃의 댓글 탭을 닫는다."""
        page = self._draft_pages.pop(visit_id, None)
        if self._done_tab and self._done_tab["visit_id"] == visit_id:
            self._done_tab = None
        try:
            if page is not None and not page.is_closed():
                page.close()
                self._show_home_if_free()
        except Exception:
            pass

    def _user_tab_open(self) -> bool:
        """사용자가 볼 탭(등록 중인 댓글 창, 답방을 마친 탭, 다음 이웃 댓글 창)이 열려 있는지."""
        if self._watch and not self._watch["closed"]:
            return True
        if self._done_tab_alive():
            return True
        pre = self._preload
        try:
            return bool(pre) and not pre["page"].is_closed()
        except Exception:
            return False

    def _show_home_if_free(self):
        """보여 줄 '검토 대기' 댓글 창이 없으면 안내 탭을 앞에 세운다(분석용 탭이 보이지 않게)."""
        # 창을 앞으로 끌어오지는 않는다: 다른 프로그램을 쓰는 동안 뒤에서 등록 확인·탭 정리가 일어나도
        # 브라우저가 갑자기 튀어나와 방해하지 않게(댓글 탭이 닫히면 브라우저가 알아서 옆 탭을 보여 줌)
        if self.browser and self.browser.alive and not self._user_tab_open():
            self.browser.show_home(front=False)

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
        # 휴대폰으로 넘어갔으니 PC 의 다른 댓글 창은 닫는다(댓글 창은 한 번에 하나만).
        # 그쪽 댓글도 등록했는지는 뒤에서 계속 확인한다.
        if self._watch and self._watch["visit_id"] != visit_id:
            self._stop_watch()
        self._close_other_comment_tabs(visit_id)
        self._show_home_if_free()
        t = time.time()
        self._bg[visit_id] = {"next": t + 8, "n": 0, "old": False, "dense_until": t + 600}
        self.phone_notes[visit_id] = "휴대폰에서 등록하면 몇 초 안에 알아채요. 바로 확인하려면 [✅ 등록했어요]를 눌러 주세요."

    def _job_phone_verify(self, visit_id: int):
        """휴대폰의 [등록했어요] 또는 네이버에서 돌아왔을 때: 바로 확인."""
        v = self.db.get_visit(visit_id)
        if v is None or v.status != "approved":
            return
        self.phone_notes[visit_id] = "🔍 등록됐는지 확인하는 중이에요…"
        try:
            ok = self._job_verify(visit_id, auto=True, quiet=True)
            if not ok and self.db.get_visit(visit_id).status == "approved":
                # 막 [등록]한 댓글은 네이버 목록에 늦게 뜰 수 있어 잠깐 뒤 한 번 더
                self._wait_with_hook(2.5)
                ok = self._job_verify(visit_id, auto=True, quiet=True)
        except BlockedByNaver:
            self.phone_notes[visit_id] = "네이버 보안 확인이 떠서 확인을 멈췄어요. PC 브라우저를 봐 주세요."
            raise
        if not ok:
            t = time.time()
            self.phone_notes[visit_id] = "아직 내 댓글이 안 보여요. 등록을 눌렀다면 잠깐만 기다려 주세요. 몇 초마다 다시 확인할게요."
            e = self._bg.get(visit_id) or {"n": 0, "old": False}
            e.update(next=t + 5, dense_until=max(e.get("dense_until", 0), t + 300))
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

    def _bg_verify_tick(self, phone_only: bool = False, min_gap: float | None = None):
        t = time.time()
        if t - self._bg_sync_at > 5:
            self._bg_sync_at = t
            self._bg_sync()
        # 로그인 확인 전이어도 확인한다: 댓글 목록은 공개라서 '내가 승인한 문장'으로 찾을 수 있음
        if not self._bg or t - self._bg_last < (min_gap or self._BG_MIN_GAP):
            return
        watched = self._watch["visit_id"] if self._watch else None
        due = [(e["next"], vid) for vid, e in self._bg.items()
               if vid != watched and e["next"] <= t and (not phone_only or e.get("dense_until", 0) > t)]
        if not due:
            return
        if self._bg_job is not None:
            return  # 앞의 확인이 아직 일꾼에서 도는 중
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
            # 오래된 것도 포기하지 않고 30분에 한 번씩은 다시 본다
            e["next"] = t + (1800 if too_old else self._BG_DELAYS[min(e["n"], len(self._BG_DELAYS) - 1)])
        if not (self.browser is not None and self.browser.demo):
            if v.status != "approved" or not v.target_log_no:
                self._bg.pop(vid, None)
                return
            if self._dom_listed(vid, v.comment_text or ""):  # 열려 있는 댓글 탭 화면(바로 확인)
                self._mark_done(v, None, "댓글 목록에 올라온 것 확인")
                self._bg.pop(vid, None)
                self._close_draft_page(vid)
                return
            pages = max(1, min(int(self.store.get().max_comment_pages), 3))
            self._bg_start("verify", v, pages, t=t)
            self._bg_last = time.time()
            return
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
            return
        self._maybe_revert_unposted(v.id, e, t)

    _REVERT_AFTER = 10 * 60  # 승인 후 이만큼 지났는데도
    _REVERT_MISSES = 2  # 댓글 탭이 닫힌 채로 목록을 이만큼 읽어도 내 댓글이 없으면

    def _maybe_revert_unposted(self, visit_id: int, e: dict, t: float):
        """등록하지 않은 채 남은 '등록 확인 중' 이웃을 '검토 대기'로 되돌린다(완료로 잘못 기록하지 않게, 다시 할 수 있게).

        지금 열려 있는 댓글 탭의 이웃이나, 휴대폰으로 등록 중인 이웃은 건드리지 않는다.
        """
        v = self.db.get_visit(visit_id)
        if v is None or v.status != "approved":
            return
        page = self._draft_pages.get(visit_id)
        tab_open = page is not None and not page.is_closed()
        if tab_open or e.get("dense_until", 0) > t or (self._watch and self._watch["visit_id"] == visit_id):
            e["miss"] = 0
            return
        e["miss"] = e.get("miss", 0) + 1
        if e["miss"] < self._REVERT_MISSES or self._age_sec(v.approved_at or "") < self._REVERT_AFTER:
            return
        self.db.update_visit(visit_id, status="review", comment_text=None, approved_at=None)
        self._bg.pop(visit_id, None)
        self._log(f"{v.nickname}님 글에서 내 댓글을 찾지 못했어요(아직 등록 안 한 것 같아요) → '검토 대기'로 되돌렸어요. "
                  "다시 하려면 [승인하고 등록하러 가기]를 눌러 주세요.")
        self.sig.visit_changed.emit(visit_id)
        self.sig.run_changed.emit(v.run_id)

    _REVIEW_GAP = 8.0  # '검토 대기' 이웃 확인 사이 간격(브라우저 밖 일꾼이 공개 목록만 읽음)
    _REVIEW_EACH = 600.0  # 같은 이웃은 10분에 한 번만

    def _bg_review_tick(self):
        """승인 전 '검토 대기' 이웃도 가끔 확인: 다른 곳(휴대폰 등)에서 직접 댓글을 달았으면 알아서 완료 처리."""
        t = time.time()
        demo = self.browser is not None and self.browser.demo
        if (demo and not self.logged_in) or self._watch or t - getattr(self, "_review_last", 0.0) < self._REVIEW_GAP:
            return
        self._review_last = t
        seen = getattr(self, "_review_seen", None)
        if seen is None:
            seen = self._review_seen = {}
        pre_id = self._preload["visit_id"] if self._preload else None
        cands = [vid for vid in self.db.review_unconfirmed()
                 if vid != pre_id and t - seen.get(vid, 0.0) >= self._REVIEW_EACH]
        if not cands:
            return
        vid = min(cands, key=lambda x: seen.get(x, 0.0))
        seen[vid] = t
        v = self.db.get_visit(vid)
        if v is None or v.status != "review" or not v.target_log_no:
            return
        if self._bg_job is not None:
            seen[vid] = 0.0
            return
        if not demo:
            self._bg_start("review", v, MY_COMMENT_PAGES, fn=self._anon_review)
            return
        try:
            b = self._ensure_browser()
            cpage = self._read_comments(v, 4)
        except BlockedByNaver as ex:
            self._review_last = t + 1800
            self._reveal_block()
            self._pause_with_alert("네이버 보안 확인 감지", f"{ex}\n\n프로그램은 보안 확인을 우회하지 않아요. 브라우저 창에서 직접 처리해 주세요.")
            return
        except Exception as ex:
            if _is_closed_error(ex):
                raise
            log.info("review check failed: %s", ex)
            return
        mine = find_my_comment(cpage, self.my_blog_id) if cpage else None
        if mine:
            self._mark_done(v, mine.text or None, "직접 단 댓글을 목록에서 확인")

    # ---------------- 뒤에서 하는 확인(브라우저 밖 일꾼) ----------------
    def _anon_reader(self):
        if self._anon is None:
            from .server.naverhttp import NaverHttp

            self._anon = NaverHttp(self.store.get, gap_sec=0.2)
        return self._anon

    def _anon_comments(self, blog_id: str, log_no: str, pages: int):
        """공개 댓글 목록을 브라우저 없이(로그인 없이) 읽는다. 못 읽으면 None."""
        no = self._blog_no(blog_id)
        if not no:
            return None
        return read_comments_direct(_Timed(self._anon_reader(), 4000), blog_id, no, log_no, pages)

    def _anon_review(self, blog_id: str, log_no: str, pages: int):
        """'검토 대기' 이웃 다시 보기: 댓글 목록 + (내 댓글이 없으면) 공감한 사람 목록. → (댓글 목록, 공감 여부)"""
        cpage = self._anon_comments(blog_id, log_no, pages)
        if cpage is not None and find_my_comment(cpage, self.my_blog_id):
            return cpage, None
        return cpage, fetch_has_my_like(blog_id, log_no, self.my_blog_id or "", timeout=4.0)

    def _bg_start(self, kind: str, v, pages: int, t: float = 0.0, fn=None):
        self._bg_job = {"kind": kind, "vid": v.id, "t": t or time.time(), "pages": pages, "started": time.time(),
                        "fut": self._bg_pool.submit(fn or self._anon_comments, v.blog_id, v.target_log_no, pages)}

    def _bg_collect(self):
        """일꾼이 읽어 온 결과를 엔진 스레드에서 반영(완료 처리·탭 정리는 여기서)."""
        j = self._bg_job
        if j is None or not j["fut"].done():
            if j is not None and time.time() - j["started"] > 60:
                self._bg_job = None  # 혹시 멈춘 확인은 버리고 다음에 다시
                log.warning("bg check %s for %s took too long; dropped", j["kind"], j["vid"])
            return
        self._bg_job = None
        liked = None
        try:
            cpage = j["fut"].result()
        except Exception as e:  # noqa: BLE001
            log.info("bg check failed: %s", e)
            cpage = None
        if isinstance(cpage, tuple):
            cpage, liked = cpage
        v = self.db.get_visit(j["vid"])
        want = "approved" if j["kind"] == "verify" else "review"
        if v is None or v.status != want:
            if j["kind"] == "verify" and (v is None or v.status != "approved"):
                self._bg.pop(j["vid"], None)
            return
        if cpage is None:
            cpage = self._quick_browser_comments(v, 1)
        if cpage is None and not liked:
            return
        if j["kind"] == "verify":
            mine = find_my_comment(cpage, self.my_blog_id, v.comment_text)
            if mine:
                self._mark_done(v, mine.text or None, "댓글 목록에서 내 댓글 확인")
                self._bg.pop(v.id, None)
                self._close_draft_page(v.id)
                return
            e = self._bg.get(v.id)
            if e is not None:
                self._maybe_revert_unposted(v.id, e, j["t"])
        else:
            mine = find_my_comment(cpage, self.my_blog_id) if cpage is not None else None
            if mine:
                self._mark_done(v, mine.text or None, "직접 단 댓글을 목록에서 확인")
            elif liked:
                self.db.update_visit(v.id, status="skipped", error_reason=REASON_LIKE, target_body=None)
                self._log(f"{v.nickname}님 건너뜀: {REASON_LIKE} (대기열에서 뺐어요)")
                self.sig.visit_changed.emit(v.id)
                self.sig.run_changed.emit(v.run_id)

    def _quick_browser_comments(self, v, pages: int):
        """공개 목록으로 못 읽은 글(이웃 공개 등)만: 로그인한 브라우저 탭에서 목록을 짧게(3초) 읽어 본다.
        사용자가 지금 뭔가 하는 중이면(작업 대기·댓글 창·[다음 블로그로] 화면) 하지 않는다."""
        b = self.browser
        if (b is None or not b.alive or not self.logged_in or not self._q.empty() or self._watch or self._done_tab
                or self._urgent_at):
            return None
        try:
            no = self._blog_nos.get(v.blog_id) or ""
            return read_comments_direct(_Timed(b, 3000), v.blog_id, no, v.target_log_no, pages) if no else None
        except Exception as e:
            if _is_closed_error(e):
                raise
            return None

    def _poll_draft(self, allow_reread: bool = True):
        """사용자가 [등록]을 눌렀는지 여러 신호로 확인한다(버튼을 따로 누를 필요 없음).

        ① 탭 안 감시 스크립트가 받은 네이버 '등록 성공' 응답  ② 브라우저가 본 등록 성공 응답
        ③ 댓글 목록에 내 글이 올라옴  ④ 목록의 '내 댓글' 수가 늘어남  ⑤ 그래도 애매하면 목록 다시 읽기
        """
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
        r = None if w["closed"] else self._tab_state(w["page"], v.comment_text or "")
        k = (r or {}).get("k") or {}
        if r:
            if r["boxLen"] > 0:
                w["had_text"] = True
                w["empty_since"] = 0.0
            elif w["had_text"] and not w["empty_since"]:
                w["empty_since"] = time.time()
            if r["ready"] and w["mine0"] is None and not (k.get("created") or k.get("seen") or w["created"]):
                w["mine0"] = r["mine"]
                if r["mine"] > 0:
                    # 분석 때 댓글 영역이 늦어서 못 본 경우 등: 같은 글에 두 번 달지 않게 알려 준다
                    self._log(f"⚠ {v.nickname}님 글에는 이미 내 댓글이 있어요. 또 달 필요 없으면 [⏭ 건너뛰기]를 눌러 주세요.")
                    self.sig.alert.emit("이미 내 댓글이 있어요",
                                        f"{v.nickname}님 글에는 이미 내 댓글이 있어요.\n같은 글에 또 달지 않으려면 [등록]을 누르지 말고 [⏭ 건너뛰기]를 눌러 주세요.")
            note = f"created={w['created']} ok={k.get('ok')} seen={bool(k.get('seen'))} clicked={bool(k.get('clicked'))} " \
                   f"listed={r['listed']} empty={r['empty']} mine={r['mine']}/{w['mine0']} items={r['items']}"
            if note != w["noted"]:
                w["noted"] = note
                log.info("watch %s: %s", v.id, note)  # 문제 생겼을 때 원인 확인용(로그 파일에만, 댓글 내용 없음)
        # ① 탭 안에서 받은 '등록 성공' 응답
        if k.get("ok"):
            self._mark_done(v, None, "네이버 등록 성공 응답 확인")
            return
        # ② 브라우저가 본 '등록 성공' 응답
        if w["created"] and self._confirm_by_create_response(v, w):
            return
        posted = bool(w["created"] or k.get("created") or k.get("seen"))
        clicked = bool(k.get("clicked"))
        if r:
            hit = r["listed"]
            w["listed_hits"] = w["listed_hits"] + 1 if hit else 0
            # ③ 목록에 내 글: 입력칸이 비었거나 등록 신호가 있으면 바로, 아니면 두 번 연속 보이면
            if hit and (r["empty"] or posted or clicked or w["listed_hits"] >= 2):
                self._mark_done(v, None, "댓글 목록에 올라온 것 확인")
                return
            # ④ 글을 고쳐 써서 등록했어도 '내 댓글' 수가 늘었으면
            if w["mine0"] is not None and r["mine"] > w["mine0"]:
                self._mark_done(v, None, "내 댓글이 목록에 올라온 것 확인")
                return
        # [등록]을 누른 뒤 입력칸이 비워졌는데 화면만으로 확인이 안 되면 목록을 다시 읽어 본다
        if clicked and w["empty_since"] and time.time() - w["empty_since"] > 2.5:
            posted = True
        if w["closed"] and not posted:
            self._watch = None
            self._draft_pages.pop(v.id, None)
            self._bg_schedule(v.id, 2)
            self._show_home_if_free()
            self._log(f"{v.nickname}님 댓글 창이 닫혔어요. 등록했는지는 뒤에서 알아서 확인할게요 👀")
            return
        if (not posted and not clicked and r and r.get("ready") and r["boxLen"] == 0 and not r["listed"]
                and w["loads"] > w["loads_fill"] and w["refills"] < 3
                and (w["mine0"] is None or r["mine"] <= w["mine0"])):
            self._refill_after_reload(v, w)
            return
        if not posted:
            return
        if not w.get("posted_at"):
            w["posted_at"] = time.time()
        if not allow_reread or time.time() - w["posted_at"] < 2.0:
            return  # 화면 확인이 먼저(보통 1~2초 안에 끝남). 목록 다시 읽기는 그다음에
        # ⑤ 댓글 목록을 다시 읽어서 내 댓글이 있는지 확인
        w["checks"] += 1
        try:
            ok = self._job_verify(v.id, auto=True, quiet=True)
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
            return
        if ok:
            self._watch = None
            self._close_draft_page(v.id)
        elif w["checks"] >= 4:
            self._watch = None
            self._bg_schedule(v.id, 10)
            self._log(f"{v.nickname}님 댓글 등록 신호는 받았는데 목록에서 아직 못 찾았어요. 뒤에서 계속 확인할게요.")
        else:
            w["last"] = time.time() + 2  # 조금 기다렸다가 다시 확인

    # ---------------- 댓글 작성자 수집 ----------------
    _NOT_MUTUAL = "서로이웃이 아니라서 제외했어요(설정 > '서로이웃만 불러오기'를 끄면 다시 불러와요)"  # v27 기록 되살리기용

    def _job_collect(self, url: str):
        self._urgent_at = 0.0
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
        t0 = time.time()
        page = None
        if mode != MODE_DEMO:
            # 빠른 길: 댓글 창을 열지 않고 네이버가 주는 댓글 목록(글자만)을 여러 쪽 한꺼번에 받는다
            # (블로그 번호 알아내기와 목록 탭 준비를 동시에)
            try:
                fut = self._pool.submit(self._post_info, owner, log_no)
                tab_ok = b.ensure_api_tab(owner)
                try:
                    no, total = fut.result(timeout=8)
                except Exception:
                    no, total = "", None
                if no and tab_ok:
                    page = read_comments_direct(b, owner, no, log_no, s.max_comment_pages, strict=True,
                                                known_total=total)
            except Exception as e:
                if _is_closed_error(e):
                    raise
                log.info("quick collect failed: %s", e)
                page = None
        # (v25~v27: 비밀댓글이 있으면 댓글 창을 열어 한 번 더 읽었는데, 10초 넘게 걸리면서 작성자가 더 보인 적이 없어 뺐다.
        #  비밀댓글은 그대로 '비밀댓글 N개'로 따로 세어 알려 준다)
        if page is None:  # 안 되면 원래대로 댓글 창을 열어서 읽기
            page = CommentReader(b).read(owner, log_no, s.max_comment_pages, owner_is_me=True)
        log.info("collect read %d comments in %.1fs", len(page.comments), time.time() - t0)
        commenters, st = unique_commenters(page.comments, my_id)
        commenters = [c for c in commenters if c.blog_id not in (owner, my_id)]
        run_id = self.db.get_or_create_run(urls.canonical_post_url(owner, log_no), my_id, mode)
        rows = [(c.nickname, c.blog_id, c.blog_url, "pending", None) if c.blog_id else
                (c.nickname, f"?{c.nickname}", "", "skipped", "블로그 주소를 확인할 수 없는 계정(비공개·탈퇴·익명 등)")
                for c in commenters]
        added, skipped = self.db.add_visits(run_id, rows)  # 수백 명도 한 번에 저장
        # v27 의 '서로이웃만 불러오기'로 빠져 있던 이웃은 다시 대기로(그 기능은 v28 에서 뺐음)
        self.db.set_status_where(run_id, [c.blog_id for c in commenters if c.blog_id], "skipped", "pending",
                                 None, only_reason=self._NOT_MUTUAL)
        self.db.touch_run(run_id)
        self._log(
            f"댓글 {st['comments']}개 확인(페이지 {page.pages_checked}개) → 새 이웃 {added}명 추가"
            + (f"(이미 목록에 있는 이웃 {len(commenters) - added - skipped}명)" if len(commenters) - added - skipped > 0 else "")
            + f", 내 댓글 {st['mine']}개 제외"
            + (f", 비밀댓글 {st['secret']}개(누가 썼는지 네이버가 보여 주지 않아 제외)" if st.get('secret') else "")
            + (f", 삭제·숨김 댓글 {st['deleted']}개 제외" if st['deleted'] else "")
            + f", 접근 불가 {skipped}명 건너뜀"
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
            self._notify_finished(f"이번 작업 한도({s.max_blogs_per_run}개)까지 분석했어요.")
            return
        v = self.db.next_pending(self.run_id)
        # 새 이웃 분석과 '검토 대기' 다시 확인을 번갈아 한다(다시 확인할 게 남았거나 새 이웃이 없으면)
        if self._recheck and (v is None or self._recheck_turn):
            self._recheck_turn = False
            vid = self._recheck.pop(0)
            if self._on_browser_thread():
                self._recheck_one(vid)
            else:
                self.submit("recheck_one", vid)  # 브라우저로 확인하는 일이라 엔진에 맡김(분석은 안 기다림)
            return
        self._recheck_turn = bool(self._recheck)
        if v is None:
            self._log("분석할 이웃을 모두 확인했어요. 검토 대기 중인 댓글을 확인해 주세요 🙌")
            self.stop(silent=True)
            self._notify_finished("분석할 이웃을 모두 확인했어요.")
            return
        self._processed += 1
        self._cur_vid = v.id
        step_t0 = time.time()
        self._step_deadline = step_t0 + self._STEP_LIMIT
        self._step_user = 0.0
        self._stage = "글 목록 받기"
        self._stage_comments = None
        self._next_step_at = step_t0 + random.uniform(s.min_delay_sec, max(s.min_delay_sec, s.max_delay_sec))
        self.db.update_visit(v.id, status="analyzing", error_reason=None)
        self.sig.visit_changed.emit(v.id)
        self.sig.busy.emit(f"{v.nickname}님 블로그 분석 중…")
        nav0 = None
        inline = self._on_browser_thread()
        self._used_browser = False
        try:
            b = self._ensure_browser() if inline else self.browser
            nav0 = b._last_nav
            if inline:
                b.deadline_fn = self._deadline_left
                b.urgent_fn = self._urgent
                b.cut_short = False
            pf = self._get_prefetcher(b)
            # 지금 이웃(맨 앞) + 다음 이웃들의 글 목록을 받아 둔다
            pf.want([x.blog_id for x in self.db.pending_visits(self.run_id, 6) if x.blog_id])
            pf.want_first(v.blog_id)  # 지금 이웃은 줄 맨 앞으로
            pr = PostReader(b, offline=True)
            # 미리 받아 둔 글 목록이 있으면 브라우저 이동 없이 바로 판단(글 없음·오래됨·댓글 적음은 즉시 건너뜀)
            refs = self._pf_get(pf, v.blog_id, 3.0)
            ref = self._pick_post(pr, v, refs)
            if not v.is_test and self.db.target_already_done(ref_url(ref), exclude_visit=v.id):
                raise SkipVisit("이미 답방(댓글) 완료한 게시글이에요")
            self._an_tick()
            # 1) 공개 글이면 본문 HTML 한 장만 바로 받아 읽는다(브라우저 탭을 쓰지 않음 → 보통 1초 안팎,
            #    브라우저가 멈칫해도 상관없고, [건너뛰기]를 누르면 기다리던 걸 버리고 곧장 다음 이웃으로)
            got = self._read_post_http(b, ref)
            if got is not None:
                self._stage = "본문 읽기"
                if got.get("comment_enable") is False:
                    raise SkipVisit("댓글을 쓸 수 없는 게시글이에요(댓글 사용 안 함)")
                need = int(getattr(s, "min_post_comments", 0) or 0)
                n = got.get("comment_count")
                if need > 0 and ref.comments is None and n is not None and n < need:
                    raise SkipVisit(f"최신 글 댓글이 {n}개뿐이라(기준 {need}개 이상) 건너뛰었어요")
                post = pr.post_from_data(ref, got)
            else:
                # 2) 로그인해야 보이는 글(이웃 공개 등)이거나 바로 못 받았으면: 로그인한 브라우저로(이것도 10초 안에서만)
                post = self._browser_call("post", v.id, ref)
            self._finish_analysis(v, post, step_t0)
        except SkipVisit as e:
            if inline and self._yielded(v, e):
                return
            if inline:
                self._stop_cur_page()
            self.db.update_visit(v.id, status="skipped", error_reason=str(e), target_body=None)
            if isinstance(e, UserSkipped):
                self._hurry()  # 직접 건너뛰면 쉬지 않고 바로 다음 이웃으로
            self._log(f"{v.nickname}님 건너뜀: {e} ({self._took(step_t0)})")
            self._consecutive_errors = 0
            self._slow_streak = 0
        except (StepTooSlow, YieldToUser) as e:
            if isinstance(e, YieldToUser) and not inline:
                # 작업을 멈췄거나 일시정지함: 그 이웃은 대기로 돌려 다음에 다시
                self.db.update_visit(v.id, status="pending", error_reason=None)
                self._processed = max(0, self._processed - 1)
                return
            if inline and self._yielded(v, e):
                return
            if inline and self._used_browser:
                self._slow_skip(v, step_t0)
            else:
                # 브라우저를 안 썼거나(본문을 바로 받는 중이었음) 다른 스레드: 탭 정리 없이 바로 기록하고 다음 이웃으로
                self._record_slow_skip(v, step_t0)
        except BlockedByNaver as e:
            self.db.update_visit(v.id, status="pending")
            self._processed -= 1
            if inline:
                self._reveal_block()
            else:
                self.submit("reveal_block")
            self._pause_with_alert(
                "네이버 보안 확인 감지",
                f"{e}\n\n프로그램은 보안 확인을 우회하지 않고 작업을 멈췄어요. 브라우저 창에서 직접 처리하고, 충분히 쉬었다가 [재개]를 눌러 주세요.",
            )
        except Exception as e:
            if _is_pw_timeout(e):  # 네이버 화면이 제한 시간 안에 안 뜸(탭이 멈췄을 수 있음)
                if inline and self._yielded(v, e):
                    return
                if self._skip_req == v.id:  # 직접 건너뛰기 → 그 화면만 바로 비우고 곧장 다음 이웃으로
                    if inline:
                        self._stop_cur_page()
                    self._record_slow_skip(v, step_t0)
                    self._hurry()
                    return
                if inline:
                    self._slow_skip(v, step_t0)
                else:
                    self._record_slow_skip(v, step_t0)
                return
            closed = _is_closed_error(e)
            reason = "브라우저 창이 닫혔어요" if closed else f"{type(e).__name__}: {str(e).splitlines()[0][:150]}"
            self.db.update_visit(v.id, status="pending" if closed else "error", error_reason=reason)
            log.error("pipeline error: %s", traceback.format_exc())
            # 브라우저가 멈춰서 화면 쪽 감시가 브라우저를 다시 연 경우: 그 이웃은 다시 하지 않고 이유와 함께 건너뜀
            late = closed and ((self._step_deadline and time.time() > self._step_deadline) or self._skip_req == v.id)
            if late:
                self._record_slow_skip(v, step_t0)
            if closed:
                # 사용자가 브라우저를 닫아도 멈추지 않고, 다시 열어서 이 이웃부터 이어서 한다
                if not late:
                    self._processed -= 1
                    self.db.update_visit(v.id, status="pending", error_reason=None)
                if inline:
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
            self._step_deadline = 0.0
            self._stage = ""
            self._cur_vid = None
            if inline:
                self._cur_page = None
            if self._skip_req == v.id:
                self._skip_req = None
            if nav0 is not None and self.browser is not None and self.browser._last_nav == nav0:
                # 네이버 화면을 하나도 열지 않고(미리 받은 목록·본문 바로 받기로) 끝난 경우 길게 쉴 필요 없음
                self._next_step_at = min(self._next_step_at, time.time() + 0.5)
            self.sig.visit_changed.emit(v.id)
            self.sig.run_changed.emit(self.run_id)
            self.sig.busy.emit("")

    # ---------------- 분석 전용 스레드 ----------------
    def _on_browser_thread(self) -> bool:
        """지금 브라우저를 직접 다뤄도 되는 스레드인지(브라우저는 엔진 스레드에서만 다룬다).
        엔진 스레드가 아직 안 돌면(시험 등) 부른 쪽이 직접 다룬다."""
        return self._browser_tid is None or threading.get_ident() == self._browser_tid

    def _analyzer_loop(self):
        """이웃 분석만 하는 스레드. 브라우저(엔진 스레드)가 무슨 일로 멈칫해도 분석은 10초 시계대로 넘어간다.
        엔진 스레드는 그동안 사용자 작업(댓글 창 열기·등록 확인·공감)을 바로바로 처리한다."""
        while not self._quit:
            try:
                # (본문은 브라우저 없이 가볍게 받으므로 사용자가 댓글 창을 여는 동안에도 쉬지 않고 계속)
                if not self.pipeline_on or self.paused or time.time() < self._next_step_at:
                    time.sleep(0.05)
                    continue
                if self.browser is None or not self.browser.alive:
                    # 브라우저가 닫혀 있으면 엔진에 열어 달라고 하고 기다린다(이웃 10초에는 안 셈)
                    if time.time() - self._an_asked_browser > 5:
                        self._an_asked_browser = time.time()
                        self.submit("ensure_browser")
                    time.sleep(0.1)
                    continue
                self._pipeline_step()
            except Exception as e:  # 분석 스레드는 절대 죽지 않게
                log.error("analyzer loop error: %s", traceback.format_exc())
                self.sig.busy.emit("")
                self._log(f"내부 오류: {e}")
                self._next_step_at = time.time() + 1

    def _job_ensure_browser(self):
        self._ensure_browser()

    def _job_reveal_block(self):
        self._reveal_block()

    def _job_recheck_one(self, vid: int):
        self._recheck_one(vid)

    def _an_tick(self):
        """분석 도중 확인 지점: [건너뛰기]·10초 제한·작업 종료를 0.05~0.1초마다 본다.
        (엔진 스레드에서 직접 분석하는 경우엔 예전처럼 사이사이 사용자 작업도 처리)"""
        if self._on_browser_thread():
            self._gap_hook()
            self._check_deadline()
            return
        self._beat = time.time()
        if self._quit or not self.pipeline_on or self.paused:
            raise YieldToUser("작업을 멈춤")
        if self._skip_req is not None and self._skip_req == self._cur_vid:
            raise UserSkipped("사용자가 건너뜀")
        if self._step_deadline and time.time() > self._step_deadline:
            raise StepTooSlow("네이버가 너무 오래 답하지 않아서 이 이웃은 넘어갔어요")

    def _an_wait(self, fut, step: float = 0.05):
        """다른 스레드에서 하는 일을 기다린다. 그사이 건너뛰기·10초가 되면 기다리던 건 버리고 바로 넘어간다."""
        while True:
            try:
                return fut.result(timeout=step)
            except FutureTimeout:
                self._an_tick()

    def _browser_call(self, kind: str, *args):
        """로그인한 브라우저가 꼭 있어야 하는 읽기(이웃 공개 글 등). 엔진 스레드에 맡기고, 10초가 되면 결과를 안 기다린다."""
        self._used_browser = True
        if self._on_browser_thread():
            return self._do_browser(kind, *args)
        box = {"ev": threading.Event(), "res": None, "err": None, "vid": self._cur_vid,
               "deadline": self._step_deadline, "abandoned": False}
        self._q.put(("an_browser", (kind, args, box)))
        try:
            while not box["ev"].wait(0.05):
                self._an_tick()
        finally:
            if not box["ev"].is_set():
                box["abandoned"] = True  # 엔진 쪽은 다음 확인 지점에서 바로 그만둠
        if box["err"] is not None:
            raise box["err"]
        return box["res"]

    def _job_an_browser(self, kind: str, args: tuple, box: dict):
        if box["abandoned"] or time.time() > box["deadline"]:
            box["err"] = StepTooSlow("시간이 지나서 브라우저 읽기는 안 함")
            box["ev"].set()
            return
        b = None
        self._an_box = box
        try:
            b = self._ensure_browser()
            b.deadline_fn = self._deadline_left
            b.urgent_fn = lambda: False  # 사이사이 사용자 작업은 hook 으로 바로 처리(분석을 끊지 않음)
            b.cut_short = False
            box["res"] = self._do_browser(kind, *args)
        except BaseException as e:  # noqa: BLE001
            box["err"] = e
            if _is_closed_error(e):
                self._browser_closed()
        finally:
            self._an_box = None
            if b is not None:
                b.urgent_fn = self._urgent
            box["ev"].set()

    def _do_browser(self, kind: str, *args):
        b = self._ensure_browser()
        pr = PostReader(b)
        if kind == "list_recent":
            return pr.list_recent(args[0])
        if kind == "logged_list":
            return pr.logged_in_list(args[0])
        if kind == "post":
            return self._read_post_in_browser(b, pr, *args)
        raise ValueError(kind)

    def _read_post_in_browser(self, b, pr, vid: int, ref):
        """로그인한 브라우저 탭으로 게시글을 읽는다(공개 글이 아니라 바로 못 받았을 때만)."""
        self._stage = "브라우저 준비"
        # 엣지가 분석용 탭을 재웠거나 탭이 멈춰 있으면 여기서 몇 초 만에 알아채고 깨우거나 새 탭으로 바꾼다
        fix = b.ensure_work_tabs_ok()
        if fix == "renewed":
            self._drop_ahead()
            log.info("work tab was frozen; renewed")
        elif fix == "woke":
            log.info("work tab was asleep; woke it")
        # 게시글 화면에서 본문과 '댓글을 쓸 수 있는지'만 읽는다. 상대 글의 댓글 목록은 읽지 않는다
        # (AI 에도 안 보냄. 화면이 이미 받아 둔 첫 쪽에서 '내 댓글' 표시만 기다림 없이 확인 → 중복 댓글 방지).
        reader = CommentReader(b)
        hook = lambda: self._service_user(light=True)  # noqa: E731
        stage = lambda st: setattr(self, "_stage", st)  # noqa: E731
        self._stage_comments = ref.comments
        h = self._take_ahead(vid, ref.log_no)
        try:
            if h is not None:  # 앞 단계에서 미리 띄워 둔 댓글 창 → 기다릴 필요 거의 없음
                self._cur_page = h["page"]
            else:
                self._stage = "댓글 창 열기"
                self._cur_page = b.page
                h = reader.open(ref.blog_id, ref.log_no, wait="commit")
            self._stage = "게시글 읽기"
            cpage = reader.collect(h, 1, extract_post=True, hook=hook, stage=stage, read_comments=False)
            self._cur_page = None
        except BaseException:
            if not self._on_browser_thread() or self._an_box is not None:
                # 분석 스레드가 이미 넘어갔을 수 있음: 그 화면만 바로 비우고(창은 그대로) 끝
                p, self._cur_page = self._cur_page, None
                if p is not None and b.alive:
                    try:
                        b.stop_tab_loading(p)
                    except Exception:  # noqa: BLE001
                        pass
            raise
        self._stage = "본문 읽기"
        post = pr.post_from_data(ref, cpage.post_data) if cpage.post_data else pr.read_post(ref)
        if find_my_comment(cpage, self.my_blog_id):
            raise SkipVisit("이미 내가 댓글을 단 게시글이에요")
        if not cpage.can_write:
            raise SkipVisit(f"댓글을 쓸 수 없는 게시글이에요({cpage.disabled_reason})")
        return post

    def _finish_analysis(self, v, post, step_t0: float):
        """본문을 다 읽었으면: 저장하고 AI 댓글 만들기를 맡긴다(기다리지 않음)."""
        if self._skip_req == v.id:
            raise UserSkipped("사용자가 건너뜀")
        cur = self.db.get_visit(v.id)
        if cur is not None and cur.status == "skipped":
            raise UserSkipped("사용자가 건너뜀")  # 화면에서 이미 건너뜀으로 바꿈
        self.db.update_visit(
            v.id, status="generating", target_title=post.title, target_url=post.url,
            target_log_no=post.log_no, target_body=post.body,
        )
        self.sig.visit_changed.emit(v.id)
        self._log(f"{v.nickname}님 최신 글: 「{post.title}」 → AI 댓글 생성 중 (블로그 읽기 {self._took(step_t0)})")
        self._consecutive_errors = 0
        self._slow_streak = 0
        self._pool.submit(self._generate, v.id)

    def _http_fetch_fn(self, b):
        """본문 HTML 을 받는 함수(데모 모드면 내장 샘플 화면에서, 실제로는 네이버 공개 글 주소에서)."""
        if b.demo:
            from urllib.parse import urlparse

            def demo_fetch(bid, log_no, _b=b):
                srv = _b.demo_server
                if srv is None:
                    return None
                delay = float(getattr(srv, "http_delay", 0.0) or 0.0)
                if delay:
                    time.sleep(delay)
                u = urlparse(urls.mobile_post_url(bid, log_no))
                st, _ct, body = srv._dispatch(u.netloc, u, None)
                return body if st == 200 else None
            return demo_fetch
        return fetch_post_html

    def _mine_fetch_fn(self, b):
        if b.demo:
            def demo_mine(bid, _blog_no, log_no, my_id, _b=b):
                srv = _b.demo_server
                if srv is None or not my_id:
                    return None
                for pg in srv._comments_for(bid, log_no):
                    for c in pg:
                        if not c.get("deleted") and (c.get("mine") or c.get("profileUserId") == my_id):
                            return True
                return False
            return demo_mine
        return fetch_my_trace  # 내 댓글 또는 내 공감이 이미 있는지

    def _read_post_http(self, b, ref) -> dict | None:
        """이웃 글 본문을 브라우저 없이 받는다. 못 받으면(로그인해야 보이는 글 등) None → 브라우저로 읽기.

        받는 동안 0.05초마다 [건너뛰기]·10초 제한을 확인한다. 건너뛰면 받던 건 그냥 버린다(브라우저를 안 붙잡음).
        """
        if time.time() < self._http_off_until:
            return None
        self._stage = "게시글 받기"
        fut = self._http.submit(self._http_fetch_fn(b), ref.blog_id, ref.log_no)
        # 같은 글에 두 번 쓰지 않게 '내 댓글이 이미 있는지'도 동시에 확인(내 아이디만 찾음)
        mine_fut = self._http.submit(self._mine_fetch_fn(b), ref.blog_id, getattr(ref, "blog_no", "") or "",
                                     ref.log_no, self.my_blog_id or "")
        self._http_waiting = True
        try:
            html_text = self._an_wait(fut)
            if html_text:
                try:
                    mine = self._an_wait(mine_fut)
                except (SkipVisit, StepTooSlow, YieldToUser, BlockedByNaver):
                    raise
                except Exception as e:  # noqa: BLE001  모르면 그냥 진행(댓글 창을 열 때 한 번 더 확인함)
                    log.info("my-comment check failed for %s: %s", ref.blog_id, e)
                    mine = None
                if mine:
                    raise SkipVisit(trace_reason(mine))
        except TooManyRequests:
            self._http_off_until = time.time() + 600
            log.info("post http: 429, using browser for 10 min")
            return None
        except (SkipVisit, StepTooSlow, YieldToUser, BlockedByNaver):
            raise
        except Exception as e:  # noqa: BLE001
            log.info("post http failed for %s: %s", ref.blog_id, e)
            return None
        finally:
            self._http_waiting = False
        if not html_text:
            return None
        data = parse_post_html(html_text, b.sel)
        if data.get("body") is None:
            return None  # 본문 영역이 없음: 비공개·이웃 공개·삭제 등 → 로그인한 브라우저로 다시 확인
        return data

    def _recheck_one(self, vid: int):
        """'검토 대기' 이웃의 글에 내 댓글이 이미 있는지 다시 보고, 있으면 건너뜀으로 바꾼다."""
        v = self.db.get_visit(vid)
        if v is None or v.status != "review" or not v.target_log_no:
            return
        if (self._watch and self._watch["visit_id"] == vid) or (self._preload and self._preload["visit_id"] == vid
                                                              and self._preload.get("mine0") is not None):
            return  # 지금 보고 있는 이웃은 그 탭에서 바로 확인 중
        s = self.store.get()
        self._next_step_at = time.time() + random.uniform(s.min_delay_sec, max(s.min_delay_sec, s.max_delay_sec))
        self.sig.busy.emit(f"{v.nickname}님 글에 내 댓글이 있는지 확인 중…")
        try:
            b = self._ensure_browser()
            nav0 = b._last_nav
            cpage = self._read_comments(v, max(1, min(int(s.max_comment_pages), 4)))
            if b._last_nav == nav0:
                self._next_step_at = time.time() + 0.3  # 화면 이동 없이 목록만 읽었으면 쉬지 않고 다음으로
        except BlockedByNaver as e:
            self._recheck.insert(0, vid)
            self._reveal_block()
            self._pause_with_alert("네이버 보안 확인 감지", f"{e}\n\n프로그램은 보안 확인을 우회하지 않아요. 브라우저 창에서 직접 처리해 주세요.")
            return
        except Exception as e:
            if _is_closed_error(e):
                self._recheck.insert(0, vid)
                raise
            log.info("recheck %s failed: %s", vid, e)
            return
        finally:
            self.sig.busy.emit("")
        if cpage and find_my_comment(cpage, self.my_blog_id) and self.db.get_visit(vid).status == "review":
            self.db.update_visit(vid, status="skipped", error_reason="이미 내 댓글이 달린 게시글이에요", target_body=None)
            if self._preload and self._preload["visit_id"] == vid:
                self._drop_preload()
                self._show_home_if_free()
            self._log(f"{v.nickname}님 글엔 이미 내 댓글이 있어서 건너뛰었어요.")
            self.sig.visit_changed.emit(vid)
            self.sig.run_changed.emit(v.run_id)

    def _post_info(self, blog_id: str, log_no: str) -> tuple[str, int | None]:
        """(블로그 번호, 그 글의 댓글 수) — 공개 글 목록 한 번으로. 댓글 수는 최근 글일 때만 알 수 있음."""
        total = None
        try:
            refs = fetch_post_list(blog_id, timeout=5.0)
        except Exception:
            refs = None
        for r in refs or []:
            if r.blog_no and not self._blog_nos.get(blog_id):
                self._blog_nos[blog_id] = r.blog_no
            if r.log_no == log_no:
                total = r.comments
        return self._blog_no(blog_id), total

    def _blog_no(self, blog_id: str) -> str:
        """블로그 번호(댓글 목록을 바로 읽을 때 필요). 공개 글 목록에서 한 번 알아 두고 기억한다."""
        no = self._blog_nos.get(blog_id)
        if no is not None:
            return no
        no = ""
        pf = self._prefetch
        refs = pf.get(blog_id) if pf is not None else None
        if refs is None and not (self.browser and self.browser.demo):
            try:
                refs = fetch_post_list(blog_id, timeout=5.0)
            except Exception:
                refs = None
        for r in refs or []:
            if getattr(r, "blog_no", ""):
                no = r.blog_no
                break
        if refs is not None:
            self._blog_nos[blog_id] = no
        return no

    def _read_comments(self, v, pages: int, slow_ok: bool = False):
        """이웃 글 댓글 목록 읽기: 댓글 창 없이 목록만 바로(빠름, 요청마다 4초 제한).
        ① 공개 목록(브라우저 없이) ② 로그인한 브라우저 탭에서. 둘 다 안 되면, 사용자가 직접 [등록 확인]을 눌렀을 때만(slow_ok)
        댓글 창을 열어서 읽는다(느림: 이 동안 다른 일이 기다려서, 뒤에서 하는 확인에서는 쓰지 않음). 못 읽으면 None."""
        b = self._ensure_browser()
        if not b.demo:
            quick = None
            try:
                no = self._blog_no(v.blog_id)
                if no:
                    quick = read_comments_direct(_Timed(self._anon_reader(), 4000), v.blog_id, no, v.target_log_no, pages)
                    if quick is None:
                        quick = read_comments_direct(_Timed(b, 4000), v.blog_id, no, v.target_log_no, pages)
            except Exception as e:
                if _is_closed_error(e):
                    raise
                quick = None
            if quick is not None:
                self._gap_hook()
                return quick
            if not slow_ok:
                return None
        return CommentReader(b).read(v.blog_id, v.target_log_no, pages, hook=self._gap_hook)

    # ---------------- 분석 미리 하기 ----------------
    def _get_prefetcher(self, b) -> PostListPrefetcher:
        demo = bool(b.demo)
        if self._prefetch is None or self._prefetch_demo != demo:
            if self._prefetch:
                self._prefetch.stop()
            gap = max(1.0, float(self.store.get().nav_gap_sec))
            if demo:
                def fetch(bid, _b=b):
                    import json as _json

                    from .naver.posts import parse_post_list_json

                    srv = _b.demo_server
                    st, _ct, body = srv._post_list(bid) if srv else (404, "", "")
                    return parse_post_list_json(_json.loads(body), bid) or None if st == 200 else None
                self._prefetch = PostListPrefetcher(0.05, fetch)
            else:
                self._prefetch = PostListPrefetcher(gap, fetch_post_list)
            self._prefetch_demo = demo
        return self._prefetch

    _STAGE_WHY = {
        "브라우저 준비": "브라우저가 늦게 반응했어요(컴퓨터가 바쁘거나 브라우저가 멈칫함)",
        "글 목록 받기": "네이버가 글 목록을 늦게 보내 줬어요",
        "댓글 창 열기": "네이버가 게시글 주소에 늦게 답했어요",
        "댓글 읽기": "댓글 목록이 늦게 떴어요(댓글이 아주 많거나 네이버가 느림)",
        "게시글 읽기": "게시글 화면이 늦게 떴어요(네이버가 느림)",
        "게시글 화면 받기": "게시글 화면이 늦게 왔어요(글이 아주 길거나 영상·지도·외부 위젯이 많거나 네이버가 느림)",
        "댓글 영역 기다리기": "게시글은 왔는데 댓글 영역이 늦게 떴어요(네이버 댓글 서버가 느림)",
        "댓글 입력창 기다리기": "댓글 입력창이 늦게 떴어요",
        "댓글 목록 받기": "댓글 목록을 받는 데 오래 걸렸어요",
        "댓글·본문 읽기": "화면이 무거워서 댓글·본문을 읽는 데 오래 걸렸어요",
        "본문 읽기": "게시글 본문이 늦게 떴어요",
        "게시글 받기": "네이버가 게시글을 늦게 보내 줬어요(인터넷이 느리거나 네이버가 느림)",
    }

    def _stage_why(self, stage: str) -> str:
        why = self._STAGE_WHY.get(stage, "네이버가 늦게 답했어요")
        n = self._stage_comments
        if stage == "댓글 목록 받기" and n and n >= 300:
            why = f"댓글이 {n:,}개나 돼서 받는 데 오래 걸렸어요"
        return why

    def _slow_skip(self, v, step_t0: float):
        """이웃 한 명 분석이 10초 안에 안 끝나면: 어느 단계에서 막혔는지 적고 건너뛴다(다시 시도 안 함).

        멈췄을 수 있는 분석용 탭은 새로 바꿔서 다음 이웃은 깨끗한 탭으로 시작한다.
        """
        self._drop_ahead()
        self._stop_cur_page()
        self._step_deadline = 0.0  # 이 이웃은 끝났음(탭 정리하는 시간을 '멈춤'으로 세지 않게)
        if self.browser is not None and self.browser.alive:
            try:
                self.browser.settle_work_tabs()
            except Exception as ex:
                if _is_closed_error(ex):
                    raise
        self._record_slow_skip(v, step_t0)

    def _took(self, step_t0: float) -> str:
        """이웃 한 명 분석에 걸린 시간. 그사이 내가 연 댓글 창 작업 시간은 따로 적는다
        (전엔 합쳐서 '32초'처럼 보여서, 10초 제한이 안 지켜진 것처럼 보였음)."""
        user = self._step_user
        total = time.time() - step_t0
        if user >= 0.5:
            return f"분석 {max(0.0, total - user):.1f}초 + 그사이 댓글 창 작업 {user:.1f}초"
        return f"{total:.1f}초"

    def _record_slow_skip(self, v, step_t0: float):
        took = self._took(step_t0)
        self._next_step_at = time.time() + 0.3
        if self._skip_req == v.id:  # 사용자가 [건너뛰기]를 눌러서 끊은 것
            self.db.update_visit(v.id, status="skipped", error_reason="사용자가 건너뜀", target_body=None)
            self._log(f"{v.nickname}님 건너뜀: 사용자가 건너뜀 ({took})")
            return
        stage = self._stage or "분석"
        why = self._stage_why(stage)
        reason = (f"{int(self._STEP_LIMIT)}초 안에 분석이 안 끝나서 건너뛰었어요 — '{stage}' 단계에서 {why}"
                  " (나중에 [다시 분석] 가능)")
        self.db.update_visit(v.id, status="skipped", error_reason=reason, target_body=None)
        self._log(f"⏱ {v.nickname}님 건너뜀: {reason} ({took})")
        self._slow_streak = self._slow_streak + 1
        if self._slow_streak >= 5:
            self._slow_streak = 0
            self._pause_with_alert("네이버 응답 지연", f"5명 연속으로 {int(self._STEP_LIMIT)}초 안에 분석이 안 끝나서 잠깐 멈췄어요.\n"
                                   "인터넷 연결을 확인하고 [재개] 또는 [🔄 새로고침]을 눌러 주세요.")

    def _notify_finished(self, head: str):
        rid = self.run_id
        try:
            # 아직 AI 댓글을 만드는 중인 이웃도 곧 '검토 대기'가 되므로 함께 센다
            st = self.db.stats(rid) if rid is not None else {}
        except Exception:
            st = {}
        n = int(st.get("review", 0) or 0) + len(self._gen_inflight)
        tail = f" 검토 대기 댓글 {n}개가 기다리고 있어요 ✍" if n else " 새로 쓸 댓글은 없어요."
        self.sig.finished.emit("깨비: 분석 끝! 🎉", head + tail)

    def _stop_cur_page(self):
        """지금 이웃을 읽던 분석용 탭 화면을 기다리지 않고 바로 비운다(다음 이웃 미리 띄운 탭은 그대로)."""
        p, self._cur_page = self._cur_page, None
        if p is not None and self.browser is not None and self.browser.alive:
            self.browser.stop_tab_loading(p)

    def _hurry(self):
        """사용자가 [건너뛰기]를 눌렀을 때: 쉬는 시간·뒤에서 하는 확인 없이 곧장 다음 이웃 분석으로."""
        self._next_step_at = time.time() + 0.05
        self._hurry_until = time.time() + 4.0

    def request_skip(self, visit_id: int):
        """화면에서 [건너뛰기]: 지금 분석 중인 이웃이면 다음 확인 지점(보통 1초 안)에서 끊고 다음으로."""
        self._skip_req = visit_id

    def _deadline_left(self) -> float | None:
        """이번 이웃 분석에 남은 시간(초). 분석 중이 아니면 None (브라우저 대기 시간을 여기에 맞춤)."""
        box = self._an_box
        if box is not None and self._on_browser_thread():
            # 분석 스레드 대신 브라우저로 읽어 주는 중: 그 이웃의 시계·건너뛰기를 따른다
            if box["abandoned"] or (self._skip_req is not None and self._skip_req == box["vid"]):
                return 0.0
            return box["deadline"] - time.time()
        if self._browser_tid is not None and self._on_browser_thread():
            return None  # 엔진 스레드의 다른 일(등록 확인 등)은 분석 스레드의 10초 시계와 상관없음
        d = self._step_deadline
        if d and self._skip_req is not None and self._skip_req == self._cur_vid:
            return 0.0  # 사용자가 건너뛰기를 눌렀으면 브라우저도 오래 기다리지 않게
        return (d - time.time()) if d else None

    def _pick_post(self, pr, v, refs):
        """답방할 글 고르기. 로그인 없이 받은 공개 목록이 '글 없음'·'오래됨'이면 건너뛰기 전에
        로그인한 브라우저 목록으로 한 번 더 확인한다(내가 볼 수 있는 이웃 공개 글을 놓치지 않게 — 첫 버전 방식).
        브라우저로 읽는 것도 이 이웃의 10초 안에서만 한다."""
        if refs is None:
            # 공개 목록을 아직(또는 끝내) 못 받음 → 로그인한 브라우저로 목록 읽기
            refs = self._browser_call("list_recent", v.blog_id)
        try:
            return pr.latest_ref(v.blog_id, refs)
        except SkipVisit as e:
            if e.kind not in ("no_posts", "too_old") or not self.logged_in or isinstance(e, UserSkipped):
                raise
            mine = self._browser_call("logged_list", v.blog_id)
            if not mine:
                raise
            seen = {r.log_no for r in refs}
            if all(r.log_no in seen for r in mine[:6]):
                raise  # 로그인해서 봐도 똑같음
            log.info("%s: logged-in list shows posts the public list hid", v.blog_id)
            return pr.latest_ref(v.blog_id, mine)

    def stuck_for(self) -> float:
        """엔진(브라우저 쪽)이 제한 시간을 넘기고도 '아무 진척 없이' 멈춰 있는 시간(초). 0 이면 괜찮음(화면 쪽 감시용).

        분석은 분석 스레드가 10초 시계대로 넘어가므로, 여기서 세는 건 엔진이 분석 대신 브라우저로 읽어 주다가
        브라우저가 대답을 안 해서 엔진 스레드가 묶여 있는 경우뿐이다(그동안 댓글 창 열기 등이 밀리니까).
        엔진이 계속 움직이는 신호(확인 지점·브라우저 대기)가 끊긴 시간만 센다.
        """
        if self._in_user_job:
            return 0.0
        box = self._an_box
        if box is not None:
            d = box["deadline"]
        elif self._browser_tid is None:
            d = self._step_deadline  # 엔진 스레드에서 직접 분석하는 경우(예전 방식)
        else:
            return 0.0
        if not d:
            return 0.0
        t = time.time()
        over = t - d
        if over <= 0:
            return 0.0
        beat = max(self._beat, getattr(self.browser, "last_beat", 0.0) or 0.0)
        return max(0.0, min(over, t - beat))

    def _check_deadline(self):
        self._beat = time.time()  # 엔진이 살아 움직이는 신호(멈춤 감시용)
        # 사용자 작업(댓글 창 열기 등) 도중엔 끊지 않는다(그 작업이 망가지지 않게, 끝나고 나서 끊음)
        if self._in_user_job:
            return
        box = self._an_box
        if box is not None and self._on_browser_thread():
            if self._skip_req is not None and self._skip_req == box["vid"]:
                raise UserSkipped("사용자가 건너뜀")
            if box["abandoned"] or time.time() > box["deadline"]:
                raise StepTooSlow("네이버가 너무 오래 답하지 않아서 이 이웃은 넘어갔어요")
            return
        if self._browser_tid is not None and self._on_browser_thread():
            return  # 이웃 분석은 분석 스레드가 함(엔진 스레드의 다른 일은 여기서 끊지 않음)
        if self._skip_req is not None and self._skip_req == self._cur_vid:
            raise UserSkipped("사용자가 건너뜀")
        if self._cur_vid is not None and self._urgent() and not self._http_waiting:
            # 사용자가 승인했으면 이웃 분석을 여기서 멈추고(그 이웃은 곧 다시) 댓글 창부터 연다
            raise YieldToUser("댓글 창 먼저")
        # 제한 시각은 지우지 않는다: 어딘가에서 이 신호가 삼켜져도 다음 확인 지점에서 또 끊기게
        # (v23 까진 한 번 신호를 보내면서 시각을 지워서, 그 신호가 삼켜지면 20초가 넘어도 계속 분석했음)
        if self._step_deadline and time.time() > self._step_deadline:
            raise StepTooSlow("네이버가 너무 오래 답하지 않아서 이 이웃은 넘어갔어요")

    def _pf_get(self, pf, blog_id: str, wait: float):
        end = time.time() + wait
        while True:
            refs = pf.get(blog_id, wait=0.15)
            if refs is not None or pf.known(blog_id) or time.time() >= end:
                return refs
            self._an_tick()

    def _drop_ahead(self):
        a, self._ahead = self._ahead, None
        if a:
            CommentReader.discard(a["h"])

    def _take_ahead(self, visit_id: int, log_no: str):
        a = self._ahead
        if not a:
            return None
        self._ahead = None
        if a["visit_id"] == visit_id and a["log_no"] == log_no and not a["h"]["page"].is_closed():
            return a["h"]
        CommentReader.discard(a["h"])
        return None

    def _start_ahead(self, b, pf: PostListPrefetcher, current_id: int):
        """다음에 분석할 이웃의 댓글 창을 두 번째 작업 탭에서 미리 띄워 둔다(바로 돌아옴)."""
        if self._ahead or not self.pipeline_on or self.paused:
            return
        s = self.store.get()
        if self._processed >= s.max_blogs_per_run:
            return
        try:
            pr = PostReader(b)
            for x in self.db.pending_visits(self.run_id, 5):
                if x.id == current_id or not x.blog_id:
                    continue
                refs = self._pf_get(pf, x.blog_id, 1.0)
                if refs is None:
                    return  # 아직 목록을 못 받았으면 무리하지 않음
                if not refs:
                    continue  # 글 없음 → 어차피 바로 건너뜀
                try:
                    ref = pr.latest_ref(x.blog_id, refs)
                except SkipVisit:
                    continue  # 어차피 바로 건너뛸 이웃
                if not x.is_test and self.db.target_already_done(ref_url(ref), exclude_visit=x.id):
                    continue
                # 미리 띄우는 탭은 작게 접어 둔 분석용 창에 열리므로 사용자 창을 다시 앞으로 세울 필요 없음
                h = CommentReader(b).open(ref.blog_id, ref.log_no, page=b.ahead_page, wait="commit")
                self._ahead = {"visit_id": x.id, "log_no": ref.log_no, "h": h}
                return
        except (BlockedByNaver, *STEP_STOPS):
            raise
        except Exception as e:
            if _is_closed_error(e):
                raise
            log.warning("ahead failed: %s", e)

    def _restore_front(self):
        """새 작업 탭이 앞에 나왔으면, 사용자가 보던 탭(댓글 창 또는 안내 탭)을 다시 앞으로."""
        cands = []
        if self._watch and not self._watch["closed"]:
            cands.append(self._watch["page"])
        if self._preload:
            cands.append(self._preload["page"])
        for p in cands:
            try:
                if not p.is_closed():
                    self.browser.front(p)
                    return
            except Exception:
                pass
        if self.browser and self.browser.alive:
            self.browser.show_home(front=True)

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
        self._gen_inflight.add(visit_id)
        self.db.update_visit(visit_id, status="generating")
        self.sig.visit_changed.emit(visit_id)
        try:
            gen = self._make_generator(run["is_test"])
            recent = self.db.recent_comments(s.recent_compare_count)
            res = gen.generate(v.target_title or "", v.target_body, recent)
            for u in res.usage:
                self.db.add_usage(u, visit_id)
            now = self.db.get_visit(visit_id)
            if now is not None and now.status == "skipped":
                return  # 만드는 동안 사용자가 [건너뛰기]를 누름: 그대로 둔다
            cands = [{"text": c.text, "warnings": c.warnings} for c in res.candidates]
            self.db.update_visit(visit_id, status="review", candidates=cands, error_reason=res.note or None)
            self._ai_errors = 0
            cost = sum(u.cost_usd for u in res.usage)
            if res.usage:
                who = MODEL_SHORT.get(res.model, res.model)
                self._log(f"{v.nickname}님 AI 댓글 준비 완료 ({who} · {res.seconds:.1f}초 · 비용 약 ${cost:.4f})")
            else:
                self._log(f"{v.nickname}님 AI 댓글 준비 완료 (모의 생성)")
        except AIError as e:
            now = self.db.get_visit(visit_id)
            if now is not None and now.status == "skipped":
                return
            self.db.update_visit(visit_id, status="error", error_reason=str(e))
            self._log(f"{v.nickname}님 AI 생성 실패: {e}")
            self._ai_errors += 1
            if self._ai_errors >= max(2, s.max_consecutive_errors):
                self._pause_with_alert("AI 오류", f"AI 생성이 연속으로 실패해서 일시정지했어요.\n{e}")
        except Exception as e:
            log.error("generate error: %s", traceback.format_exc())
            self.db.update_visit(visit_id, status="error", error_reason=f"AI 생성 오류: {e}")
        finally:
            self._gen_inflight.discard(visit_id)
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
        # 네이버 댓글 목록은 최신 댓글이 맨 앞이라, 방금 단 내 댓글은 앞쪽 몇 쪽(100개씩)이면 충분
        cpage = self._read_comments(v, max(1, min(int(s.max_comment_pages), 3)), slow_ok=not auto)
        if self.db.get_visit(visit_id).status == "done":
            return True  # 읽는 사이 화면에서 먼저 확인됨
        mine = find_my_comment(cpage, self.my_blog_id, v.comment_text) if cpage else None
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
