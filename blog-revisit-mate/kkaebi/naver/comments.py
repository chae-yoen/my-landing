"""게시글 댓글 목록 읽기.

두 가지 방법을 함께 쓴다.
1) 페이지가 스스로 불러오는 네이버 댓글(cbox) 응답(JSON)을 '엿듣기'
2) 화면(DOM)에 그려진 댓글 목록 읽기
둘 중 얻은 정보를 합쳐 작성자 닉네임/블로그 아이디/내 댓글 여부를 판단한다.
"""
from __future__ import annotations

import html
import json
import random
import re
import time
from dataclasses import dataclass, field

from . import urls
from .errors import SkipVisit

_ID_KEYS = ("profileUserId", "userBlogId", "blogId", "userId", "writerId")
_NICK_KEYS = ("userName", "nickname", "userNickname", "nickName", "writerName")


@dataclass
class Comment:
    nickname: str = ""
    blog_id: str | None = None
    text: str = ""
    mine: bool = False
    deleted: bool = False
    source: str = ""
    secret: bool = False  # 비밀댓글이라 작성자를 볼 수 없음(삭제된 게 아님)


@dataclass
class CommentPage:
    comments: list[Comment] = field(default_factory=list)
    can_write: bool = True
    disabled_reason: str = ""
    pages_checked: int = 1
    post_data: dict | None = None  # 같은 화면에서 함께 읽은 게시글 제목/본문(있으면)
    comment_late: bool = False  # 댓글 영역이 늦게 떠서 기다리지 않음(쓸 수 있는지·내 댓글은 댓글 창에서 확인)


# ----------------------------------------------------------------------
def parse_jsonp(text: str):
    text = text.strip()
    if text.startswith("{") or text.startswith("["):
        return json.loads(text)
    s, e = text.find("("), text.rfind(")")
    if s == -1 or e == -1:
        raise ValueError("JSONP 형식 아님")
    return json.loads(text[s + 1 : e])


def _iter_comment_dicts(obj):
    if isinstance(obj, dict):
        # 실제 댓글 객체만: commentNo 와 함께 본문(contents)이나 작성자 정보가 있어야 한다.
        # (첨부 이미지 객체 등도 commentNo 를 갖고 있어서 그것만으로는 판단하지 않음)
        if "contents" in obj and any(k in obj for k in _NICK_KEYS + _ID_KEYS + ("userIdNo",)):
            yield obj
        for v in obj.values():
            if isinstance(v, (dict, list)):
                yield from _iter_comment_dicts(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from _iter_comment_dicts(v)


_TAG_RE = re.compile(r"<[^>]+>")


def html_to_text(s: str) -> str:
    """네이버 댓글 본문(<br> 등 HTML 포함)을 일반 텍스트로."""
    s = re.sub(r"(?i)<br\s*/?>", "\n", s or "")
    s = _TAG_RE.sub("", s)
    return html.unescape(s).strip()


def comment_from_json(d: dict) -> Comment:
    bid = None
    for k in _ID_KEYS:
        v = d.get(k)
        if isinstance(v, str) and urls.is_valid_blog_id(v):
            bid = v
            break
    if not bid:
        for v in d.values():
            if isinstance(v, str) and "blog.naver.com" in v:
                bid = urls.blog_id_from_text(v)
                if bid:
                    break
    nick = next((str(d[k]) for k in _NICK_KEYS if d.get(k)), "")
    # 비밀댓글: 네이버가 작성자·내용을 숨겨서 주면(visible=false) 누가 썼는지 알 수 없다 → 삭제가 아니라 '비밀댓글'로 센다
    secret = bool(d.get("secret")) and (d.get("visible") is False or not bid)
    deleted = (
        bool(d.get("deleted"))
        or bool(d.get("blind"))
        or d.get("status") in (1, "1", "DELETED")
        or d.get("visible") is False
    )
    if secret:
        deleted = True  # 목록·내 댓글 찾기에서는 그대로 빼 둔다
    return Comment(
        nickname=nick.strip(),
        blog_id=bid,
        text=html_to_text(str(d.get("contents") or "")),
        mine=bool(d.get("mine")),
        deleted=deleted,
        source="json",
        secret=secret,
    )


def comments_from_payload(payload) -> list[Comment]:
    out, seen = [], set()
    for d in _iter_comment_dicts(payload):
        key = d.get("commentNo") or id(d)
        if key in seen:
            continue
        seen.add(key)
        out.append(comment_from_json(d))
    return out


def read_comments_direct(browser, blog_id: str, blog_no: str, log_no: str, max_pages: int,
                         strict: bool = False, known_total: int | None = None) -> CommentPage | None:
    """댓글 창을 열지 않고 댓글 목록만 바로 읽는다(최신 댓글부터 100개씩). 못 읽으면 None → 원래 방식으로.

    known_total(글 목록에서 미리 안 댓글 수)이 있으면 1쪽부터 마지막 쪽까지 처음부터 한꺼번에 받는다
    (1쪽을 받고 나서야 쪽 수를 알던 예전보다 한 번 덜 기다림). 1쪽의 실제 쪽 수와 다르면 모자란 쪽만 더 받는다.
    strict=True(댓글 작성자 불러오기): 한 쪽이라도 끝내 못 받으면 None → 빠짐없이 읽는 원래 방식으로.
    """
    if not blog_no:
        return None
    referer = urls.comment_list_url(blog_id, log_no)
    many = getattr(browser, "api_get_many", None)
    cap = max(1, int(max_pages or 1))

    def parse(text):
        if not text:
            return None
        try:
            data = parse_jsonp(text)
        except Exception:
            return None
        if not isinstance(data, dict) or data.get("success") is not True:
            return None
        return data

    def fetch(nums: list[int]) -> dict[int, dict]:
        out = {}
        if not nums:
            return out
        texts = many([urls.cbox_list_api_url(blog_no, log_no, n) for n in nums], conc=10) if many else None
        for n, t in zip(nums, texts or []):
            d = parse(t)
            if d is not None:
                out[n] = d
        return out

    got: dict[int, dict] = {}
    guess = 0
    if known_total is not None and known_total >= 0:
        guess = min(cap, max(1, (int(known_total) + 99) // 100))
        got = fetch(list(range(1, guess + 1)))
    first = got.get(1) or parse(browser.api_get(urls.cbox_list_api_url(blog_no, log_no, 1), referer))
    if first is None:
        return None
    got[1] = first
    pm = (first.get("result") or {}).get("pageModel") or {}
    try:
        last = int(pm.get("lastPage") or pm.get("totalPages") or 1)
    except (TypeError, ValueError):
        last = 1
    want = list(range(2, min(last, cap) + 1))
    got.update(fetch([n for n in want if n not in got]))
    for n in want:  # 못 받은 쪽은 하나씩 한 번 더
        if n not in got:
            d = parse(browser.api_get(urls.cbox_list_api_url(blog_no, log_no, n), referer))
            if d is not None:
                got[n] = d
            elif strict:
                return None
            else:
                break
    out: list[Comment] = list(comments_from_payload(first))
    pages = 1
    for n in want:
        if n not in got:
            break
        out.extend(comments_from_payload(got[n]))
        pages += 1
    return CommentPage(comments=out, pages_checked=pages)


_DOM_JS = r"""
(sel) => {
  const first = (root, list) => { for (const s of list) { try { const e = root.querySelector(s); if (e) return e; } catch (e) {} } return null; };
  let nodes = [];
  for (const s of sel.comment_item) { nodes = Array.from(document.querySelectorAll(s)); if (nodes.length) break; }
  const out = [];
  for (const li of nodes) {
    const cls = (li.className || '') + '';
    const nickEl = first(li, sel.comment_nick);
    const linkEl = first(li, sel.comment_link);
    const textEl = first(li, sel.comment_text);
    const links = Array.from(li.querySelectorAll('a[href]')).map(a => a.href).slice(0, 6);
    out.push({
      nick: nickEl ? nickEl.innerText.trim() : '',
      href: linkEl ? linkEl.href : '',
      links,
      text: textEl ? textEl.innerText.trim() : '',
      mine: sel.comment_mine_class.some(c => cls.includes(c)) || /mine\s*:\s*true/.test(li.getAttribute('data-info') || ''),
      hasDel: sel.comment_delete_btn.some(s => { try { return !!li.querySelector(s); } catch (e) { return false; } }),
      deleted: sel.comment_deleted_class.some(c => cls.includes(c)),
    });
  }
  const body = document.body ? document.body.innerText : '';
  const hasContainer = sel.comment_container.some(s => { try { return !!document.querySelector(s); } catch (e) { return false; } });
  const hasWrite = sel.comment_write_area.some(s => { try { return !!document.querySelector(s); } catch (e) { return false; } });
  return {items: out, bodyText: body.slice(0, 6000), hasContainer, hasWrite};
}
"""

_CLICK_MORE_JS = r"""
(list) => {
  for (const s of list) {
    let els = [];
    try { els = Array.from(document.querySelectorAll(s)); } catch (e) { continue; }
    for (const el of els) {
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || el.offsetParent === null) continue;
      el.scrollIntoView({block: 'center'});
      el.click();
      return true;
    }
  }
  return false;
}
"""


def _finished_body(req) -> str | None:
    """다 받아진 댓글 목록 요청의 본문(성공 응답만). Request 대신 Response 가 와도 처리."""
    try:
        resp = req.response() if hasattr(req, "failure") else req
        if resp is None or resp.status != 200:
            return None
        return resp.text()
    except Exception:
        return None


_READY_JS = """([sel, disabled, gone, postSel]) => {
  try { if (document.querySelector(sel)) return 'ready'; } catch (e) {}
  const b = document.body ? document.body.innerText : '';
  // '댓글을 사용하지 않는 글' 같은 분명한 문구만 바로 판단한다
  if (disabled.some(t => b.includes(t))) return 'text';
  // '비공개'·'이웃공개' 같은 낱말은 본문에도 흔히 나오므로, 게시글 본문이 아예 없는 화면(안내 화면)일 때만 판단한다
  // (v22 에선 본문에 이 낱말만 있어도 댓글 창이 뜨기 전에 '비공개 글'로 잘못 건너뛰었음)
  let hasPost = false;
  try { hasPost = !!document.querySelector(postSel); } catch (e) {}
  if (!hasPost && gone.some(t => b.includes(t))) return 'text';
  return '';
}"""


_HAS_JS = "(s) => { try { return !!document.querySelector(s); } catch (e) { return false; } }"


class CommentReader:
    COMMENT_GRACE = 3.0  # 이웃 분석: 본문이 뜬 뒤 댓글 영역을 더 기다리는 최대 시간(초). 보통 본문 뒤 2초쯤에 뜸

    def __init__(self, browser):
        self.b = browser

    def read(self, blog_id: str, log_no: str, max_pages: int, owner_is_me: bool = False,
             extract_post: bool = False, hook=None) -> CommentPage:
        """댓글 목록 페이지를 열어 댓글 전체(접근 가능한 범위)를 읽는다."""
        h = self.open(blog_id, log_no)
        return self.collect(h, max_pages, owner_is_me=owner_is_me, extract_post=extract_post, hook=hook)

    def open(self, blog_id: str, log_no: str, page=None, wait: str = "domcontentloaded") -> dict:
        """댓글 창 열기만 시작한다(wait='commit' 이면 바로 돌아옴 → 다른 일을 하는 동안 뒤에서 뜸)."""
        page = page or self.b.page
        captured: list = []

        # 응답이 '다 받아진' 뒤에만 기록한다(중간에 멈춘 응답을 읽다가 끝없이 기다리지 않게)
        def on_response(req):
            try:
                u = req.url
                if ("commentBox" in u or "cbox" in u.lower()) and "list" in u.lower():
                    captured.append(req)
            except Exception:
                pass

        page.on("requestfinished", on_response)
        try:
            self.b.goto(urls.comment_list_url(blog_id, log_no), page=page, settle=False, wait=wait)
        except Exception:
            page.remove_listener("requestfinished", on_response)
            raise
        return {"page": page, "captured": captured, "listener": on_response, "blog_id": blog_id, "log_no": log_no}

    # 3개씩 나눠서 받는다(브라우저가 평소 여는 동시 요청 수 정도). 순서는 쪽 번호대로 돌려준다.
    _FETCH_PAGES_JS = """
async (urls) => {
  const out = new Array(urls.length).fill('');
  let next = 0;
  async function worker() {
    while (next < urls.length) {
      const i = next++;
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 10000);  // 네이버가 답이 없으면 10초 뒤 포기(끝없이 기다리지 않게)
      try {
        const r = await fetch(urls[i], {credentials: 'include', signal: ac.signal});
        out[i] = r.ok ? await r.text() : '';
      } catch (e) { out[i] = ''; } finally { clearTimeout(t); }
      await new Promise(res => setTimeout(res, 100));
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  return out;
}
"""

    def _fetch_rest(self, page, captured: list, max_pages: int, hook=None):
        """첫 댓글 목록 응답(pageModel)을 보고 2쪽부터 마지막 쪽까지 직접 받아 온다.

        반환: (추가로 읽은 쪽 수, 응답 본문들) / 이 방법을 쓸 수 없으면 None('더보기' 클릭으로)
        """
        if not captured:
            return None
        try:
            first = next((r for r in captured if _finished_body(r)), None)
            if first is None:
                return None
            url = first.url
            data = parse_jsonp(_finished_body(first))
            pm = (data.get("result") or {}).get("pageModel") or {}
            total = int(pm.get("lastPage") or pm.get("totalPages") or 1)
            cur = int(pm.get("page") or 1)
        except Exception:
            return None
        if not re.search(r"[?&]page=\d+", url) or cur != 1:
            return None
        last = min(total, max_pages)
        if last <= 1:
            return 0, [], set()
        want = [re.sub(r"([?&]page=)\d+", lambda m: f"{m.group(1)}{n}", url, count=1) for n in range(2, last + 1)]
        seen = {r.url for r in captured}
        try:
            texts = self.b.ev(page, self._FETCH_PAGES_JS, want)
        except Exception:
            return None
        if hook:
            hook()
        got = [t for t in texts if t]
        if not got:
            return None
        # 화면 안에서 받은 응답도 응답 기록(captured)에 잡히므로 그 주소는 나중에 빼서 두 번 세지 않는다
        return len(got), got, set(want) - seen

    @staticmethod
    def discard(h: dict | None):
        if h:
            try:
                h["page"].remove_listener("requestfinished", h["listener"])
            except Exception:
                pass

    def collect(self, h: dict, max_pages: int, owner_is_me: bool = False,
                extract_post: bool = False, hook=None, stage=None,
                read_comments: bool = True) -> CommentPage:
        """open() 으로 연 댓글 창이 다 뜨기를 기다렸다가 댓글(과 본문)을 읽는다.

        stage: 지금 무엇을 기다리는지 알려 주는 함수(제한 시간에 걸리면 어디서 막혔는지 이유를 적으려고).
        read_comments=False: 상대 글의 댓글 목록은 기다리지도, 더 받아 오지도 않는다(이웃 분석용: 본문과
        '댓글을 쓸 수 있는지'만 본다). 화면이 이미 받아 둔 첫 쪽에서 '내 댓글' 표시만 확인한다(중복 댓글 방지).
        """
        if not read_comments:
            max_pages = 1
        page, captured, on_response = h["page"], h["captured"], h["listener"]
        blog_id, log_no = h["blog_id"], h["log_no"]
        stage = stage or (lambda _s: None)
        try:
            stage("게시글 화면 받기")
            # 화면이 뜰 때까지 짧게 끊어 기다리며 그 틈틈이 사용자 작업([승인하고 등록하러 가기] 등)을 먼저 처리
            # (한 번에 오래 기다리면 그동안 승인한 블로그가 늦게 열렸음)
            end = time.time() + self.b.wait_ms(page, 15000) / 1000
            while True:
                try:
                    page.wait_for_load_state("domcontentloaded", timeout=300)
                    break
                except Exception as e:
                    if "closed" in str(e).lower():
                        raise
                    if time.time() >= end:
                        break
                    if hook:
                        hook()
            self.b.check_block_url(page)
            ready_sel = ",".join(self.b.sel["comment_item"] + self.b.sel["comment_write_area"])

            def tick():
                page.wait_for_timeout(120)
                if hook:
                    hook()  # 기다리는 동안 사용자 작업(댓글 창 열기 등)을 먼저 처리

            # 댓글 영역이 뜨거나, '댓글을 사용하지 않는 글'·'비공개/삭제' 문구가 보이면 바로 다음으로
            # (전엔 댓글을 막아 둔 글에서 10초 넘게 기다렸음)
            post_sel = ",".join(self.b.sel["post_content"])
            ready_args = [ready_sel, list(self.b.sel["comment_disabled_texts"]),
                          list(self.b.sel["unavailable_texts"]), post_sel]
            settled = "ready"
            stage("댓글 영역 기다리기")
            deadline = time.time() + 10
            post_seen = 0.0
            while time.time() < deadline:
                try:
                    settled = self.b.ev(page, _READY_JS, ready_args)
                    if settled:
                        break
                    if not read_comments:
                        # 이웃 분석은 본문만 있으면 된다: 본문이 떴는데 네이버 댓글 영역(따로 오는 화면)만
                        # 늦으면 조금만(3초) 더 보고 기다리지 않는다(전엔 여기서 10초를 다 써서 건너뛰었음).
                        # 댓글을 쓸 수 있는지·내 댓글이 이미 있는지는 댓글 창을 열 때 다시 확인한다.
                        if not post_seen and self.b.ev(page, _HAS_JS, post_sel):
                            post_seen = time.time()
                        if post_seen and time.time() - post_seen > self.COMMENT_GRACE:
                            settled = "late"
                            break
                except Exception as e:
                    if "closed" in str(e).lower():
                        raise
                tick()
            if settled == "ready":
                # 댓글 목록이 입력창보다 먼저 뜨는 경우가 있어서, 입력창도 잠깐(최대 2.5초) 기다린다
                # (v22 에선 이 틈에 읽어서 멀쩡한 글을 '댓글 입력창이 없음'으로 건너뛰기도 했음)
                wsel = ",".join(self.b.sel["comment_write_area"])
                stage("댓글 입력창 기다리기")
                deadline = time.time() + 2.5
                while time.time() < deadline:
                    try:
                        if self.b.ev(page, _HAS_JS, wsel):
                            break
                    except Exception as e:
                        if "closed" in str(e).lower():
                            raise
                    tick()
            # 댓글 목록 응답이 도착할 때까지만 잠깐 기다린다(최대 3초, 댓글을 막아 둔 글은 기다리지 않음)
            stage("댓글 목록 받기")
            deadline = time.time() + (3 if settled == "ready" and read_comments else 0)
            while not captured and time.time() < deadline:
                tick()
            if read_comments:
                page.wait_for_timeout(200)
            pages = 1
            extra_bodies: list[str] = []
            skip_urls: set = set()
            # 빠른 길: 첫 목록 응답의 주소로 나머지 쪽(100개씩)을 화면 안에서 바로 받아 온다
            # ('더보기'를 한 번씩 누르고 기다리는 것보다 몇 배 빠름. 로그인 쿠키도 그대로 쓰임)
            fast = self._fetch_rest(page, captured, max_pages, hook) if max_pages > 1 else None
            if fast is not None:
                n_more, extra_bodies, skip_urls = fast
                pages += n_more
            for _ in range(0 if fast is not None else max(0, max_pages - 1)):
                clicked = self.b.ev(page, _CLICK_MORE_JS, self.b.sel["more_button"])
                if not clicked:
                    clicked = self.b.ev(page, _CLICK_MORE_JS, self.b.sel["next_page"])
                if not clicked:
                    break
                pages += 1
                before = len(captured)
                deadline = time.time() + 5
                page.wait_for_timeout(random.uniform(500, 900))
                while len(captured) == before and time.time() < deadline:
                    page.wait_for_timeout(150)
                page.wait_for_timeout(200)
            stage("댓글·본문 읽기" if read_comments else "본문 읽기")
            dom = self.b.ev(page, _DOM_JS, self.b.sel)
            post_data = None
            if extract_post:
                # 네이버 댓글 창은 게시글 화면 위에 열리므로, 같은 화면에서 본문도 함께 읽는다(이동 1번 절약)
                try:
                    from .posts import _EXTRACT_JS

                    post_data = self.b.ev(page, _EXTRACT_JS, self.b.sel)
                except Exception:
                    post_data = None
            bodies = []
            for req in list(captured):
                if req.url in skip_urls:
                    continue  # 직접 받아 온 쪽(아래 extra_bodies)과 같은 응답
                t = _finished_body(req)
                if t:
                    bodies.append(t)
            bodies.extend(extra_bodies)
        finally:
            page.remove_listener("requestfinished", on_response)

        result = CommentPage(pages_checked=pages)
        if post_data and post_data.get("body"):
            result.post_data = post_data
        if settled == "late" and result.post_data:
            # 댓글 영역이 늦어서 안 기다림: 쓸 수 있다고 보고 넘어감(댓글 창을 열 때 다시 확인)
            result.comment_late = True
            return result
        json_comments: list[Comment] = []
        for text in bodies:
            try:
                json_comments.extend(comments_from_payload(parse_jsonp(text)))
            except Exception:
                pass

        dom_comments: list[Comment] = []
        for it in dom["items"]:
            bid = urls.blog_id_from_href(it.get("href")) or next(
                (urls.blog_id_from_href(h) for h in it.get("links", []) if urls.blog_id_from_href(h)), None
            )
            mine = it.get("mine") or (it.get("hasDel") and not owner_is_me)
            dom_comments.append(Comment(it.get("nick", ""), bid, it.get("text", ""), bool(mine), bool(it.get("deleted")), "dom"))

        result.comments = merge_comments(json_comments, dom_comments)

        body = dom.get("bodyText", "")
        for t in self.b.sel["comment_disabled_texts"]:
            if t in body:
                result.can_write = False
                result.disabled_reason = t
                break
        if result.can_write and not dom.get("hasWrite"):
            if not dom.get("hasContainer") and not dom["items"]:
                # 댓글 영역 자체가 없음: 차단 화면인지 먼저 확인
                self.b.check_block_text(page)
                has_post = bool(post_data and post_data.get("body"))
                if not has_post:
                    try:
                        has_post = bool(self.b.ev(page, _HAS_JS, ",".join(self.b.sel["post_content"])))
                    except Exception:
                        has_post = False
                if not has_post and any(t in body for t in self.b.sel["unavailable_texts"]):
                    raise SkipVisit("비공개이거나 삭제된 게시글이에요")
                path = self.b.save_snapshot(page, f"comments_{blog_id}_{log_no}")
                raise SkipVisit(
                    "댓글 영역을 찾지 못했어요" + (f" (진단 파일: {path.name})" if path else "")
                )
            result.can_write = False
            result.disabled_reason = "댓글 입력창이 없음"
        return result


def merge_comments(json_c: list[Comment], dom_c: list[Comment]) -> list[Comment]:
    """JSON 결과를 우선하고, JSON 이 비었으면 DOM 결과를 쓴다. 같은 작성자 정보는 서로 보완."""
    if not json_c:
        return dom_c
    # DOM 에만 있는 블로그 아이디를 닉네임으로 보완
    by_nick = {}
    for c in dom_c:
        if c.nickname and c.blog_id:
            by_nick.setdefault(c.nickname, c.blog_id)
    for c in json_c:
        if not c.blog_id and c.nickname in by_nick:
            c.blog_id = by_nick[c.nickname]
    def key(c):
        return (c.nickname, strip_ws(c.text)[:20])

    known = {key(c) for c in json_c}
    known_ids = {c.blog_id for c in json_c if c.blog_id}
    # JSON 이 화면의 댓글을 모두 담고 있으면 DOM 은 보완용으로만 쓴다
    extra = [c for c in dom_c if key(c) not in known and c.blog_id and c.blog_id not in known_ids]
    return json_c + extra


@dataclass
class Commenter:
    nickname: str
    blog_id: str | None
    blog_url: str


def unique_commenters(comments: list[Comment], my_blog_id: str) -> tuple[list[Commenter], dict]:
    """중복 제거 + 내 계정 제외 + 접근 불가 계정 분리."""
    stats = {"comments": len(comments), "mine": 0, "deleted": 0, "secret": 0, "no_blog": 0}
    seen: dict[str, Commenter] = {}
    no_blog: dict[str, Commenter] = {}
    for c in comments:
        if c.secret:
            stats["secret"] += 1
            continue
        if c.deleted:
            stats["deleted"] += 1
            continue
        if c.mine or (c.blog_id and c.blog_id == my_blog_id):
            stats["mine"] += 1
            continue
        if not c.blog_id:
            stats["no_blog"] += 1
            nick = c.nickname or "(이름 없음)"
            no_blog.setdefault(nick, Commenter(nick, None, ""))
            continue
        if c.blog_id not in seen:
            seen[c.blog_id] = Commenter(c.nickname or c.blog_id, c.blog_id, urls.blog_home_url(c.blog_id))
    return list(seen.values()) + list(no_blog.values()), stats


def _text_key(s: str) -> str:
    return re.sub(r"[\s\u200b]+", "", s or "")[:25]


def find_my_comment(page: CommentPage, my_blog_id: str, my_text: str | None = None) -> Comment | None:
    """목록에서 내 댓글 찾기: 네이버의 '내 댓글' 표시, 내 블로그 주소, 또는 내가 승인한 댓글 내용(앞 25자)과 같은 글.

    (블로그 주소가 네이버 아이디와 다르거나 로그인 정보가 목록에 안 실려도, 내가 쓴 그 문장이 올라왔으면 내 댓글로 본다)
    """
    key = _text_key(my_text or "")
    for c in page.comments:
        if c.deleted:
            continue
        if c.mine or (my_blog_id and c.blog_id == my_blog_id):
            return c
        if len(key) >= 10 and key in re.sub(r"[\s\u200b]+", "", c.text or ""):
            return c
    return None


def strip_ws(s: str) -> str:
    return re.sub(r"\s+", "", s or "")
