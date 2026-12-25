"""이웃 최신 글에 '내 댓글'이나 '내 공감'이 이미 있으면 건너뛰는지(공개 목록만 읽음).

예전엔 댓글 목록 첫 쪽(최신 100개)만 봐서, 댓글이 300개 넘는 인기 글에 단 내 댓글을 놓쳤다.
"""
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from kkaebi.naver import postfetch  # noqa: E402
from kkaebi.naver.postfetch import REASON_COMMENT, REASON_LIKE, fetch_my_trace  # noqa: E402

ME = "kkaebi_me"


def _fake_naver(monkeypatch, comment_pages, like_pages, calls=None):
    """comment_pages: 쪽마다 댓글 단 아이디 목록. like_pages: 공감 쪽마다 아이디 목록(100명씩)."""
    def get_text(url, referer, timeout):
        if calls is not None:
            calls.append(url)
        if "sympathy-users" in url:
            ts = url.split("timeStamp=")[1]
            i = 0 if ts == "9999999999999" else int(ts)
            users = like_pages[i] if i < len(like_pages) else []
            return json.dumps({"isSuccess": True, "result": {
                "sympathyUserViewList": [{"userId": u} for u in users],
                "nextTimeStamp": i + 1 if i + 1 < len(like_pages) else -1}})
        pg = int(url.split("page=")[1].split("&")[0])
        ids = comment_pages[pg - 1]
        return "_cb(" + json.dumps({"success": True, "result": {
            "commentList": [{"commentNo": k, "contents": "글", "profileUserId": u} for k, u in enumerate(ids)],
            "pageModel": {"lastPage": len(comment_pages)}}}) + ")"
    monkeypatch.setattr(postfetch, "_get_text", get_text)


def test_finds_my_comment_beyond_first_page(monkeypatch):
    others = ["x%d" % i for i in range(100)]
    _fake_naver(monkeypatch, [others, others[:50] + [ME] + others[51:], others, others[:74]], [others])
    assert fetch_my_trace("nb", "9001", "223000101", ME) == "comment"


def test_like_only_is_reported_and_reasons(monkeypatch):
    others = ["x%d" % i for i in range(100)]
    _fake_naver(monkeypatch, [others[:30]], [others, others[:40] + [ME]])
    assert fetch_my_trace("nb", "9001", "223000101", ME) == "like"
    assert postfetch.trace_reason("like") == REASON_LIKE and postfetch.trace_reason("comment") == REASON_COMMENT
    assert postfetch.trace_reason(True) == REASON_COMMENT  # 예전 함수(True/False)와도 맞게


def test_nothing_found_reads_few_pages_only(monkeypatch):
    calls = []
    _fake_naver(monkeypatch, [["a", "b"]], [["c"]], calls)
    assert fetch_my_trace("nb", "9001", "223000101", ME) is False
    assert len(calls) == 2  # 댓글 1쪽 + 공감 1쪽이면 끝(네이버에 부담 안 줌)


def test_unknown_when_lists_unreadable(monkeypatch):
    monkeypatch.setattr(postfetch, "_get_text", lambda *a, **k: None)
    assert fetch_my_trace("nb", "9001", "223000101", ME) is None
    assert fetch_my_trace("nb", "9001", "223000101", "") is None


def test_server_analysis_and_review_queue_skip_liked_posts(tmp_path):
    from tests.test_server import _setup, _wait
    from kkaebi.server.api import Api

    db, store, w, http, gen = _setup(tmp_path)
    w.f.has_my_comment = lambda bid, no, log_no, my, timeout=8.0: "like" if bid == "good2" else False
    api = Api(db, store, w)
    try:
        assert api.act({"action": "collect", "url": f"https://blog.naver.com/{ME}/223000001"})["ok"]
        assert _wait(lambda: w.run_id is not None and not w._jobs and not w.busy)
        assert api.act({"action": "start"})["ok"]
        assert _wait(lambda: not w.running and not w._gen_inflight, 60)
        by = {v.blog_id: v for v in db.list_visits(w.run_id)}
        assert by["good2"].status == "skipped" and by["good2"].error_reason == REASON_LIKE
        assert by["good1"].status == "review"
        # 그 뒤에 다른 곳에서 good1 글에 직접 댓글을 달았으면 → 검토 대기에서 빠짐
        w.f.has_my_comment = lambda bid, no, log_no, my, timeout=8.0: "comment"
        w._review_last = 0.0
        w._review_seen.clear()  # (방금 한 번 봤으면 10분 뒤에 다시 보는데, 시험이라 바로)
        assert _wait(lambda: db.get_visit(by["good1"].id).status == "skipped", 20)
        assert db.get_visit(by["good1"].id).error_reason == REASON_COMMENT
    finally:
        w.stop_all()
