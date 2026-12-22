"""완성 사진: 이 프로그램이 그린 결과와, 라이트룸에서 내보낸 결과 파일."""

from __future__ import annotations

import io
import os
import re
import time
from datetime import datetime
from pathlib import Path

import numpy as np
from PIL import Image, ImageCms

from .imaging import loader
from .lightroom import embed

FINAL_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif", ".avif", ".tif", ".tiff"}
MIME = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".heic": "image/heic",
        ".heif": "image/heif", ".avif": "image/avif", ".tif": "image/tiff", ".tiff": "image/tiff"}

_IFD0 = (271, 272, 315, 33432)              # 카메라, 작가, 저작권
_SUB = (36867, 36868, 36880, 36881, 36882, 37521, 37522, 33434, 33437, 34850, 34855, 37380, 37383, 37385, 37386, 41989, 42034, 42035, 42036)


def _exif(src: Path, no_gps: bool, fallback_date: str | None) -> bytes:
    """촬영 정보만 골라 옮긴다. 회전·썸네일·RAW 구조 정보처럼 결과 파일과 맞지 않는 것은 버린다."""
    old, new = Image.Exif(), Image.Exif()
    try:
        if loader.is_raw_name(src.name):
            with open(src, "rb") as f:
                old.load_from_fp(f)
                for t in _IFD0:
                    if old.get(t):
                        new[t] = old[t]
                sub, gps = dict(old.get_ifd(0x8769)), dict(old.get_ifd(0x8825))
        else:
            with Image.open(src) as im:
                old = im.getexif()
                for t in _IFD0:
                    if old.get(t):
                        new[t] = old[t]
                sub, gps = dict(old.get_ifd(0x8769)), dict(old.get_ifd(0x8825))
    except Exception:       # 촬영 정보가 깨져 있어도 사진은 만든다
        sub, gps = {}, {}
    keep = {t: sub[t] for t in _SUB if t in sub}
    if 36867 not in keep and fallback_date:
        try:
            keep[36867] = datetime.fromisoformat(fallback_date.replace("Z", "+00:00")).astimezone().strftime("%Y:%m:%d %H:%M:%S")
        except ValueError:
            pass
    new[305] = "GGAEBEE PHOTO AI"
    new.get_ifd(0x8769).update(keep)
    if gps and not no_gps:
        new.get_ifd(0x8825).update(gps)
    try:
        return new.tobytes()
    except Exception:
        plain = Image.Exif()
        plain[305] = "GGAEBEE PHOTO AI"
        return plain.tobytes()


def encode_final(rgb: np.ndarray, src: Path, no_gps: bool = False, fallback_date: str | None = None) -> bytes:
    im = Image.fromarray((np.clip(rgb, 0, 1) * 255 + 0.5).astype(np.uint8))
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=95, subsampling=0, exif=_exif(src, no_gps, fallback_date),
            icc_profile=ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes())
    return buf.getvalue()


def _packet(path: Path) -> bytes:
    data = path.read_bytes()
    try:
        ext = path.suffix.lower()
        if ext in (".jpg", ".jpeg"):
            return embed.read_jpeg_xmp(data) or b""
        if ext == ".png":
            return embed.read_png_xmp(data) or b""
        if ext in (".tif", ".tiff"):
            return embed.read_tiff_xmp(data) or b""
    except Exception:
        pass
    return b""


def not_rendered(path: Path) -> bool:
    """보정값만 붙어 있고 아직 색이 바뀌지 않은 파일인가 (예: 이 프로그램이 만든 라이트룸 전달 사본)."""
    m = re.search(rb"AlreadyApplied\s*(?:=\s*[\"']|>)\s*(\w+)", _packet(path))
    return bool(m and m.group(1).lower() == b"false")


def match_photo(photos: list[dict], name: str) -> int | None:
    """내보낸 파일 이름으로 원래 사진을 찾는다. 애매하면 연결하지 않는다."""
    stem = Path(name).stem.lower()
    for s in (stem, re.sub(r"(?:[-_ ](?:edit(?:ed)?|\d{1,2}|편집|보정)|\s*\(\d+\))$", "", stem)):
        hit = [p["id"] for p in photos if Path(p["name"]).stem.lower() == s]
        if len(hit) == 1:
            return hit[0]
    return None


def register(studio, project_id: int, name: str, tmp: Path, sha: str) -> int:
    """라이트룸에서 내보낸 완성 사진을 등록한다. 이미 있으면 음수 번호."""
    from .studio import NotFound, safe_name

    name = safe_name(name)
    ext = Path(name).suffix.lower()
    if ext not in FINAL_EXTS:
        raise loader.UnsupportedImage("완성 사진은 JPG, PNG, TIFF, HEIC, WebP, AVIF만 등록할 수 있어요. XMP나 RAW는 보정이 입혀진 사진이 아니에요.")
    st = studio.store
    if not st.one("SELECT id FROM projects WHERE id=?", project_id):
        raise NotFound("프로젝트를 찾을 수 없어요")
    dup = st.one("SELECT id FROM finals WHERE project_id=? AND sha=?", project_id, sha)
    if dup:
        return -dup["id"]
    if st.one("SELECT id FROM photos WHERE project_id=? AND sha=?", project_id, sha):
        raise loader.UnsupportedImage("보정 전 원본과 똑같은 파일이에요. 라이트룸에서 내보낸 파일을 골라 주세요.")
    dest = st.home / "finals" / sha[:2] / f"{sha}{ext}"
    dest.parent.mkdir(parents=True, exist_ok=True)
    fresh = not dest.exists()
    if fresh:
        os.replace(tmp, dest)
    try:
        if not_rendered(dest):
            raise loader.UnsupportedImage("보정값만 들어 있고 아직 색이 입혀지지 않은 파일이에요. 라이트룸에서 [내보내기]로 만든 사진을 골라 주세요.")
        try:
            with Image.open(dest) as im:
                w, h = im.size
                if im.getexif().get(274, 1) in (5, 6, 7, 8):
                    w, h = h, w
                im.load()
        except Exception:
            raise loader.UnsupportedImage("파일을 열 수 없어요. 내보내기가 끝난 파일인지 확인해 주세요.") from None
    except loader.UnsupportedImage:
        if fresh:
            dest.unlink(missing_ok=True)
        raise
    pid = match_photo(st.all("SELECT id, name FROM photos WHERE project_id=?", project_id), name)
    return st.run("INSERT INTO finals(project_id,photo_id,name,sha,file,bytes,width,height,created) VALUES(?,?,?,?,?,?,?,?,?)",
                  project_id, pid, name, sha, dest.relative_to(st.home).as_posix(), dest.stat().st_size, w, h, time.time())


def drop_unused(store, rows: list[dict]) -> None:
    for r in rows:
        if not store.one("SELECT 1 AS x FROM finals WHERE sha=?", r["sha"]):
            (store.home / r["file"]).unlink(missing_ok=True)


def remove(store, fid: int) -> None:
    r = store.one("SELECT * FROM finals WHERE id=?", fid)
    if r:
        store.run("DELETE FROM finals WHERE id=?", fid)
        store.run("DELETE FROM google_uploads WHERE final_id=? AND state!='done'", fid)
        store.run("UPDATE google_uploads SET final_id=NULL WHERE final_id=?", fid)
        drop_unused(store, [r])
