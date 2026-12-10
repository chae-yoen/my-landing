"""설치 확인용 자가 진단: 데모 데이터로 수집→분석→모의 AI 생성까지 화면 없이 실행.

실행:  깨비의블로그답방메이트.exe --selftest   (또는 python run_app.py --selftest)
실제 네이버 접속·실제 댓글 등록·AI 과금 없음.
"""
from __future__ import annotations

import os
import sys
import tempfile
import time


def run() -> int:
    os.environ["KKAEBI_DATA_DIR"] = tempfile.mkdtemp(prefix="kkaebi_selftest_")
    os.environ.setdefault("KKAEBI_HEADLESS", "1")
    from PySide6.QtCore import QCoreApplication

    from . import secrets_store
    from .config import SettingsStore
    from .db import Database
    from .demo.data import DEMO_POST_URL
    from .engine import Engine

    secrets_store.get_api_key = lambda: ""
    QCoreApplication.instance() or QCoreApplication(sys.argv[:1])
    store = SettingsStore()
    store.update(demo_mode=True, min_delay_sec=0.0, max_delay_sec=0.0, nav_gap_sec=0.5,
                 browser_channel=os.environ.get("KKAEBI_CHANNEL", "auto"))
    db = Database(store.path.parent / "selftest.sqlite3")
    eng = Engine(db, store)
    alerts = []
    eng.sig.alert.connect(lambda t, m: alerts.append(f"{t}: {m}"))
    eng.sig.log.connect(lambda m: print(m, flush=True))
    ok = False
    try:
        eng._job_collect(DEMO_POST_URL)
        runs = db.list_runs()
        if not runs:
            print("FAIL: 수집 실패", alerts)
            return 1
        rid = runs[0]["id"]
        eng.start_pipeline(rid)
        for _ in range(30):
            if not eng.pipeline_on:
                break
            eng._next_step_at = 0
            eng._pipeline_step()
        end = time.time() + 30
        while time.time() < end and any(v.status == "generating" for v in db.list_visits(rid)):
            time.sleep(0.2)
        st = db.stats(rid)
        print(f"결과: {st}  브라우저={eng.browser.channel_used if eng.browser else '-'}")
        ok = st["total"] == 8 and st["review"] == 4 and st["skipped"] == 4 and not alerts
        print("SELFTEST", "OK" if ok else f"FAIL {alerts}")
    finally:
        if eng.browser:
            eng.browser.close()
        eng._pool.shutdown(wait=True)
        db.close()
    return 0 if ok else 1
