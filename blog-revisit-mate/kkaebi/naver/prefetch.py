"""다음에 분석할 이웃들의 '최근 글 목록'을 뒤에서 미리 받아 둔다.

네이버 모바일 블로그가 공개로 제공하는 글 목록(제목·날짜·댓글 수)만 받는다.
로그인 정보는 쓰지도 보내지도 않는다. 요청 사이 간격을 지켜 천천히, 앞으로 몇 명만 받는다.
→ 글이 없거나 오래됐거나 댓글이 적은 이웃은 브라우저를 열지 않고 바로 건너뛸 수 있고,
  남은 이웃도 글 목록을 다시 읽지 않아도 돼서 분석이 빨라진다.
"""
from __future__ import annotations

import gzip
import json
import logging
import threading
import time
import urllib.error
import urllib.request
from collections import deque

from . import urls
from .posts import PostRef, parse_post_list_json

log = logging.getLogger(__name__)

_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
       "Chrome/131.0.0.0 Safari/537.36")


_NO_BLOG_CODES = {"not_exist_blog"}


def fetch_post_list(blog_id: str, timeout: float = 8.0) -> list[PostRef] | None:
    """공개 글 목록을 받는다. 실패하면 None (그러면 원래 방식으로 브라우저에서 읽음)."""
    req = urllib.request.Request(urls.post_list_api_url(blog_id), headers={
        "User-Agent": _UA, "Referer": urls.mobile_home_url(blog_id),
        "Accept": "application/json", "Accept-Encoding": "gzip",
    })
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw, enc = r.read(), r.headers.get("Content-Encoding")
    except urllib.error.HTTPError as e:
        if e.code == 429:
            raise
        # 없는 블로그는 404 와 함께 이유를 JSON 으로 알려 준다
        try:
            raw, enc = e.read(), e.headers.get("Content-Encoding")
        except Exception:
            return None
    if enc == "gzip":
        raw = gzip.decompress(raw)
    try:
        data = json.loads(raw.decode("utf-8"))
    except ValueError:
        return None
    if not isinstance(data, dict):
        return None
    if data.get("isSuccess") is not True:
        code = str((data.get("error") or {}).get("code") or "")
        # 네이버가 '그런 블로그 없음'이라고 분명히 답한 경우만 바로 '글 없음'(빈 목록)으로 본다
        return [] if code in _NO_BLOG_CODES else None
    items = (data.get("result") or {}).get("items")
    refs = parse_post_list_json(data, blog_id)
    if not refs and isinstance(items, list) and not items:
        return []  # 공개 글이 하나도 없음
    return refs or None


class PostListPrefetcher:
    """한 줄로 천천히(간격 유지) 받아 두는 작은 일꾼 스레드."""

    def __init__(self, gap_sec: float = 1.0, fetch=fetch_post_list):
        self.gap = gap_sec
        self.fetch = fetch
        self._cache: dict[str, list[PostRef] | None] = {}
        self._queue: deque[str] = deque()
        self._busy: str | None = None
        self._cv = threading.Condition()
        self._quit = False
        self._paused_until = 0.0
        self._last = 0.0
        self._t = threading.Thread(target=self._loop, name="post-list-prefetch", daemon=True)
        self._t.start()

    def want(self, blog_ids):
        with self._cv:
            for bid in blog_ids:
                if bid and bid not in self._cache and bid != self._busy and bid not in self._queue:
                    self._queue.append(bid)
            self._cv.notify()

    def want_first(self, blog_id: str):
        """지금 바로 필요한 이웃: 줄 맨 앞으로(뒤에 줄 서서 기다리지 않게)."""
        with self._cv:
            if not blog_id or blog_id in self._cache or blog_id == self._busy:
                return
            try:
                self._queue.remove(blog_id)
            except ValueError:
                pass
            self._queue.appendleft(blog_id)
            self._cv.notify()

    def get(self, blog_id: str, wait: float = 0.0) -> list[PostRef] | None:
        """받아 둔 목록. [] = 글이 없거나 없는 블로그(확실), None = 모름(브라우저로 확인). 받는 중이면 wait 초까지 기다림."""
        end = time.time() + wait
        if self._paused_until > time.time():
            wait = 0.0  # 네이버가 쉬라고 해서 쉬는 중: 기다리지 말고 원래 방식으로
            end = time.time()
        with self._cv:
            while blog_id not in self._cache and (blog_id == self._busy or blog_id in self._queue):
                left = end - time.time()
                if left <= 0:
                    break
                self._cv.wait(left)
            return self._cache.get(blog_id)

    def known(self, blog_id: str) -> bool:
        with self._cv:
            return blog_id in self._cache

    def forget(self, blog_id: str):
        with self._cv:
            self._cache.pop(blog_id, None)

    def stop(self):
        with self._cv:
            self._quit = True
            self._queue.clear()
            self._cv.notify_all()

    def _loop(self):
        while True:
            with self._cv:
                while not self._quit and not self._queue:
                    self._cv.wait()
                if self._quit:
                    return
                bid = self._queue.popleft()
                self._busy = bid
            wait = max(self._paused_until, self._last + self.gap) - time.time()
            if wait > 0:
                time.sleep(wait)
            self._last = time.time()
            refs = None
            try:
                refs = self.fetch(bid)
            except urllib.error.HTTPError as e:
                if e.code == 429:  # 너무 많다고 하면 한참 쉰다(우회하지 않음)
                    self._paused_until = time.time() + 300
            except Exception as e:  # 네트워크 문제 등: 그냥 브라우저 방식으로 읽게 둔다
                log.info("prefetch %s failed: %s", bid, e)
            with self._cv:
                self._cache[bid] = refs
                self._busy = None
                self._cv.notify_all()
