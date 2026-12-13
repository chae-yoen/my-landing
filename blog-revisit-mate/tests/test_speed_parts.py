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
