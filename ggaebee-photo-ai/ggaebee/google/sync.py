"""가져오기와 저장 작업. 화면은 진행 상태만 물어보고, 실제 일은 뒤에서 한다."""

from __future__ import annotations

import hashlib
import json
import re
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .. import finals
from ..imaging import loader
from .auth import Auth
from .http import STORAGE, Cancelled, GoogleError, with_retry
from .photos import BATCH, Photos, seconds, sniff

TOKEN_LIFE = 20 * 3600      # 업로드 토큰은 하루 동안 유효하다. 여유를 두고 다시 올린다
URL_LIFE = 50 * 60          # 사진 주소는 60분 동안 유효하다
RENDER_VERSION = "final-1"
GROUP = 10                  # 한 번에 목록에 넣는 수. 많이 묶으면 Google의 답이 늦어 연결이 끊기고, 일부만 저장된 채 끝날 수 있다
SENDERS = 6                 # 사진 보내기는 동시에 해도 되고(공식 문서), 목록에 넣기(batchCreate)는 한 번에 하나씩만 해야 한다


class Sync:
    def __init__(self, studio, auth: Auth, retry_scale: float = 1.0, resume: bool = False):
        """resume은 서버용: 저장하다가 서버가 다시 켜지면 남은 사진을 이어서 저장한다."""
        self.studio, self.store, self.auth = studio, studio.store, auth
        self.api = Photos(auth, retry_scale)
        self.scale = retry_scale
        self.importing: dict | None = None
        self.uploading: dict | None = None
        self._cancel = {"import": threading.Event(), "upload": threading.Event()}
        self._threads: list[threading.Thread] = []
        self._closing = False
        if resume and self._resume():
            return
        # 내 컴퓨터에서 쓸 때는 저절로 다시 올리지 않고, 사용자가 누를 때 이어서 한다
        self.store.run("UPDATE google_uploads SET state='error', error='저장하는 중에 프로그램이 꺼졌어요' WHERE state IN ('queued','sent')")

    def _resume(self) -> bool:
        a, last = self.auth.account(), self.store.setting("google_resumed", 0)
        rows = self.store.all("SELECT * FROM google_uploads WHERE state IN ('queued','sent') AND account IS ? AND client IS ? ORDER BY id", (a or {}).get("email"), self.auth.client_id)
        if not rows or not a or a.get("expired") or time.time() - last < 600:      # 저장하다가 거듭 꺼진다면 멈추고 사용자에게 맡긴다
            return False
        self.store.set_setting("google_resumed", time.time())
        self._start("upload", self._new_upload(rows[0]["project_id"], len(rows)), self._retry, rows)
        return True

    def close(self) -> None:
        self._closing = True
        self.auth.cancel_login()
        for e in self._cancel.values():
            e.set()
        for t in self._threads:
            t.join(20)

    def cancel(self, kind: str) -> None:
        self._cancel[kind].set()

    def _start(self, kind: str, job: dict, fn, *args) -> dict:
        """작업 하나를 뒤에서 돌리고, 끝난 이유를 한곳에서 정리한다."""
        self._cancel[kind] = cancel = threading.Event()

        def run():
            try:
                fn(job, cancel, *args)
                job["state"] = "done"
            except Cancelled:
                job["state"] = "cancelled"
            except GoogleError as e:
                job.update(state="error", error=str(e), code=e.code)
            except Exception as e:
                import traceback

                traceback.print_exc()
                job.update(state="error", error=f"문제가 생겼어요 ({type(e).__name__})")
            job["note"] = ""

        t = threading.Thread(target=run, daemon=True, name=f"google-{kind}")
        self._threads = [x for x in self._threads if x.is_alive()] + [t]
        t.start()
        return job

    @staticmethod
    def _busy(job: dict | None) -> bool:
        return bool(job and job["state"] in ("picking", "running"))

    # --- 가져오기 ----------------------------------------------------------------
    def start_import(self, project_id: int) -> dict:
        self.auth.require("import")
        if self._busy(self.importing):
            raise GoogleError("이미 가져오는 중이에요.")
        self._project(project_id)
        if self.importing and self.importing.get("session"):
            self.api.delete_session(self.importing["session"])
        s = self.api.create_session(threading.Event())
        poll = s.get("pollingConfig", {})
        job = self.importing = {
            "state": "picking", "project_id": project_id, "session": s["id"], "url": s["pickerUri"].rstrip("/") + "/autoclose",
            "total": 0, "done": 0, "added": 0, "dup": 0, "video": 0, "failed": [], "note": "", "error": None}
        return self._start("import", job, self._pick, poll)

    def retry_import(self) -> dict:
        """받지 못한 사진만 다시 받는다. 고른 기록은 Google에 잠시 남아 있다."""
        job = self.importing
        if not job or self._busy(job) or not job.get("session") or not job["failed"]:
            raise GoogleError("다시 받을 사진이 없어요. 사진을 새로 골라 주세요.")
        self.auth.require("import")
        only = {f["id"] for f in job["failed"]}
        job.update(state="running", failed=[], error=None, done=job["done"] - len(only))
        return self._start("import", job, self._fetch, only)

    def _project(self, project_id: int) -> dict:
        p = self.store.one("SELECT * FROM projects WHERE id=?", project_id)
        if not p:
            raise GoogleError("프로젝트를 찾을 수 없어요.")
        return p

    def _pick(self, job: dict, cancel, poll: dict) -> None:
        sid, note = job["session"], lambda t: job.update(note=t)
        end = time.monotonic() + seconds(poll.get("timeoutIn"), 1800)
        done = False
        try:
            while True:
                if cancel.wait(max(0.05, min(30, seconds(poll.get("pollInterval"), 5)) * self.scale)):
                    raise Cancelled
                try:
                    s = self.api.get_session(sid, cancel, note)
                except GoogleError as e:
                    if e.status in (403, 404):
                        raise GoogleError("사진을 고르는 시간이 지났어요. 다시 골라 주세요.", "session") from e
                    raise
                if s.get("mediaItemsSet"):
                    break
                poll = s.get("pollingConfig") or poll
                left = seconds(poll.get("timeoutIn"), end - time.monotonic())
                if left <= 0 or time.monotonic() > end:
                    raise GoogleError("사진을 고르는 시간이 지났어요. 다시 골라 주세요.", "session")
            done = True
        finally:
            if not done:
                self.api.delete_session(sid)
                job["session"] = None
        job["state"] = "running"
        self._fetch(job, cancel, None)

    def _fetch(self, job: dict, cancel, only: set | None) -> None:
        sid, project, lock = job["session"], job["project_id"], threading.Lock()
        note = lambda t: job.update(note=t)  # noqa: E731
        listed = {"at": -1.0, "url": {}}

        def refresh(older_than: float) -> list[dict]:
            with lock:
                if listed["at"] > older_than:
                    return []
                items = self.api.picked(sid, cancel, note)
                listed.update(at=time.monotonic(), url={i["id"]: i.get("mediaFile", {}).get("baseUrl", "") for i in items})
                return items

        items = refresh(-1.0)
        if only is None:
            videos = [i for i in items if i.get("type") == "VIDEO" or str(i.get("mediaFile", {}).get("mimeType", "")).startswith("video/")]
            job["video"], job["total"] = len(videos), len(items) - len(videos)
            items = [i for i in items if i not in videos]
        else:
            items = [i for i in items if i["id"] in only]
        have = {(p["origin"] or {}).get("media_id") for p in self.store.all("SELECT origin FROM photos WHERE project_id=? AND origin IS NOT NULL", project)}

        def one(item: dict) -> None:
            mf = item.get("mediaFile", {})
            name = mf.get("filename") or "google-photo.jpg"
            if cancel.is_set():
                if job["error"]:        # 로그인이 끊겨 멈춘 것은 다시 연결한 뒤 이어서 받을 수 있게 남긴다
                    with lock:
                        job["failed"].append({"id": item["id"], "name": name, "error": job["error"]})
                        job["done"] += 1
                return
            tmp = None
            try:
                if item["id"] in have:
                    with lock:
                        job["dup"] += 1
                        job["done"] += 1
                    return
                with tempfile.NamedTemporaryFile(dir=self.store.cache, suffix=".google", delete=False) as f:
                    tmp = Path(f.name)
                sha, head = self._download(item["id"], listed, refresh, tmp, cancel, note)
                real, ext = sniff(head), Path(name).suffix.lower()
                if real and real != ext and not (real == ".jpg" and ext == ".jpeg") and not (real == ".heic" and ext == ".heif"):
                    name = Path(name).stem + real        # 이름은 HEIC인데 내용은 JPG로 오는 경우 등
                meta = mf.get("mediaFileMetadata", {})
                size = [meta.get("width"), meta.get("height")]
                origin = {"type": "google", "media_id": item["id"], "created": item.get("createTime"),
                          "size": size if all(size) else None, "mime": mf.get("mimeType"), "converted": bool(real and ext and Path(name).suffix.lower() != ext)}
                r = self.studio.register(project, name, tmp, sha, origin)
                with lock:
                    job["dup" if r < 0 else "added"] += 1
            except Cancelled:
                return
            except (GoogleError, loader.UnsupportedImage, LookupError) as e:
                with lock:
                    job["failed"].append({"id": item["id"], "name": name, "error": str(e)})
                if isinstance(e, GoogleError) and e.code in ("expired", "disconnected"):
                    cancel.set()
                    job["error"] = str(e)
            except OSError as e:
                with lock:
                    job["failed"].append({"id": item["id"], "name": name, "error": f"파일을 저장하지 못했어요 ({e.strerror or type(e).__name__})"})
            finally:
                if tmp:
                    tmp.unlink(missing_ok=True)
            with lock:
                job["done"] += 1

        with ThreadPoolExecutor(3, thread_name_prefix="google-get") as pool:
            list(pool.map(one, items))
        if job["error"]:
            raise GoogleError(job["error"], "expired")
        if cancel.is_set():
            self.api.delete_session(sid)
            job["session"] = None
            raise Cancelled
        if not job["failed"]:       # 다 받았으면 고른 기록을 Google에서도 지운다
            self.api.delete_session(sid)
            job["session"] = None

    def _download(self, mid: str, listed: dict, refresh, tmp: Path, cancel, note) -> tuple[str, bytes]:
        for attempt in (0, 1):
            at = listed["at"]
            if time.monotonic() - at > URL_LIFE:
                refresh(at)
                at = listed["at"]
            try:
                return with_retry(lambda: self.api.download(listed["url"].get(mid, ""), tmp, cancel), cancel, note, scale=self.scale)
            except GoogleError as e:
                if attempt or e.status not in (400, 401, 403, 404, 410):
                    raise
                self.auth.access_token(force=e.status == 401)
                refresh(at)         # 주소가 만료됐으면 새 주소를 받아 한 번 더
        raise AssertionError

    # --- 저장 -------------------------------------------------------------------
    def albums(self) -> list[dict]:
        a = self.auth.account() or {}
        return self.store.all("SELECT id, title, url, created FROM google_albums WHERE account IS ? AND client IS ? ORDER BY created DESC", a.get("email"), self.auth.client_id)

    def _targets(self, project_id: int, source: str, ids: list[int] | None) -> list[dict]:
        if source == "lightroom":
            rows = self.store.all("SELECT * FROM finals WHERE project_id=? ORDER BY id", project_id)
        else:
            rows = self.store.all("SELECT * FROM photos WHERE project_id=? AND status='done' AND vals IS NOT NULL ORDER BY id", project_id)
        return [r for r in rows if ids is None or r["id"] in set(ids)]

    def plan(self, project_id: int, source: str, ids: list[int] | None) -> dict:
        t = self._targets(project_id, source, ids)
        pids = {r["photo_id"] if source == "lightroom" else r["id"] for r in t}
        # 촬영 날짜가 없으면 Google 포토가 알려 준 날짜를 쓴다
        taken = sorted(((p["meta"] or {}).get("taken_at") or (p["origin"] or {}).get("created") or "")[:10].replace(":", "-")
                       for p in self.store.all("SELECT id, meta, origin FROM photos WHERE project_id=?", project_id) if p["id"] in pids)
        dates = [d for d in taken if re.fullmatch(r"(?!0000)\d{4}-\d\d-\d\d", d)]
        return {"count": len(t), "date": dates[0] if dates else None, "bytes": sum(r["bytes"] for r in t) if source == "lightroom" else None,
                "without_location": sum(1 for r in t if source != "lightroom" and not (r["meta"] or {}).get("has_gps"))}

    def start_upload(self, project_id: int, source: str, ids: list[int] | None, album: dict, no_gps: bool, edge: int | None = None, again: bool = False) -> dict:
        self.auth.require("upload")
        if self._busy(self.uploading):
            raise GoogleError("이미 저장하는 중이에요.")
        self._project(project_id)
        rows = self._targets(project_id, source, ids)
        if not rows:
            raise GoogleError("저장할 완성 사진이 없어요.")
        job = self._new_upload(project_id, len(rows))
        job["redo"] = {"project_id": project_id, "source": source, "ids": [], "remove_location": no_gps, "edge": edge}     # 건너뛴 사진을 다시 올릴 때 쓴다
        return self._start("upload", job, self._upload, rows, source, album, no_gps, edge, again)

    def retry_upload(self, project_id: int) -> dict:
        self.auth.require("upload")
        if self._busy(self.uploading):
            raise GoogleError("이미 저장하는 중이에요.")
        a = self.auth.account()
        rows = self.store.all("SELECT * FROM google_uploads WHERE project_id=? AND state='error' AND account IS ? AND client IS ? ORDER BY id",
                              project_id, a.get("email"), self.auth.client_id)
        if not rows:
            raise GoogleError("다시 저장할 사진이 없어요.")
        job = self._new_upload(project_id, len(rows))
        return self._start("upload", job, self._retry, rows)

    def _new_upload(self, project_id: int, total: int) -> dict:
        self.uploading = {"state": "running", "project_id": project_id, "total": total, "done": 0, "sent": 0, "added": 0, "dup": 0,
                          "failed": [], "bytes": 0, "album": None, "note": "", "error": None, "redo": None}
        return self.uploading

    def _album(self, job: dict, album: dict, cancel) -> tuple[str | None, str | None]:
        note = lambda t: job.update(note=t)  # noqa: E731
        known = self.albums()
        if album.get("id"):
            hit = next((a for a in known if a["id"] == album["id"]), None)
            if not hit:
                raise GoogleError("이 프로그램이 만든 앨범이 아니에요. 앨범을 다시 골라 주세요.")
        elif album.get("title", "").strip():
            title = album["title"].strip()[:500]
            hit = next((a for a in known if a["title"] == title), None)
            if not hit:
                d = self.api.create_album(title, cancel, note)
                hit = {"id": d["id"], "title": d.get("title", title), "url": d.get("productUrl")}
                a = self.auth.account() or {}
                self.store.run("INSERT OR REPLACE INTO google_albums VALUES(?,?,?,?,?,?)", hit["id"], title, hit["url"], a.get("email"), self.auth.client_id, time.time())
        else:
            return None, None
        job["album"] = {"title": hit["title"], "url": hit["url"]}
        return hit["id"], hit["title"]

    def _key(self, r: dict, source: str, no_gps: bool, edge: int | None) -> str:
        """같은 결과물인지 가리는 값. 보정값이 바뀌면 다른 사진으로 친다."""
        if source == "lightroom":
            return "final:" + r["sha"]
        v = json.dumps([r["sha"], self.studio.effective(r), no_gps, RENDER_VERSION, *([edge] if edge else [])], sort_keys=True)
        return "app:" + hashlib.sha256(v.encode()).hexdigest()

    def _upload(self, job: dict, cancel, rows: list[dict], source: str, album: dict, no_gps: bool, edge: int | None, again: bool) -> None:
        album_id, album_title = self._album(job, album, cancel)
        job["redo"]["album_id"] = album_id
        email, client = (self.auth.account() or {}).get("email"), self.auth.client_id
        note = lambda t: job.update(note=t)  # noqa: E731
        todo, link = [], []
        for r in rows:
            key = self._key(r, source, no_gps, edge)
            old = self.store.all("SELECT * FROM google_uploads WHERE key=? AND state='done' AND account IS ? AND client IS ? ORDER BY id DESC", key, email, client)
            if again:       # Google 포토에서 지운 사진. 아직 있다면 Google이 같은 사진으로 알아본다
                old = []
            if any(o["album_id"] == album_id for o in old) or (old and album_id is None):
                job["dup"] += 1
                job["done"] += 1
                job["sent"] += 1
                job["redo"]["ids"].append(r["id"])
                continue
            stem = Path(r["name"]).stem
            name = r["name"] if source == "lightroom" else f"{stem}_보정.jpg"
            # 같은 결과물의 실패 기록이 있으면 새 줄을 만들지 않고 이어서 쓴다
            self.store.run("DELETE FROM google_uploads WHERE key=? AND state='error' AND account IS ? AND client IS ?", key, email, client)
            uid = self.store.run(
                "INSERT INTO google_uploads(project_id,photo_id,final_id,name,key,album_id,album,account,client,no_gps,edge,state,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                r["project_id"], r["id"] if source != "lightroom" else r["photo_id"], r["id"] if source == "lightroom" else None,
                name, key, album_id, album_title, email, client, int(no_gps), None if source == "lightroom" else edge, "queued", time.time())
            row = self.store.one("SELECT * FROM google_uploads WHERE id=?", uid)
            (link.append((row, old[0])) if old else todo.append(row))
        for i in range(0, len(link), BATCH):        # 이미 올린 사진은 다시 올리지 않고 앨범에만 넣는다
            part = link[i:i + BATCH]
            try:
                self.api.add_to_album(album_id, [o["media_id"] for _, o in part], cancel, note)
                for row, o in part:
                    job["sent"] += 1
                    self._done(job, row, o["media_id"], o["url"])
            except GoogleError as e:
                if e.code in ("expired", "disconnected"):
                    raise
                todo += [row for row, _ in part]    # Google에서 지운 사진이면 새로 올린다
        self._send(job, cancel, todo)

    def _retry(self, job: dict, cancel, rows: list[dict]) -> None:
        self._send(job, cancel, rows)

    def _done(self, job: dict, row: dict, media_id: str, url: str | None) -> None:
        self.store.run("UPDATE google_uploads SET state='done', media_id=?, url=?, token=NULL, error=NULL, created=? WHERE id=?", media_id, url, time.time(), row["id"])
        job["added"] += 1
        job["done"] += 1

    def _fail(self, job: dict, row: dict, text: str) -> None:
        self.store.run("UPDATE google_uploads SET state='error', error=? WHERE id=?", text, row["id"])
        job["failed"].append({"id": row["id"], "name": row["name"], "error": text})
        job["done"] += 1

    def _bytes(self, row: dict) -> tuple[bytes, str]:
        if row["final_id"]:
            f = self.store.one("SELECT * FROM finals WHERE id=?", row["final_id"])
            if not f:
                raise GoogleError("완성 사진이 목록에서 빠져서 다시 올릴 수 없어요.")
            p = self.store.home / f["file"]
            return p.read_bytes(), finals.MIME[p.suffix.lower()]
        p = self.store.photo(row["photo_id"])
        if not p or p["vals"] is None:
            raise GoogleError("사진이 목록에서 빠져서 다시 올릴 수 없어요.")
        return self.studio.render_final(p, bool(row["no_gps"]), row["edge"]), "image/jpeg"

    def _send(self, job: dict, cancel, rows: list[dict]) -> None:
        """끝내 저장하지 못한 사진은 하나도 빠짐없이 실패로 남긴다. 그 전에 두 번까지 알아서 다시 해 본다."""
        left = {r["id"]: r for r in rows}
        try:
            for n in range(3):
                again: list[dict] = []
                try:
                    self._pass(job, cancel, list(left.values()), left, again if n < 2 else None)
                except GoogleError as e:
                    if e.code != "network" or n == 2:
                        raise
                if not left:
                    return
                job["sent"] = job["total"] - len(left)
                job["note"] = f"{len(left)}장이 아직 저장되지 않아서 다시 보내고 있어요"
                if cancel.wait((3, 15)[n] * self.scale):
                    raise Cancelled
        except BaseException as e:
            if self._closing and isinstance(e, Cancelled):
                raise       # 다시 켜지면 이어서 할 수 있게 그대로 둔다
            why = "저장을 멈췄어요" if isinstance(e, Cancelled) else str(e) if isinstance(e, GoogleError) else "저장하는 중에 문제가 생겼어요"
            for r in list(left.values()):
                self._fail(job, r, why)
            raise
        finally:
            job["note"] = ""

    def _pass(self, job: dict, cancel, rows: list[dict], left: dict, again: list | None) -> None:
        """만들기는 한 장씩, 보내기는 여러 장을 함께 한다. 앞 사진이 가는 동안 다음 사진을 만든다."""
        turn, count, quit_ = threading.Lock(), threading.Lock(), threading.Event()

        def send(row: dict) -> None:
            if not row["token"] or time.time() - (row["token_at"] or 0) > TOKEN_LIFE:
                with turn:      # 여기서 줄을 세워야 화면에서 확대해 보는 일이 뒤로 밀리지 않는다
                    if cancel.is_set() or quit_.is_set():
                        raise Cancelled
                    data, mime = self._bytes(row)
                    if not row["final_id"]:     # 다시 시도하는 사이에 보정값이 바뀌었을 수 있다
                        row["key"] = self._key(self.store.photo(row["photo_id"]), "app", bool(row["no_gps"]), row["edge"])
                row["token"], row["token_at"] = self.api.upload_bytes(data, mime, cancel, lambda t: job.update(note=t)), time.time()
                self.store.run("UPDATE google_uploads SET state='sent', key=?, token=?, token_at=? WHERE id=?", row["key"], row["token"], row["token_at"], row["id"])
                with count:
                    job["bytes"] += len(data)
            with count:
                job["sent"] += 1

        ready: list[dict] = []
        with ThreadPoolExecutor(SENDERS, thread_name_prefix="google-put") as pool:
            work = [pool.submit(send, r) for r in rows]
            try:
                for n, (row, w) in enumerate(zip(rows, work), 1):       # 앨범에 고른 차례대로 들어가게 순서를 지킨다
                    try:
                        w.result()
                        ready.append(row)
                    except (GoogleError, loader.UnsupportedImage, OSError) as e:
                        if isinstance(e, GoogleError) and e.code in ("expired", "disconnected", "api_disabled", "network", "storage"):
                            raise
                        with count:
                            job["sent"] += 1
                        left.pop(row["id"])
                        self._fail(job, row, str(e))
                    if ready and (n == len(rows) or len(ready) == GROUP):
                        if cancel.is_set():
                            raise Cancelled
                        batch, ready = ready, []
                        self._create(job, cancel, batch, left, again)
            except BaseException:
                quit_.set()
                for w in work:
                    w.cancel()
                raise       # 보내던 사진이 끝난 뒤에 빠져나간다

    def _create(self, job: dict, cancel, batch: list[dict], left: dict, again: list | None) -> None:
        note = lambda t: job.update(note=t)  # noqa: E731
        groups: dict = {}
        for r in batch:
            groups.setdefault(r["album_id"], []).append(r)
        for album_id, rows in groups.items():
            try:
                out = self.api.create_items([(r["token"], r["name"]) for r in rows], album_id, cancel, note)
            except GoogleError as e:
                if album_id and (e.status == 404 or e.status == 400 and "album" in str(e).lower()):
                    self.store.run("DELETE FROM google_albums WHERE id=?", album_id)
                    raise GoogleError("앨범을 찾을 수 없어요. Google 포토에서 지웠다면 새 앨범 이름으로 다시 저장해 주세요.", "album") from e
                raise
            by_token = {x.get("uploadToken"): x for x in out}
            for i, r in enumerate(rows):        # 답은 보낸 차례대로 온다
                x = by_token.get(r["token"]) or (out[i] if len(out) == len(rows) and not out[i].get("uploadToken") else {})
                item, st = x.get("mediaItem"), x.get("status") or {}
                if item and item.get("id") and not st.get("code"):
                    left.pop(r["id"])
                    self._done(job, r, item["id"], item.get("productUrl"))
                    continue
                r["token"] = None
                self.store.run("UPDATE google_uploads SET token=NULL WHERE id=?", r["id"])
                full = "storage" in str(st.get("message", "")).lower()
                if again is not None and not full:
                    again.append(r)
                    continue
                left.pop(r["id"])
                self._fail(job, r, STORAGE if full else f"Google이 이 사진을 저장하지 못했어요. {str(st.get('message', ''))[:120]}".strip())

    def history(self, project_id: int) -> list[dict]:
        return self.store.all("SELECT id, name, album, state, url, error, account, created, final_id IS NOT NULL AS lightroom FROM google_uploads WHERE project_id=? ORDER BY id DESC LIMIT 1000", project_id)
