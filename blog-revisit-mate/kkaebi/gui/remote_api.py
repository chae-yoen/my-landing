"""휴대폰 리모컨 ↔ PC 프로그램 연결.

- 상태 읽기(state)는 휴대폰 요청을 받은 스레드에서 DB 만 읽는다(빠름).
- 승인·건너뛰기 같은 동작(act)은 화면 스레드에서 실행해 PC 화면과 똑같은 규칙(하루 한도, 간격,
  중복 방지, 규칙 확인)을 거친다.
"""
from __future__ import annotations

import threading
from datetime import datetime

from PySide6.QtCore import QObject, Qt, Signal

from ..ai.style_check import check_comment
from ..db import now
from ..engine import MODE_DEMO, MODE_LABELS, MODE_REAL, MODE_TEST
from ..naver import urls


class _Call:
    def __init__(self, fn, args):
        self.fn, self.args = fn, args
        self.result = None
        self.event = threading.Event()


class GuiBridge(QObject):
    """다른 스레드에서 화면 스레드의 함수를 실행하고 결과를 기다린다."""

    _sig = Signal(object)

    def __init__(self):
        super().__init__()
        self._sig.connect(self._run, Qt.QueuedConnection)

    def _run(self, call: _Call):
        try:
            call.result = call.fn(*call.args)
        except Exception as e:  # noqa: BLE001
            call.result = {"ok": False, "error": f"오류: {e}"}
        finally:
            call.event.set()

    def call(self, fn, *args, timeout: float = 20.0):
        c = _Call(fn, args)
        self._sig.emit(c)
        if not c.event.wait(timeout):
            return {"ok": False, "error": "PC 프로그램이 바빠요. 잠시 뒤 다시 눌러 주세요."}
        return c.result


class RemoteApi:
    def __init__(self, window):
        self.w = window
        self.db = window.db
        self.store = window.store
        self.engine = window.engine
        self.bridge = GuiBridge()

    # ------------------------------------------------------------ 상태
    def state(self) -> dict:
        w, db, eng, s = self.w, self.db, self.engine, self.store.get()
        rid = w.run_id
        run = db.get_run(rid) if rid is not None else None
        st = "idle"
        if eng.pipeline_on:
            st = "paused" if eng.paused else "running"
        mode = MODE_LABELS.get(run["is_test"], "") if run else ("데모" if s.demo_mode else ("테스트" if s.test_mode else "실제"))
        out = {
            "ok": True,
            "pc": {"logged_in": bool(eng.logged_in), "engine": st, "mode": mode},
            "run": None, "counts": {}, "items": [], "notes": {}, "done_recent": [],
            "today": {"approved": db.approvals_today(), "limit": s.daily_comment_limit},
        }
        if run is None:
            return out
        out["run"] = {"id": rid, "source": run["source_url"]}
        visits = db.list_visits(rid)
        counts = {"review": 0, "approved": 0, "queue": 0}
        items = []
        done = []
        today = datetime.now().date().isoformat()
        for v in visits:
            if v.status == "review":
                counts["review"] += 1
            elif v.status == "approved":
                counts["approved"] += 1
            elif v.status == "pending":
                counts["queue"] += 1
            if v.status in ("review", "approved", "generating", "analyzing"):
                items.append({
                    "id": v.id, "nick": v.nickname or "", "blog_id": "" if v.blog_id.startswith("?") else v.blog_id,
                    "status": v.status, "label": v.status_label, "title": v.target_title or "",
                    "post_url": v.target_url or "",
                    "comment_url": urls.comment_list_url(v.blog_id, v.target_log_no) if v.target_log_no else "",
                    "cands": [{"text": c.get("text", ""), "warnings": c.get("warnings", [])} for c in (v.candidates or [])],
                    "comment_text": v.comment_text or "",
                    "error": v.error_reason if v.status == "review" else "",
                    "preview": (v.target_body or "")[:400],
                })
            elif v.status == "done" and (v.completed_at or "") >= today:
                done.append((v.completed_at or "", {"id": v.id, "nick": v.nickname or "", "title": v.target_title or ""}))
        done.sort(key=lambda x: x[0], reverse=True)
        out["counts"] = counts
        out["items"] = items
        out["done_recent"] = [d for _, d in done[:5]]
        out["notes"] = {str(k): m for k, m in dict(getattr(eng, "phone_notes", {})).items()}
        return out

    # ------------------------------------------------------------ 동작
    def act(self, p: dict) -> dict:
        action = str(p.get("action") or "")
        fn = {
            "approve": self._approve, "unapprove": self._unapprove, "regen": self._regen, "skip": self._skip,
            "verify": self._verify, "start": self._start, "pause": self._pause, "resume": self._resume,
        }.get(action)
        if fn is None:
            return {"ok": False, "error": "알 수 없는 요청이에요."}
        return self.bridge.call(fn, p)

    def _visit(self, p, *statuses):
        try:
            vid = int(p.get("id"))
        except (TypeError, ValueError):
            return None, {"ok": False, "error": "항목을 찾을 수 없어요."}
        v = self.db.get_visit(vid)
        if v is None or (statuses and v.status not in statuses):
            return None, {"ok": False, "error": "이미 처리됐거나 상태가 바뀐 항목이에요. 화면을 새로고침할게요."}
        return v, None

    def _approve(self, p):
        v, err = self._visit(p, "review")
        if err:
            return err
        text = str(p.get("text") or "").strip()
        if not text:
            return {"ok": False, "error": "댓글 내용이 비어 있어요."}
        if len(text) > 1000:
            return {"ok": False, "error": "댓글이 너무 길어요."}
        if not v.target_log_no:
            return {"ok": False, "error": "게시글 정보가 없어요."}
        s = self.store.get()
        run = self.db.get_run(v.run_id)
        mode = run["is_test"] if run else MODE_REAL
        if mode == MODE_TEST:
            self.db.update_visit(v.id, status="done", comment_text=text, approved_at=now(), completed_at=now(),
                                 verify_method="test", target_body=None)
            self.w._append_log(f"[테스트·휴대폰] {v.nickname}님 댓글을 승인했어요(실제 등록 안 함, 기록만 저장).")
            self.w._refresh_run()
            return {"ok": True, "test": True}
        chk = check_comment(text, self.db.recent_comments(s.recent_compare_count), s.similarity_threshold)
        hard = list(chk.hard)
        if text.startswith("[모의]") and mode != MODE_DEMO:
            hard.append("모의 댓글이에요(실제 AI 아님)")
        if hard and not p.get("force"):
            return {"ok": False, "confirm": hard}
        if mode == MODE_REAL:
            if self.db.approvals_today() >= s.daily_comment_limit:
                return {"ok": False, "error": f"오늘 승인 한도({s.daily_comment_limit}개)에 도달했어요. 스팸으로 보이지 않게 내일 이어서 해 주세요."}
            last = self.db.last_approval_time()
            if last is not None:
                gap = (datetime.now() - last).total_seconds()
                if gap < s.min_comment_interval_sec:
                    return {"ok": False, "wait": int(s.min_comment_interval_sec - gap) + 1}
            if self.db.target_already_done(v.target_url, exclude_visit=v.id):
                return {"ok": False, "error": "이미 답방(댓글) 처리한 게시글이에요. 건너뛰기를 권장해요."}
        self.db.update_visit(v.id, status="approved", comment_text=text, approved_at=now())
        self.engine.submit("phone_watch", v.id)
        self.w._append_log(f"📱 {v.nickname}님 댓글을 휴대폰에서 승인했어요. 휴대폰에서 등록하면 PC 가 알아서 확인해요.")
        self.w._shown_sig = None
        self.w._refresh_run()
        return {"ok": True, "url": urls.comment_list_url(v.blog_id, v.target_log_no)}

    def _unapprove(self, p):
        v, err = self._visit(p, "approved")
        if err:
            return err
        self.db.update_visit(v.id, status="review", comment_text=None, approved_at=None)
        self.w._append_log(f"📱 {v.nickname}님 승인을 휴대폰에서 취소했어요.")
        self.w._shown_sig = None
        self.w._refresh_run()
        return {"ok": True}

    def _regen(self, p):
        v, err = self._visit(p, "review", "error")
        if err:
            return err
        e = self.engine.regenerate(v.id)
        return {"ok": e is None, "error": e or ""}

    def _skip(self, p):
        v, err = self._visit(p, "pending", "review", "error", "approved")
        if err:
            return err
        self.db.update_visit(v.id, status="skipped", error_reason="사용자가 건너뜀", target_body=None)
        self.w._append_log(f"📱 {v.nickname}님을 휴대폰에서 건너뛰었어요.")
        self.w._refresh_run()
        return {"ok": True}

    def _verify(self, p):
        v, err = self._visit(p, "approved")
        if err:
            return err
        self.engine.submit("phone_verify", v.id)
        return {"ok": True}

    def _start(self, p):
        if self.w.run_id is None:
            return {"ok": False, "error": "PC 에서 작업을 먼저 골라 주세요."}
        if self.engine.pipeline_on:
            return {"ok": True}
        e = self.engine.start_pipeline(self.w.run_id)
        return {"ok": e is None, "error": e or ""}

    def _pause(self, p):
        self.engine.pause()
        return {"ok": True}

    def _resume(self, p):
        self.engine.resume()
        return {"ok": True}
