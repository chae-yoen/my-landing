"""노트북 ↔ 서버판 자동 연동 + 작업 지우기."""
import json
import os
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from kkaebi.config import SettingsStore  # noqa: E402
from kkaebi.db import Database, now  # noqa: E402
from kkaebi.server.api import Api  # noqa: E402
from kkaebi.server.web import Auth, WebServer  # noqa: E402
from kkaebi.server.worker import Fetchers, Worker  # noqa: E402
from kkaebi.sync import SyncClient  # noqa: E402

SRC = "https://blog.naver.com/kkaebi_me/223000001"
PW = "correct-horse-9"


class _NoHttp:
    def __init__(self, settings_fn):
        self._s = settings_fn

    @property
    def settings(self):
        return self._s()

    def api_get(self, *a, **k):
        return None

    def api_get_many(self, urls_, **k):
        return [None for _ in urls_]


def _server(tmp_path):
    d = tmp_path / "server"
    d.mkdir()
    db = Database(d / "k.sqlite3")
    store = SettingsStore(d / "settings.json")
    store.update(my_blog_id="kkaebi_me")
    f = Fetchers()
    f.post_list = lambda *a, **k: None
    w = Worker(db, store, fetchers=f, http=_NoHttp(store.get), generator_factory=lambda m: None, state_dir=d)
    api = Api(db, store, w)
    web = WebServer(api, Auth(PW, d), host="127.0.0.1", port=0)
    web.start(block=False)
    return db, api, web


def _client(tmp_path, db):
    c = SyncClient(db, tmp_path / "sync_state.json", timeout=10)
    # 시험 환경의 프록시를 거치지 않게(내 컴퓨터 안 서버)
    c._op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(c._cj), urllib.request.ProxyHandler({}))
    return c


def _visit(db, run_id, blog_id):
    r = db._one("SELECT id FROM visits WHERE run_id=? AND blog_id=?", (run_id, blog_id))
    return db.get_visit(r["id"]) if r else None


def _run_id(db):
    r = db._one("SELECT id FROM runs WHERE source_url=?", (SRC,))
    return r["id"] if r else None


def test_sync_both_ways_conflicts_usage_and_delete(tmp_path):
    sdb, api, web = _server(tmp_path)
    base = f"http://127.0.0.1:{web.port}"
    ldb = Database(tmp_path / "laptop.sqlite3")
    cli = _client(tmp_path, ldb)
    try:
        # 노트북에서 하던 작업
        rid = ldb.get_or_create_run(SRC, "kkaebi_me", False)
        ldb.add_visits(rid, [("가", "aa", "u", "pending", None), ("나", "bb", "u", "pending", None),
                             ("다", "cc", "u", "pending", None), ("라", "dd", "u", "pending", None)])
        ldb.update_visit(_visit(ldb, rid, "aa").id, status="review", target_title="소금빵",
                         candidates=[{"text": "맛있겠어요 😊", "warnings": []}])
        ldb.update_visit(_visit(ldb, rid, "cc").id, status="done", comment_text="잘 봤어요 😊", verify_method="auto")
        ldb.update_visit(_visit(ldb, rid, "dd").id, status="analyzing")

        class U:
            model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd = "m", 10, 5, 0, 0, 0.01
        ldb.add_usage(U(), None)

        # 비밀번호가 틀리면 알려 주고 멈춤
        bad = cli.sync_once(base, "wrong-pass-1")
        assert not bad["ok"] and bad.get("auth")
        web.auth._fails.clear()
        web.auth._all_fails.clear()

        r = cli.sync_once(base, PW)
        assert r["ok"], r
        srid = _run_id(sdb)
        assert srid and _visit(sdb, srid, "aa").status == "review" and _visit(sdb, srid, "aa").candidates
        assert _visit(sdb, srid, "cc").status == "done"
        assert _visit(sdb, srid, "dd").status == "pending"  # 분석 중이던 건 서버에선 '대기'로(반쯤 된 상태는 안 보냄)
        assert api.state()["server"]["laptop_sync"]

        # 휴대폰(서버)에서 이어서: 승인·건너뛰기
        time.sleep(1.1)
        sdb.update_visit(_visit(sdb, srid, "aa").id, status="approved", comment_text="맛있겠어요 😊", approved_at=now())
        sdb.update_visit(_visit(sdb, srid, "bb").id, status="skipped", error_reason="사용자가 건너뜀")
        sdb.update_visit(_visit(sdb, srid, "dd").id, status="skipped", error_reason="사용자가 건너뜀")
        r = cli.sync_once(base, PW)
        assert r["ok"] and r["got"] >= 2, r
        assert _visit(ldb, rid, "aa").status == "approved"
        assert _visit(ldb, rid, "bb").status == "skipped"
        assert _visit(ldb, rid, "dd").status == "analyzing"  # 노트북에서 처리 중이면 건드리지 않음

        # 노트북에서 이어서: 그 사이 노트북이 '등록 확인' → 서버로
        time.sleep(1.1)
        ldb.update_visit(_visit(ldb, rid, "aa").id, status="done", verify_method="auto", completed_at=now())
        ldb.update_visit(_visit(ldb, rid, "dd").id, status="review", candidates=[{"text": "좋아요 😊", "warnings": []}])
        assert cli.sync_once(base, PW)["ok"]
        assert _visit(sdb, srid, "aa").status == "done"
        assert _visit(sdb, srid, "dd").status == "review"  # 노트북이 나중에 끝낸 결과가 남음

        # '답방 완료'는 어느 쪽에서도 되돌리지 않음(오래된 상태가 와도)
        time.sleep(1.1)
        sdb._exec("UPDATE visits SET status='review', updated_at=? WHERE id=?", (now(), _visit(sdb, srid, "cc").id))
        assert cli.sync_once(base, PW)["ok"]
        assert _visit(ldb, rid, "cc").status == "done"
        assert cli.sync_once(base, PW)["ok"]  # 다음 연동 때 노트북 것을 다시 보내 서버도 맞춤
        assert _visit(sdb, srid, "cc").status == "done"

        # AI 사용량은 여러 번 연동해도 한 번만
        for _ in range(2):
            assert cli.sync_once(base, PW)["ok"]
        assert sdb._one("SELECT COUNT(*) c FROM ai_usage")["c"] == 1
        assert ldb._one("SELECT COUNT(*) c FROM ai_usage")["c"] == 1

        # 휴대폰에서 작업 지우기 → 노트북에서도 지워지고, 노트북이 되살리지 않음
        api.w.run_id = srid
        api.w.running = True
        assert api.act({"action": "delete_run", "id": srid})["ok"]
        assert _run_id(sdb) is None and api.w.run_id is None and not api.w.running
        r = cli.sync_once(base, PW)
        assert r["ok"] and r["deleted_run_ids"] == [rid], r
        assert _run_id(ldb) is None and ldb._one("SELECT COUNT(*) c FROM visits")["c"] == 0
        assert cli.sync_once(base, PW)["ok"]
        assert _run_id(sdb) is None

        # 지운 뒤 같은 주소로 새로 시작한 작업은 양쪽에 생김
        time.sleep(1.1)
        nid = sdb.get_or_create_run(SRC, "kkaebi_me", False)
        sdb.add_visits(nid, [("가", "aa", "u", "pending", None)])
        r = cli.sync_once(base, PW)
        assert r["ok"] and r["new_runs"] == 1
        lid = _run_id(ldb)
        assert lid and _visit(ldb, lid, "aa").status == "pending"
    finally:
        web.stop()


def test_delete_run_lets_the_same_url_be_collected_again(tmp_path):
    sdb, api, web = _server(tmp_path)
    try:
        rid = sdb.get_or_create_run(SRC, "kkaebi_me", False)
        sdb.add_visits(rid, [("가", "aa", "u", "pending", None)])
        assert sdb.delete_run(rid)
        assert sdb.get_run(rid) is None
        assert sdb._one("SELECT COUNT(*) c FROM tombstones")["c"] == 1
        new = sdb.get_or_create_run(SRC, "kkaebi_me", False)
        assert new != rid and sdb.add_visits(new, [("가", "aa", "u", "pending", None)]) == (1, 0)
        assert api.act({"action": "delete_run", "id": 99999})["ok"] is False
    finally:
        web.stop()


def test_phone_page_has_delete_and_sync_ui():
    from kkaebi.server.page import APP_JS
    assert "delete_run" in APP_JS and "laptop_sync" in APP_JS and "fillRuns" in APP_JS
    json.dumps(APP_JS)
