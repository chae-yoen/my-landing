"""서버판 화면(휴대폰)이 부르는 기능들. HTTP 와 떨어져 있어서 테스트하기 쉽다.

노트북 프로그램과 같은 규칙을 지킨다: 하루 승인 한도, 승인 사이 최소 간격, 같은 글 중복 방지,
댓글 규칙 확인(모의 댓글·너무 비슷한 댓글 경고), 테스트 모드(실제 등록 없이 기록만).
"""
from __future__ import annotations

import json
import os
import sqlite3
import tempfile
from dataclasses import fields
from datetime import datetime

from .. import __version__, secrets_store
from .. import sync as sync_mod
from ..ai.style_check import check_comment
from ..config import MODEL_CHOICES, Settings
from ..db import STATUS_LABELS, now
from ..naver import urls
from .worker import MODE_REAL, MODE_TEST, Worker

# 휴대폰에서 바꿀 수 있는 설정(이름: (형, 최소, 최대))
EDITABLE = {
    "my_blog_id": (str, 0, 40),
    "test_mode": (bool, 0, 0),
    "model": (str, 0, 40),
    "effort": (str, 0, 10),
    "daily_comment_limit": (int, 1, 200),
    "min_comment_interval_sec": (int, 10, 600),
    "max_blogs_per_run": (int, 1, 500),
    "min_post_comments": (int, 0, 1000),
    "max_post_age_days": (int, 0, 365),
    "max_comment_pages": (int, 1, 30),
    "max_body_chars": (int, 300, 6000),
    "similarity_threshold": (float, 0.3, 0.95),
    "style_rules": (str, 0, 8000),
    "style_examples": (str, 0, 8000),
    "min_delay_sec": (float, 0.5, 30),
    "max_delay_sec": (float, 0.5, 60),
    "usd_krw": (float, 500, 5000),
}
EFFORTS = ("low", "medium", "high")
# 노트북에서 가져올 때 옮기는 설정(브라우저·휴대폰 리모컨·폴더처럼 그 컴퓨터에만 맞는 건 제외)
IMPORT_SETTINGS = tuple(k for k in EDITABLE if k != "test_mode") + ("auto_regenerate_on_violation", "recent_compare_count")


def _visit_dict(v, full: bool = False) -> dict:
    d = {
        "id": v.id, "nick": v.nickname or "", "blog_id": "" if v.blog_id.startswith("?") else v.blog_id,
        "blog_url": v.blog_url or "", "status": v.status, "label": v.status_label,
        "title": v.target_title or "", "post_url": v.target_url or "",
        "mobile_url": urls.mobile_post_url(v.blog_id, v.target_log_no) if v.target_log_no else "",
        "comment_url": urls.comment_list_url(v.blog_id, v.target_log_no) if v.target_log_no else "",
        "comment_text": v.comment_text or "", "reason": v.error_reason or "",
        "approved_at": v.approved_at or "", "completed_at": v.completed_at or "",
        "verify": v.verify_method or "",
    }
    if full:
        d["cands"] = [{"text": c.get("text", ""), "warnings": c.get("warnings", [])} for c in (v.candidates or [])]
        d["preview"] = (v.target_body or "")[:600]
    return d


class Api:
    def __init__(self, db, store, worker: Worker):
        self.db = db
        self.store = store
        self.w = worker
        self.last_sync = ""  # 노트북 깨비와 마지막으로 자동 연동한 때

    # ------------------------------------------------------------ 읽기
    def state(self) -> dict:
        s = self.store.get()
        w = self.w
        w.health()
        run = self.db.get_run(w.run_id) if w.run_id is not None else None
        wait = w.resume_in()
        busy = w.busy or (f"네이버가 잠깐 쉬어 달라고 해서 {wait}초 뒤에 이어서 해요" if wait and w.running else "")
        out = {
            "ok": True, "version": __version__,
            "server": {"running": w.running, "busy": busy, "resume_in": wait, "mode": "테스트" if s.test_mode else "실제",
                       "my_blog_id": s.my_blog_id or "", "has_key": bool(secrets_store.get_api_key()),
                       "collecting": any(j[0] == "collect" for j in w._jobs),
                       "laptop_sync": self.last_sync},
            "today": {"approved": self.db.approvals_today(), "limit": s.daily_comment_limit},
            "logs": [f"{t} {m}" for t, m in list(w.logs)[-40:]][::-1],
            "run": None, "stats": {}, "items": [], "queue": [], "done_recent": [],
        }
        if run is None:
            return out
        out["run"] = {"id": run["id"], "source": run["source_url"], "mode": "테스트" if run["is_test"] else "실제"}
        out["stats"] = self.db.stats(run["id"])
        items, queue = [], []
        for v in self.db.list_visits(run["id"]):
            if v.status in ("review", "approved", "generating", "analyzing", "error"):
                items.append(_visit_dict(v, full=True))
            elif v.status == "pending" and len(queue) < 30:
                queue.append({"id": v.id, "nick": v.nickname or "", "blog_id": v.blog_id})
        order = {"approved": 0, "review": 1, "analyzing": 2, "generating": 3, "error": 4}
        items.sort(key=lambda d: (order.get(d["status"], 9), d["id"]))
        out["items"] = items
        out["queue"] = queue
        cut = datetime.fromtimestamp(datetime.now().timestamp() - 1800).isoformat(timespec="seconds")
        out["done_recent"] = [{"id": v.id, "nick": v.nickname or ""} for v in self.db.list_visits(run["id"])
                              if v.status == "done" and (v.completed_at or "") >= cut]
        return out

    def runs(self) -> dict:
        rows = []
        for r in self.db.list_runs():
            rows.append({"id": r["id"], "source": r["source_url"], "mode": "테스트" if r["is_test"] else "실제",
                         "total": r["total"], "waiting": r["waiting"], "updated": r["updated_at"]})
        return {"ok": True, "runs": rows, "current": self.w.run_id}

    def records(self, keyword: str = "", status: str = "", include_test: bool = True, limit: int = 200) -> dict:
        rows = self.db.search_visits(keyword[:50], status if status in STATUS_LABELS else "", include_test)
        out = []
        for r in rows[:max(1, min(limit, 1000))]:
            out.append({
                "id": r["id"], "nick": r["nickname"] or "", "blog_id": "" if (r["blog_id"] or "").startswith("?") else r["blog_id"],
                "status": r["status"], "label": ("테스트 완료" if r["status"] == "done" and r["verify_method"] == "test"
                                                  else STATUS_LABELS.get(r["status"], r["status"])),
                "title": r["target_title"] or "", "post_url": r["target_url"] or "",
                "comment_text": r["comment_text"] or "", "reason": r["error_reason"] or "",
                "when": r["completed_at"] or r["updated_at"] or "", "test": bool(r["is_test"]),
            })
        return {"ok": True, "rows": out, "total": len(rows)}

    def usage(self) -> dict:
        s = self.store.get()
        return {"ok": True, "summary": self.db.usage_summary(), "by_model": self.db.usage_by_model(),
                "usd_krw": s.usd_krw}

    def settings(self) -> dict:
        s = self.store.get()
        key = secrets_store.get_api_key()
        return {
            "ok": True,
            "values": {k: getattr(s, k) for k in EDITABLE},
            "models": MODEL_CHOICES, "efforts": EFFORTS,
            "key": {"set": bool(key), "masked": secrets_store.mask(key),
                    "from_env": bool(os.environ.get("ANTHROPIC_API_KEY"))},
        }

    def export(self, fmt: str) -> tuple[bytes, str, str]:
        from ..export import export_csv, export_xlsx

        rows = self.db.search_visits("", "", True)
        stamp = datetime.now().strftime("%Y%m%d_%H%M")
        with tempfile.TemporaryDirectory() as d:
            if fmt == "xlsx":
                p = os.path.join(d, "x.xlsx")
                export_xlsx(rows, p)
                ctype, name = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", f"답방기록_{stamp}.xlsx"
            else:
                p = os.path.join(d, "x.csv")
                export_csv(rows, p)
                ctype, name = "text/csv; charset=utf-8", f"답방기록_{stamp}.csv"
            with open(p, "rb") as f:
                return f.read(), ctype, name

    # ------------------------------------------------------------ 동작
    def act(self, p: dict) -> dict:
        action = str(p.get("action") or "")
        fn = getattr(self, "_a_" + action, None) if action.isidentifier() else None
        if fn is None:
            return {"ok": False, "error": "알 수 없는 요청이에요."}
        return fn(p)

    def _visit(self, p, *statuses):
        try:
            vid = int(p.get("id"))
        except (TypeError, ValueError):
            return None, {"ok": False, "error": "항목을 찾을 수 없어요."}
        v = self.db.get_visit(vid)
        if v is None or (statuses and v.status not in statuses):
            return None, {"ok": False, "error": "이미 처리됐거나 상태가 바뀐 항목이에요. 화면을 새로고침할게요."}
        return v, None

    def _a_collect(self, p):
        e = self.w.collect(str(p.get("url") or "").strip())
        return {"ok": e is None, "error": e or ""}

    def _a_select_run(self, p):
        try:
            e = self.w.select_run(int(p.get("id")))
        except (TypeError, ValueError):
            e = "작업을 찾을 수 없어요."
        return {"ok": e is None, "error": e or ""}

    def _a_start(self, p):
        e = self.w.start_pipeline()
        wait = self.w.resume_in()
        msg = (f"분석을 시작했어요. 네이버가 잠깐 쉬어 달라고 해서 {wait}초 뒤부터 읽어요." if wait
               else "분석을 시작했어요! 화면을 꺼도 서버가 계속해요.")
        return {"ok": e is None, "error": e or "", "msg": "" if e else msg}

    def _a_pause(self, p):
        self.w.pause()
        return {"ok": True}

    def _a_approve(self, p):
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
            self.w.log(f"[테스트] {v.nickname}님 댓글을 승인했어요(실제 등록 안 함, 기록만 저장).")
            return {"ok": True, "test": True}
        chk = check_comment(text, self.db.recent_comments(s.recent_compare_count), s.similarity_threshold)
        hard = list(chk.hard)
        if text.startswith("[모의]"):
            hard.append("모의 댓글이에요(실제 AI 아님)")
        if hard and not p.get("force"):
            return {"ok": False, "confirm": hard}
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
        self.w.verify_soon(v.id)
        self.w.log(f"📱 {v.nickname}님 댓글을 승인했어요. 네이버에서 등록하면 서버가 알아서 확인해요.")
        return {"ok": True, "url": urls.comment_list_url(v.blog_id, v.target_log_no),
                "post_url": urls.mobile_post_url(v.blog_id, v.target_log_no)}

    def _a_unapprove(self, p):
        v, err = self._visit(p, "approved")
        if err:
            return err
        self.db.update_visit(v.id, status="review", comment_text=None, approved_at=None)
        self.w.log(f"{v.nickname}님 승인을 취소했어요.")
        return {"ok": True}

    def _a_verify(self, p):
        v, err = self._visit(p, "approved")
        if err:
            return err
        ok = self.w.check_registered(v.id)
        if ok:
            return {"ok": True, "done": True}
        return {"ok": True, "done": False,
                "msg": "아직 네이버 댓글 목록에 안 보여요. 등록을 눌렀다면 잠시 뒤 자동으로 확인돼요."}

    def _a_verify_all(self, p):
        return {"ok": True, "done": self.w.verify_all_now()}

    def _a_delete_run(self, p):
        try:
            rid = int(p.get("id"))
        except (TypeError, ValueError):
            return {"ok": False, "error": "작업을 찾을 수 없어요."}
        run = self.db.get_run(rid)
        if run is None:
            return {"ok": False, "error": "작업을 찾을 수 없어요."}
        if any(j[0] == "collect" for j in self.w._jobs) and self.w.run_id == rid:
            return {"ok": False, "error": "댓글 작성자를 불러오는 중이에요. 끝난 뒤에 지워 주세요."}
        self._forget_runs([rid])
        self.db.delete_run(rid)
        self.w.log(f"🗑 작업을 지웠어요: {run['source_url']} (같은 주소로 처음부터 다시 할 수 있어요)")
        return {"ok": True}

    def _forget_runs(self, ids):
        """지우는 작업을 분석하던 중이면 멈추고 손을 뗀다."""
        if self.w.run_id in ids:
            self.w.pause()
            self.w.run_id = None

    # ------------------------------------------------------------ 노트북 자동 연동
    def sync(self, payload: dict) -> dict:
        push = payload.get("push") or {}
        if not isinstance(push, dict):
            return {"ok": False, "error": "요청 형식이 잘못됐어요."}
        # 노트북에서 지운 작업을 서버가 분석 중이면 먼저 멈춤
        gone = []
        for t in push.get("tombstones") or ():
            k = str(t.get("key") or "")
            if "|" in k and self.w.run_id is not None:
                run = self.db.get_run(self.w.run_id)
                if run and f"{int(run['is_test'] or 0)}|{run['source_url']}" == k and (run["created_at"] or "") <= str(t.get("deleted_at") or ""):
                    gone.append(self.w.run_id)
        self._forget_runs(gone)
        res = sync_mod.apply(self.db, push, protect_in_progress=False)
        self._forget_runs(res["deleted_run_ids"])
        try:
            since_usage = int(payload.get("since_usage") or 0)
        except (TypeError, ValueError):
            since_usage = 0
        pull = sync_mod.collect(self.db, str(payload.get("since") or ""), since_usage, extra=res["rejected"])
        self.last_sync = datetime.now().strftime("%m/%d %H:%M")
        if res["applied"] or res["runs"] or res["deleted_run_ids"]:
            self.w.log(f"💻 노트북과 연동했어요: 이웃 {res['applied']}명 갱신"
                       + (f", 새 작업 {res['runs']}개" if res["runs"] else "")
                       + (f", 지운 작업 {len(res['deleted_run_ids'])}개" if res["deleted_run_ids"] else "") + ".")
        return {"ok": True, "applied": res["applied"], "pull": pull}

    def _a_regen(self, p):
        v, err = self._visit(p, "review", "error")
        if err:
            return err
        e = self.w.regenerate(v.id)
        return {"ok": e is None, "error": e or ""}

    def _a_reanalyze(self, p):
        v, err = self._visit(p, "skipped", "error", "review")
        if err:
            return err
        e = self.w.reanalyze(v.id)
        return {"ok": e is None, "error": e or ""}

    def _a_skip(self, p):
        v, err = self._visit(p, "pending", "analyzing", "generating", "review", "error", "approved")
        if err:
            return err
        self.w.skip(v.id)
        self.w.log(f"{v.nickname}님을 건너뛰었어요.")
        return {"ok": True}

    def _a_mark_done(self, p):
        """네이버 목록에서 확인이 안 될 때(내 블로그 아이디가 다르게 보이는 등) 사용자가 직접 확인했다고 표시."""
        v, err = self._visit(p, "approved")
        if err:
            return err
        self.db.update_visit(v.id, status="done", completed_at=now(), verify_method="user", target_body=None)
        self.w.log(f"{v.nickname}님 답방을 직접 확인함으로 표시했어요.")
        return {"ok": True}

    def _a_settings(self, p):
        vals = p.get("values")
        if not isinstance(vals, dict):
            return {"ok": False, "error": "요청 형식이 잘못됐어요."}
        changes = {}
        for k, raw in vals.items():
            if k not in EDITABLE:
                continue
            typ, lo, hi = EDITABLE[k]
            try:
                if typ is bool:
                    val = bool(raw)
                elif typ is str:
                    val = str(raw).strip() if k != "style_rules" and k != "style_examples" else str(raw)
                    if len(val) > hi:
                        return {"ok": False, "error": f"'{k}' 값이 너무 길어요."}
                else:
                    val = typ(raw)
                    if not (lo <= val <= hi):
                        return {"ok": False, "error": f"'{k}' 값은 {lo}~{hi} 사이로 적어 주세요."}
            except (TypeError, ValueError):
                return {"ok": False, "error": f"'{k}' 값이 올바르지 않아요."}
            changes[k] = val
        if "my_blog_id" in changes:
            bid = changes["my_blog_id"]
            bid = urls.blog_id_from_text(bid) or bid
            if bid and not urls.is_valid_blog_id(bid):
                return {"ok": False, "error": "블로그 아이디는 blog.naver.com/ 뒤에 오는 영문·숫자예요."}
            changes["my_blog_id"] = bid
        if "model" in changes and changes["model"] not in {m for m, _ in MODEL_CHOICES}:
            return {"ok": False, "error": "모델을 목록에서 골라 주세요."}
        if "effort" in changes and changes["effort"] not in EFFORTS:
            return {"ok": False, "error": "생각 정도를 목록에서 골라 주세요."}
        if changes.get("min_delay_sec", 0) > changes.get("max_delay_sec", 1e9):
            changes["max_delay_sec"] = changes["min_delay_sec"]
        self.store.update(**changes)
        return {"ok": True}

    def _a_set_key(self, p):
        key = str(p.get("key") or "").strip()
        if not key.startswith("sk-ant-") or len(key) < 30 or len(key) > 300:
            return {"ok": False, "error": "Anthropic API 키는 sk-ant- 로 시작해요. 다시 확인해 주세요."}
        secrets_store.set_api_key(key)
        self.w.log("AI API 키를 저장했어요(서버 안에만 저장, 화면에는 가려서 보여요).")
        return {"ok": True}

    def _a_delete_key(self, p):
        secrets_store.delete_api_key()
        return {"ok": True, "from_env": bool(os.environ.get("ANTHROPIC_API_KEY"))}

    # ------------------------------------------------------------ 노트북 기록 가져오기
    def import_laptop(self, db_bytes: bytes, settings_json: str = "", api_key: str = "") -> dict:
        """노트북 프로그램의 기록(DB 파일)과 설정을 서버로 합친다. 이미 있는 건 그대로 두고 새 것만 더한다."""
        if not db_bytes.startswith(b"SQLite format 3\x00"):
            return {"ok": False, "error": "노트북 기록 파일이 아니에요."}
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "laptop.sqlite3")
            with open(path, "wb") as f:
                f.write(db_bytes)
            src = sqlite3.connect(path)
            src.row_factory = sqlite3.Row
            try:
                res = self._merge(src)
            finally:
                src.close()
        if settings_json:
            try:
                raw = json.loads(settings_json)
                known = {f.name for f in fields(Settings)}
                ch = {k: raw[k] for k in IMPORT_SETTINGS if k in raw and k in known and not (k == "my_blog_id" and not raw[k])}
                if ch:
                    self.store.update(**ch)
                    res["settings"] = len(ch)
            except (ValueError, TypeError):
                pass
        if api_key:
            r = self._a_set_key({"key": api_key})
            res["key"] = bool(r.get("ok"))
        self.w.log(f"💻 노트북 기록을 가져왔어요: 작업 {res['runs']}개, 이웃 {res['visits']}명 추가, {res['updated']}명 갱신.")
        return {"ok": True, **res}

    def _merge(self, src) -> dict:
        cols = [r[1] for r in src.execute("PRAGMA table_info(visits)")]
        keep = [c for c in ("nickname", "blog_id", "blog_url", "target_title", "target_url", "target_log_no",
                            "target_body", "candidates", "comment_text", "status", "error_reason", "verify_method",
                            "approved_at", "completed_at", "created_at", "updated_at") if c in cols]
        runs = visits = updated = 0
        rank = {"done": 5, "approved": 4, "review": 3, "error": 2, "skipped": 1, "pending": 0, "analyzing": 0,
                "generating": 0}
        db = self.db
        with db._lock:
            conn = db.conn
            try:
                for r in src.execute("SELECT * FROM runs"):
                    row = conn.execute("SELECT id FROM runs WHERE source_url=? AND is_test=?",
                                       (r["source_url"], r["is_test"])).fetchone()
                    if row:
                        rid = row["id"]
                    else:
                        cur = conn.execute("INSERT INTO runs(source_url, my_blog_id, is_test, created_at, updated_at)"
                                           " VALUES(?,?,?,?,?)", (r["source_url"], r["my_blog_id"], r["is_test"],
                                                                  r["created_at"], r["updated_at"]))
                        rid = cur.lastrowid
                        runs += 1
                    for v in src.execute(f"SELECT {', '.join(keep)} FROM visits WHERE run_id=?", (r["id"],)):
                        d = dict(v)
                        if d.get("status") in ("analyzing", "generating"):
                            d["status"] = "pending"
                        mine = conn.execute("SELECT id, status FROM visits WHERE run_id=? AND blog_id=?",
                                            (rid, d["blog_id"])).fetchone()
                        if mine is None:
                            conn.execute(f"INSERT INTO visits(run_id, {', '.join(d)}) VALUES(?{', ?' * len(d)})",
                                         (rid, *d.values()))
                            visits += 1
                        elif rank.get(d.get("status"), 0) > rank.get(mine["status"], 0):
                            sets = ", ".join(f"{k}=?" for k in d if k != "blog_id")
                            conn.execute(f"UPDATE visits SET {sets} WHERE id=?",
                                         (*[d[k] for k in d if k != "blog_id"], mine["id"]))
                            updated += 1
                ucols = [r[1] for r in src.execute("PRAGMA table_info(ai_usage)")]
                if ucols:
                    for u in src.execute("SELECT ts, model, input_tokens, output_tokens, cache_read_tokens,"
                                         " cache_write_tokens, cost_usd FROM ai_usage"):
                        dup = conn.execute("SELECT 1 FROM ai_usage WHERE ts=? AND model IS ? AND input_tokens IS ?"
                                           " AND output_tokens IS ?", (u[0], u[1], u[2], u[3])).fetchone()
                        if not dup:
                            conn.execute("INSERT INTO ai_usage(ts, model, input_tokens, output_tokens, cache_read_tokens,"
                                         " cache_write_tokens, cost_usd, visit_id) VALUES(?,?,?,?,?,?,?,NULL)", tuple(u))
                conn.commit()
            except Exception:
                conn.rollback()
                raise
        return {"runs": runs, "visits": visits, "updated": updated}


def backup_bytes(db) -> bytes:
    """서버 기록 전체를 SQLite 파일 하나로(휴대폰에서 백업 내려받기)."""
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "b.sqlite3")
        dst = sqlite3.connect(p)
        with db._lock:
            db.conn.backup(dst)
        dst.close()
        with open(p, "rb") as f:
            return f.read()

