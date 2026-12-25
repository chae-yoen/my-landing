"""서버판 일꾼: 댓글 작성자 불러오기 → 이웃 최신 글 읽기 → AI 댓글 만들기 → 등록 확인.

노트북 프로그램(engine.py)과 같은 규칙을 지킨다.
- 최신 글 댓글이 기준보다 적거나, 오래 새 글이 없거나, 글이 없거나, 댓글을 쓸 수 없는 글은 건너뛴다.
- 본문 글자만 읽는다(사진·이웃 댓글 내용은 AI 에 보내지 않는다). AI 댓글은 1개.
- 블로그 하나 분석은 10초 안에 끝내고, 넘으면 건너뛴다. [건너뛰기]는 바로 반영된다.
- 댓글 등록·공감은 하지 않는다. 공개 댓글 목록에서 내 댓글을 확인했을 때만 '답방 완료'.

서버는 네이버에 로그인하지 않으므로 '이웃 공개'처럼 로그인해야 보이는 글은 읽지 못하고 건너뛴다.
"""
from __future__ import annotations

import json
import logging
import random
import urllib.error
import threading
import time
import traceback
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutTimeout
from datetime import datetime
from pathlib import Path

from .. import secrets_store
from ..ai.generator import MODEL_SHORT, AIError, CommentGenerator, MockGenerator
from ..config import data_dir
from ..db import now
from ..naver import urls
from ..naver.comments import find_my_comment, read_comments_direct, unique_commenters
from ..naver.errors import SkipVisit
from ..naver.postfetch import TooManyRequests, fetch_my_trace, fetch_post_html, parse_post_html, trace_reason
from ..naver.posts import PostReader
from ..naver.prefetch import fetch_post_list
from .naverhttp import NaverHttp, Throttled

log = logging.getLogger("kkaebi.server")

MODE_REAL, MODE_TEST = 0, 1
ANALYZE_LIMIT_SEC = 10.0
NOT_PUBLIC = "로그인해야 보이는 글(이웃 공개·비공개)이라 서버에서는 읽을 수 없어요"
_LATE = "10초 안에 블로그 분석이 끝나지 않아 건너뛰었어요(네이버 응답이 느림)"


class Fetchers:
    """네이버에서 공개 정보를 받는 함수 묶음(테스트에서 가짜로 바꿔 끼울 수 있게)."""

    def __init__(self):
        self.post_list = fetch_post_list
        self.post_html = fetch_post_html
        # 내 댓글이나 내 공감이 이미 있는지: 'comment' / 'like' / False / None(모름)
        self.has_my_comment = fetch_my_trace


class Worker:
    def __init__(self, db, store, fetchers: Fetchers | None = None, http: NaverHttp | None = None,
                 generator_factory=None, state_dir: Path | None = None):
        self.db = db
        self.store = store
        self.f = fetchers or Fetchers()
        self.http = http or NaverHttp(store.get)
        self._gen_factory = generator_factory
        self._state_dir = Path(state_dir) if state_dir else data_dir()
        self._run_id: int | None = None
        self._running = False  # 이웃 분석을 진행 중인지
        self._next_at = 0.0
        self.busy = ""  # 지금 하는 일(화면 표시용)
        self.logs: deque = deque(maxlen=300)
        self._jobs: deque = deque()
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._processed = 0
        # 10초 제한으로 버린 분석이 뒤에서 조금 더 돌아도 다음 이웃이 줄 서서 기다리지 않게 넉넉히
        self._an_pool = ThreadPoolExecutor(max_workers=6, thread_name_prefix="analyze")
        self._mine_pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="mine")
        self._gen_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="generate")
        self._gen_inflight: set[int] = set()
        self._blog_nos: dict[str, str] = {}
        self._verify_now: deque = deque()
        self._verify_next: dict[int, float] = {}
        self._vwake = threading.Event()  # 승인 직후 등 바로 확인할 게 생기면 확인 루프를 깨움
        self._checking: set[int] = set()  # 같은 댓글을 두 곳에서 동시에 확인하지 않게
        self._check_lock = threading.Lock()
        self._v_pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="verify")
        self._review_seen: dict[int, float] = {}  # '검토 대기' 이웃을 마지막으로 다시 본 때
        self._review_last = 0.0
        self._off_until = 0.0  # 네이버가 쉬어 달라고 하면 잠깐 멈춤
        self._ai_errors = 0
        self._threads: dict[str, threading.Thread] = {}
        self.db.reset_interrupted()
        self._load_state()

    # ------------------------------------------------------------ 상태 저장(서버가 다시 시작돼도 이어서)
    @property
    def run_id(self):
        return self._run_id

    @run_id.setter
    def run_id(self, v):
        self._run_id = v
        self._save_state()

    @property
    def running(self):
        return self._running

    @running.setter
    def running(self, v):
        self._running = bool(v)
        self._save_state()

    def _state_file(self) -> Path:
        return self._state_dir / "server_state.json"

    def _log_file(self) -> Path:
        return self._state_dir / "server_log.txt"

    def _save_state(self):
        try:
            tmp = self._state_file().with_suffix(".tmp")
            tmp.write_text(json.dumps({"run_id": self._run_id, "running": self._running}), encoding="utf-8")
            tmp.replace(self._state_file())
        except OSError:
            pass

    def _load_state(self):
        try:
            for line in self._log_file().read_text(encoding="utf-8").splitlines()[-300:]:
                t, _, m = line.partition("\t")
                if m:
                    self.logs.append((t, m))
        except OSError:
            pass
        try:
            st = json.loads(self._state_file().read_text(encoding="utf-8"))
        except (OSError, ValueError):
            st = {}
        rid = st.get("run_id")
        if isinstance(rid, int) and self.db.get_run(rid) is not None:
            self._run_id = rid
            if st.get("running"):
                self._running = True
                self.log("🔄 서버가 다시 시작돼서, 하던 이웃 분석을 이어서 할게요.")
                return
        self.log("🔄 서버가 시작됐어요.")

    # ------------------------------------------------------------ 시작/종료
    def start(self):
        for name in ("worker", "verify"):
            self._ensure_thread(name)

    def _ensure_thread(self, name: str):
        t = self._threads.get(name)
        if t is not None and t.is_alive():
            return
        if t is not None:
            log.error("%s thread had stopped; starting it again", name)
        fn = self._loop if name == "worker" else self._verify_loop
        t = threading.Thread(target=fn, name=name, daemon=True)
        t.start()
        self._threads[name] = t

    def health(self):
        """화면이 상태를 읽을 때마다: 일꾼이 멈춰 있으면 다시 깨운다(혹시 모를 사고 대비)."""
        if not self._stop.is_set():
            self.start()

    def resume_in(self) -> int:
        return max(0, int(self._off_until - time.time() + 0.99))

    def stop_all(self):
        self._stop.set()
        self._wake.set()
        self._vwake.set()

    def log(self, msg: str):
        t = datetime.now().strftime("%m/%d %H:%M:%S")
        self.logs.append((t, msg))
        log.info(msg)
        try:
            f = self._log_file()
            with open(f, "a", encoding="utf-8") as fh:
                fh.write(f"{t}\t{msg.replace(chr(10), ' ')}\n")
            if f.stat().st_size > 400_000:  # 너무 길어지면 최근 것만 남김
                lines = f.read_text(encoding="utf-8").splitlines()[-500:]
                f.write_text("\n".join(lines) + "\n", encoding="utf-8")
        except OSError:
            pass

    # ------------------------------------------------------------ 바깥(웹)에서 부르는 것
    def mode(self) -> int:
        return MODE_TEST if self.store.get().test_mode else MODE_REAL

    def collect(self, post_url: str) -> str | None:
        """내 글 주소로 댓글 작성자 불러오기(뒤에서). 문제가 있으면 오류 문장."""
        s = self.store.get()
        parsed = urls.parse_post_url(post_url or "")
        if not parsed:
            return "네이버 블로그 게시글 주소가 아닌 것 같아요. 예) https://blog.naver.com/내아이디/223123456789"
        if not urls.is_valid_blog_id(s.my_blog_id or ""):
            return "먼저 [설정]에서 '내 블로그 아이디'를 적어 주세요(내 댓글을 구분하고 등록을 확인할 때 써요)."
        if any(j[0] == "collect" for j in self._jobs):
            return "이미 댓글 작성자를 불러오는 중이에요."
        self._jobs.append(("collect", parsed))
        self._wake.set()
        return None

    def select_run(self, run_id: int) -> str | None:
        if self.db.get_run(run_id) is None:
            return "작업을 찾을 수 없어요."
        if self.run_id != run_id:
            self.running = False
            self._processed = 0
        self.run_id = run_id
        return None

    def start_pipeline(self) -> str | None:
        if self.run_id is None:
            return "작업을 먼저 골라 주세요(내 글 주소로 새 작업을 만들거나 목록에서 골라요)."
        s = self.store.get()
        run = self.db.get_run(self.run_id)
        if run["is_test"] == MODE_REAL and self._gen_factory is None and not self._have_key():
            return "AI API 키가 없어요. [설정 > AI API 키]에서 등록하거나, 테스트 모드로 바꿔 주세요."
        if not urls.is_valid_blog_id(s.my_blog_id or ""):
            return "먼저 [설정]에서 '내 블로그 아이디'를 적어 주세요."
        self.db.reset_stuck(keep=set(self._gen_inflight))
        if self.db.next_pending(self.run_id) is None:
            return ("분석할 이웃이 남아 있지 않아요(모두 분석했거나 건너뛰었어요). "
                    "[✍️ 답방]에서 검토 대기 댓글을 확인하거나, [📒 기록]에서 건너뛴 이웃을 [다시 분석]할 수 있어요.")
        if self.running:
            self._next_at = 0.0
            self._wake.set()
            return None
        self.running = True
        self._processed = 0
        self._next_at = 0.0  # 예전에 쉬던 시간이 남아 있어도 바로 시작
        wait = self.resume_in()
        self.log("▶ 이웃 분석을 시작했어요." + (f" (네이버가 쉬어 달라고 해서 {wait}초 뒤부터 읽어요)" if wait else ""))
        self._ensure_thread("worker")
        self._wake.set()
        return None

    def pause(self):
        if self.running:
            self.running = False
            self.log("⏸ 이웃 분석을 멈췄어요. (이미 만든 댓글은 그대로 검토할 수 있어요)")

    def skip(self, vid: int, reason: str = "사용자가 건너뜀"):
        self.db.update_visit(vid, status="skipped", error_reason=reason, target_body=None)

    def regenerate(self, vid: int) -> str | None:
        v = self.db.get_visit(vid)
        if v is None:
            return "항목을 찾을 수 없어요."
        if not v.target_body:
            return "게시글 본문 정보가 없어 다시 만들 수 없어요. ([다시 분석]을 눌러 주세요)"
        if v.status in ("done", "approved"):
            return "이미 승인한 댓글이에요."
        if vid in self._gen_inflight:
            return None
        self._gen_pool.submit(self._generate, vid)
        return None

    def reanalyze(self, vid: int) -> str | None:
        v = self.db.get_visit(vid)
        if v is None or v.blog_id.startswith("?"):
            return "다시 분석할 수 없는 항목이에요."
        if v.status in ("done", "approved", "analyzing", "generating"):
            return "지금은 다시 분석할 수 없는 상태예요."
        self.db.update_visit(vid, status="pending", error_reason=None, candidates=[], target_body=None)
        if self.run_id == v.run_id and not self.running:
            self.log(f"{v.nickname}님을 대기로 돌렸어요. [분석 시작]을 누르면 다시 분석해요.")
        return None

    def verify_soon(self, vid: int):
        self._verify_now.append(vid)
        self._vwake.set()

    def verify_all_now(self, limit: int = 8, timeout: float = 6.0) -> int:
        """휴대폰에서 깨비로 돌아왔을 때: 등록 확인 대기 중인 댓글(최근 것부터)을 한꺼번에 바로 확인.
        확인된 개수를 돌려줌."""
        if time.time() < self._off_until:
            return 0
        ids = [vid for vid, _ in self.db.approved_unconfirmed()][-limit:]
        if not ids:
            return 0
        futs = [self._v_pool.submit(self.check_registered, vid) for vid in ids]
        done, end = 0, time.time() + timeout
        for f in futs:
            try:
                done += 1 if f.result(max(0.1, end - time.time())) else 0
            except Exception:  # noqa: BLE001 - 시간 초과 등은 다음 확인 때 다시
                pass
        return done

    # ------------------------------------------------------------ 메인 루프
    def _loop(self):
        while not self._stop.is_set():
            self._wake.wait(0.3)
            self._wake.clear()
            try:
                if self._jobs:
                    kind, arg = self._jobs.popleft()
                    if kind == "collect":
                        self._job_collect(*arg)
                    continue
                if not self.running or time.time() < self._next_at:
                    continue
                if time.time() < self._off_until:
                    continue
                gap = self._pipeline_step()
                if gap is not None:
                    self._next_at = time.time() + gap
            except Exception:  # noqa: BLE001  일꾼이 죽지 않게
                log.error("worker error: %s", traceback.format_exc())
                self.busy = ""
                time.sleep(1)

    def _job_collect(self, owner: str, log_no: str):
        s = self.store.get()
        my_id = s.my_blog_id
        self.busy = "댓글 작성자를 불러오는 중…"
        try:
            self.log(f"댓글 목록을 읽는 중: {owner}/{log_no}")
            refs = None
            try:
                refs = self.f.post_list(owner, timeout=8.0)
            except Exception:
                refs = None
            no, total = "", None
            for r in refs or []:
                if r.blog_no and not no:
                    no = r.blog_no
                if r.log_no == log_no:
                    total = r.comments
            if not no:
                self.log("⚠ 이 글의 블로그 정보를 읽지 못했어요(비공개 블로그거나 주소가 잘못됐을 수 있어요).")
                return
            page = read_comments_direct(self.http, owner, no, log_no, s.max_comment_pages, strict=True,
                                        known_total=total)
            if page is None:
                self.log("⚠ 댓글 목록을 읽지 못했어요. 잠시 뒤 다시 해 주세요.")
                return
            commenters, st = unique_commenters(page.comments, my_id)
            commenters = [c for c in commenters if c.blog_id not in (owner, my_id)]
            mode = self.mode()
            run_id = self.db.get_or_create_run(urls.canonical_post_url(owner, log_no), my_id, mode)
            rows = [(c.nickname, c.blog_id, c.blog_url, "pending", None) if c.blog_id else
                    (c.nickname, f"?{c.nickname}", "", "skipped", "블로그 주소를 확인할 수 없는 계정(비공개·탈퇴·익명 등)")
                    for c in commenters]
            added, skipped = self.db.add_visits(run_id, rows)
            self.db.touch_run(run_id)
            self.select_run(run_id)
            self.log(
                f"댓글 {st['comments']}개 확인 → 새 이웃 {added}명 추가, 내 댓글 {st['mine']}개 제외"
                + (f", 비밀댓글 {st['secret']}개 제외" if st.get("secret") else "")
                + (f", 삭제 댓글 {st['deleted']}개 제외" if st.get("deleted") else "")
                + f", 접근 불가 {skipped}명 건너뜀" + (" (테스트 모드)" if mode == MODE_TEST else "")
            )
        except Throttled:
            self._off_until = time.time() + 120
            self.log("⚠ 네이버가 잠깐 쉬어 달라고 해서 2분 뒤에 다시 해 주세요.")
        finally:
            self.busy = ""

    def _pipeline_step(self) -> float | None:
        """이웃 1명 분석. 반환: 다음 이웃까지 쉴 시간(초)."""
        s = self.store.get()
        if self.run_id is None:
            self.running = False
            return None
        if self._processed >= s.max_blogs_per_run:
            self.log(f"이번 작업 한도({s.max_blogs_per_run}개)까지 분석해서 멈췄어요. 필요하면 다시 [분석 시작]을 눌러 주세요.")
            self.running = False
            return None
        v = self.db.next_pending(self.run_id)
        if v is None:
            self.running = False
            self.log("🎉 모든 이웃을 분석했어요. 검토 대기 댓글을 확인해 주세요.")
            return None
        self.db.update_visit(v.id, status="analyzing", error_reason=None)
        self._processed += 1
        self.busy = f"{v.nickname}님 블로그 읽는 중…"
        t0 = time.time()
        fut = self._an_pool.submit(self._analyze, v.id, v.blog_id)
        try:
            while True:
                try:
                    post_ref = fut.result(timeout=0.1)
                    break
                except FutTimeout:
                    cur = self.db.get_visit(v.id)
                    if cur is None or cur.status != "analyzing":
                        return 0.2  # 사용자가 [건너뛰기] → 기다리던 건 버리고 바로 다음
                    if time.time() - t0 > ANALYZE_LIMIT_SEC:
                        self.skip(v.id, _LATE)
                        self.log(f"{v.nickname}님: {_LATE}")
                        return 0.5
        except SkipVisit as e:
            if self._still(v.id, "analyzing"):
                msg = str(e)
                if getattr(e, "kind", "") == "no_posts":
                    msg += " · 서버는 공개 글만 볼 수 있어요"
                self.skip(v.id, msg)
                self.log(f"{v.nickname}님 건너뜀: {msg}")
            return random.uniform(s.min_delay_sec, max(s.min_delay_sec, s.max_delay_sec)) / 2
        except (Throttled, TooManyRequests, urllib.error.HTTPError) as e:
            if isinstance(e, urllib.error.HTTPError) and e.code != 429:
                if self._still(v.id, "analyzing"):
                    self.db.update_visit(v.id, status="error", error_reason=f"네이버 응답 오류({e.code})", target_body=None)
                return 1.0
            self.db.update_visit(v.id, status="pending")
            self._processed -= 1
            self._off_until = time.time() + 120
            self.log("⚠ 네이버가 잠깐 쉬어 달라고 해서 2분 쉬었다가 이어서 할게요. (화면을 닫아도 서버가 알아서 이어서 해요)")
            return 0.5  # 쉬는 동안은 _off_until 이 막아 줌(멈췄다 다시 시작해도 남은 시간만 기다림)
        except Exception as e:  # noqa: BLE001
            log.info("analyze error: %s", traceback.format_exc())
            if self._still(v.id, "analyzing"):
                self.db.update_visit(v.id, status="error", error_reason=f"분석 오류: {e}", target_body=None)
            return 1.0
        finally:
            self.busy = ""
        post, ref_url = post_ref
        if not self._still(v.id, "analyzing"):
            return 0.2
        self.db.update_visit(v.id, status="generating", target_title=post.title, target_url=post.url,
                             target_log_no=post.log_no, target_body=post.body)
        self.log(f"{v.nickname}님 최신 글: 「{post.title}」 → AI 댓글 만드는 중 (읽기 {time.time() - t0:.1f}초)")
        self._gen_pool.submit(self._generate, v.id)
        return random.uniform(s.min_delay_sec, max(s.min_delay_sec, s.max_delay_sec))

    def _still(self, vid: int, status: str) -> bool:
        cur = self.db.get_visit(vid)
        return cur is not None and cur.status == status

    def _analyze(self, vid: int, blog_id: str):
        """공개 정보만으로 이웃 최신 글을 고르고 본문을 읽는다(분석 스레드). SkipVisit 이면 건너뜀."""
        s = self.store.get()
        refs = self.f.post_list(blog_id, timeout=4.0)
        if refs is None:
            raise SkipVisit("글 목록을 읽을 수 없어요(비공개·이웃 공개 블로그일 수 있어요. 서버는 공개 글만 읽어요)")
        ref = PostReader(self.http, offline=True).latest_ref(blog_id, refs)
        if ref.blog_no:
            self._blog_nos[blog_id] = ref.blog_no
        url = urls.canonical_post_url(ref.blog_id, ref.log_no)
        if self.db.target_already_done(url, exclude_visit=vid):
            raise SkipVisit("이미 답방한 게시글이에요")
        mine_fut = self._mine_pool.submit(self.f.has_my_comment, ref.blog_id, ref.blog_no or "", ref.log_no,
                                        s.my_blog_id or "")
        html_text = self.f.post_html(ref.blog_id, ref.log_no, timeout=4.0)
        try:
            mine = mine_fut.result(timeout=5.0)
        except (TooManyRequests, Throttled):
            raise
        except Exception:
            mine = None
        if mine:
            raise SkipVisit(trace_reason(mine))
        if not html_text:
            raise SkipVisit("게시글을 읽을 수 없어요(삭제·비공개 글일 수 있어요)")
        data = parse_post_html(html_text, self.http.sel)
        if data.get("body") is None:
            raise SkipVisit(NOT_PUBLIC)
        if data.get("comment_enable") is False:
            raise SkipVisit("댓글을 쓸 수 없는 게시글이에요(댓글 사용 안 함)")
        need = int(s.min_post_comments or 0)
        n = data.get("comment_count")
        if need > 0 and n is not None and n < need:
            raise SkipVisit(f"최신 글 댓글이 {n}개뿐이라(기준 {need}개 이상) 건너뛰었어요")
        post = PostReader.post_from_data(ref, data)
        return post, url

    # ------------------------------------------------------------ AI 댓글
    def _have_key(self) -> bool:
        return bool(secrets_store.get_api_key())

    def _make_generator(self, mode: int):
        if self._gen_factory is not None:
            return self._gen_factory(mode)
        s = self.store.get()
        key = secrets_store.get_api_key()
        if key:
            return CommentGenerator(key, s)
        if mode == MODE_TEST:
            return MockGenerator(s)
        raise AIError("AI API 키가 없어요. [설정 > AI API 키]에서 등록해 주세요.")

    def _generate(self, vid: int):
        v = self.db.get_visit(vid)
        if v is None or not v.target_body:
            return
        run = self.db.get_run(v.run_id)
        s = self.store.get()
        self._gen_inflight.add(vid)
        self.db.update_visit(vid, status="generating")
        try:
            gen = self._make_generator(run["is_test"])
            res = gen.generate(v.target_title or "", v.target_body, self.db.recent_comments(s.recent_compare_count))
            for u in res.usage:
                self.db.add_usage(u, vid)
            if not self._still(vid, "generating"):
                return  # 만드는 동안 [건너뛰기]
            cands = [{"text": c.text, "warnings": c.warnings} for c in res.candidates]
            self.db.update_visit(vid, status="review", candidates=cands, error_reason=res.note or None)
            self._ai_errors = 0
            if res.usage:
                cost = sum(u.cost_usd for u in res.usage)
                who = MODEL_SHORT.get(res.model, res.model)
                self.log(f"{v.nickname}님 AI 댓글 준비 완료 ({who} · {res.seconds:.1f}초 · 약 ${cost:.4f})")
            else:
                self.log(f"{v.nickname}님 AI 댓글 준비 완료 (모의 생성)")
        except AIError as e:
            if self._still(vid, "generating"):
                self.db.update_visit(vid, status="error", error_reason=str(e))
            self.log(f"{v.nickname}님 AI 생성 실패: {e}")
            self._ai_errors += 1
            if self._ai_errors >= max(2, s.max_consecutive_errors) and self.running:
                self.running = False
                self.log("⏸ AI 생성이 연속으로 실패해서 분석을 멈췄어요. API 키·잔액을 확인해 주세요.")
        except Exception as e:  # noqa: BLE001
            log.error("generate error: %s", traceback.format_exc())
            if self._still(vid, "generating"):
                self.db.update_visit(vid, status="error", error_reason=f"AI 생성 오류: {e}")
        finally:
            self._gen_inflight.discard(vid)

    # ------------------------------------------------------------ 등록 확인
    def _verify_loop(self):
        while not self._stop.is_set():
            try:
                self._verify_round()
            except Exception:  # noqa: BLE001
                log.error("verify error: %s", traceback.format_exc())
            self._vwake.wait(1.0)
            self._vwake.clear()

    def _verify_round(self):
        if time.time() < self._off_until:
            return
        due: list[int] = []
        while self._verify_now:
            due.append(self._verify_now.popleft())
        t = time.time()
        for vid, approved_at in self.db.approved_unconfirmed():
            if vid in due:
                continue
            nxt = self._verify_next.get(vid, 0.0)
            if t >= nxt:
                due.append(vid)
        # 여러 개를 한꺼번에(병렬로) 확인해서 하나가 느려도 다른 댓글 확인이 밀리지 않게
        futs = [self._v_pool.submit(self.check_registered, vid) for vid in due[:6]]
        futs += [self._v_pool.submit(self.recheck_review, vid) for vid in self._review_due(t, len(futs))]
        for f in futs:
            try:
                f.result(10)
            except Exception:  # noqa: BLE001
                pass

    REVIEW_GAP = 8.0  # '검토 대기' 다시 보기: 이만큼마다
    REVIEW_BATCH = 3  # 한 번에 이만큼씩
    REVIEW_EACH = 600.0  # 같은 이웃은 10분에 한 번

    def _review_due(self, t: float, busy: int) -> list[int]:
        if busy >= 4 or t - self._review_last < self.REVIEW_GAP:
            return []
        self._review_last = t
        ids = [vid for vid in self.db.review_unconfirmed() if t - self._review_seen.get(vid, 0.0) >= self.REVIEW_EACH]
        for vid in ids[:self.REVIEW_BATCH]:
            self._review_seen[vid] = t
        return ids[:self.REVIEW_BATCH]

    def recheck_review(self, vid: int) -> str | None:
        """'검토 대기' 이웃 글에 그사이 내 댓글이나 공감이 생겼으면(다른 곳에서 직접 했거나 노트북에서 분석한 뒤)
        대기열에서 빼 준다(건너뜀 + 이유). 공개 목록만 읽고, 아무것도 누르거나 쓰지 않는다."""
        v = self.db.get_visit(vid)
        s = self.store.get()
        if v is None or v.status != "review" or not v.target_log_no or not s.my_blog_id:
            return None
        no = self._blog_no(v.blog_id)
        if not no:
            return None
        try:
            trace = self.f.has_my_comment(v.blog_id, no, v.target_log_no, s.my_blog_id, timeout=6.0)
        except (TooManyRequests, Throttled):
            self._off_until = time.time() + 120
            return None
        except Exception:  # noqa: BLE001
            return None
        if not trace or not self._still(vid, "review"):
            return None
        reason = trace_reason(trace)
        self.skip(vid, reason)
        self.log(f"{v.nickname}님 건너뜀: {reason} (대기열에서 뺐어요)")
        return trace

    def check_registered(self, vid: int) -> bool:
        """승인한 댓글이 실제로 올라왔는지 공개 댓글 목록에서 확인. 확인되면 '답방 완료'."""
        end = time.time() + 8
        while True:
            with self._check_lock:
                if vid not in self._checking:
                    self._checking.add(vid)
                    break
            if time.time() > end:
                return False
            time.sleep(0.1)  # 다른 곳에서 확인 중이면 그 결과를 기다렸다가 다시 확인
        try:
            return self._check_registered(vid)
        finally:
            with self._check_lock:
                self._checking.discard(vid)

    def _check_registered(self, vid: int) -> bool:
        v = self.db.get_visit(vid)
        if v is None or v.status != "approved" or not v.target_log_no:
            return False
        s = self.store.get()
        age = 0.0
        try:
            age = (datetime.now() - datetime.fromisoformat(v.approved_at)).total_seconds() if v.approved_at else 0.0
        except ValueError:
            pass
        # 방금 승인한 건 아주 자주(등록하자마자 대기열에서 빠지게), 오래된 건 드물게(네이버에 부담 주지 않게)
        self._verify_next[vid] = time.time() + (3 if age < 600 else 10 if age < 1800 else 120 if age < 86400 else 1800)
        no = self._blog_no(v.blog_id)
        if not no:
            return False
        try:
            # 댓글 목록은 최신 댓글부터 와서, 방금 단 댓글은 첫 쪽(100개)에 있어요 → 요청 1번으로 끝
            page = read_comments_direct(self.http, v.blog_id, no, v.target_log_no, 1 if age < 3600 else 3)
        except Throttled:
            self._off_until = time.time() + 120
            return False
        if page is None:
            return False
        mine = find_my_comment(page, s.my_blog_id, v.comment_text)
        if not mine or not self._still(vid, "approved"):
            return False
        self.db.update_visit(vid, status="done", completed_at=now(), verify_method="auto",
                             comment_text=mine.text or v.comment_text, target_body=None, error_reason=None)
        self._verify_next.pop(vid, None)
        self.log(f"✅ {v.nickname}님 글에 댓글이 등록된 걸 확인했어요. 답방 완료!")
        return True

    def _blog_no(self, blog_id: str) -> str:
        no = self._blog_nos.get(blog_id)
        if no:
            return no
        try:
            refs = self.f.post_list(blog_id, timeout=6.0)
        except Exception:
            refs = None
        for r in refs or []:
            if r.blog_no:
                self._blog_nos[blog_id] = r.blog_no
                return r.blog_no
        return ""
