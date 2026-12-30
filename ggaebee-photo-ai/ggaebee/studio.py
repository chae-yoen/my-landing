"""사진 처리 흐름: 등록 → 측정 → 분류 → 자동 보정 → 미리보기 → 내보내기."""

from __future__ import annotations

import base64
import ctypes
import errno
import hashlib
import json
import os
import re
import shutil
import statistics
import threading
import time
import traceback
import uuid
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext
from pathlib import Path

import cv2
import numpy as np

from . import __version__, auto, categories, finals, my_preset
from .ai import claude_vision, local_clip
from .imaging import analyze as pixel
from .imaging import loader
from .imaging.develop import develop, develop_large
from .lightroom import embed, xmp
from .params import CURVES, LINEAR_CURVE, apply_strength, defaults, sanitize
from .records import Records
from .store import Store

PREVIEW_EDGE = 2048
ANALYSIS_EDGE = 1024
STYLE_GROUPS = {
    "food": "GGAEBEE FOOD", "cafe": "GGAEBEE CAFE", "restaurant": "GGAEBEE RESTAURANT",
    "travel": "GGAEBEE TRAVEL", "portrait": "GGAEBEE PORTRAIT", "product": "GGAEBEE PRODUCT",
    "space": "GGAEBEE SPACE", "night": "GGAEBEE NIGHT", "neutral": "GGAEBEE BASIC",
}
FINAL_CACHE = 1e9           # 만들어 둔 완성본을 보관하는 한도
EXPORTS, EXPORT_TMP = "보정한 사진", ".만드는 중"
TEMP_GROUP, PERSONAL_GROUP = "GGAEBEE TEMP", "GGAEBEE MY"


class NotFound(LookupError):
    pass


def safe_name(name: str, fallback: str = "photo") -> str:
    """윈도우에서도 쓸 수 있는 파일 이름으로. 경로 구분자는 모두 제거한다."""
    name = re.sub(r"[\x00-\x1f]", "", name.replace("\\", "/").split("/")[-1])
    name = re.sub(r'[<>:"|?*]', "_", name).strip(" .")
    stem, dot, ext = name.rpartition(".")
    if not dot:
        stem, ext = name, ""
    if re.fullmatch(r"(?i)con|prn|aux|nul|com\d|lpt\d", stem):
        stem = "_" + stem
    return (stem[:120] or fallback) + (dot + ext if dot else "")


def encode_jpeg(rgb: np.ndarray, quality: int = 90) -> bytes:
    if rgb.dtype != np.uint8:
        rgb = (rgb * 255 + 0.5).astype(np.uint8)
    ok, buf = cv2.imencode(".jpg", cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise RuntimeError("미리보기를 만들지 못했어요")
    return buf.tobytes()


def _trim() -> None:
    """다 쓴 메모리를 운영체제에 돌려준다 (리눅스 서버에서만)."""
    try:
        ctypes.CDLL("libc.so.6").malloc_trim(0)
    except (OSError, AttributeError):
        pass


class Studio:
    def __init__(self, store: Store, export_dir: Path, workers: int | None = None, lean: bool = False):
        """lean은 메모리가 작은 서버용: 한 장씩 처리하고, 큰 계산 전에 안 쓰는 메모리를 비운다."""
        self._lean, self._cache_bytes = lean, 120e6 if lean else 500e6
        self._big = threading.Lock()      # 원본 크기 계산은 한 번에 한 장만
        self.store, self.export_dir = store, Path(export_dir)
        self.clip = local_clip.LocalClip(store.models)
        self._pool = ThreadPoolExecutor(workers or (1 if lean else max(1, min(3, (os.cpu_count() or 2) // 2))), thread_name_prefix="studio")
        self._mem: OrderedDict[tuple, np.ndarray] = OrderedDict()
        self._mem_lock = threading.Lock()
        self.claude_job = {"state": "idle", "done": 0, "total": 0, "error": None, "usd": 0.0}
        self.export_job = {"state": "idle", "done": 0, "total": 0}
        self._export_stop = threading.Event()
        self._export_lock = threading.Lock()
        self._export_thread: threading.Thread | None = None
        shutil.rmtree(self.export_dir / EXPORTS / EXPORT_TMP, ignore_errors=True)      # 만들다 꺼진 묶음
        self.records = Records(self)
        # 지난번에 처리하다 꺼진 사진은 이어서 처리한다
        for r in store.all("SELECT id FROM photos WHERE status IN ('queued','working') ORDER BY id"):
            self.enqueue(r["id"])

    def close(self) -> None:
        self.records.close()
        self._export_stop.set()
        if self._export_thread:
            self._export_thread.join()
        self._pool.shutdown(wait=True, cancel_futures=True)
        self.store.close()

    def get(self, pid: int) -> dict:
        p = self.store.photo(pid)
        if not p:
            raise NotFound("사진을 찾을 수 없어요")
        return p

    def path(self, p: dict) -> Path:
        return self.store.originals / p["file"]

    # --- 등록 -------------------------------------------------------------------
    def register(self, project_id: int, name: str, tmp: Path, sha: str, origin: dict | None = None) -> int:
        """이미 있는 사진이면 음수 번호를 돌려준다. origin은 어디서 가져온 사진인지에 대한 기록."""
        folder = "/".join(x for x in name.replace("\\", "/").split("/")[:-1] if x not in ("", ".", ".."))[:200]
        name = safe_name(name)
        ext = Path(name).suffix.lower()
        if ext not in loader.SUPPORTED_EXTS:
            raise loader.UnsupportedImage(f"지원하지 않는 형식이에요: {ext or '확장자 없음'}")
        if not self.store.one("SELECT id FROM projects WHERE id=?", project_id):
            raise NotFound("프로젝트를 찾을 수 없어요")
        dup = self.store.one("SELECT id FROM photos WHERE project_id=? AND sha=?", project_id, sha)
        if dup:
            return -dup["id"]
        size = tmp.stat().st_size
        rel = Path(sha[:2]) / f"{sha}{ext}"
        dest = self.store.originals / rel
        if not dest.exists():
            dest.parent.mkdir(exist_ok=True)
            os.replace(tmp, dest)
            dest.chmod(0o444)
        # 지운 사진의 번호를 다시 쓰면 화면에 남아 있던 그림이나 되돌리기 기록이 새 사진에 붙는다
        pid = self.store.run(
            "INSERT INTO photos(id,project_id,name,folder,sha,file,bytes,is_raw,created,origin) VALUES("
            "1+MAX(COALESCE((SELECT MAX(id) FROM photos),0),COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key='last_photo'),0)),?,?,?,?,?,?,?,?,?)",
            project_id, name, folder, sha, rel.as_posix(), size, int(loader.is_raw_name(name)), time.time(),
            json.dumps(origin, ensure_ascii=False) if origin else None)
        self.enqueue(pid)
        return pid

    def remove(self, pid: int, record: bool = True) -> None:
        """목록에서 뺀다. 지워지는 것은 프로그램 안의 복사본뿐이고, record면 보정한 결과는 기록에 남긴다."""
        p = self.get(pid)
        if record:
            self.records.keep([p])
        self.store.run("DELETE FROM photos WHERE id=?", pid)
        # 지운 번호는 나중에 다른 사진이 쓸 수 있으므로 남은 업로드 기록과 엮이지 않게 한다
        self.store.run("DELETE FROM google_uploads WHERE photo_id=? AND final_id IS NULL AND state!='done'", pid)
        self.store.run("UPDATE google_uploads SET photo_id=NULL WHERE photo_id=?", pid)
        self._drop_files([p])
        self.records.wake()

    def remove_project(self, project_id: int, record: bool = True) -> None:
        photos = self.store.all("SELECT * FROM photos WHERE project_id=?", project_id)
        done = self.store.all("SELECT * FROM finals WHERE project_id=?", project_id)
        if record:
            self.records.keep(photos)
        self.store.run("DELETE FROM projects WHERE id=?", project_id)
        self.store.run("DELETE FROM google_uploads WHERE project_id=? AND state!='done'", project_id)
        self.store.run("UPDATE google_uploads SET project_id=NULL, photo_id=NULL, final_id=NULL WHERE project_id=?", project_id)
        self.store.run("DELETE FROM settings WHERE key=?", f"reviewed:{project_id}")
        self._drop_files(photos)
        self.records.wake()
        finals.drop_unused(self.store, done)

    def _drop_files(self, photos: list[dict]) -> None:
        for p in photos:
            for kind in "oe":
                self._thumb_path(p["id"], kind).unlink(missing_ok=True)
            if self.store.one("SELECT 1 AS x FROM photos WHERE sha=?", p["sha"]) or self.records.needs(p["sha"]):
                continue
            f = self.path(p)
            if f.exists():
                f.chmod(0o666)      # 윈도우는 읽기 전용 파일을 지우지 못한다
                f.unlink()
            (self.store.cache / f"{p['sha']}.png").unlink(missing_ok=True)
            for f in self.store.cache.glob(f"final_{p['sha']}_*"):
                f.unlink(missing_ok=True)

    # --- 처리 -------------------------------------------------------------------
    def enqueue(self, pid: int, force_auto: bool = False) -> None:
        self._pool.submit(self._process, pid, force_auto)

    def _process(self, pid: int, force_auto: bool) -> None:
        p = self.store.photo(pid)
        if not p:
            return
        try:
            self.store.update_photo(pid, status="working", error=None)
            with self._big if self._lean else nullcontext():
                self._analyze(pid)
            p = self.get(pid)
            if force_auto or not p["edited"] or not p["vals"]:
                self.auto(pid)
            else:
                self._write_thumb(pid)
            self.store.update_photo(pid, status="done")
        except NotFound:
            pass
        except loader.UnsupportedImage as e:
            self.store.update_photo(pid, status="error", error=str(e))
        except Exception as e:
            traceback.print_exc()
            self.store.update_photo(pid, status="error", error=f"처리 중 문제가 생겼어요 ({type(e).__name__})")

    def _analyze(self, pid: int) -> None:
        p = self.get(pid)
        if p["width"] is None or not self._thumb_path(pid, "o").exists() or not self.store.get_analysis(p["sha"], "pixel", pixel.VERSION):
            photo = loader.load(self.path(p), PREVIEW_EDGE)
            self._remember(p, photo.rgb)
            self.store.update_photo(pid, width=photo.full_size[0], height=photo.full_size[1],
                                    as_shot=photo.as_shot, meta=photo.meta)
            p = self.get(pid)
            small = loader.shrink(photo.rgb, ANALYSIS_EDGE)
            if not self.store.get_analysis(p["sha"], "pixel", pixel.VERSION):
                self.store.put_analysis(p["sha"], "pixel", pixel.VERSION, pixel.analyze(small, photo.meta))
            self._thumb_path(pid, "o").write_bytes(encode_jpeg(loader.shrink(small, 360), 84))
        if self.clip.available and not self.store.get_analysis(p["sha"], "local", local_clip.VERSION):
            r = self.clip.classify(self.pixels(p, ANALYSIS_EDGE))
            r["embedding"] = base64.b64encode(r["embedding"].tobytes()).decode()   # 3차 유사 사진 묶기에서 재사용
            self.store.put_analysis(p["sha"], "local", local_clip.VERSION, r)
        ai = self.ai_result(p["sha"])
        if p["category_by"] != "user" and ai:
            self.store.update_photo(pid, category=ai["category"], category_by=ai["source"])

    def ai_result(self, sha: str) -> dict | None:
        return (self.store.get_analysis(sha, "claude", claude_vision.VERSION)
                or self.store.get_analysis(sha, "local", local_clip.VERSION))

    # --- 픽셀 캐시 ---------------------------------------------------------------
    def _remember(self, p: dict, rgb: np.ndarray) -> None:
        if p["is_raw"]:   # RAW 디코딩은 느려서 16비트로 저장해 둔다
            ok, buf = cv2.imencode(".png", (rgb[..., ::-1] * 65535 + 0.5).astype(np.uint16), [cv2.IMWRITE_PNG_COMPRESSION, 1])
            if ok:      # cv2.imwrite는 윈도우의 한글 경로에 쓰지 못한다
                (self.store.cache / f"{p['sha']}.png").write_bytes(buf.tobytes())
        self._put_mem((p["sha"], PREVIEW_EDGE), rgb)

    def _put_mem(self, key, rgb) -> None:
        with self._mem_lock:
            self._mem[key] = rgb
            self._mem.move_to_end(key)
            while len(self._mem) > 1 and sum(a.nbytes for a in self._mem.values()) > self._cache_bytes:
                self._mem.popitem(last=False)

    def pixels(self, p: dict, edge: int) -> np.ndarray:
        edge = min(edge, PREVIEW_EDGE)
        for key in ((p["sha"], edge), (p["sha"], PREVIEW_EDGE)):
            with self._mem_lock:
                hit = self._mem.get(key)
                if hit is not None:
                    self._mem.move_to_end(key)
            if hit is not None:
                break
        else:
            cached = self.store.cache / f"{p['sha']}.png"
            im = cv2.imdecode(np.fromfile(cached, np.uint8), cv2.IMREAD_UNCHANGED) if cached.exists() else None
            if im is not None:
                hit = im[..., ::-1].astype(np.float32) / 65535
                self._put_mem((p["sha"], PREVIEW_EDGE), hit)
            else:
                hit = loader.load(self.path(p), PREVIEW_EDGE).rgb
                self._remember(p, hit)
        if max(hit.shape[:2]) > edge:
            hit = loader.shrink(hit, edge)
            self._put_mem((p["sha"], edge), hit)
        return hit

    # --- 보정 -------------------------------------------------------------------
    def base(self, p: dict) -> dict:
        return defaults(bool(p["is_raw"]), tuple(p["as_shot"]) if p["as_shot"] else None)

    def effective(self, p: dict, values: dict | None = None, strength: float | None = None) -> dict:
        """강도까지 반영한 최종 보정값. 미리보기와 라이트룸 전달이 모두 이 값을 쓴다."""
        return apply_strength(values if values is not None else (p["vals"] or {}),
                              p["strength"] if strength is None else strength,
                              bool(p["is_raw"]), tuple(p["as_shot"]) if p["as_shot"] else None)

    def suggest(self, p: dict, style: str) -> dict:
        if style == my_preset.STYLE:
            return my_preset.result(my_preset.load(self.store), bool(p["is_raw"]))
        ai = self.ai_result(p["sha"]) or {}
        a = self.store.get_analysis(p["sha"], "pixel", pixel.VERSION)
        if not a:
            raise loader.UnsupportedImage("아직 분석이 끝나지 않았어요")
        return auto.suggest(self.pixels(p, ANALYSIS_EDGE), a, style, is_raw=bool(p["is_raw"]),
                            as_shot=tuple(p["as_shot"]) if p["as_shot"] else None, moody=ai.get("moody", 0.0),
                            wb_known=not (p["meta"] or {}).get("as_shot_estimated"))

    def style_for(self, category: str | None) -> str:
        """이 유형에 쓸 스타일. 내 프리셋을 쓰기로 한 유형이면 그걸 먼저 쓴다."""
        return my_preset.STYLE if my_preset.covers(my_preset.load(self.store), category) else categories.style_of(category)

    def auto(self, pid: int, style: str | None = None) -> dict:
        p = self.get(pid)
        if style is not None:
            p["style_user"] = style or None      # 빈 문자열 = 유형에 맞는 기본 스타일로 복귀
        key = p["style_user"] or self.style_for(p["category"])
        s = self.suggest(p, key)
        self.store.update_photo(pid, style=key, style_user=p["style_user"], auto=s, vals=s["values"], strength=100, edited=0)
        self._write_thumb(pid)
        return s

    def save_edit(self, pid: int, values: dict, strength: float) -> dict:
        p = self.get(pid)
        clean = sanitize(values, bool(p["is_raw"]))
        strength = min(150.0, max(0.0, float(strength)))
        same = p["auto"] is not None and self._full(p, clean) == self._full(p, p["auto"]["values"]) and strength == 100
        self.store.update_photo(pid, vals=clean, strength=strength, edited=int(not same))
        self._write_thumb(pid)
        return self.get(pid)

    def _wb_untouched(self, p: dict) -> bool:
        if not p["is_raw"]:
            return False
        now, base = (sanitize(v, True) for v in (self.effective(p), self.base(p)))
        return all(now.get(k, base[k]) == base[k] for k in ("Temperature", "Tint"))

    def _full(self, p: dict, values: dict) -> dict:
        return sanitize({**self.base(p), **values}, bool(p["is_raw"]))

    def render(self, pid: int, values: dict | None, strength: float | None, edge: int) -> bytes:
        p = self.get(pid)
        v = self.effective(p, values, strength)
        return encode_jpeg(develop(self.pixels(p, edge), v, bool(p["is_raw"]), p["as_shot"]))

    def original(self, pid: int, edge: int) -> bytes:
        return encode_jpeg(self.pixels(self.get(pid), edge))

    def render_full(self, pid: int, values: dict | None, strength: float | None, original: bool = False) -> bytes:
        """100% 확대용. 원본 해상도로 다시 계산한다."""
        p = self.get(pid)
        with self._big:
            return encode_jpeg(self._develop_full(p, {} if original else self.effective(p, values, strength)), 92)

    def _develop_full(self, p: dict, values: dict, edge: int | None = None) -> np.ndarray:
        """edge를 주면 먼저 줄인 뒤에 계산한다. 화면의 미리보기와 같은 방식이고 훨씬 빠르다."""
        if self._lean:
            self.clip.release()
            _trim()
        px = loader.open_pixels(self.path(p), edge)
        try:
            return develop_large(px.rgb, px.to_float, values, bool(p["is_raw"]), p["as_shot"])
        finally:
            if self._lean:
                _trim()

    def render_record(self, t: dict, edge: int) -> bytes:
        """이미 목록에서 빠진 사진의 보정본. 촬영 정보와 위치는 넣지 않는다."""
        with self._big:
            return encode_jpeg(self._develop_full(t, t["values"], edge), 90)

    def render_final(self, p: dict, no_gps: bool = False, edge: int | None = None) -> bytes:
        """보정을 입힌 새 JPG. 촬영 정보는 남기고, edge를 주면 긴 변을 거기까지 줄인다."""
        key = json.dumps([self.effective(p), p["as_shot"], (p["origin"] or {}).get("created"), no_gps, edge, __version__], sort_keys=True)
        kept = self.store.cache / f"final_{p['sha']}_{hashlib.sha256(key.encode()).hexdigest()[:16]}.jpg"
        try:
            data = kept.read_bytes()
            os.utime(kept)
            return data
        except OSError:
            pass
        src = self.path(p)
        with self._big:
            data = finals.encode_final(self._develop_full(p, self.effective(p), edge), src, no_gps, (p["origin"] or {}).get("created"))
        self._keep_final(kept, data)
        return data

    def _keep_final(self, dest: Path, data: bytes) -> None:
        """갤러리와 Google 포토에 이어서 저장할 때 다시 계산하지 않도록 잠시 둔다. 오래된 것부터 지운다."""
        try:
            tmp = dest.with_suffix(f".{threading.get_ident()}")
            tmp.write_bytes(data)
            os.replace(tmp, dest)
            files = sorted(((f, f.stat()) for f in self.store.cache.glob("final_*")), key=lambda x: x[1].st_mtime, reverse=True)
            total = 0
            for f, st in files:
                total += st.st_size
                if total > FINAL_CACHE and f != dest:
                    f.unlink()
        except OSError:     # 자리가 없거나 다른 작업이 먼저 지웠다. 없어도 다시 만들면 된다
            pass

    def _thumb_path(self, pid: int, kind: str) -> Path:
        return self.store.cache / f"thumb_{pid}_{kind}.jpg"

    def _write_thumb(self, pid: int) -> None:
        p = self.get(pid)
        img = develop(self.pixels(p, 512), self.effective(p), bool(p["is_raw"]), p["as_shot"])
        self._thumb_path(pid, "e").write_bytes(encode_jpeg(loader.shrink(img, 360), 84))

    # --- Claude 분석 -------------------------------------------------------------
    def start_claude(self, pids: list[int], model: str) -> dict:
        if self.claude_job["state"] == "running":
            raise claude_vision.ClaudeError("이미 분석하고 있어요")
        todo = [p for p in map(self.get, pids) if not self.store.get_analysis(p["sha"], "claude", claude_vision.VERSION)]
        self.claude_job = {"state": "running", "done": 0, "total": len(todo), "error": None, "usd": 0.0}
        threading.Thread(target=self._claude_loop, args=(todo, model), daemon=True, name="claude").start()
        return self.claude_job

    def _claude_loop(self, photos: list[dict], model: str) -> None:
        job, failed = self.claude_job, 0
        for p in photos:
            try:
                data, use = claude_vision.analyze(self.pixels(p, ANALYSIS_EDGE), model)
                self.store.run("INSERT INTO usage(created,model,input,output,usd) VALUES(?,?,?,?,?)",
                               time.time(), use["model"], use["input"], use["output"], use["usd"])
                job["usd"] += use["usd"]
                if data:
                    self.store.put_analysis(p["sha"], "claude", claude_vision.VERSION, data)
                    self.enqueue(p["id"])
                else:
                    failed += 1
            except claude_vision.ClaudeError as e:
                failed += 1
                job["error"] = str(e)
                if e.fatal:
                    break
            except Exception as e:
                failed += 1
                job["error"] = f"분석 중 문제가 생겼어요 ({type(e).__name__})"
            job["done"] += 1
        if failed and not job["error"]:
            job["error"] = f"{failed}장은 결과를 받지 못해 기존 분석을 그대로 썼어요"
        job["state"] = "done"

    # --- 보정한 사진 저장 ----------------------------------------------------------
    def start_export(self, pids: list[int], *, edge: int | None = None, no_gps: bool = False, prefix: str | None = None, finish=None) -> dict:
        """보정을 입힌 JPG를 한 폴더에 모은다. 오래 걸려서 뒤에서 만들고, 진행 상황은 export_job에 남긴다."""
        photos = sorted(self._ready(pids), key=lambda p: p["id"])
        with self._export_lock:
            if self.export_job["state"] == "running":
                raise ValueError("이미 사진을 만들고 있어요. 끝난 뒤에 다시 해 주세요.")
            job = self.export_job = {"state": "running", "done": 0, "total": len(photos), "files": [], "failed": [], "error": None}
            self._export_stop.clear()
            self._export_thread = threading.Thread(target=self._export_loop, args=(job, photos, edge, no_gps, prefix, finish), daemon=True, name="export")
            self._export_thread.start()
        return job

    def stop_export(self) -> None:
        self._export_stop.set()

    def _export_loop(self, job: dict, photos: list[dict], edge, no_gps, prefix, finish) -> None:
        tmp = self.export_dir / EXPORTS / EXPORT_TMP
        try:
            proj = self.store.one("SELECT name FROM projects WHERE id=?", photos[0]["project_id"])["name"]
            shutil.rmtree(tmp, ignore_errors=True)
            tmp.mkdir(parents=True)
            for i, old in enumerate(photos, 1):
                if self._export_stop.is_set():
                    job["state"] = "stopped"
                    return
                try:
                    p = self.get(old["id"])
                    stem = f"{prefix}_{i:02d}_{categories.label(p['category']).removeprefix('매장 ')}" if prefix else Path(p["name"]).stem
                    f = embed.unique(tmp / (safe_name(stem) + ".jpg"))
                    f.write_bytes(self.render_final(p, no_gps, edge))
                    job["files"].append({"name": f.name, "size": f.stat().st_size})
                except OSError as e:
                    if e.errno == errno.ENOSPC:
                        raise
                    job["failed"].append({"name": old["name"], "error": "사진 파일을 읽지 못했어요"})
                except Exception as e:
                    job["failed"].append({"name": old["name"], "error": str(e.args[0]) if isinstance(e, (NotFound, loader.UnsupportedImage)) else f"문제가 생겼어요 ({type(e).__name__})"})
                job["done"] = i
            if not job["files"]:
                raise ValueError("저장할 수 있는 사진이 없었어요")
            d = embed.unique(self.export_dir / EXPORTS / safe_name(f"{proj}_{time.strftime('%Y%m%d_%H%M')}", "project"))
            tmp.rename(d)
            job.update(finish(str(d)) if finish else {"folder": str(d)})
            job["state"] = "done"
        except Exception as e:
            if not isinstance(e, (ValueError, OSError)):
                traceback.print_exc()
            full = isinstance(e, OSError) and e.errno == errno.ENOSPC
            job["error"] = "저장 공간이 가득 찼어요. 다 쓴 프로젝트를 지워 주세요." if full else str(e) if isinstance(e, ValueError) else f"사진을 만들다가 문제가 생겼어요 ({type(e).__name__})"
            job["state"] = "error"
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    # --- 라이트룸 내보내기 ----------------------------------------------------------
    def _ready(self, pids: list[int]) -> list[dict]:
        out = [p for p in map(self.get, pids) if p["status"] == "done" and p["vals"] is not None]
        if not out:
            raise embed.EmbedError("보정이 끝난 사진이 없어요")
        return out

    def _new_dir(self, *parts: str) -> Path:
        d = embed.unique(self.export_dir.joinpath(*parts))
        d.mkdir(parents=True)
        return d

    def send_to_lightroom(self, pids: list[int]) -> dict:
        photos = self._ready(pids)
        proj = self.store.one("SELECT name FROM projects WHERE id=?", photos[0]["project_id"])["name"]
        d = self._new_dir("라이트룸 전달", safe_name(f"{proj}_{time.strftime('%Y%m%d_%H%M')}", "project"))
        results = []
        for p in photos:
            try:
                r = embed.deliver(self.path(p), d, p["name"], self.effective(p), bool(p["is_raw"]), self._wb_untouched(p))
                results.append({"id": p["id"], "name": p["name"], "ok": True, **r})
                self.store.run("INSERT OR REPLACE INTO sent VALUES(?,?)", p["id"], time.time())
            except Exception as e:
                results.append({"id": p["id"], "name": p["name"], "ok": False, "error": str(e)})
        return {"folder": str(d), "results": results, "labels": embed.METHOD_LABELS}

    def _write_preset(self, folder: Path, name: str, group: str, scope: str, values: dict, is_raw: bool, **kw) -> dict:
        text = xmp.build_preset(values, name, group, is_raw=is_raw, **kw)
        errs = xmp.validate(text, kind="preset", is_raw=is_raw)
        if errs:
            raise embed.EmbedError("프리셋 검사에 실패했어요: " + ", ".join(errs))
        f = embed.unique(folder / (safe_name(name, "preset") + ".xmp"))
        f.write_text(text, encoding="utf-8")
        pid = self.store.run("INSERT INTO presets(name,grp,scope,file,temp,created) VALUES(?,?,?,?,?,?)",
                             name, group, scope, str(f), int(scope == "photo"), time.time())
        return {"id": pid, "name": name, "group": group, "file": f.name}

    def export_presets(self, pids: list[int], scope: str, name: str | None = None) -> dict:
        photos = self._ready(pids)
        d = self._new_dir("프리셋", time.strftime("%Y%m%d_%H%M%S"))
        made = []
        if scope == "photo":
            # 사진 한 장에만 맞는 값이라 임시 그룹에 모아 두고 나중에 한꺼번에 정리한다
            for p in photos:
                made.append(self._write_preset(d, f"{Path(p['name']).stem}", TEMP_GROUP, scope,
                                               self.effective(p), bool(p["is_raw"])))
        elif scope == "personal":
            p = photos[0]
            made.append(self._write_preset(d, xmp.clean_name(name or "나만의 색감"), PERSONAL_GROUP, scope, self.effective(p),
                                           bool(p["is_raw"]), include_wb=False, include_exposure=False))
        elif scope == "category":
            groups: dict[str, list[dict]] = {}
            for p in photos:
                groups.setdefault(p["category"] or "etc", []).append(p)
            for cat, ps in groups.items():
                v = common_values([self.effective(p) for p in ps])
                made.append(self._write_preset(
                    d, f"{categories.label(cat)} 공통", STYLE_GROUPS[categories.style_of(cat)], scope, v, False,
                    include_wb=False, include_exposure=False))
        else:
            raise ValueError("알 수 없는 프리셋 종류예요")
        return {"folder": str(d), "presets": made}

    def cleanup_presets(self, ids: list[int] | None = None) -> int:
        """임시 프리셋 파일 정리. ids가 없으면 임시 프리셋 전체."""
        rows = self.store.all("SELECT * FROM presets")
        n = 0
        for r in rows:
            if (r["id"] in ids) if ids is not None else r["temp"]:
                f = Path(r["file"])
                if f.suffix == ".xmp" and self.export_dir in f.parents:
                    f.unlink(missing_ok=True)
                    if f.parent.is_dir() and not any(f.parent.iterdir()):
                        f.parent.rmdir()
                self.store.run("DELETE FROM presets WHERE id=?", r["id"])
                n += 1
        return n

    def make_testkit(self) -> dict:
        """실제 라이트룸에서 한눈에 확인할 수 있는, 일부러 과한 테스트 파일."""
        d = self._new_dir("라이트룸 호환성 테스트")
        card = _test_card()
        ok, buf = cv2.imencode(".jpg", card[..., ::-1], [cv2.IMWRITE_JPEG_QUALITY, 95])
        assert ok
        plain = buf.tobytes()
        look = {"Saturation": -100, "Exposure2012": 0.5, "Contrast2012": 20}
        full = {**defaults(False), **look}
        (d / "1_보정값이_담긴_사진.jpg").write_bytes(embed.write_jpeg_xmp(
            plain, xmp.packet_bytes(xmp.build_edit(full, is_raw=False, raw_file_name="1.jpg"))))
        (d / "2_프리셋을_적용해볼_사진.jpg").write_bytes(plain)
        (d / "3_GGAEBEE_테스트_프리셋.xmp").write_text(
            xmp.build_preset(look, "흑백으로 바뀌면 성공", "GGAEBEE TEST", is_raw=False), encoding="utf-8")
        return {"folder": str(d)}


def common_values(all_values: list[dict]) -> dict:
    """여러 사진의 공통 성향. 튀는 사진에 끌려가지 않게 중앙값을 쓴다."""
    out = {}
    for k in all_values[0]:
        if k in CURVES:
            curves = [v.get(k, LINEAR_CURVE) for v in all_values]
            out[k] = max(curves, key=lambda c: sum(c == o for o in curves))
        else:
            out[k] = statistics.median(v[k] for v in all_values if k in v)
    return out


def _test_card() -> np.ndarray:
    h, w = 800, 1200
    hue = np.linspace(0, 359, w, dtype=np.float32)
    hsv = np.stack([np.broadcast_to(hue, (h, w)), np.full((h, w), 0.8, np.float32),
                    np.broadcast_to(np.linspace(0.95, 0.35, h, dtype=np.float32)[:, None], (h, w))], 2)
    img = (cv2.cvtColor(hsv.astype(np.float32), cv2.COLOR_HSV2RGB) * 255).astype(np.uint8)
    img[-160:] = np.linspace(0, 255, w)[None, :, None].astype(np.uint8)
    cv2.putText(img, "GGAEBEE TEST CARD " + uuid.uuid4().hex[:4], (40, 90), cv2.FONT_HERSHEY_SIMPLEX, 1.8, (255, 255, 255), 5)
    return img


def hash_file(path: Path) -> str:
    with open(path, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()
