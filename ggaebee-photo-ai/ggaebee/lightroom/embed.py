"""사진 '사본'에 편집 메타데이터를 심는다. 원본은 절대 열어서 쓰지 않는다.

JPG·PNG·DNG는 픽셀 데이터를 다시 압축하지 않고 메타데이터 칸만 바꾼다.
"""

from __future__ import annotations

import mmap
import os
import shutil
import struct
import zlib
from pathlib import Path

from . import xmp

_XMP_SIG = b"http://ns.adobe.com/xap/1.0/\x00"
_PNG_SIG = b"\x89PNG\r\n\x1a\n"


class EmbedError(ValueError):
    pass


# --- JPEG ----------------------------------------------------------------------
def _jpeg_segments(data: bytes):
    """SOS 이전의 (마커, 시작, 끝) 목록과 SOS 위치."""
    if data[:2] != b"\xff\xd8":
        raise EmbedError("JPG 파일이 아니에요")
    i, out = 2, []
    while True:
        if i + 4 > len(data) or data[i] != 0xFF:
            raise EmbedError("JPG 구조가 손상됐어요")
        marker = data[i + 1]
        if marker == 0xFF:      # 채움 바이트
            i += 1
            continue
        if marker == 0xDA:
            return out, i
        n = struct.unpack(">H", data[i + 2:i + 4])[0]
        out.append((marker, i, i + 2 + n))
        i += 2 + n


def read_jpeg_xmp(data: bytes) -> bytes | None:
    for m, a, b in _jpeg_segments(data)[0]:
        if m == 0xE1 and data[a + 4:a + 4 + len(_XMP_SIG)] == _XMP_SIG:
            return data[a + 4 + len(_XMP_SIG):b]
    return None


def write_jpeg_xmp(data: bytes, packet: bytes) -> bytes:
    if len(packet) + len(_XMP_SIG) + 2 > 65535:
        raise EmbedError("이 JPG에는 이미 큰 메타데이터가 있어서 보정값을 넣을 자리가 부족해요")
    segs, sos = _jpeg_segments(data)
    seg = b"\xff\xe1" + struct.pack(">H", len(packet) + len(_XMP_SIG) + 2) + _XMP_SIG + packet
    out, done = [b"\xff\xd8"], False
    for m, a, b in segs:
        is_xmp = m == 0xE1 and data[a + 4:a + 4 + len(_XMP_SIG)] == _XMP_SIG
        is_head = m == 0xE0 or (m == 0xE1 and data[a + 4:a + 8] == b"Exif")
        if not done and not is_head:   # JFIF/EXIF 바로 뒤가 XMP의 표준 자리
            out.append(seg)
            done = True
        if not is_xmp:
            out.append(data[a:b])
    if not done:
        out.append(seg)
    return b"".join(out) + data[sos:]


# --- PNG -----------------------------------------------------------------------
_KEY = b"XML:com.adobe.xmp"


def _png_chunks(data: bytes):
    if data[:8] != _PNG_SIG:
        raise EmbedError("PNG 파일이 아니에요")
    i = 8
    while i + 12 <= len(data):
        n = struct.unpack(">I", data[i:i + 4])[0]
        yield data[i + 4:i + 8], i, i + 12 + n
        i += 12 + n


def read_png_xmp(data: bytes) -> bytes | None:
    for kind, a, b in _png_chunks(data):
        body = data[a + 8:b - 4]
        if kind == b"iTXt" and body.startswith(_KEY + b"\0"):
            rest = body[len(_KEY) + 1:]
            compressed, rest = rest[0], rest[2:]
            rest = rest.split(b"\0", 2)[2]
            return zlib.decompress(rest) if compressed else rest
    return None


def write_png_xmp(data: bytes, packet: bytes) -> bytes:
    body = _KEY + b"\0\0\0\0\0" + packet
    chunk = struct.pack(">I", len(body)) + b"iTXt" + body + struct.pack(">I", zlib.crc32(b"iTXt" + body))
    out = [_PNG_SIG]
    for kind, a, b in _png_chunks(data):
        if kind == b"iTXt" and data[a + 8:a + 8 + len(_KEY)] == _KEY:
            continue
        out.append(data[a:b])
        if kind == b"IHDR":
            out.append(chunk)
    return b"".join(out)


# --- TIFF 구조(DNG) ------------------------------------------------------------
def _ifd0(data) -> tuple[str, int, list[bytes], int]:
    order = {b"II": "<", b"MM": ">"}.get(bytes(data[:2]))
    if not order or struct.unpack(order + "H", data[2:4])[0] != 42:
        raise EmbedError("DNG 구조를 읽을 수 없어요")
    off = struct.unpack(order + "I", data[4:8])[0]
    n = struct.unpack(order + "H", data[off:off + 2])[0]
    entries = [bytes(data[off + 2 + 12 * i:off + 14 + 12 * i]) for i in range(n)]
    nxt = struct.unpack(order + "I", data[off + 2 + 12 * n:off + 6 + 12 * n])[0]
    return order, off, entries, nxt


def tiff_values(path: Path, tags: tuple[int, ...]) -> dict[int, tuple[float, ...]]:
    """IFD0에서 숫자 태그를 읽는다. 큰 DNG도 필요한 부분만 읽는다."""
    kinds = {1: ("B", 1), 3: ("H", 1), 4: ("I", 1), 5: ("I", 2), 9: ("i", 1), 10: ("i", 2), 12: ("d", 1)}
    out = {}
    with open(path, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as data:
        order, _, entries, _ = _ifd0(data)
        for e in entries:
            tag, typ, count = struct.unpack(order + "HHI", e[:8])
            if tag not in tags or typ not in kinds or count > 64:
                continue
            fmt, per = kinds[typ]
            fmt = f"{order}{count * per}{fmt}"
            size = struct.calcsize(fmt)
            at = struct.unpack(order + "I", e[8:])[0]
            v = struct.unpack(fmt, e[8:8 + size] if size <= 4 else data[at:at + size])
            out[tag] = tuple(a / b for a, b in zip(v[::2], v[1::2])) if per == 2 else v
    return out


def read_tiff_xmp(data: bytes) -> bytes | None:
    order, _, entries, _ = _ifd0(data)
    for e in entries:
        tag, _, count, off = struct.unpack(order + "HHII", e)
        if tag == 700:
            return bytes(data[off:off + count]) if count > 4 else None
    return None


def append_dng_xmp(path: Path, packet: bytes) -> None:
    """DNG 사본 끝에 XMP와 새 IFD0를 덧붙이고 머리말의 위치만 바꾼다.

    영상 데이터와 다른 태그의 위치가 하나도 움직이지 않는 가장 안전한 방식이다.
    """
    with open(path, "r+b") as f:
        data = f.read()
        order, _, entries, nxt = _ifd0(data)
        pos = len(data) + len(data) % 2
        body = packet + b" " * (len(packet) % 2)
        ifd_at = pos + len(body)
        if ifd_at + 12 * (len(entries) + 1) + 6 > 0xFFFFFFFF:
            raise EmbedError("4GB가 넘는 DNG는 지원하지 않아요")
        entries = [e for e in entries if struct.unpack(order + "H", e[:2])[0] != 700]
        entries.append(struct.pack(order + "HHII", 700, 1, len(body), pos))
        entries.sort(key=lambda e: struct.unpack(order + "H", e[:2])[0])
        f.seek(len(data))
        f.write(b"\0" * (len(data) % 2) + body)
        f.write(struct.pack(order + "H", len(entries)) + b"".join(entries) + struct.pack(order + "I", nxt))
        f.flush()
        os.fsync(f.fileno())
        f.seek(4)   # 모든 내용이 쓰인 뒤 마지막에 연결한다
        f.write(struct.pack(order + "I", ifd_at))


# --- 전달용 사본 만들기 ----------------------------------------------------------
METHOD_LABELS = {
    "embedded": "사진 파일 안에 보정값 포함",
    "sidecar": "RAW 옆에 .xmp 파일",
    "converted": "JPG로 변환한 뒤 보정값 포함",
}


def deliver(src: Path, dest_dir: Path, name: str, values: dict, is_raw: bool, as_shot_wb: bool = False) -> dict:
    """원본을 복사하고 사본에만 보정값을 붙인다. 만든 파일과 방식을 돌려준다."""
    src, ext = Path(src), Path(name).suffix.lower()
    dest = unique(dest_dir / name)
    if ext in (".heic", ".heif", ".webp"):
        return _deliver_converted(src, unique(dest_dir / f"{Path(name).stem}.jpg"), values)
    if ext in (".jpg", ".jpeg", ".png"):
        data = src.read_bytes()
        reader, writer = (read_png_xmp, write_png_xmp) if ext == ".png" else (read_jpeg_xmp, write_jpeg_xmp)
        packet = xmp.build_edit(values, is_raw=False, existing=reader(data), raw_file_name=dest.name)
        _check(packet, False)
        out = writer(data, xmp.packet_bytes(packet))
        _check(reader(out).decode("utf-8"), False)
        dest.write_bytes(out)
        return {"method": "embedded", "files": [dest.name]}
    if ext == ".dng":
        shutil.copyfile(src, dest)
        with open(dest, "rb") as f:
            old = read_tiff_xmp(f.read())
        packet = xmp.build_edit(values, is_raw=True, existing=old, raw_file_name=dest.name, as_shot_wb=as_shot_wb)
        _check(packet, True)
        try:
            append_dng_xmp(dest, xmp.packet_bytes(packet))
        except Exception:
            dest.unlink(missing_ok=True)
            raise
        return {"method": "embedded", "files": [dest.name]}
    # 카메라 전용 RAW는 파일을 건드리지 않고 이름이 같은 .xmp를 옆에 둔다
    side = dest.with_suffix(".xmp")
    if side.exists():
        dest = unique(dest_dir / name, also=".xmp")
        side = dest.with_suffix(".xmp")
    packet = xmp.build_edit(values, is_raw=True, raw_file_name=dest.name, sidecar_ext=ext, as_shot_wb=as_shot_wb)
    _check(packet, True)
    shutil.copyfile(src, dest)
    side.write_text(packet, encoding="utf-8")
    return {"method": "sidecar", "files": [dest.name, side.name]}


def _deliver_converted(src: Path, dest: Path, values: dict) -> dict:
    """HEIC·WebP는 보정값을 심는 공식 방법이 확인되지 않아 고품질 JPG 사본을 쓴다."""
    import io

    from PIL import Image, ImageOps

    with Image.open(src) as im:
        exif = im.getexif()
        exif.pop(274, None)     # 회전은 픽셀에 반영했으므로 표시를 지운다
        icc = im.info.get("icc_profile")
        buf = io.BytesIO()
        ImageOps.exif_transpose(im).convert("RGB").save(
            buf, "JPEG", quality=97, subsampling=0, exif=exif.tobytes(), **({"icc_profile": icc} if icc else {}))
    packet = xmp.build_edit(values, is_raw=False, raw_file_name=dest.name)
    _check(packet, False)
    dest.write_bytes(write_jpeg_xmp(buf.getvalue(), xmp.packet_bytes(packet)))
    return {"method": "converted", "files": [dest.name]}


def _check(packet: str, is_raw: bool) -> None:
    errs = xmp.validate(packet, kind="edit", is_raw=is_raw)
    if errs:
        raise EmbedError("보정값 검사에 실패했어요: " + ", ".join(errs))


def unique(path: Path, also: str | None = None) -> Path:
    """이미 있는 파일은 덮어쓰지 않고 번호를 붙인다."""
    n, p = 2, path
    while p.exists() or (also and p.with_suffix(also).exists()):
        p = path.with_name(f"{path.stem} ({n}){path.suffix}")
        n += 1
    return p
