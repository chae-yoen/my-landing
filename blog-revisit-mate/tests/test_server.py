"""서버판(노트북 없이 휴대폰으로) 테스트: 네이버 대신 가짜 응답으로 전체 흐름과 보안 규칙을 확인한다."""
import json
import os
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("KKAEBI_DATA_DIR", tempfile.mkdtemp(prefix="kkaebi_srv_"))

from kkaebi import secrets_store  # noqa: E402
from kkaebi.ai.generator import Candidate, GenerationResult  # noqa: E402
from kkaebi.config import SettingsStore  # noqa: E402
from kkaebi.db import Database, now  # noqa: E402
from kkaebi.naver.posts import PostRef  # noqa: E402
from kkaebi.server.api import Api  # noqa: E402
from kkaebi.server.naverhttp import load_selectors  # noqa: E402
from kkaebi.server.web import Auth, WebServer  # noqa: E402
from kkaebi.server.worker import Fetchers, Worker  # noqa: E402

ME = "kkaebi_me"
_REAL_GET_KEY = secrets_store.get_api_key  # 다른 테스트가 바꿔 끼워도 키 저장은 진짜로 확인
POST_HTML = """<html><body><div id="_post_property" commentCount="{n}" commentEnable="true"></div>
<div class="se-main-container"><div class="se-title-text">{title}</div>
<p class="se-text-paragraph">오늘은 동네 빵집에서 소금빵을 사 왔어요. 버터 향이 정말 진하고 겉은 바삭했어요.</p>
<img src="a.jpg"></div></body></html>"""


def _cbox(comments):
    return json.dumps({"success": True, "result": {"pageModel": {"lastPage": 1}, "commentList": comments}})


class FakeHttp:
    """read_comments_direct 가 부르는 api_get/api_get_many 자리(공개 댓글 목록)."""
    demo = False

    def __init__(self, settings_fn):
        self.sel = load_selectors()
        self._s = settings_fn
        self.lists = {}  # log_no -> [comment dict]

    @property
    def settings(self):
        return self._s()

    def api_get(self, url, referer="", timeout_ms=10000):
        for log_no, cs in self.lists.items():
            if f"_201_{log_no}" in url:
                return _cbox(cs)
        return _cbox([])

    def api_get_many(self, urls_, timeout_ms=10000, conc=4):
        return [self.api_get(u) for u in urls_]


def _c(nick, bid, text="좋은 글이에요"):
    return {"commentNo": hash(nick) % 10000, "contents": text, "userName": nick, "profileUserId": bid}


class FakeGen:
    def __init__(self):
        self.calls = []

    def generate(self, title, body, recent):
        self.calls.append((title, body))
        return GenerationResult(candidates=[Candidate(f"{title} 잘 봤어요! 소금빵 바삭한 거 최고예요ㅎㅎ 😊", [])], usage=[])


def _setup(tmp_path, test_mode=False):
    db = Database(tmp_path / "k.sqlite3")
    store = SettingsStore(tmp_path / "settings.json")
    store.update(my_blog_id=ME, test_mode=test_mode, min_post_comments=3, min_delay_sec=0.5, max_delay_sec=0.5)
    http = FakeHttp(store.get)
    f = Fetchers()
    recent = datetime.now(timezone.utc) - timedelta(days=1)
    old = datetime.now(timezone.utc) - timedelta(days=100)
    posts = {
        "good1": [PostRef("good1", "223000101", "소금빵 후기", published=recent, comments=8, blog_no="9001")],
        "good2": [PostRef("good2", "223000201", "빵지순례", published=recent, comments=8, blog_no="9002")],
        "few": [PostRef("few", "223000301", "글", published=recent, comments=1, blog_no="9003")],
        "old": [PostRef("old", "223000401", "옛 글", published=old, comments=8, blog_no="9004")],
        "slow": [PostRef("slow", "223000501", "느린 글", published=recent, comments=8, blog_no="9005")],
        "neighbor": [PostRef("neighbor", "223000601", "이웃공개", published=recent, comments=8, blog_no="9006")],
        ME: [PostRef(ME, "223000001", "내 글", published=recent, comments=5, blog_no="8000")],
    }
    f.post_list = lambda bid, timeout=8.0: (time.sleep(12), posts[bid])[1] if bid == "slow" else posts.get(bid)

    def html(bid, log_no, timeout=8.0):
        if bid == "neighbor":
            return "<html><body><p>이웃에게만 공개된 글이에요</p></body></html>"
        return POST_HTML.format(n=8, title=posts[bid][0].title)
    f.post_html = html
    f.has_my_comment = lambda *a, **k: False
    http.lists["223000001"] = [_c("굿원", "good1"), _c("굿투", "good2"), _c("퓨", "few"), _c("올드", "old"), _c("슬로", "slow"),
                       _c("이웃", "neighbor"), _c("나", ME), _c("굿원", "good1", "또 왔어요")]
    gen = FakeGen()
    w = Worker(db, store, fetchers=f, http=http, generator_factory=lambda mode: gen, state_dir=tmp_path)
    w.start()
    return db, store, w, http, gen


def _wait(cond, sec=30):
    t = time.time()
    while time.time() - t < sec:
        if cond():
            return True
        time.sleep(0.1)
    return False


def test_server_full_flow_skips_by_rules_and_confirms_only_real_registration(tmp_path):
    db, store, w, http, gen = _setup(tmp_path)
    api = Api(db, store, w)
    try:
        assert api.act({"action": "collect", "url": f"https://blog.naver.com/{ME}/223000001"})["ok"]
        assert _wait(lambda: w.run_id is not None and not w._jobs and not w.busy)
        st = api.state()
        assert st["stats"]["total"] == 6  # 나·중복 빼고 6명
        assert api.act({"action": "start"})["ok"]
        assert _wait(lambda: not w.running and not w._gen_inflight, 60)
        by = {v.blog_id: v for v in db.list_visits(w.run_id)}
        assert by["good1"].status == "review" and by["good2"].status == "review"
        assert "1개뿐" in by["few"].error_reason
        assert "30일" in by["old"].error_reason
        assert "10초" in by["slow"].error_reason  # 10초 안에 못 끝내면 건너뜀
        assert "로그인해야 보이는 글" in by["neighbor"].error_reason
        # AI 에는 본문 글자만(사진 X)
        assert all("a.jpg" not in b and "소금빵" in b for _, b in gen.calls)

        v1 = by["good1"]
        r = api.act({"action": "approve", "id": v1.id, "text": "소금빵 바삭해 보여요! 저도 가 보고 싶네요ㅎㅎ 😊"})
        assert r["ok"] and "CommentList" in r["url"], r
        # 승인 간격(스팸 방지)
        r2 = api.act({"action": "approve", "id": by["good2"].id, "text": "빵지순례 부러워요! 다음 편도 기대할게요ㅎㅎ 😊"})
        assert not r2["ok"] and r2.get("wait")
        # 아직 네이버에 안 올라왔으면 완료 아님
        assert api.act({"action": "verify", "id": v1.id})["done"] is False
        assert db.get_visit(v1.id).status == "approved"
        # 내 댓글이 공개 목록에 올라오면 그때만 '답방 완료'
        http.lists["223000101"] = [_c("다른사람", "zzz"), _c("깨비", ME, "소금빵 바삭해 보여요! 저도 가 보고 싶네요ㅎㅎ 😊")]
        assert _wait(lambda: db.get_visit(v1.id).status == "done", 20)
        assert db.get_visit(v1.id).verify_method == "auto" and db.get_visit(v1.id).target_body is None
        assert any(d["id"] == v1.id for d in api.state()["done_recent"])
        # 깨비로 돌아왔을 때(verify_all): 등록된 댓글은 기다리지 않고 바로 '답방 완료'
        g2 = by["good2"]
        db.update_visit(g2.id, status="approved", comment_text="빵지순례 부러워요ㅎㅎ 😊", approved_at=now())
        http.lists[g2.target_log_no] = [_c("깨비", ME, "빵지순례 부러워요ㅎㅎ 😊")]
        assert api.act({"action": "verify_all"})["ok"]
        assert db.get_visit(g2.id).status == "done"
        db.update_visit(g2.id, status="review", comment_text=None, approved_at=None, completed_at=None, verify_method=None)
        http.lists.pop(g2.target_log_no)
        # 같은 글 다시 승인 불가(중복 방지)
        db.update_visit(by["good2"].id, target_url=v1.target_url)
        db.update_visit(v1.id, approved_at=(datetime.now() - timedelta(minutes=5)).isoformat(timespec="seconds"))
        r3 = api.act({"action": "approve", "id": by["good2"].id, "text": "다른 문장으로 다시 써 봤어요 맛있겠네요ㅎㅎ 😊"})
        assert not r3["ok"] and "이미" in r3["error"]
        # 건너뛰기·다시 분석
        assert api.act({"action": "skip", "id": by["good2"].id})["ok"]
        assert db.get_visit(by["good2"].id).status == "skipped"
        assert api.act({"action": "reanalyze", "id": by["few"].id})["ok"]
        assert db.get_visit(by["few"].id).status == "pending"
        recs = api.records(status="done")
        assert recs["total"] == 1 and recs["rows"][0]["comment_text"].startswith("소금빵")
        data, ctype, name = api.export("xlsx")
        assert data[:2] == b"PK" and name.endswith(".xlsx")
    finally:
        w.stop_all()


def test_server_daily_limit_and_test_mode(tmp_path):
    db, store, w, http, gen = _setup(tmp_path, test_mode=True)
    api = Api(db, store, w)
    try:
        api.act({"action": "collect", "url": f"https://blog.naver.com/{ME}/223000001"})
        assert _wait(lambda: w.run_id is not None and not w.busy)
        api.act({"action": "start"})
        assert _wait(lambda: not w.running and not w._gen_inflight, 60)
        v = next(x for x in db.list_visits(w.run_id) if x.status == "review")
        r = api.act({"action": "approve", "id": v.id, "text": "테스트로 승인해 봐요 맛있겠네요ㅎㅎ 😊"})
        assert r["ok"] and r["test"]
        got = db.get_visit(v.id)
        assert got.status == "done" and got.verify_method == "test"
        assert db.approvals_today() == 0  # 테스트는 하루 한도에 안 셈
        # 실제 모드 하루 한도
        store.update(test_mode=False, daily_comment_limit=1)
        rid = db.get_or_create_run("https://blog.naver.com/x/2", ME, 0)
        db.add_visits(rid, [("a", "aa", "", "review", None), ("b", "bb", "", "review", None)])
        a, b = db.list_visits(rid)
        db.update_visit(a.id, approved_at=now(), status="done")
        db.update_visit(b.id, target_log_no="5", target_url="https://blog.naver.com/bb/5")
        r = api.act({"action": "approve", "id": b.id, "text": "한도를 넘었는지 확인하는 댓글이에요ㅎㅎ 😊"})
        assert not r["ok"] and "한도" in r["error"]
        # 모의 댓글은 실제 모드에서 경고
        store.update(daily_comment_limit=10)
        r = api.act({"action": "approve", "id": b.id, "text": "[모의] 이건 가짜 댓글이에요 ㅎㅎ 맛있겠다"})
        assert not r["ok"] and r.get("confirm")
    finally:
        w.stop_all()


def test_settings_validation_and_key_storage(tmp_path, monkeypatch):
    monkeypatch.setattr(secrets_store, "get_api_key", _REAL_GET_KEY)
    db, store, w, http, gen = _setup(tmp_path)
    api = Api(db, store, w)
    try:
        assert not api.act({"action": "settings", "values": {"daily_comment_limit": 5000}})["ok"]
        assert not api.act({"action": "settings", "values": {"my_blog_id": "나쁜 아이디!"}})["ok"]
        assert api.act({"action": "settings", "values": {"my_blog_id": "https://blog.naver.com/new_me", "remote_token": "x"}})["ok"]
        assert store.get().my_blog_id == "new_me" and store.get().remote_token == ""  # 목록에 없는 설정은 무시
        assert not api.act({"action": "set_key", "key": "hello"})["ok"]
        os.environ.pop("ANTHROPIC_API_KEY", None)
        assert api.act({"action": "set_key", "key": "sk-ant-api03-" + "x" * 40})["ok"]
        s = api.settings()
        assert s["key"]["set"] and "x" * 20 not in json.dumps(s)  # 키는 가려서만 보여 줌
        api.act({"action": "delete_key"})
        assert not api.settings()["key"]["set"]
    finally:
        w.stop_all()


def test_import_laptop_records_merges_without_duplicates(tmp_path):
    db, store, w, http, gen = _setup(tmp_path)
    api = Api(db, store, w)
    try:
        lap = Database(tmp_path / "laptop.sqlite3")
        rid = lap.get_or_create_run("https://blog.naver.com/me/7", ME, 0)
        lap.add_visits(rid, [("가", "ga", "", "pending", None), ("나", "na", "", "pending", None)])
        va, vb = lap.list_visits(rid)
        lap.update_visit(va.id, status="done", comment_text="예전에 단 댓글", completed_at=now(), approved_at=now())
        lap.update_visit(vb.id, status="analyzing")
        lap.close()
        from kkaebi.server_upload import snapshot_db
        raw = snapshot_db(tmp_path / "laptop.sqlite3")
        settings = json.dumps({"style_rules": "노트북 규칙", "my_blog_id": "", "remote_token": "secret"})
        r = api.import_laptop(raw, settings)
        assert r["ok"] and r["runs"] == 1 and r["visits"] == 2
        assert store.get().style_rules == "노트북 규칙" and store.get().my_blog_id == ME
        r2 = api.import_laptop(raw, "")
        assert r2["visits"] == 0  # 두 번 보내도 중복 없음
        rows = {x["blog_id"]: x for x in api.records()["rows"]}
        assert rows["ga"]["status"] == "done" and rows["na"]["status"] == "pending"
        assert not api.import_laptop(b"not a db")["ok"]
    finally:
        w.stop_all()


def test_web_requires_password_cookie_and_header(tmp_path):
    db, store, w, http, gen = _setup(tmp_path)
    api = Api(db, store, w)
    web = WebServer(api, Auth("correct-horse-9", tmp_path), host="127.0.0.1", port=0)
    web.start(block=False)
    base = f"http://127.0.0.1:{web.port}"
    import http.cookiejar as hc
    jar = hc.CookieJar()
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar), urllib.request.ProxyHandler({}))

    def call(path, body=None, header=True):
        hd = {"Content-Type": "application/json"}
        if header:
            hd["X-Kkaebi"] = "1"
        req = urllib.request.Request(base + path, None if body is None else json.dumps(body).encode(), hd)
        try:
            with op.open(req, timeout=10) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()
    try:
        assert call("/healthz")[0] == 200
        code, page = call("/")
        assert code == 200 and "서버 비밀번호" in page.decode()  # 로그인 화면만
        assert call("/api/state")[0] == 401
        assert call("/api/login", {"password": "x"}, header=False)[0] == 403  # 전용 헤더 없으면 거절
        for _ in range(5):
            assert call("/api/login", {"password": "wrong"})[0] == 401
        assert call("/api/login", {"password": "correct-horse-9"})[0] == 429  # 여러 번 틀리면 잠깐 막음
        web.auth._fails.clear()
        web.auth._all_fails.clear()
        assert call("/api/login", {"password": "correct-horse-9"})[0] == 200
        code, body = call("/api/state")
        assert code == 200 and json.loads(body)["ok"]
        assert call("/api/act", {"action": "pause"}, header=False)[0] == 403
        assert call("/api/act", {"action": "pause"})[0] == 200
        code, page = call("/")
        assert 'id="tabs"' in page.decode()
        assert any(c.name == "kk_session" for c in jar)
        # 비밀번호가 바뀌면 예전 로그인은 풀린다
        web.auth = Auth("another-pass-1", tmp_path)
        assert call("/api/state")[0] == 401
    finally:
        web.stop()
        w.stop_all()


def test_web_locked_without_password(tmp_path):
    db, store, w, http, gen = _setup(tmp_path)
    web = WebServer(Api(db, store, w), Auth("", tmp_path), host="127.0.0.1", port=0)
    web.start(block=False)
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{web.port}/api/login", b'{"password": ""}',
                                     {"X-Kkaebi": "1", "Content-Type": "application/json"})
        op = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            op.open(req, timeout=5)
            raise AssertionError("빈 비밀번호로 들어가지면 안 됨")
        except urllib.error.HTTPError as e:
            assert e.code == 401
        try:
            op.open(f"http://127.0.0.1:{web.port}/", timeout=5)
            raise AssertionError
        except urllib.error.HTTPError as e:
            assert e.code == 503
    finally:
        web.stop()
        w.stop_all()


def test_upload_refuses_plain_http_to_other_hosts():
    from kkaebi.server_upload import normalize_url
    assert normalize_url("kkaebi.onrender.com") == "https://kkaebi.onrender.com"
    assert normalize_url("http://example.com") is None
    assert normalize_url("http://127.0.0.1:8099/") == "http://127.0.0.1:8099"



def test_server_restart_resumes_and_start_always_answers(tmp_path):
    """서버가 다시 시작돼도 고른 작업과 '분석 중'을 이어 가고, [분석 시작]은 언제나 바로 반응한다."""
    db, store, w, http, gen = _setup(tmp_path)
    api = Api(db, store, w)
    try:
        api.act({"action": "collect", "url": f"https://blog.naver.com/{ME}/223000001"})
        assert _wait(lambda: w.run_id is not None and not w.busy)
        rid = w.run_id
        # 네이버가 쉬어 달라고 한 뒤 멈췄다가 다시 눌러도: 남은 시간만 알려 주고 바로 '분석 중'
        w._off_until = time.time() + 30
        w._next_at = time.time() + 120
        r = api.act({"action": "start"})
        assert r["ok"] and "초 뒤" in r["msg"] and w.running and w._next_at == 0.0
        st = api.state()
        assert st["server"]["running"] and "쉬어 달라고" in st["server"]["busy"]
        w._off_until = 0.0
        assert _wait(lambda: not w.running and not w._gen_inflight, 60)
        # 남은 이웃이 없으면 이유를 알려 줌(아무 반응 없이 끝나지 않게)
        r = api.act({"action": "start"})
        assert not r["ok"] and "남아 있지 않아요" in r["error"]
        db.update_visit(next(v.id for v in db.list_visits(rid) if v.status == "skipped"), status="pending")
        w._running = True
        w._save_state()
    finally:
        w.stop_all()
    # 서버가 다시 시작됨(같은 디스크) → 작업·분석 중·기록이 그대로
    w2 = Worker(db, store, fetchers=w.f, http=http, generator_factory=lambda mode: gen, state_dir=tmp_path)
    assert w2.run_id == rid and w2.running
    assert any("다시 시작" in m for _, m in w2.logs) and any("댓글" in m and "확인" in m for _, m in w2.logs)
    w2.start()
    try:
        assert _wait(lambda: not w2.running and not w2._gen_inflight, 60)
        assert db.next_pending(rid) is None
    finally:
        w2.stop_all()
