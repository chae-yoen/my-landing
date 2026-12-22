"""사진 파일 읽기. 원본은 읽기 전용으로만 연다."""

from __future__ import annotations

import io
from dataclasses import dataclass, field
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageCms, ImageOps

from ..lightroom.embed import tiff_values
from . import whitebalance as wb

try:
    import pillow_heif

    pillow_heif.register_heif_opener()
    HEIC_OK = True
except ImportError:  # pragma: no cover - 설치가 깨진 환경에서만
    HEIC_OK = False

try:
    import rawpy

    RAW_OK = True
except ImportError:  # pragma: no cover
    RAW_OK = False

Image.MAX_IMAGE_PIXELS = 250_000_000

RENDERED_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"}
RAW_EXTS = {
    ".dng", ".cr2", ".cr3", ".nef", ".nrw", ".arw", ".sr2", ".raf", ".orf",
    ".rw2", ".pef", ".srw", ".rwl", ".3fr", ".iiq", ".erf", ".mrw",
}
SUPPORTED_EXTS = RENDERED_EXTS | RAW_EXTS

# Lightroom이 RAW를 처음 열 때의 기본 톤에 가깝게 만드는 근사 곡선 (sRGB 감마 기준)
_RAW_BASE_X = np.array([0, .05, .15, .30, .50, .70, .85, 1.0])
_RAW_BASE_Y = np.array([0, .045, .17, .37, .61, .81, .92, 1.0])


class UnsupportedImage(ValueError):
    """열 수 없는 파일. 메시지는 사용자에게 그대로 보여준다."""


@dataclass
class Photo:
    rgb: np.ndarray                      # load는 float32 0~1 (sRGB 감마), open_pixels는 정수
    is_raw: bool
    full_size: tuple[int, int]           # 회전을 반영한 원본 가로, 세로
    as_shot: tuple[float, float] | None = None
    meta: dict = field(default_factory=dict)

    def to_float(self, part: np.ndarray) -> np.ndarray:
        return (_raw_float if self.is_raw else _u8_float)(part)


def is_raw_name(name: str) -> bool:
    return Path(name).suffix.lower() in RAW_EXTS


def shrink(rgb: np.ndarray, long_edge: int | None) -> np.ndarray:
    h, w = rgb.shape[:2]
    if not long_edge or max(h, w) <= long_edge:
        return rgb
    s = long_edge / max(h, w)
    if rgb.dtype == np.uint8 and s > 0.5:     # 조금만 줄일 때는 반올림 오차가 보이지 않게 실수로 계산한다
        rgb = rgb.astype(np.float32)
    return cv2.resize(rgb, (max(1, round(w * s)), max(1, round(h * s))), interpolation=cv2.INTER_AREA)


def _ratio(v) -> float | None:
    try:
        return float(v)
    except (TypeError, ValueError, ZeroDivisionError):
        return None


def _exif_dict(exif) -> dict:
    out: dict = {}
    text = lambda v: str(v).replace("\x00", "").strip()  # noqa: E731
    if exif.get(271) or exif.get(272):
        out["camera"] = " ".join(text(v) for v in (exif.get(271), exif.get(272)) if v)
    sub = exif.get_ifd(0x8769)
    if sub.get(36867):
        out["taken_at"] = text(sub[36867])
    if sub.get(42036):
        out["lens"] = text(sub[42036])
    iso = sub.get(34855)
    if iso:
        out["iso"] = int(iso[0] if isinstance(iso, tuple) else iso)
    for tag, key in ((33434, "exposure_time"), (33437, "f_number"), (37386, "focal_length")):
        v = _ratio(sub.get(tag))
        if v:
            out[key] = v
    if sub.get(37385) is not None:
        out["flash"] = bool(int(sub[37385]) & 1)
    out["has_gps"] = bool(exif.get_ifd(0x8825))
    return out


def _read_exif(source) -> dict:
    try:
        if isinstance(source, Image.Image):
            return _exif_dict(source.getexif())
        exif = Image.Exif()
        with open(source, "rb") as fp:
            exif.load_from_fp(fp)
            return _exif_dict(exif)
    except Exception:  # EXIF가 깨져 있어도 사진 자체는 쓸 수 있어야 한다
        return {}


def _to_srgb(im: Image.Image) -> Image.Image:
    """Display P3 등 내장 색 프로필을 sRGB로 바꾼다 (아이폰/갤럭시 사진 색 틀어짐 방지)."""
    icc = im.info.get("icc_profile")
    if not icc:
        return im
    try:
        src = ImageCms.ImageCmsProfile(io.BytesIO(icc))
        if "srgb" in ImageCms.getProfileDescription(src).lower():
            return im
        return ImageCms.profileToProfile(im, src, ImageCms.createProfile("sRGB"), outputMode="RGB")
    except ImageCms.PyCMSError:
        return im


def _u8_float(a: np.ndarray) -> np.ndarray:
    return a.astype(np.float32) / 255


def _raw_float(a: np.ndarray) -> np.ndarray:
    return np.interp(a.astype(np.float32) / 65535, _RAW_BASE_X, _RAW_BASE_Y).astype(np.float32)


def _load_rendered(path: Path, long_edge: int | None) -> Photo:
    with Image.open(path) as im:
        meta = _read_exif(im)
        meta["icc"] = bool(im.info.get("icc_profile"))
        w, h = im.size
        if im.getexif().get(274, 1) in (5, 6, 7, 8):
            w, h = h, w
        if long_edge and im.format == "JPEG":
            im.draft("RGB", (long_edge, long_edge))  # 큰 JPG는 축소 디코딩으로 빠르게
        im = ImageOps.exif_transpose(im)
        if im.mode in ("RGBA", "LA", "PA") or "transparency" in im.info:
            icc = im.info.get("icc_profile")
            rgba = im.convert("RGBA")
            im = Image.new("RGB", rgba.size, "white")
            im.paste(rgba, mask=rgba.getchannel("A"))
            im.info["icc_profile"] = icc
        elif im.mode.startswith("I;16"):
            im = Image.fromarray((np.asarray(im) >> 8).astype(np.uint8)).convert("RGB")
        elif im.mode != "RGB" and not (im.mode == "CMYK" and im.info.get("icc_profile")):
            im = im.convert("RGB")
        im = _to_srgb(im)
        rgb = np.asarray(im if im.mode == "RGB" else im.convert("RGB"))
    return Photo(shrink(rgb, long_edge), False, (w, h), None, meta)


def _dng_as_shot(path: Path) -> tuple[float, float] | None:
    """DNG 안의 색 행렬로 촬영 색온도를 계산한다 (폰 DNG는 LibRaw 목록에 없는 경우가 많다).

    DNG 규격의 순서를 따른다: 두 행렬이 있으면 색온도에 맞춰 섞고, 값이 멈출 때까지 되풀이한다.
    """
    try:
        t = tiff_values(path, (50721, 50722, 50727, 50728, 50778, 50779))
        n = np.array(t[50728], float)
        ab = np.diag(t.get(50727, (1.0, 1.0, 1.0)))
        m1 = np.array(t[50721], float).reshape(3, 3)
        m2 = np.array(t[50722], float).reshape(3, 3) if 50722 in t else m1
        if n.shape != (3,) or (n <= 0).any():
            return None
        kelvin = {17: 2856, 20: 5503, 21: 6504, 22: 7504, 23: 5003, 24: 3200}
        t1, t2 = (kelvin.get(int(t.get(k, (d,))[0]), 5000) for k, d in ((50778, 17), (50779, 21)))
        guess = 5000.0
        for _ in range(20):
            g = 0.0 if t1 == t2 else float(np.clip((1 / guess - 1 / t1) / (1 / t2 - 1 / t1), 0, 1))
            out = wb.as_shot_from_camera(1 / n, ab @ (m1 * (1 - g) + m2 * g))
            if out is None or abs(out[0] - guess) < 1:
                break
            guess = out[0]
        return out
    except Exception:       # 규격과 다른 DNG여도 사진은 열려야 한다
        return None


def _load_raw(path: Path, long_edge: int | None) -> Photo:
    if not RAW_OK:
        raise UnsupportedImage("RAW 처리 모듈(rawpy)이 설치되어 있지 않아요.")
    # 한글 경로 문제를 피하려고 파일 이름 대신 열린 파일을 넘긴다
    with open(path, "rb") as f, rawpy.imread(f) as raw:
        w, h = raw.sizes.width, raw.sizes.height
        if raw.sizes.flip in (5, 6):
            w, h = h, w
        half = bool(long_edge and long_edge <= max(w, h) / 2)
        arr = raw.postprocess(
            use_camera_wb=True, no_auto_bright=True, output_bps=16, half_size=half,
            gamma=(2.4, 12.92), output_color=rawpy.ColorSpace.sRGB,
        )
        as_shot = wb.as_shot_from_camera(raw.camera_whitebalance, raw.rgb_xyz_matrix)
    if path.suffix.lower() == ".dng":
        as_shot = _dng_as_shot(path) or as_shot
    meta = _read_exif(path)
    meta["as_shot_estimated"] = as_shot is None
    return Photo(shrink(arr, long_edge), True, (w, h), as_shot or (5500.0, 0.0), meta)


def load(path: str | Path, long_edge: int | None = None) -> Photo:
    """rgb가 0~1 실수인 사진. 원본 크기로 열 때는 메모리를 적게 쓰는 open_pixels가 낫다."""
    p = open_pixels(path, long_edge)
    p.rgb = p.to_float(p.rgb)
    return p


def open_pixels(path: str | Path, long_edge: int | None = None) -> Photo:
    """rgb가 정수 그대로인 사진. to_float로 필요한 부분만 0~1 실수로 바꿔 쓴다."""
    path = Path(path)
    ext = path.suffix.lower()
    if ext not in SUPPORTED_EXTS:
        raise UnsupportedImage(f"지원하지 않는 형식이에요: {ext or '확장자 없음'}")
    try:
        return _load_raw(path, long_edge) if ext in RAW_EXTS else _load_rendered(path, long_edge)
    except UnsupportedImage:
        raise
    except Exception as e:
        raise UnsupportedImage(f"파일을 열 수 없어요. 손상됐거나 지원하지 않는 형식이에요. ({type(e).__name__})") from e
