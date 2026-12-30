"""보정 기록: 지금까지 보정한 사진을 프로젝트에 상관없이 모아 본다.

프로젝트에 있는 사진은 그대로 보여주고, 지운 사진은 보정한 결과만 한 장 남긴다. 결과를 그리는 동안에만 원본을 붙잡아 둔다.
"""

from __future__ import annotations

import json
import shutil
import sqlite3
import threading
import time
import traceback
from pathlib import Path

from .imaging import loader

EDGE = 2048         # 블로그에 바로 쓸 수 있는 크기


class Records:
    def __init__(self, studio):
        self.studio, self.store = studio, studio.store
        self.dir = self.store.home / "records"
        self.dir.mkdir(exist_ok=True)
        self._wake, self._stop = threading.Event(), threading.Event()
        self._wake.set()        # 지난번에 못 끝낸 것부터 한다
        self._thread = threading.Thread(target=self._loop, daemon=True, name="records")
        self._thread.start()

    def close(self) -> None:
        self._stop.set()
        self._wake.set()
        self._thread.join(20)

    def _files(self, rid: int) -> tuple[Path, Path]:
        return self.dir / f"{rid}.jpg", self.dir / f"{rid}_s.jpg"

    # --- 남기기 -------------------------------------------------------------------
    def keep(self, photos: list[dict]) -> None:
        """목록에서 빠질 사진을 적어 둔다. 바로 볼 수 있게 작은 그림을 먼저 옮기고, 큰 그림은 뒤에서 그린다."""
        for p in photos:
            thumb = self.studio._thumb_path(p["id"], "e")
            if p["status"] != "done" or p["vals"] is None or not thumb.exists():
                continue
            todo = {k: p[k] for k in ("sha", "file", "is_raw", "as_shot")} | {"values": self.studio.effective(p)}
            proj = self.store.one("SELECT name FROM projects WHERE id=?", p["project_id"])
            try:
                shutil.copyfile(thumb, self._files(p["id"])[1])
                self.store.run("INSERT OR REPLACE INTO records(id,project,name,category,created,sha,todo) VALUES(?,?,?,?,?,?,?)",
                               p["id"], proj["name"] if proj else "", p["name"], p["category"], p["created"], p["sha"], json.dumps(todo, ensure_ascii=False))
            except (OSError, sqlite3.Error):        # 저장 공간이 없어서 지우는 중일 수 있다. 기록 때문에 지우기를 막지 않는다
                self._files(p["id"])[1].unlink(missing_ok=True)

    def wake(self) -> None:
        self._wake.set()

    def needs(self, sha: str) -> bool:
        return bool(self.store.one("SELECT 1 AS x FROM records WHERE sha=? AND todo IS NOT NULL", sha))

    def _loop(self) -> None:
        while not self._stop.is_set():
            self._wake.wait()
            self._wake.clear()
            while not self._stop.is_set() and (r := self.store.one("SELECT * FROM records WHERE todo IS NOT NULL ORDER BY id LIMIT 1")):
                try:
                    self._draw(r["id"], json.loads(r["todo"]))
                except (OSError, loader.UnsupportedImage):      # 못 그려도 작은 그림은 남는다. 원본을 계속 붙잡고 있지는 않는다
                    pass
                except Exception:
                    traceback.print_exc()
                self.store.run("UPDATE records SET todo=NULL WHERE id=?", r["id"])
                self.studio._drop_files([json.loads(r["todo"]) | {"id": r["id"]}])

    def _draw(self, rid: int, t: dict) -> None:
        big = self._files(rid)[0]
        data = self.studio.render_record(t, EDGE)
        tmp = big.with_suffix(".tmp")
        try:
            tmp.write_bytes(data)
            if self.store.one("SELECT 1 AS x FROM records WHERE id=?", rid):       # 그리는 사이에 기록을 지웠을 수 있다
                tmp.replace(big)
        finally:
            tmp.unlink(missing_ok=True)

    # --- 보기 --------------------------------------------------------------------
    def list(self) -> dict:
        live = self.store.all("SELECT p.id, p.name, p.category, p.created, p.rev, p.project_id, j.name AS project FROM photos p JOIN projects j ON j.id=p.project_id "
                              "WHERE p.status='done' AND p.vals IS NOT NULL")
        gone = self.store.all("SELECT id, name, category, created, project, todo IS NOT NULL AS drawing FROM records")
        items = [{**r, "live": True, "v": int(r["created"] * 1000)} for r in live] + [{**r, "live": False} for r in gone]
        items.sort(key=lambda r: (r["created"], r["id"]), reverse=True)
        return {"items": items, "bytes": sum(f.stat().st_size for f in self.dir.glob("*.jpg"))}

    def image(self, rid: int, small: bool) -> Path | None:
        big, thumb = self._files(rid)
        return next((f for f in ((thumb,) if small else (big, thumb)) if f.exists()), None)

    def get(self, rid: int) -> dict | None:
        return self.store.one("SELECT * FROM records WHERE id=?", rid)

    def delete(self, ids: list[int]) -> None:
        for rid in ids:
            r = self.get(rid)
            self.store.run("DELETE FROM records WHERE id=?", rid)
            for f in self._files(rid):
                f.unlink(missing_ok=True)
            if r and r["todo"]:
                self.studio._drop_files([json.loads(r["todo"]) | {"id": rid}])
