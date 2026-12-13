"""내 이웃 목록에서 '서로이웃'만 골라낸다.

네이버 모바일 블로그의 [내 이웃 목록] 화면이 쓰는 목록(로그인한 본인만 볼 수 있음)을 그대로 읽는다.
목록의 각 이웃에는 관계(relation)가 있다: 0 = 이웃(나만 추가), 1 = 서로이웃, 3 = RSS.
읽기만 하고 이웃 추가·삭제 같은 변경은 하지 않는다.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field

from .errors import STEP_STOPS, BlockedByNaver, is_closed_error

log = logging.getLogger(__name__)

MAX_PAGES = 110  # 이웃은 최대 5,000명(한 쪽에 50명) → 100쪽이면 충분
_MUTUAL_WORDS = {"1", "BOTH_NEIGHBOR", "MUTUALBUDDY", "BOTHBUDDY", "BOTHNEIGHBOR"}


def my_buddies_url(my_id: str, page: int) -> str:
    return f"https://m.blog.naver.com/api/blogs/{my_id}/my-buddies?pageNo={page}&sortType=2"


def is_mutual(rel) -> bool:
    if isinstance(rel, bool):
        return False
    if isinstance(rel, (int, float)):
        return int(rel) == 1
    return str(rel or "").strip().upper() in _MUTUAL_WORDS


@dataclass
class MutualResult:
    ok: bool
    mutual: set[str] = field(default_factory=set)
    total: int = 0  # 읽은 이웃 수
    reason: str = ""


def parse_page(data) -> tuple[list[tuple[str, object]], int, str]:
    """한 쪽 → ([(blogId, relation)], 전체 쪽 수, 오류 코드)."""
    if not isinstance(data, dict):
        return [], 0, "bad"
    if data.get("isSuccess") is False:
        return [], 0, str((data.get("error") or {}).get("code") or "fail")
    r = data.get("result") or {}
    items = [(str(x.get("blogId") or ""), x.get("relation")) for x in (r.get("buddyList") or []) if isinstance(x, dict)]
    try:
        pages = int(r.get("totalPageCount") or 0)
    except (TypeError, ValueError):
        pages = 0
    return [(b, rel) for b, rel in items if b], pages, ""


def _get(b, url: str, referer: str):
    """로그인한 브라우저로 목록 한 쪽을 받는다(분석용 탭 안에서, 안 되면 그 탭을 그 주소로 옮겨서)."""
    try:
        text = b.api_get(url, referer=referer, timeout_ms=8000)
        if text:
            return json.loads(text)
    except (BlockedByNaver, *STEP_STOPS):
        raise
    except Exception as e:
        if is_closed_error(e):
            raise
    try:
        resp = b.goto(url, settle=False, referer=referer)
        if resp is not None:
            return resp.json()
    except (BlockedByNaver, *STEP_STOPS):
        raise
    except Exception as e:
        if is_closed_error(e):
            raise
        log.info("buddy list read failed: %s", e)
    return None


def fetch_mutual_ids(b, my_id: str) -> MutualResult:
    """내 서로이웃 블로그 아이디 모음. 못 읽으면 ok=False 와 이유."""
    ref = f"https://m.blog.naver.com/{my_id}"
    first = _get(b, my_buddies_url(my_id, 1), ref)
    items, pages, err = parse_page(first)
    if err == "notlogined":
        return MutualResult(False, reason="네이버에 로그인되어 있지 않아요")
    if first is None or err:
        return MutualResult(False, reason=f"내 이웃 목록을 받지 못했어요({err or '응답 없음'})")
    pages = max(1, min(pages, MAX_PAGES))
    rest = [my_buddies_url(my_id, p) for p in range(2, pages + 1)]
    if rest:
        texts = b.api_get_many(rest, timeout_ms=8000, conc=3)
        if texts is None:
            texts = [None] * len(rest)
        for u, t in zip(rest, texts):
            d = None
            if t:
                try:
                    d = json.loads(t)
                except ValueError:
                    d = None
            if d is None:
                d = _get(b, u, ref)
            more, _, e2 = parse_page(d)
            if d is None or e2:
                return MutualResult(False, reason=f"내 이웃 목록 {rest.index(u) + 2}쪽을 받지 못했어요")
            items += more
    if items and all(rel is None for _, rel in items):
        # 관계가 하나도 안 적혀 오면(로그인한 본인 목록이 아니거나 네이버 화면이 바뀜) 판단하지 않는다
        return MutualResult(False, total=len(items), reason="이웃 목록에 서로이웃 표시가 없어요(로그인한 계정의 블로그가 맞는지 확인해 주세요)")
    return MutualResult(True, {bid for bid, rel in items if is_mutual(rel)}, len(items))
