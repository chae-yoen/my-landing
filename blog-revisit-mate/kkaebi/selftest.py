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
        ok = ok and _remote_ok() and _winfront_ok()
        print("SELFTEST", "OK" if ok else f"FAIL {alerts}")
    finally:
        if eng.browser:
            eng.browser.close()
        eng._pool.shutdown(wait=True)
        db.close()
    return 0 if ok else 1


def _winfront_ok() -> bool:
    """윈도우: 브라우저 창 맨 앞으로 꺼내기 코드가 설치본에서 오류 없이 도는지(창이 없는 headless 라 결과는 False)."""
    if sys.platform != "win32":
        return True
    from .naver import winfront

    try:
        r = winfront._bring(None)
    except Exception as e:
        print(f"FAIL: 창 앞으로 꺼내기 {type(e).__name__}: {e}")
        return False
    print(f"창 앞으로 꺼내기 점검: {r}")
    return True


def _remote_ok() -> bool:
    """휴대폰 리모컨(작은 웹 서버 + QR)이 설치본에서도 동작하는지."""
    import urllib.error
    import urllib.request

    import qrcode

    from .remote.server import RemoteServer

    q = qrcode.QRCode(border=2)
    q.add_data("http://192.168.0.2:8765/?t=x")
    q.make(fit=True)
    if not q.get_matrix():
        print("FAIL: QR")
        return False

    class _Api:
        def state(self):
            return {"ok": True}

        def act(self, p):
            return {"ok": True}

    srv = RemoteServer(_Api(), 18799, "selftest-code")
    try:
        port = srv.start()

        class _NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *a, **k):
                return None

        try:
            urllib.request.build_opener(_NoRedirect).open(f"http://127.0.0.1:{port}/?t=selftest-code", timeout=5)
            code = 200
        except urllib.error.HTTPError as e:
            code = e.code
        print(f"휴대폰 리모컨 서버: {'OK' if code == 303 else code}")
        return code == 303
    except Exception as e:  # noqa: BLE001
        print("FAIL: 휴대폰 리모컨", e)
        return False
    finally:
        srv.stop()
