"""빠르게 하기 위한 부분들(댓글 목록 바로 읽기, 미리 받기 순서, 설정 옮기기) 검증."""
import json
import sys
import tempfile
import threading
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from kkaebi.config import SettingsStore  # noqa: E402
from kkaebi.naver import urls  # noqa: E402
from kkaebi.naver.comments import find_my_comment, read_comments_direct  # noqa: E402
from kkaebi.naver.prefetch import PostListPrefetcher  # noqa: E402


class FakeBrowser:
    def __init__(self, pages):
        self.pages, self.asked = pages, []

    def api_get(self, url, referer=""):
        self.asked.append(url)
        n = int(url.split("page=")[1].split("&")[0])
        return self.pages.get(n)


def _page(n, last, comments):
    return json.dumps({"success": True, "result": {"commentList": comments,
                                                     "pageModel": {"page": n, "lastPage": last}}})


def test_direct_read_stops_at_last_page_and_finds_mine():
    c1 = [{"commentNo": 1, "userName": "가", "profileUserId": "a", "contents": "안녕", "mine": False}]
    c2 = [{"commentNo": 2, "userName": "나", "profileUserId": "me", "contents": "반가워요", "mine": True}]
    b = FakeBrowser({1: _page(1, 2, c1), 2: _page(2, 2, c2)})
    page = read_comments_direct(b, "x", "123", "999", 5)
    assert page is not None and page.pages_checked == 2 and len(b.asked) == 2
    assert "objectId=123_201_999" in b.asked[0] and "groupId=123" in b.asked[0]
    assert find_my_comment(page, "").text == "반가워요"


def test_direct_read_returns_none_when_unavailable():
    assert read_comments_direct(FakeBrowser({}), "x", "123", "999", 3) is None
    assert read_comments_direct(FakeBrowser({}), "x", "", "999", 3) is None  # 블로그 번호 모름


def test_cbox_url_has_needed_params():
    u = urls.cbox_list_api_url("46400079", "224511307755", 2)
    assert u.startswith("https://apis.naver.com/commentBox/cbox/web_naver_list_json.json?")
    assert "page=2" in u and "pageSize=100" in u and "objectId=46400079_201_224511307755" in u


def test_prefetch_current_neighbor_jumps_the_queue():
    order, gate = [], threading.Event()

    def fetch(bid):
        gate.wait(2)
        order.append(bid)
        return []

    pf = PostListPrefetcher(0.0, fetch)
    pf.want(["a", "b", "c", "d"])
    pf.want_first("d")
    gate.set()
    assert pf.get("d", wait=3) == []
    pf.stop()
    assert order.index("d") <= 1, order  # 'a' 는 이미 받는 중이었을 수 있음


def test_old_defaults_move_to_new_limits_but_custom_values_stay():
    d = Path(tempfile.mkdtemp())
    p = d / "a.json"
    p.write_text(json.dumps({"settings_rev": 2, "max_blogs_per_run": 30, "daily_comment_limit": 40}))
    s = SettingsStore(p).get()
    assert s.max_blogs_per_run == 200 and s.daily_comment_limit == 200
    p.write_text(json.dumps({"settings_rev": 4, "max_blogs_per_run": 150, "daily_comment_limit": 150}))
    s = SettingsStore(p).get()
    assert s.max_blogs_per_run == 200 and s.daily_comment_limit == 200
    p.write_text(json.dumps({"settings_rev": 3, "max_blogs_per_run": 50, "daily_comment_limit": 25}))
    s = SettingsStore(p).get()
    assert s.max_blogs_per_run == 50 and s.daily_comment_limit == 25


class FakeManyBrowser(FakeBrowser):
    """여러 쪽을 한꺼번에 받는 브라우저 흉내. fail: 한꺼번에 받을 때 실패하는 쪽 번호."""

    def __init__(self, pages, fail=(), fail_single=()):
        super().__init__(pages)
        self.fail, self.fail_single, self.batches = set(fail), set(fail_single), []

    def api_get(self, url, referer=""):
        n = int(url.split("page=")[1].split("&")[0])
        self.asked.append(url)
        return None if n in self.fail_single else self.pages.get(n)

    def api_get_many(self, urls_, timeout_ms=10000, conc=4):
        self.batches.append(len(urls_))
        out = []
        for u in urls_:
            n = int(u.split("page=")[1].split("&")[0])
            out.append(None if n in self.fail else self.pages.get(n))
        return out


def _cm(i):
    return [{"commentNo": i, "userName": f"n{i}", "profileUserId": f"id{i}", "contents": f"댓글{i}"}]


def test_direct_read_fetches_remaining_pages_together_and_retries_missing():
    pages = {n: _page(n, 5, _cm(n)) for n in range(1, 6)}
    b = FakeManyBrowser(pages, fail={3})
    page = read_comments_direct(b, "x", "1", "2", 15, strict=True)
    assert b.batches == [4]  # 2~5쪽은 한 번에
    assert page.pages_checked == 5 and [c.text for c in page.comments] == [f"댓글{i}" for i in range(1, 6)]
    # 한 쪽이 끝내 안 오면: 작성자 불러오기(strict)는 원래 방식으로, 확인용은 받은 데까지
    b2 = FakeManyBrowser(pages, fail={3}, fail_single={3})
    assert read_comments_direct(b2, "x", "1", "2", 15, strict=True) is None
    part = read_comments_direct(FakeManyBrowser(pages, fail={3}, fail_single={3}), "x", "1", "2", 15)
    assert part.pages_checked == 2


def test_my_comment_found_by_the_text_i_approved():
    from kkaebi.naver.comments import Comment, CommentPage

    mine_text = "오늘 올려주신 성수동 감자전 정말 바삭해 보여요! 저도 꼭 가 볼게요 😊"
    page = CommentPage(comments=[
        Comment("다른분", "other", "잘 보고 가요", False, False, "json"),
        # 로그인 정보가 없고, 블로그 주소도 내 아이디와 다르게 잡힌 내 댓글
        Comment("깨비", "kkaebi_blog2", mine_text.replace(" ", "  "), False, False, "json"),
    ], pages_checked=1)
    assert find_my_comment(page, "kkaebi", mine_text).nickname == "깨비"
    assert find_my_comment(page, "kkaebi", "전혀 다른 문장이에요 정말로요") is None
    assert find_my_comment(page, "kkaebi", "짧아") is None  # 너무 짧은 문장으로는 판단하지 않음


def test_delay_defaults_move_to_faster_values():
    d = Path(tempfile.mkdtemp())
    p = d / "s.json"
    p.write_text(json.dumps({"settings_rev": 5, "min_delay_sec": 2.0, "max_delay_sec": 4.0}))
    s = SettingsStore(p).get()
    assert (s.min_delay_sec, s.max_delay_sec) == (0.8, 1.6)
    p.write_text(json.dumps({"settings_rev": 5, "min_delay_sec": 3.0, "max_delay_sec": 4.0}))
    s = SettingsStore(p).get()
    assert (s.min_delay_sec, s.max_delay_sec) == (3.0, 4.0)  # 직접 바꾼 값은 그대로


def test_bulk_add_visits_counts_new_and_skipped():
    from kkaebi.db import Database

    db = Database(Path(tempfile.mkdtemp()) / "k.db")
    rid = db.get_or_create_run("https://blog.naver.com/me/1", "me", 0)
    rows = [("가", "a", "", "pending", None), ("나", "b", "", "pending", None), ("?다", "?다", "", "skipped", "x")]
    assert db.add_visits(rid, rows) == (2, 1)
    assert db.add_visits(rid, [("가2", "a", "", "pending", None), ("라", "d", "", "pending", None)]) == (1, 0)
    names = {v.blog_id: v.nickname for v in db.list_visits(rid)}
    assert names["a"] == "가2" and len(names) == 4
