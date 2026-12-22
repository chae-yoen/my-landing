"""SQLite 답방 기록 저장소.

프로그램을 껐다 켜도 기록이 유지되고, 미완료 작업부터 이어서 진행할 수 있다.
"""
from __future__ import annotations

import json
import sqlite3
import threading
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

# 상태값 → 화면 표시 이름
STATUS_LABELS = {
    "pending": "대기",
    "analyzing": "분석 중",
    "generating": "AI 생성 중",
    "review": "검토 대기",
    "approved": "등록 확인 대기",
    "done": "답방 완료",
    "skipped": "건너뜀",
    "error": "오류",
}
WAITING_STATUSES = ("pending", "analyzing", "generating", "review", "approved")

SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_url TEXT NOT NULL,
    my_blog_id TEXT,
    is_test INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(source_url, is_test)
);
CREATE TABLE IF NOT EXISTS visits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL REFERENCES runs(id),
    nickname TEXT,
    blog_id TEXT NOT NULL,
    blog_url TEXT,
    target_title TEXT,
    target_url TEXT,
    target_log_no TEXT,
    target_body TEXT,
    candidates TEXT,
    comment_text TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    error_reason TEXT,
    verify_method TEXT,
    approved_at TEXT,
    completed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(run_id, blog_id)
);
CREATE INDEX IF NOT EXISTS idx_visits_target ON visits(target_url, status);
CREATE TABLE IF NOT EXISTS ai_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    model TEXT,
    input_tokens INTEGER,
    output_tokens INTEGER,
    cache_read_tokens INTEGER,
    cache_write_tokens INTEGER,
    cost_usd REAL,
    visit_id INTEGER
);
CREATE TABLE IF NOT EXISTS tombstones (
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    deleted_at TEXT NOT NULL,
    PRIMARY KEY(kind, key)
);
"""


def run_key(source_url: str, is_test) -> str:
    """작업을 노트북·서버 어디서나 똑같이 가리키는 이름(작업 번호는 기기마다 달라서)."""
    return f"{int(is_test or 0)}|{source_url}"


def now() -> str:
    return datetime.now().isoformat(timespec="seconds")


@dataclass
class Visit:
    id: int
    run_id: int
    nickname: str
    blog_id: str
    blog_url: str
    target_title: str | None
    target_url: str | None
    target_log_no: str | None
    target_body: str | None
    candidates: list
    comment_text: str | None
    status: str
    error_reason: str | None
    verify_method: str | None
    approved_at: str | None
    completed_at: str | None
    created_at: str
    updated_at: str
    is_test: bool = False

    @property
    def status_label(self) -> str:
        if self.status == "done" and self.verify_method == "test":
            return "테스트 완료"
        return STATUS_LABELS.get(self.status, self.status)


class Database:
    def __init__(self, path: Path):
        self.path = Path(path)
        self._lock = threading.RLock()
        self.conn = sqlite3.connect(str(self.path), check_same_thread=False, timeout=30)
        self.conn.row_factory = sqlite3.Row
        with self._lock:
            self.conn.execute("PRAGMA journal_mode=WAL")
            # WAL 에서는 NORMAL 이어도 안전(전원이 꺼져도 DB가 깨지지 않음)하고, 저장할 때마다 디스크를
            # 기다리지 않아 윈도우에서 훨씬 빠르다(이웃 수백 명 추가·상태 갱신)
            self.conn.execute("PRAGMA synchronous=NORMAL")
            self.conn.execute("PRAGMA foreign_keys=ON")
            self.conn.executescript(SCHEMA)
            self.conn.commit()

    def close(self):
        with self._lock:
            self.conn.close()

    def _exec(self, sql: str, params=()):
        with self._lock:
            cur = self.conn.execute(sql, params)
            self.conn.commit()
            return cur

    def _all(self, sql: str, params=()):
        with self._lock:
            return self.conn.execute(sql, params).fetchall()

    def _one(self, sql: str, params=()):
        with self._lock:
            return self.conn.execute(sql, params).fetchone()

    # ---------------- runs ----------------
    def get_or_create_run(self, source_url: str, my_blog_id: str, is_test: bool) -> int:
        row = self._one("SELECT id FROM runs WHERE source_url=? AND is_test=?", (source_url, int(is_test)))
        if row:
            self._exec("UPDATE runs SET updated_at=?, my_blog_id=? WHERE id=?", (now(), my_blog_id, row["id"]))
            return row["id"]
        cur = self._exec(
            "INSERT INTO runs(source_url, my_blog_id, is_test, created_at, updated_at) VALUES(?,?,?,?,?)",
            (source_url, my_blog_id, int(is_test), now(), now()),
        )
        return cur.lastrowid

    def get_run(self, run_id: int):
        return self._one("SELECT * FROM runs WHERE id=?", (run_id,))

    def list_runs(self):
        return self._all(
            """SELECT r.*,
                 (SELECT COUNT(*) FROM visits v WHERE v.run_id=r.id) AS total,
                 (SELECT COUNT(*) FROM visits v WHERE v.run_id=r.id AND v.status IN
                    ('pending','analyzing','generating','review','approved')) AS waiting
               FROM runs r ORDER BY r.updated_at DESC"""
        )

    def delete_run(self, run_id: int) -> bool:
        """작업과 그 이웃 기록을 지운다. 노트북·서버 자동 연동 때 다른 쪽에서도 지워지게 '지운 표시'를 남긴다."""
        with self._lock:
            row = self.conn.execute("SELECT source_url, is_test FROM runs WHERE id=?", (run_id,)).fetchone()
            if not row:
                return False
            try:
                self.conn.execute("UPDATE ai_usage SET visit_id=NULL WHERE visit_id IN (SELECT id FROM visits WHERE run_id=?)",
                                  (run_id,))
                self.conn.execute("DELETE FROM visits WHERE run_id=?", (run_id,))
                self.conn.execute("DELETE FROM runs WHERE id=?", (run_id,))
                self.conn.execute(
                    "INSERT INTO tombstones(kind, key, deleted_at) VALUES('run', ?, ?)"
                    " ON CONFLICT(kind, key) DO UPDATE SET deleted_at=excluded.deleted_at",
                    (run_key(row["source_url"], row["is_test"]), now()))
                self.conn.commit()
            except Exception:
                self.conn.rollback()
                raise
            return True

    def touch_run(self, run_id: int):
        self._exec("UPDATE runs SET updated_at=? WHERE id=?", (now(), run_id))

    # ---------------- visits ----------------
    def add_visit(self, run_id: int, nickname: str, blog_id: str, blog_url: str,
                  status: str = "pending", reason: str | None = None) -> bool:
        """새로 추가되면 True, 이미 있으면 False (닉네임만 갱신)."""
        try:
            self._exec(
                """INSERT INTO visits(run_id, nickname, blog_id, blog_url, status, error_reason, created_at, updated_at)
                   VALUES(?,?,?,?,?,?,?,?)""",
                (run_id, nickname, blog_id, blog_url, status, reason, now(), now()),
            )
            return True
        except sqlite3.IntegrityError:
            if nickname:
                self._exec("UPDATE visits SET nickname=? WHERE run_id=? AND blog_id=?", (nickname, run_id, blog_id))
            return False

    def add_visits(self, run_id: int, rows: list[tuple]) -> tuple[int, int]:
        """이웃 여러 명을 한 번에 추가(한 번만 저장해서 빠름). rows: (nickname, blog_id, blog_url, status, reason)
        반환: (새로 추가된 '대기' 수, 새로 추가된 '건너뜀' 수)"""
        added = skipped = 0
        t = now()
        with self._lock:
            try:
                for nick, bid, url, status, reason in rows:
                    cur = self.conn.execute(
                        """INSERT OR IGNORE INTO visits(run_id, nickname, blog_id, blog_url, status, error_reason,
                           created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)""",
                        (run_id, nick, bid, url, status, reason, t, t),
                    )
                    if cur.rowcount:
                        if status == "skipped":
                            skipped += 1
                        else:
                            added += 1
                    elif nick:
                        self.conn.execute("UPDATE visits SET nickname=? WHERE run_id=? AND blog_id=?", (nick, run_id, bid))
                self.conn.commit()
            except Exception:
                self.conn.rollback()
                raise
        return added, skipped

    def set_status_where(self, run_id: int, blog_ids, from_status: str, to_status: str,
                         reason: str | None, only_reason: str | None = None) -> int:
        """여러 이웃의 상태를 한 번에 바꾼다(지금 from_status 인 것만, only_reason 이 있으면 그 사유인 것만)."""
        n = 0
        t = now()
        with self._lock:
            for bid in blog_ids:
                q = "UPDATE visits SET status=?, error_reason=?, updated_at=? WHERE run_id=? AND blog_id=? AND status=?"
                args = [to_status, reason, t, run_id, bid, from_status]
                if only_reason is not None:
                    q += " AND error_reason=?"
                    args.append(only_reason)
                n += self.conn.execute(q, args).rowcount
            self.conn.commit()
        return n

    def _row_to_visit(self, row) -> Visit:
        d = dict(row)
        is_test = bool(d.pop("is_test", 0))
        d["candidates"] = json.loads(d["candidates"]) if d.get("candidates") else []
        return Visit(**d, is_test=is_test)

    _VISIT_SELECT = "SELECT v.*, r.is_test AS is_test FROM visits v JOIN runs r ON r.id=v.run_id"

    def get_visit(self, visit_id: int) -> Visit | None:
        row = self._one(self._VISIT_SELECT + " WHERE v.id=?", (visit_id,))
        return self._row_to_visit(row) if row else None

    def list_visits(self, run_id: int) -> list[Visit]:
        return [self._row_to_visit(r) for r in self._all(self._VISIT_SELECT + " WHERE v.run_id=? ORDER BY v.id", (run_id,))]

    def search_visits(self, keyword: str = "", status: str = "", include_test: bool = True) -> list[dict]:
        sql = """SELECT v.*, r.source_url, r.is_test FROM visits v JOIN runs r ON r.id=v.run_id WHERE 1=1"""
        params: list = []
        if keyword:
            sql += " AND (v.nickname LIKE ? OR v.blog_id LIKE ? OR v.target_title LIKE ? OR v.comment_text LIKE ?)"
            params += [f"%{keyword}%"] * 4
        if status:
            sql += " AND v.status=?"
            params.append(status)
        if not include_test:
            sql += " AND r.is_test=0"
        sql += " ORDER BY COALESCE(v.completed_at, v.updated_at) DESC"
        return [dict(r) for r in self._all(sql, params)]

    def update_visit(self, visit_id: int, **fields):
        if "candidates" in fields and not isinstance(fields["candidates"], (str, type(None))):
            fields["candidates"] = json.dumps(fields["candidates"], ensure_ascii=False)
        fields["updated_at"] = now()
        cols = ", ".join(f"{k}=?" for k in fields)
        self._exec(f"UPDATE visits SET {cols} WHERE id=?", (*fields.values(), visit_id))

    def next_pending(self, run_id: int) -> Visit | None:
        row = self._one(self._VISIT_SELECT + " WHERE v.run_id=? AND v.status='pending' ORDER BY v.id LIMIT 1", (run_id,))
        return self._row_to_visit(row) if row else None

    def pending_visits(self, run_id: int, limit: int = 6) -> list[Visit]:
        rows = self._all(self._VISIT_SELECT + " WHERE v.run_id=? AND v.status='pending' ORDER BY v.id LIMIT ?",
                         (run_id, limit))
        return [self._row_to_visit(r) for r in rows]

    def reset_interrupted(self) -> int:
        """비정상 종료로 '분석 중/생성 중'에 멈춘 작업을 '대기'로 되돌린다."""
        cur = self._exec(
            "UPDATE visits SET status='pending', updated_at=? WHERE status IN ('analyzing','generating')", (now(),)
        )
        return cur.rowcount

    def reset_stuck(self, keep: set | None = None) -> int:
        """[새로고침]: '분석 중/생성 중'에 멈춘 이웃을 '대기'로 (지금 AI 가 만드는 중인 이웃은 제외)."""
        rows = self._all("SELECT id FROM visits WHERE status IN ('analyzing','generating')")
        ids = [r["id"] for r in rows if r["id"] not in (keep or set())]
        for vid in ids:
            self._exec("UPDATE visits SET status='pending', updated_at=? WHERE id=? AND status IN ('analyzing','generating')",
                       (now(), vid))
        return len(ids)

    def stats(self, run_id: int) -> dict:
        rows = self._all("SELECT status, COUNT(*) c FROM visits WHERE run_id=? GROUP BY status", (run_id,))
        by = {r["status"]: r["c"] for r in rows}
        total = sum(by.values())
        return {
            "total": total,
            "done": by.get("done", 0),
            "waiting": sum(by.get(s, 0) for s in WAITING_STATUSES),
            "review": by.get("review", 0),
            "skipped": by.get("skipped", 0),
            "error": by.get("error", 0),
        }

    # ---------------- 중복 방지 ----------------
    def target_already_done(self, target_url: str, exclude_visit: int | None = None) -> bool:
        row = self._one(
            """SELECT 1 FROM visits v JOIN runs r ON r.id=v.run_id
               WHERE v.target_url=? AND v.status IN ('done','approved') AND r.is_test=0 AND v.id != ? LIMIT 1""",
            (target_url, exclude_visit or -1),
        )
        return row is not None

    def recent_comments(self, limit: int = 30) -> list[str]:
        rows = self._all(
            """SELECT comment_text FROM visits WHERE comment_text IS NOT NULL AND comment_text != ''
               AND status IN ('done','approved') ORDER BY COALESCE(completed_at, approved_at, updated_at) DESC LIMIT ?""",
            (limit,),
        )
        return [r["comment_text"] for r in rows]

    def approvals_today(self) -> int:
        today = datetime.now().date().isoformat()
        row = self._one(
            """SELECT COUNT(*) c FROM visits v JOIN runs r ON r.id=v.run_id
               WHERE r.is_test=0 AND v.approved_at >= ?""",
            (today,),
        )
        return row["c"]

    def approved_unconfirmed(self) -> list[tuple[int, str]]:
        """승인했지만 아직 등록 확인이 안 된 항목 (테스트 모드 제외)."""
        rows = self._all(
            """SELECT v.id, v.approved_at FROM visits v JOIN runs r ON r.id=v.run_id
               WHERE v.status='approved' AND r.is_test != 1 ORDER BY v.id"""
        )
        return [(r["id"], r["approved_at"] or "") for r in rows]

    def review_unconfirmed(self) -> list[int]:
        """'검토 대기' 중인 실제 답방 대상 (테스트 모드 제외) — 직접 댓글을 달았는지 가끔 확인할 대상."""
        rows = self._all(
            """SELECT v.id FROM visits v JOIN runs r ON r.id=v.run_id
               WHERE v.status='review' AND r.is_test != 1 AND v.target_log_no IS NOT NULL ORDER BY v.id"""
        )
        return [r["id"] for r in rows]

    def review_ids(self, run_id: int) -> list[int]:
        rows = self._all("SELECT id FROM visits WHERE run_id=? AND status='review' AND target_log_no IS NOT NULL ORDER BY id",
                         (run_id,))
        return [r["id"] for r in rows]

    def last_approval_time(self) -> datetime | None:
        row = self._one(
            """SELECT MAX(v.approved_at) t FROM visits v JOIN runs r ON r.id=v.run_id WHERE r.is_test=0"""
        )
        if row and row["t"]:
            return datetime.fromisoformat(row["t"])
        return None

    # ---------------- AI 사용량 ----------------
    def add_usage(self, u, visit_id: int | None):
        self._exec(
            """INSERT INTO ai_usage(ts, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, visit_id)
               VALUES(?,?,?,?,?,?,?,?)""",
            (now(), u.model, u.input_tokens, u.output_tokens, u.cache_read_tokens, u.cache_write_tokens, u.cost_usd, visit_id),
        )

    def usage_summary(self) -> dict:
        today = datetime.now().date().isoformat()
        month = today[:7]

        def agg(where: str, params=()):
            r = self._one(
                f"""SELECT COUNT(*) calls, COALESCE(SUM(input_tokens),0) inp, COALESCE(SUM(output_tokens),0) outp,
                    COALESCE(SUM(cost_usd),0) cost FROM ai_usage {where}""",
                params,
            )
            return dict(r)

        return {
            "today": agg("WHERE ts >= ?", (today,)),
            "month": agg("WHERE substr(ts,1,7) = ?", (month,)),
            "total": agg(""),
        }

    def usage_by_model(self):
        return [dict(r) for r in self._all(
            """SELECT model, COUNT(*) calls, SUM(input_tokens) inp, SUM(output_tokens) outp, SUM(cost_usd) cost
               FROM ai_usage GROUP BY model ORDER BY cost DESC"""
        )]
