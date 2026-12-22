"""내 컴퓨터의 폴더를 지켜보다가 새 파일이 다 저장되면 가져온다.

Google 포토를 지켜보는 기능이 아니다. Google은 그런 접근을 허용하지 않는다.
"""

from __future__ import annotations

import hashlib
import os
import tempfile
import threading
import time
from collections import deque
from pathlib import Path

from . import finals
from .imaging import loader

EVERY = 4.0
MAX_FILES = 20000


def _files(folder: Path, exts: set[str]):
    stack, n = [folder], 0
    while stack:
        try:
            with os.scandir(stack.pop()) as it:
                for e in it:
                    if e.name.startswith((".", "~", "$")):
                        continue
                    if e.is_dir(follow_symlinks=False):
                        stack.append(Path(e.path))
                    elif Path(e.name).suffix.lower() in exts and e.is_file():
                        n += 1
                        if n > MAX_FILES:
                            return
                        st = e.stat()
                        yield e.path, st.st_size, st.st_mtime
        except OSError:     # 살펴보는 사이에 지워지거나 막힌 폴더
            continue


class Watcher:
    def __init__(self, studio, every: float = EVERY):
        self.studio, self.store, self.every = studio, studio.store, every
        self._stop, self._wake, self._lock = threading.Event(), threading.Event(), threading.Lock()
        self._pending: dict[tuple[int, str], tuple[int, float]] = {}
        self.problems: dict[int, str] = {}
        self.recent: deque = deque(maxlen=50)
        self._thread = threading.Thread(target=self._loop, daemon=True, name="watch")
        self._thread.start()

    def close(self) -> None:
        self._stop.set()
        self._wake.set()
        self._thread.join(20)

    @staticmethod
    def exts(role: str) -> set[str]:
        return finals.FINAL_EXTS if role == "final" else loader.SUPPORTED_EXTS

    def add(self, folder: str, role: str, project_id: int, include_existing: bool) -> int:
        d = Path(folder.strip().strip('"')).expanduser()
        if not d.is_absolute() or not d.is_dir():
            raise ValueError("폴더를 찾을 수 없어요. 폴더 주소 전체를 넣어 주세요.")
        d = d.resolve()
        home, out = self.store.home.resolve(), self.studio.export_dir.resolve()
        if d == home or home in d.parents or d in home.parents:
            raise ValueError("프로그램 보관함이 들어 있는 폴더는 지켜볼 수 없어요. 사진만 모아 둔 폴더를 골라 주세요.")
        if role == "new" and (d == out or out in d.parents or d in out.parents):
            raise ValueError("내보낸 결과가 다시 들어오게 돼요. 다른 폴더를 골라 주세요.")
        if not self.store.one("SELECT id FROM projects WHERE id=?", project_id):
            raise ValueError("프로젝트를 먼저 만들어 주세요.")
        if self.store.one("SELECT id FROM watches WHERE folder=? AND role=?", str(d), role):
            raise ValueError("이미 지켜보는 폴더예요.")
        with self._lock:
            wid = self.store.run("INSERT INTO watches(folder,role,project_id,created) VALUES(?,?,?,?)", str(d), role, project_id, time.time())
            if not include_existing:
                for path, size, mtime in _files(d, self.exts(role)):
                    self._saw(wid, path, size, mtime)
        self._wake.set()
        return wid

    def _saw(self, wid: int, path: str, size: int, mtime: float) -> None:
        self.store.run("INSERT OR REPLACE INTO watch_seen VALUES(?,?,?,?)", wid, path, size, mtime)

    def set_enabled(self, wid: int, on: bool) -> None:
        self.store.run("UPDATE watches SET enabled=? WHERE id=?", int(on), wid)
        self._wake.set()

    def remove(self, wid: int) -> None:
        with self._lock:
            self.store.run("DELETE FROM watches WHERE id=?", wid)

    def list(self) -> dict:
        rows = self.store.all("SELECT w.*, p.name AS project FROM watches w JOIN projects p ON p.id=w.project_id ORDER BY w.id")
        return {"folders": [{**w, "problem": self.problems.get(w["id"])} for w in rows], "recent": list(self.recent)[::-1]}

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.scan()
            except Exception:
                import traceback

                traceback.print_exc()
            self._wake.wait(self.every)
            self._wake.clear()

    def scan(self) -> None:
        for w in self.store.all("SELECT * FROM watches WHERE enabled=1"):
            d = Path(w["folder"])
            if not d.is_dir():
                self.problems[w["id"]] = "폴더를 찾을 수 없어요. 옮겼거나 연결이 끊긴 드라이브인지 확인해 주세요."
                continue
            self.problems.pop(w["id"], None)
            seen = {r["path"]: (r["size"], r["mtime"]) for r in self.store.all("SELECT * FROM watch_seen WHERE watch_id=?", w["id"])}
            for path, size, mtime in _files(d, self.exts(w["role"])):
                if self._stop.is_set():
                    return
                now, key = (size, mtime), (w["id"], path)
                if seen.get(path) == now:
                    continue
                if not size or self._pending.get(key) != now:       # 아직 복사 중일 수 있으니 한 번 더 본다
                    self._pending[key] = now
                    continue
                with self._lock:
                    if not self.store.one("SELECT id FROM watches WHERE id=? AND enabled=1", w["id"]):
                        break
                    self._take(w, path, now)
                self._pending.pop(key, None)

    def _take(self, w: dict, path: str, now: tuple[int, float]) -> None:
        src, tmp, name = Path(path), None, Path(path).name
        try:
            h = hashlib.sha256()
            with open(src, "rb") as f, tempfile.NamedTemporaryFile(dir=self.store.cache, suffix=".watch", delete=False) as out:
                tmp = Path(out.name)
                while chunk := f.read(1 << 20):
                    h.update(chunk)
                    out.write(chunk)
            st = src.stat()
            if (st.st_size, st.st_mtime) != now:
                return      # 읽는 사이에 바뀌었다. 다음 차례에 다시
            if w["role"] == "final":
                r = finals.register(self.studio, w["project_id"], name, tmp, h.hexdigest())
            else:
                r = self.studio.register(w["project_id"], name, tmp, h.hexdigest(), {"type": "watch"})
            if r > 0:
                self.store.run("UPDATE watches SET added=added+1 WHERE id=?", w["id"])
            self.recent.append({"name": name, "ok": True, "dup": r < 0, "role": w["role"], "at": time.time()})
        except (loader.UnsupportedImage, LookupError) as e:
            self.recent.append({"name": name, "ok": False, "error": str(e), "role": w["role"], "at": time.time()})
        except OSError:
            self.problems[w["id"]] = f"{name} 파일을 읽지 못했어요. 다른 프로그램이 쓰고 있을 수 있어서 다시 시도할게요."
            return
        finally:
            if tmp:
                tmp.unlink(missing_ok=True)
        self._saw(w["id"], path, *now)
