"""뒤에서 하는 등록 확인이 브라우저(엔진) 스레드를 붙잡지 않는지.

예전엔 등록 확인이 엔진 스레드에서 댓글 목록을 읽다가, 빠른 읽기가 안 되면 댓글 창을 여는 느린 방식(쪽마다 최대 30초)으로
넘어가서 그동안 [▶ 다음 블로그로]가 1분 넘게 기다렸다. 이제는 따로 된 일꾼이 공개 목록만 읽는다.
"""
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from kkaebi.config import SettingsStore  # noqa: E402
from kkaebi.db import Database, now  # noqa: E402
from kkaebi.engine import Engine  # noqa: E402

ME = "kkaebi_me"


class SlowAnon:
    """공개 댓글 목록(느리게 답함)."""

    def __init__(self, delay, comments):
        self.delay, self.comments, self.calls = delay, comments, 0

    def api_get(self, url, referer="", timeout_ms=10000):
        self.calls += 1
        time.sleep(self.delay)
        if self.comments is None:
            return None
        return "_cb(" + json.dumps({"success": True, "result": {
            "commentList": self.comments, "pageModel": {"lastPage": 1, "totalRows": len(self.comments)}}}) + ")"

    def api_get_many(self, urls_, timeout_ms=10000, conc=4):
        return [self.api_get(u) for u in urls_]


class FakeBrowser:
    demo = False
    alive = True
    _popups = []

    def api_get(self, *a, **k):
        raise AssertionError("뒤에서 하는 확인이 브라우저를 쓰면 안 됨(사용자가 다음 블로그를 기다리는 중)")

    api_get_many = api_get

    def show_home(self, front=False):
        pass

    def __getattr__(self, name):  # 탭 정리 등 화면 관련은 아무것도 안 함
        return lambda *a, **k: None


def _engine(tmp_path, anon):
    db = Database(tmp_path / "k.sqlite3")
    store = SettingsStore(tmp_path / "settings.json")
    store.update(my_blog_id=ME)
    eng = Engine(db, store)
    eng.my_blog_id = ME
    eng.browser = FakeBrowser()
    eng._anon = anon
    eng._blog_nos["nb"] = "9001"
    rid = db.get_or_create_run("https://blog.naver.com/kkaebi_me/223000001", ME, False)
    db.add_visits(rid, [("이웃", "nb", "u", "pending", None)])
    vid = db._one("SELECT id FROM visits")["id"]
    db.update_visit(vid, status="approved", target_log_no="223000101", comment_text="소금빵 바삭해 보여요 😊", approved_at=now())
    return eng, db, vid


def _tick_until(eng, cond, sec):
    t = time.time()
    while time.time() - t < sec:
        eng._bg_collect()
        if cond():
            return True
        time.sleep(0.05)
    return False


def test_bg_verify_runs_off_the_browser_thread_and_marks_done(tmp_path):
    anon = SlowAnon(1.5, [{"commentNo": 1, "contents": "소금빵 바삭해 보여요 😊", "userName": "깨비", "profileUserId": ME}])
    eng, db, vid = _engine(tmp_path, anon)
    eng._bg_sync()
    eng._bg[vid]["next"] = 0
    t = time.time()
    eng._bg_verify_tick()
    assert time.time() - t < 0.5  # 네이버가 느려도 엔진 스레드는 바로 돌아옴 → [다음 블로그로] 안 막힘
    assert eng._bg_job is not None
    eng._bg_verify_tick()  # 확인 중에는 겹쳐서 또 시작하지 않음
    assert _tick_until(eng, lambda: db.get_visit(vid).status == "done", 10)
    assert eng._bg_job is None and vid not in eng._bg


def test_bg_verify_never_falls_back_to_slow_browser_when_list_unreadable(tmp_path):
    eng, db, vid = _engine(tmp_path, SlowAnon(0.1, None))  # 공개 목록을 못 읽는 글
    eng._done_tab = {"page": object()}  # 사용자가 [▶ 다음 블로그로] 화면에 있음 → 브라우저로도 읽지 않음
    eng._bg_sync()
    eng._bg[vid]["next"] = 0
    eng._bg_verify_tick()
    assert _tick_until(eng, lambda: eng._bg_job is None, 5)
    assert db.get_visit(vid).status == "approved"  # 못 읽었으면 완료로 바꾸지 않고 나중에 다시


def test_review_queue_drops_post_i_already_liked(tmp_path, monkeypatch):
    import kkaebi.engine as engmod
    from kkaebi.naver.postfetch import REASON_LIKE

    eng, db, vid = _engine(tmp_path, SlowAnon(0.1, [{"commentNo": 1, "contents": "남의 댓글", "profileUserId": "x"}]))
    db.update_visit(vid, status="review", comment_text=None, approved_at=None)
    monkeypatch.setattr(engmod, "fetch_has_my_like", lambda bid, log_no, my, timeout=4.0: my == ME)
    eng._review_last = 0.0
    t = time.time()
    eng._bg_review_tick()
    assert time.time() - t < 0.5  # 엔진 스레드는 기다리지 않음
    assert _tick_until(eng, lambda: db.get_visit(vid).status == "skipped", 5)
    assert db.get_visit(vid).error_reason == REASON_LIKE
