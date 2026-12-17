"""서버에서 네이버 공개 목록을 받는 작은 도우미(브라우저 대신).

naver.comments.read_comments_direct 가 브라우저에 기대하는 api_get / api_get_many 를 그대로 흉내 낸다.
로그인 정보(쿠키)는 없고, 누구나 볼 수 있는 공개 댓글 목록만 받는다. 요청 사이 간격을 지켜 천천히 받는다.
"""
from __future__ import annotations

import gzip
import json
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from ..config import data_dir

_UA = ("Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko) "
       "Chrome/131.0.0.0 Mobile Safari/537.36")
_SELECTORS_FILE = Path(__file__).resolve().parent.parent / "naver" / "selectors.json"


def load_selectors() -> dict:
    sel = json.loads(_SELECTORS_FILE.read_text(encoding="utf-8"))
    override = data_dir() / "selectors.json"
    if override.exists():
        try:
            sel.update(json.loads(override.read_text(encoding="utf-8")))
        except Exception:
            pass
    return sel


class Throttled(Exception):
    """네이버가 '잠깐 쉬어 달라'(429)고 답함."""


class NaverHttp:
    """read_comments_direct·PostReader 가 쓰는 '브라우저' 자리에 들어가는 객체."""

    demo = False

    def __init__(self, settings_fn, gap_sec: float = 0.3):
        self._settings_fn = settings_fn
        self.sel = load_selectors()
        self._gap = gap_sec
        self._last = 0.0
        self._lock = threading.Lock()
        self._pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="naver-http")

    @property
    def settings(self):
        return self._settings_fn()

    def _wait_turn(self):
        with self._lock:
            d = self._gap - (time.time() - self._last)
            if d > 0:
                time.sleep(d)
            self._last = time.time()

    def api_get(self, url: str, referer: str = "", timeout_ms: int = 10000) -> str | None:
        self._wait_turn()
        req = urllib.request.Request(url, headers={
            "User-Agent": _UA, "Referer": referer or "https://m.blog.naver.com/", "Accept-Encoding": "gzip",
        })
        try:
            with urllib.request.urlopen(req, timeout=timeout_ms / 1000) as r:
                raw, enc = r.read(), r.headers.get("Content-Encoding")
        except urllib.error.HTTPError as e:
            if e.code == 429:
                raise Throttled() from e
            return None
        except Exception:
            return None
        if enc == "gzip":
            raw = gzip.decompress(raw)
        return raw.decode("utf-8", "replace")

    def api_get_many(self, urls_: list[str], timeout_ms: int = 10000, conc: int = 4) -> list | None:
        if not urls_:
            return []
        out: list = [None] * len(urls_)

        def one(i):
            try:
                out[i] = self.api_get(urls_[i], "", timeout_ms)
            except Throttled:
                out[i] = None
        list(self._pool.map(one, range(len(urls_))))
        return out
