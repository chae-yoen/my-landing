"""이웃 게시글 본문을 브라우저 없이 바로 받아 읽는다(분석용).

네이버 모바일 블로그 글 주소(m.blog.naver.com/아이디/글번호)는 본문을 화면 HTML 안에 그대로 담아 보내 준다.
그래서 브라우저 탭을 열어 화면이 다 뜨기를 기다리지 않고, 공개 글 HTML 한 장만 받아 본문 글자만 뽑는다.
- 보통 0.5~1초면 끝나고, 브라우저가 멈칫해도 영향을 받지 않는다.
- 받는 동안 [건너뛰기]를 누르면 기다리던 걸 그냥 버리고 바로 다음 이웃으로 간다(브라우저를 붙잡지 않으니까).
- 로그인 정보(쿠키)는 쓰지도 보내지도 않는다. 누구나 볼 수 있는 공개 글만 이렇게 읽고,
  이웃 공개 글처럼 로그인해야 보이는 글은 원래 방식(로그인한 브라우저)으로 읽는다.
- 사진·캡션·광고·태그·댓글은 읽지 않는다(브라우저에서 읽을 때와 같은 규칙: selectors.json 의 post_remove).
"""
from __future__ import annotations

import gzip
import re
import urllib.error
import urllib.request
from html.parser import HTMLParser

from . import urls

_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
       "Chrome/131.0.0.0 Safari/537.36")

_VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track",
         "wbr"}
# 브라우저에서 읽을 때(_EXTRACT_JS)와 같은 '줄 바꿈 블록'
_BLOCK = {"p", "div", "li", "br", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "section", "article", "blockquote",
          "ul", "ol", "table", "figcaption", "dd", "dt"}
_RAW_TEXT = {"script", "style", "noscript", "textarea", "template"}
LIMIT = 6000  # 본문은 앞부분만 있으면 됨(브라우저 쪽과 같은 값)


class TooManyRequests(Exception):
    """네이버가 '잠깐 쉬어 달라'(429)고 답함."""


def fetch_post_html(blog_id: str, log_no: str, timeout: float = 8.0) -> str | None:
    """공개 글 HTML 을 받는다. 못 받으면 None (그러면 원래 방식으로 브라우저에서 읽음)."""
    req = urllib.request.Request(urls.mobile_post_url(blog_id, log_no), headers={
        "User-Agent": _UA, "Accept": "text/html", "Accept-Language": "ko-KR,ko;q=0.9", "Accept-Encoding": "gzip",
    })
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw, enc = r.read(), r.headers.get("Content-Encoding")
    except urllib.error.HTTPError as e:
        if e.code == 429:
            raise TooManyRequests() from e
        return None
    if enc == "gzip":
        raw = gzip.decompress(raw)
    return raw.decode("utf-8", "replace")


# ------------------------------------------------------------------ 아주 작은 HTML 트리
class _El:
    __slots__ = ("tag", "attrs", "kids", "parent", "cls")

    def __init__(self, tag: str, attrs: dict, parent):
        self.tag = tag
        self.attrs = attrs
        self.kids: list = []  # _El 또는 str(글자)
        self.parent = parent
        self.cls = set((attrs.get("class") or "").split())


class _Tree(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = _El("#root", {}, None)
        self.cur = self.root
        self.props: dict | None = None  # <div id="_post_property" ...> 의 속성(댓글 허용·댓글 수)

    def handle_starttag(self, tag, attrs):
        a = {k.lower(): (v if v is not None else "") for k, v in attrs}
        if self.props is None and a.get("id") == "_post_property":
            self.props = {k.lower(): v for k, v in a.items()}
        el = _El(tag, a, self.cur)
        self.cur.kids.append(el)
        if tag not in _VOID:
            self.cur = el

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in _VOID and self.cur.tag == tag:
            self.cur = self.cur.parent

    def handle_endtag(self, tag):
        # 닫는 태그가 어긋나 있으면(HTML 에선 흔함) 가장 가까운 같은 태그까지 닫는다. 없으면 무시
        n = self.cur
        while n is not None and n.tag != tag:
            n = n.parent
        if n is not None and n.parent is not None:
            self.cur = n.parent

    def handle_data(self, data):
        self.cur.kids.append(data)


# ------------------------------------------------------------------ 간단한 CSS 선택자(selectors.json 에 쓰는 정도만)
_SIMPLE = re.compile(r"""([a-zA-Z][\w-]*)|\.([\w-]+)|\#([\w-]+)|\[([\w-]+)(?:([*^$]?=)['"]?([^'"\]]*)['"]?)?\]""")


def _parse_simple(s: str):
    parts, pos = [], 0
    while pos < len(s):
        m = _SIMPLE.match(s, pos)
        if not m:
            return None  # 모르는 문법: 이 선택자는 쓰지 않음
        parts.append(m.groups())
        pos = m.end()
    return parts


def _compile(sel: str):
    chain = []
    for tok in sel.split():
        p = _parse_simple(tok)
        if p is None:
            return None
        chain.append(p)
    return chain or None


def _match_simple(el: _El, parts) -> bool:
    for tag, cls, idv, attr, op, val in parts:
        if tag and el.tag != tag.lower():
            return False
        if cls and cls not in el.cls:
            return False
        if idv and el.attrs.get("id") != idv:
            return False
        if attr:
            have = el.attrs.get(attr.lower())
            if have is None:
                return False
            if op == "=" and have != val:
                return False
            if op == "*=" and val not in have:
                return False
            if op == "^=" and not have.startswith(val):
                return False
            if op == "$=" and not have.endswith(val):
                return False
    return True


def _matches(el: _El, chain) -> bool:
    if not _match_simple(el, chain[-1]):
        return False
    i, n = len(chain) - 2, el.parent
    while i >= 0 and n is not None:
        if n.tag != "#root" and _match_simple(n, chain[i]):
            i -= 1
        n = n.parent
    return i < 0


def _iter(el: _El):
    stack = [el]
    while stack:
        n = stack.pop()
        yield n
        stack.extend(k for k in reversed(n.kids) if isinstance(k, _El))


def _find(root: _El, chain):
    for n in _iter(root):
        if n.tag != "#root" and _matches(n, chain):
            return n
    return None


def _hidden(el: _El) -> bool:
    st = (el.attrs.get("style") or "").replace(" ", "").lower()
    return "display:none" in st or "visibility:hidden" in st or "hidden" in el.attrs


def _text(el: _El, skip=None, limit: int = LIMIT) -> str:
    out: list[str] = []
    got = 0

    def walk(n):
        nonlocal got
        for k in n.kids:
            if got > limit:
                return
            if isinstance(k, str):
                out.append(k)
                got += len(k)
                continue
            if k.tag in _RAW_TEXT or _hidden(k) or (skip and skip(k)):
                continue
            if k.tag == "br":
                out.append("\n")
                continue
            walk(k)
            if k.tag in _BLOCK:
                out.append("\n")

    walk(el)
    return "".join(out)


def parse_post_html(html_text: str, sel: dict) -> dict:
    """받은 HTML 에서 제목·본문 글자·댓글 허용 여부를 뽑는다(브라우저의 _EXTRACT_JS 와 같은 결과 모양).

    반환: {title, body(None=본문 영역 없음), pageText, comment_enable(None=모름), comment_count(None=모름)}
    """
    t = _Tree()
    try:
        t.feed(html_text or "")
        t.close()
    except Exception:  # noqa: BLE001  아주 망가진 HTML
        pass
    root = t.root

    title = ""
    for s in sel.get("post_title", []):
        ch = _compile(s)
        if not ch:
            continue
        e = _find(root, ch)
        if e is None:
            continue
        title = (e.attrs.get("content") or _text(e, limit=500) or "").strip()
        if title:
            break

    remove = [c for c in (_compile(s) for s in sel.get("post_remove", [])) if c]

    def skip(el):
        return any(_matches(el, c) for c in remove)

    body = None
    for s in sel.get("post_content", []):
        ch = _compile(s)
        if not ch:
            continue
        c = _find(root, ch)
        if c is not None:
            body = _text(c, skip)
            break

    bodies = [n for n in root.kids if isinstance(n, _El)]
    page_text = _text(bodies[0] if len(bodies) == 1 else root, limit=4000)[:4000]

    props = t.props or {}
    ce = (props.get("commentenable") or "").strip().lower()
    cc = (props.get("commentcount") or "").strip()
    return {
        "title": title,
        "body": body,
        "pageText": page_text,
        "comment_enable": True if ce == "true" else False if ce == "false" else None,
        "comment_count": int(cc) if cc.isdigit() else None,
    }


MY_COMMENT_PAGES = 10  # 댓글이 많은 글도 1000개까지는 다 본다(인기 글은 내 댓글이 둘째 쪽 뒤에 있을 수 있음)
MY_LIKE_PAGES = 3  # 공감은 최근 300명까지
REASON_COMMENT = "이미 내가 댓글을 단 게시글이에요"
REASON_LIKE = "이미 내가 공감을 누른 게시글이에요"


def trace_reason(trace) -> str:
    """fetch_my_trace 결과 → 건너뛴 이유."""
    return REASON_LIKE if trace == "like" else REASON_COMMENT


def _get_text(url: str, referer: str, timeout: float) -> str | None:
    req = urllib.request.Request(url, headers={"User-Agent": _UA, "Referer": referer, "Accept-Encoding": "gzip"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw, enc = r.read(), r.headers.get("Content-Encoding")
    except urllib.error.HTTPError as e:
        if e.code == 429:
            raise TooManyRequests() from e
        return None
    except (OSError, ValueError):
        return None
    if enc == "gzip":
        raw = gzip.decompress(raw)
    return raw.decode("utf-8", "replace")


def _cbox_result(blog_id: str, blog_no: str, log_no: str, page: int, timeout: float) -> dict | None:
    from .comments import parse_jsonp

    text = _get_text(urls.cbox_list_api_url(blog_no, log_no, page), urls.comment_list_url(blog_id, log_no), timeout)
    if text is None:
        return None
    try:
        data = parse_jsonp(text)
    except Exception:  # noqa: BLE001
        return None
    if not isinstance(data, dict) or data.get("success") is not True:
        return None
    return data.get("result") or {}


def _has_mine(result: dict, my_blog_id: str) -> bool:
    for c in result.get("commentList") or []:
        if not isinstance(c, dict) or c.get("deleted"):
            continue
        if c.get("mine") or (c.get("profileUserId") or "") == my_blog_id:
            return True
    return False


def fetch_has_my_comment(blog_id: str, blog_no: str, log_no: str, my_blog_id: str,
                         timeout: float = 8.0, max_pages: int = MY_COMMENT_PAGES) -> bool | None:
    """이 글에 내 댓글이 이미 있는지(같은 글에 두 번 쓰지 않으려고). 모르면 None.

    공개 댓글 목록(100개씩)에서 '내 블로그 아이디'로 쓴 댓글이 있는지만 본다. 첫 쪽에서 전체 쪽 수를 알고
    나머지 쪽은 한꺼번에 받는다(댓글 300개인 글도 1초 남짓). 다른 사람 댓글 내용은 저장하지도 AI 에 보내지도 않는다.
    로그인 정보는 쓰지 않는다.
    """
    if not (blog_no and my_blog_id):
        return None
    first = _cbox_result(blog_id, blog_no, log_no, 1, timeout)
    if first is None:
        return None
    if _has_mine(first, my_blog_id):
        return True
    try:
        last = int((first.get("pageModel") or {}).get("lastPage") or 1)
    except (TypeError, ValueError):
        last = 1
    rest = list(range(2, min(last, max(1, int(max_pages))) + 1))
    if not rest:
        return False
    from concurrent.futures import ThreadPoolExecutor

    unknown = last > max_pages  # 1000개 넘는 글은 다 못 봄
    with ThreadPoolExecutor(max_workers=min(4, len(rest))) as ex:
        for res in ex.map(lambda pg: _cbox_result(blog_id, blog_no, log_no, pg, timeout), rest):
            if res is None:
                unknown = True
            elif _has_mine(res, my_blog_id):
                return True
    return None if unknown else False


def fetch_has_my_like(blog_id: str, log_no: str, my_blog_id: str, timeout: float = 8.0,
                      max_pages: int = MY_LIKE_PAGES) -> bool | None:
    """이 글에 내가 이미 공감을 눌렀는지. 모르면 None.

    누구나 볼 수 있는 '공감한 사람' 목록(최근 공감부터)에서 내 블로그 아이디만 찾는다. 로그인 정보는 쓰지 않고,
    목록의 다른 사람 아이디는 저장하지 않는다. 공감은 프로그램이 누르지 않는다(보기만 함).
    """
    import json

    if not my_blog_id:
        return None
    before = "9999999999999"
    referer = f"https://m.blog.naver.com/SympathyHistoryList.naver?blogId={blog_id}&logNo={log_no}"
    for _ in range(max(1, int(max_pages))):
        text = _get_text(urls.sympathy_users_api_url(blog_id, log_no, before), referer, timeout)
        if text is None:
            return None
        try:
            data = json.loads(text)
        except ValueError:
            return None
        if not isinstance(data, dict) or data.get("isSuccess") is not True:
            return None
        res = data.get("result") or {}
        users = res.get("sympathyUserViewList") or []
        if any(isinstance(u, dict) and u.get("userId") == my_blog_id for u in users):
            return True
        nxt = res.get("nextTimeStamp")
        if len(users) < 100 or not nxt or nxt == -1:
            return False
        before = str(nxt)
    return None  # 공감한 사람이 아주 많아 다 못 봄


def fetch_my_trace(blog_id: str, blog_no: str, log_no: str, my_blog_id: str, timeout: float = 8.0):
    """이 글에 내가 이미 다녀간 흔적이 있는지: 'comment'(내 댓글) / 'like'(내 공감) / False(없음) / None(모름).

    댓글 목록과 공감 목록을 동시에 본다(보통 1초 안팎). 둘 다 공개 정보만 읽고, 아무것도 누르거나 쓰지 않는다.
    """
    if not my_blog_id:
        return None
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=1) as ex:
        like_fut = ex.submit(fetch_has_my_like, blog_id, log_no, my_blog_id, timeout)
        mine = fetch_has_my_comment(blog_id, blog_no, log_no, my_blog_id, timeout)
        if mine:
            like_fut.cancel()
            return "comment"
        liked = like_fut.result()
    if liked:
        return "like"
    if mine is False and liked is False:
        return False
    return None
