"""노트북 깨비 ↔ 내 서버판 자동 연동.

노트북 프로그램이 몇십 초마다 내 서버에 '바뀐 기록'을 보내고, 서버에서 바뀐 기록을 받아 와요.
그래서 노트북에서 하던 작업을 휴대폰(서버)에서, 휴대폰에서 하던 작업을 다시 노트북에서 이어 할 수 있어요.

- 주고받는 것: 작업 목록, 이웃 기록(상태·AI 댓글·내 댓글·건너뛴 이유), AI 사용량, 지운 작업 표시.
- 주고받지 않는 것: 네이버 로그인 정보, AI API 키, 서버 비밀번호(노트북 보안 저장소에만 있음).
- 같은 이웃을 두 곳에서 바꿨으면 나중에 바꾼 쪽을 남겨요. 단, '답방 완료'는 되돌리지 않아요.
- 분석·AI 생성 중인 이웃은 다른 쪽에 없을 때만 '대기'로 알려 주고, 결과는 끝난 뒤에 주고받아요(반쯤 된 상태가 덮어쓰지 않게).
- 작업을 지우면 '지운 표시'를 남겨서 다른 쪽에서도 지워져요. 지운 뒤 같은 주소로 새로 만든 작업은 남아요.
"""
from __future__ import annotations

import http.cookiejar
import json
import os
import threading
import urllib.error
import urllib.request
from datetime import datetime, timedelta

from .db import run_key

FIELDS = ("nickname", "blog_url", "target_title", "target_url", "target_log_no", "target_body", "candidates",
          "comment_text", "status", "error_reason", "verify_method", "approved_at", "completed_at",
          "created_at", "updated_at")
CONTENT = tuple(f for f in FIELDS if f not in ("created_at", "updated_at"))
IN_PROGRESS = ("analyzing", "generating")
USAGE = ("ts", "model", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "cost_usd")


def _cursor() -> str:
    # 같은 초에 바뀐 것을 놓치지 않게 조금 앞에서부터(겹쳐 받아도 결과는 같아요)
    return (datetime.now() - timedelta(seconds=3)).isoformat(timespec="seconds")


def collect(db, since: str = "", since_usage: int = 0, extra=()) -> dict:
    """since(이 기기 시계) 이후에 바뀐 기록을 모은다. extra: 꼭 같이 보낼 (작업 이름, 블로그 아이디)."""
    cursor = _cursor()
    with db._lock:
        c = db.conn
        runs, key_of = [], {}
        for r in c.execute("SELECT * FROM runs"):
            k = run_key(r["source_url"], r["is_test"])
            key_of[r["id"]] = k
            runs.append({"key": k, "source_url": r["source_url"], "is_test": int(r["is_test"] or 0),
                         "my_blog_id": r["my_blog_id"] or "", "created_at": r["created_at"], "updated_at": r["updated_at"]})
        cols = ", ".join(FIELDS)
        q = f"SELECT run_id, blog_id, {cols} FROM visits WHERE 1=1"
        rows = c.execute(q + " AND updated_at >= ?", (since,)).fetchall() if since else c.execute(q).fetchall()
        seen = set()
        visits = []
        for v in rows:
            k = key_of.get(v["run_id"])
            if k:
                seen.add((k, v["blog_id"]))
                visits.append({"run": k, "blog_id": v["blog_id"], **{f: v[f] for f in FIELDS}})
        id_of = {k: i for i, k in key_of.items()}
        for k, bid in extra or ():
            if (k, bid) in seen or k not in id_of:
                continue
            v = c.execute(q + " AND run_id=? AND blog_id=?", (id_of[k], bid)).fetchone()
            if v:
                visits.append({"run": k, "blog_id": v["blog_id"], **{f: v[f] for f in FIELDS}})
        usage = [dict(u) for u in c.execute(f"SELECT id, {', '.join(USAGE)} FROM ai_usage WHERE id > ? ORDER BY id",
                                            (int(since_usage or 0),))]
        tq = "SELECT key, deleted_at FROM tombstones WHERE kind='run'"
        tombs = [dict(t) for t in (c.execute(tq + " AND deleted_at >= ?", (since,)) if since else c.execute(tq))]
    return {"cursor": cursor, "usage_cursor": max([int(since_usage or 0)] + [u["id"] for u in usage]),
            "runs": runs, "visits": visits, "usage": [{k: u[k] for k in USAGE} for u in usage], "tombstones": tombs}


def apply(db, data: dict, protect_in_progress: bool = False) -> dict:
    """다른 쪽에서 받은 기록을 합친다.

    protect_in_progress: 이 기기에서 분석·생성 중인 이웃은 건드리지 않음(노트북 프로그램은 중간 상태를 다시 확인하지 않아서).
    반환: applied(바뀐 이웃 수), runs(새 작업 수), deleted_run_ids, rejected[(작업 이름, 블로그 아이디)] — 이쪽 것이 더 새로워서
    받지 않은 것(보낸 쪽에 이쪽 것을 돌려줘 맞추게).
    """
    applied = new_runs = 0
    deleted, rejected = [], []
    with db._lock:
        c = db.conn
        try:
            # 1) 지운 작업
            for t in data.get("tombstones") or ():
                k, at = str(t.get("key") or ""), str(t.get("deleted_at") or "")
                if "|" not in k or not at:
                    continue
                c.execute("INSERT INTO tombstones(kind, key, deleted_at) VALUES('run', ?, ?) ON CONFLICT(kind, key)"
                          " DO UPDATE SET deleted_at=MAX(deleted_at, excluded.deleted_at)", (k, at))
                test, src = k.split("|", 1)
                r = c.execute("SELECT id, created_at FROM runs WHERE source_url=? AND is_test=?", (src, int(test))).fetchone()
                if r and (r["created_at"] or "") <= at:
                    c.execute("UPDATE ai_usage SET visit_id=NULL WHERE visit_id IN (SELECT id FROM visits WHERE run_id=?)",
                              (r["id"],))
                    c.execute("DELETE FROM visits WHERE run_id=?", (r["id"],))
                    c.execute("DELETE FROM runs WHERE id=?", (r["id"],))
                    deleted.append(r["id"])
            tomb = {t["key"]: t["deleted_at"] for t in c.execute("SELECT key, deleted_at FROM tombstones WHERE kind='run'")}

            # 2) 작업
            rid_of: dict[str, int] = {}
            for r in data.get("runs") or ():
                src, test = str(r.get("source_url") or ""), int(r.get("is_test") or 0)
                if not src:
                    continue
                k = run_key(src, test)
                if k in tomb and (r.get("created_at") or "") <= tomb[k]:
                    continue  # 지운 작업(지우기 전에 만든 것)은 되살리지 않음
                row = c.execute("SELECT id, my_blog_id FROM runs WHERE source_url=? AND is_test=?", (src, test)).fetchone()
                if row:
                    rid_of[k] = row["id"]
                    if not row["my_blog_id"] and r.get("my_blog_id"):
                        c.execute("UPDATE runs SET my_blog_id=? WHERE id=?", (r["my_blog_id"], row["id"]))
                else:
                    cur = c.execute("INSERT INTO runs(source_url, my_blog_id, is_test, created_at, updated_at)"
                                    " VALUES(?,?,?,?,?)", (src, r.get("my_blog_id") or "", test,
                                                           r.get("created_at") or r.get("updated_at"), r.get("updated_at")))
                    rid_of[k] = cur.lastrowid
                    new_runs += 1

            # 3) 이웃 기록
            for v in data.get("visits") or ():
                k, bid = str(v.get("run") or ""), str(v.get("blog_id") or "")
                rid = rid_of.get(k)
                if not rid or not bid:
                    continue
                if k in tomb and (v.get("created_at") or "") <= tomb[k]:
                    continue
                d = {f: v.get(f) for f in FIELDS}
                wip = d["status"] in IN_PROGRESS  # 저쪽에서 분석·생성 중: 이쪽에 없을 때만 '대기'로 더하고, 있으면 그대로
                if wip:
                    d["status"] = "pending"
                if not d["updated_at"]:
                    continue
                d["created_at"] = d["created_at"] or d["updated_at"]
                mine = c.execute(f"SELECT id, {', '.join(FIELDS)} FROM visits WHERE run_id=? AND blog_id=?",
                                 (rid, bid)).fetchone()
                if mine is None:
                    c.execute(f"INSERT INTO visits(run_id, blog_id, {', '.join(FIELDS)}) VALUES(?, ?{', ?' * len(FIELDS)})",
                              (rid, bid, *[d[f] for f in FIELDS]))
                    applied += 1
                    continue
                if wip:
                    continue
                if all((mine[f] or None) == (d[f] or None) for f in CONTENT):
                    continue  # 내용이 같으면 그대로
                if protect_in_progress and mine["status"] in IN_PROGRESS:
                    continue  # 이 기기에서 처리 중: 끝나면 결과를 보내고, 저쪽이 맞으면 돌려받음
                if mine["status"] == "done" and d["status"] != "done":
                    rejected.append((k, bid))  # 답방 완료는 되돌리지 않음
                    continue
                if (d["status"] == "done" and mine["status"] != "done") or d["updated_at"] > (mine["updated_at"] or ""):
                    sets = ", ".join(f"{f}=?" for f in FIELDS)
                    c.execute(f"UPDATE visits SET {sets} WHERE id=?", (*[d[f] for f in FIELDS], mine["id"]))
                    applied += 1
                else:
                    rejected.append((k, bid))

            # 4) AI 사용량(겹치지 않게)
            for u in data.get("usage") or ():
                vals = tuple(u.get(f) for f in USAGE)
                if not vals[0]:
                    continue
                dup = c.execute("SELECT 1 FROM ai_usage WHERE ts=? AND model IS ? AND input_tokens IS ? AND output_tokens IS ?",
                                vals[:4]).fetchone()
                if not dup:
                    c.execute(f"INSERT INTO ai_usage({', '.join(USAGE)}, visit_id) VALUES({', '.join('?' * len(USAGE))}, NULL)",
                              vals)
            c.commit()
        except Exception:
            c.rollback()
            raise
    return {"applied": applied, "runs": new_runs, "deleted_run_ids": deleted, "rejected": rejected}


# ---------------------------------------------------------------------------- 노트북 쪽
class SyncClient:
    """노트북 프로그램에서 내 서버와 기록을 주고받는다(HTTPS, 내 서버 비밀번호로만)."""

    def __init__(self, db, state_path, timeout: float = 60.0):
        self.db = db
        self.state_path = str(state_path)
        self.timeout = timeout
        self._cj = http.cookiejar.CookieJar()
        self._op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self._cj))
        self._base = ""
        self._lock = threading.Lock()

    def _load(self, base: str) -> dict:
        try:
            with open(self.state_path, encoding="utf-8") as f:
                st = json.load(f)
        except (OSError, ValueError):
            st = {}
        if st.get("base") != base:  # 다른 서버로 바꾸면 처음부터 다시 맞춤
            st = {"base": base}
        return st

    def _save(self, st: dict):
        tmp = self.state_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(st, f)
        os.replace(tmp, self.state_path)

    def _post(self, path: str, obj) -> tuple[int, dict]:
        req = urllib.request.Request(self._base + path, json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                                     {"Content-Type": "application/json", "X-Kkaebi": "1"})
        try:
            with self._op.open(req, timeout=self.timeout) as r:
                return r.status, json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            try:
                return e.code, json.loads(e.read().decode("utf-8"))
            except Exception:
                return e.code, {"ok": False, "error": f"서버가 {e.code} 오류로 답했어요."}

    def sync_once(self, base_url: str, password: str) -> dict:
        from .server_upload import normalize_url

        base = normalize_url(base_url)
        if not base:
            return {"ok": False, "error": "서버 주소를 확인해 주세요."}
        if not password:
            return {"ok": False, "error": "서버 비밀번호가 저장돼 있지 않아요."}
        with self._lock:
            if base != self._base:
                self._cj.clear()
                self._base = base
            st = self._load(base)
            # 지난번에 받지 않은(이쪽이 더 맞는) 이웃은 이번에 이쪽 것을 다시 보내 서버도 맞추게
            resend = [tuple(x) for x in st.get("resend") or () if isinstance(x, list) and len(x) == 2]
            push = collect(self.db, st.get("push_ts", ""), int(st.get("push_usage", 0)), extra=resend)
            body = {"push": push, "since": st.get("pull_ts", ""), "since_usage": int(st.get("pull_usage", 0))}
            try:
                code, res = self._post("/api/sync", body)
                if code == 401:
                    code, r = self._post("/api/login", {"password": password})
                    if not r.get("ok"):
                        return {"ok": False, "error": r.get("error") or "서버 비밀번호가 맞지 않아요.", "auth": True}
                    code, res = self._post("/api/sync", body)
            except (urllib.error.URLError, OSError) as e:
                return {"ok": False, "error": f"서버에 연결하지 못했어요: {getattr(e, 'reason', e)}"}
            if not res.get("ok"):
                return {"ok": False, "error": res.get("error") or f"연동하지 못했어요({code})."}
            pull = res.get("pull") or {}
            got = apply(self.db, pull, protect_in_progress=True)
            st.update(push_ts=push["cursor"], push_usage=push["usage_cursor"],
                      pull_ts=pull.get("cursor", st.get("pull_ts", "")),
                      pull_usage=int(pull.get("usage_cursor", st.get("pull_usage", 0))),
                      resend=[list(k) for k in got["rejected"]][:2000])
            self._save(st)
            return {"ok": True, "sent": int(res.get("applied", 0)), "got": got["applied"], "new_runs": got["runs"],
                    "deleted_run_ids": got["deleted_run_ids"]}
