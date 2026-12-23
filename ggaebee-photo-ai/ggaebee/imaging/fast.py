"""픽셀별 계산의 C 버전(_fast.c)을 불러온다. 없으면 develop.py의 numpy 계산을 그대로 쓰고, 결과는 같다.

서버 이미지를 만들 때 한 번 빌드한다(Dockerfile). 직접 할 때: python -m ggaebee.imaging.fast
"""

from __future__ import annotations

import ctypes
import shutil
import subprocess
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:        # 빌드할 때는 numpy가 없어도 된다
    import numpy as np

SRC = Path(__file__).with_name("_fast.c")
LIB = Path(__file__).with_name("_fast.so")
_P = ctypes.POINTER(ctypes.c_float)


class Look(ctypes.Structure):
    _fields_ = [(k, ctypes.c_float) for k in ("tex", "cla", "deh", "vib", "sat")] + [
        ("has_color", ctypes.c_int), ("has_grade", ctypes.c_int), ("mid", ctypes.c_float), ("width", ctypes.c_float),
        ("tint", ctypes.c_float * 12), ("curve", _P * 4), ("hue", _P), ("hsat", _P), ("hlum", _P)]


def ptr(a: np.ndarray | None):
    """C로 넘길 주소. 모양이 다르면 엉뚱한 메모리를 읽게 되므로 여기서 막는다."""
    if a is None:
        return None
    if a.dtype.str != "<f4" or not a.flags.c_contiguous:
        raise TypeError("이어진 float32 배열만 넘길 수 있어요")
    return a.ctypes.data_as(_P)


def build(out: Path = LIB) -> Path:
    cc = shutil.which("gcc") or shutil.which("cc")
    if not cc:
        raise SystemExit("C 컴파일러(gcc)가 없어요")
    subprocess.run([cc, "-O3", "-ffast-math", "-fPIC", "-shared", "-fvisibility=hidden", "-Wall", "-Wextra", "-Werror", str(SRC), "-o", str(out), "-lm"], check=True)
    return out


def load(path: Path = LIB):
    if not path.exists():
        return None
    try:
        lib = ctypes.CDLL(str(path))
        n, f = ctypes.c_long, ctypes.c_float
        for name, args in (("gg_expose", [_P, _P, n, _P, f, _P, _P]), ("gg_tone", [_P, _P, n, _P, _P]),
                           ("gg_color", [_P, _P, _P, _P, _P, n, ctypes.POINTER(Look)]), ("gg_sharpen", [_P, _P, _P, _P, n, f])):
            fn = getattr(lib, name)
            fn.argtypes, fn.restype = args, None
        return lib
    except (OSError, AttributeError):       # 다른 컴퓨터에서 만든 파일이면 그냥 numpy로 계산한다
        return None


C = load()

if __name__ == "__main__":
    print(build())
