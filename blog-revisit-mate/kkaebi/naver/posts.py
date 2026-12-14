"""이웃 블로그의 최신 공개 게시글 찾기 + 본문 추출.

최신 글 찾기 순서
1) 네이버가 공식 제공하는 RSS (rss.blog.naver.com/{아이디}.xml) — 공개 글만 포함
2) 모바일 블로그 글 목록 응답(JSON)
3) 모바일 블로그 홈 화면의 글 링크
"""
from __future__ import annotations

import json

import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

from . import urls
from .errors import STEP_STOPS, BlockedByNaver, SkipVisit, is_closed_error


@dataclass
class PostRef:
    blog_id: str
    log_no: str
    title: str = ""
    category: str = ""
    published: datetime | None = None  # 알 수 있을 때만 (RSS pubDate 등)
    comments: int | None = None  # 이 글의 댓글 수 (글 목록 응답에서 알 수 있을 때만)
    blog_no: str = ""  # 블로그 번호(글 목록 응답에 있을 때만) → 댓글 목록을 바로 읽을 때 씀


def _parse_date(v) -> datetime | None:
    """RSS pubDate 문자열 또는 epoch(초/밀리초) 숫자를 시간대 있는 datetime 으로."""
    if v in (None, ""):
        return None
    try:
        if isinstance(v, (int, float)) or (isinstance(v, str) and v.isdigit()):
            n = float(v)
            if n > 1e12:
                n /= 1000.0
            return datetime.fromtimestamp(n, tz=timezone.utc)
        d = parsedate_to_datetime(str(v).strip())
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except Exception:
        return None


def post_age_days(ref: PostRef, now: datetime | None = None) -> float | None:
    if ref.published is None:
        return None
    now = now or datetime.now(timezone.utc)
    return (now - ref.published).total_seconds() / 86400.0


@dataclass
class Post:
    blog_id: str
    log_no: str
    title: str
    body: str

    @property
    def url(self) -> str:
        return urls.canonical_post_url(self.blog_id, self.log_no)


def ref_url(ref: "PostRef") -> str:
    return urls.canonical_post_url(ref.blog_id, ref.log_no)


def parse_rss(xml_text: str, blog_id: str) -> list[PostRef]:
    try:
        root = ET.fromstring(xml_text.strip().encode("utf-8"))
    except ET.ParseError:
        return []
    out = []
    for item in root.iter("item"):
        link = (item.findtext("link") or item.findtext("guid") or "").strip()
        parsed = urls.parse_post_url(link)
        if not parsed:
            continue
        bid, log_no = parsed
        out.append(PostRef(
            bid, log_no, (item.findtext("title") or "").strip(), (item.findtext("category") or "").strip(),
            _parse_date(item.findtext("pubDate")),
        ))
    return out


def _to_int(v) -> int | None:
    try:
        return int(v) if v is not None and str(v).strip() != "" else None
    except (TypeError, ValueError):
        return None


def parse_post_list_json(data, blog_id: str) -> list[PostRef]:
    out = []

    def walk(o):
        if isinstance(o, dict):
            ln = o.get("logNo")
            if ln and re.match(r"^\d{6,}$", str(ln)):
                if not (o.get("notice") or o.get("isNotice") or o.get("noticePost")):
                    title = o.get("titleWithInspectMessage") or o.get("title") or ""
                    out.append(PostRef(
                        blog_id, str(ln), re.sub(r"<[^>]+>", "", str(title)).strip(), str(o.get("categoryName") or ""),
                        _parse_date(o.get("addDate") or o.get("addDateTime")),
                        _to_int(o.get("commentCnt")),
                        str(o.get("blogNo") or ""),
                    ))
                return
            for v in o.values():
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)

    walk(data)
    return out


def is_notice(ref: PostRef, keywords: list[str]) -> bool:
    t = f"{ref.title} {ref.category}".lower()
    return any(k.lower() in t for k in keywords) or bool(re.match(r"^\s*[\[(【<]?\s*공지", ref.title))


_EXTRACT_JS = r"""
(sel) => {
  const pick = (list) => { for (const s of list) { try { const e = document.querySelector(s); if (e) return e; } catch (e) {} } return null; };
  let title = '';
  for (const s of sel.post_title) {
    try {
      const e = document.querySelector(s);
      if (e) { title = ((e.getAttribute && e.getAttribute('content')) || e.innerText || '').trim(); if (title) break; }
    } catch (e) {}
  }
  const c = pick(sel.post_content);
  const pageText = document.body ? document.body.innerText.slice(0, 4000) : '';
  if (!c) return {title, body: null, pageText};
  const skip = (el) => sel.post_remove.some(s => { try { return el.matches(s); } catch (e) { return false; } });
  const BLOCK = new Set(['P','DIV','LI','BR','H1','H2','H3','H4','H5','H6','TR','SECTION','ARTICLE','BLOCKQUOTE','UL','OL','TABLE','FIGCAPTION','DD','DT']);
  const out = [];
  // 본문은 앞부분만 있으면 된다(분석은 앞 1000자 정도만 씀). 아주 긴 글을 끝까지 훑느라 느려지지 않게
  // 넉넉히(정리하면 줄어드는 몫까지) 모이면 그만 읽는다
  const LIMIT = 6000;
  let got = 0;
  const walk = (node) => {
    if (got > LIMIT) return;
    if (node.nodeType === 3) { out.push(node.nodeValue); got += node.nodeValue.length; return; }
    if (node.nodeType !== 1) return;
    if (skip(node)) return;
    const st = window.getComputedStyle(node);
    if (st && (st.display === 'none' || st.visibility === 'hidden')) return;
    if (node.tagName === 'BR') { out.push('\n'); return; }
    for (const ch of node.childNodes) walk(ch);
    if (BLOCK.has(node.tagName)) out.push('\n');
  };
  walk(c);
  return {title, body: out.join(''), pageText};
}
"""

BODY_KEEP = 3000  # 정리한 본문은 이만큼만 보관(AI 에는 설정의 '본문 읽을 길이'만큼만 보냄, 기본 1000자)

_HASHTAG_LINE = re.compile(r"^(#[^\s#]+\s*)+$")
_JUNK_LINES = {
    "공감", "댓글", "공유하기", "이웃추가", "URL 복사", "본문 기타 기능", "신고하기", "번역보기", "​",
    "존재하지 않는 이미지입니다.", "존재하지 않는 스티커입니다.", "동영상 재생", "사진 설명을 입력하세요.",
}


def clean_body(raw: str) -> str:
    lines = []
    prev = None
    for ln in (raw or "").replace("​", "").replace("\xa0", " ").splitlines():
        ln = re.sub(r"[ \t]+", " ", ln).strip()
        if not ln or ln in _JUNK_LINES or _HASHTAG_LINE.match(ln):
            continue
        if ln == prev:
            continue
        lines.append(ln)
        prev = ln
    return "\n".join(lines)


class PostReader:
    def __init__(self, browser, offline: bool = False):
        self.b = browser
        # offline=True: 분석 스레드에서 쓸 때. 브라우저를 건드리는 일(댓글 수 다시 읽기)은 하지 않는다
        self.offline = offline

    # ---------------- 최신 글 목록 ----------------
    def list_recent(self, blog_id: str) -> list[PostRef]:
        page = self.b.page
        # 1) 모바일 글 목록 JSON (로그인한 브라우저로 읽으니 내가 볼 수 있는 이웃 공개 글도 나오고, 댓글 수도 같이 옴)
        refs = self.logged_in_list(blog_id)
        if refs:
            return refs
        # 2) RSS
        try:
            resp = self.b.goto(urls.rss_url(blog_id), settle=False)
            if resp is not None and resp.status == 200:
                refs = parse_rss(resp.text(), blog_id)
                if refs:
                    return refs
        except (BlockedByNaver, *STEP_STOPS):
            raise
        except Exception as e:
            if is_closed_error(e):
                raise  # 창이 닫힌 것: '글 없음'으로 잘못 건너뛰지 않도록 그대로 올려 보냄
        # 3) 모바일 홈 화면 링크
        try:
            self.b.goto(urls.mobile_home_url(blog_id))
            hrefs = self.b.ev(page, 
                """(bid) => Array.from(document.querySelectorAll('a[href]'))
                     .filter(a => !a.closest('[class*="notice"]'))
                     .map(a => a.href)"""
                , blog_id)
            seen, refs = set(), []
            for h in hrefs:
                p = urls.parse_post_url(h)
                if p and p[0] == blog_id and p[1] not in seen:
                    seen.add(p[1])
                    refs.append(PostRef(blog_id, p[1]))
            if refs:
                return refs
            self.b.check_block_text(page)
            body = self.b.ev(page, "() => document.body ? document.body.innerText.slice(0,3000) : ''")
            if any(t in body for t in self.b.sel["unavailable_texts"]):
                raise SkipVisit("블로그가 비공개이거나 존재하지 않아요")
        except (BlockedByNaver, SkipVisit):
            raise
        except Exception as e:
            if is_closed_error(e):
                raise
        raise SkipVisit("게시글이 없어서 답방 대상에서 제외했어요(글이 없거나 비공개 블로그)")

    # ---------------- 본문 ----------------
    def read_post(self, ref: PostRef) -> Post:
        page = self.b.page
        self.b.goto(urls.mobile_post_url(ref.blog_id, ref.log_no), settle=False)
        try:
            page.wait_for_selector(",".join(self.b.sel["post_content"]), timeout=self.b.wait_ms(page, 8000))
        except Exception:
            pass
        data = self.b.ev(page, _EXTRACT_JS, self.b.sel)
        if data.get("body") is None:
            self.b.check_block_text(page)
            if any(t in data.get("pageText", "") for t in self.b.sel["unavailable_texts"]):
                raise SkipVisit("비공개이거나 삭제된 게시글이에요")
            path = self.b.save_snapshot(page, f"post_{ref.blog_id}_{ref.log_no}")
            raise SkipVisit("본문 영역을 찾지 못했어요" + (f" (진단 파일: {path.name})" if path else ""))
        return self.post_from_data(ref, data)

    @staticmethod
    def post_from_data(ref: PostRef, data: dict) -> Post:
        """페이지에서 뽑은 제목/본문으로 Post 를 만든다(본문이 거의 없으면 건너뜀)."""
        body = clean_body(data["body"])[:BODY_KEEP]
        title = (data.get("title") or ref.title or "").strip()
        title = re.sub(r"\s*:\s*네이버 블로그\s*$", "", title)
        if len(re.sub(r"\s", "", body)) < 20:
            raise SkipVisit("본문 글이 거의 없어 내용을 확인할 수 없어요(사진/영상 위주 게시글)")
        return Post(ref.blog_id, ref.log_no, title or "(제목 없음)", body)

    def latest_post(self, blog_id: str) -> Post:
        return self.read_post(self.latest_ref(blog_id))

    def logged_in_list(self, blog_id: str) -> list[PostRef] | None:
        """로그인한 브라우저로 글 목록을 읽는다(내가 볼 수 있는 이웃 공개 글 포함). 못 읽으면 None.

        분석용 탭이 이미 네이버 모바일 블로그 화면이면 화면 이동 없이 그 안에서 받아 온다(빠름).
        """
        url = urls.post_list_api_url(blog_id)
        try:
            text = self.b.api_get(url, timeout_ms=6000)
            if text:
                return parse_post_list_json(json.loads(text), blog_id)
        except (BlockedByNaver, *STEP_STOPS):
            raise
        except Exception as e:
            if is_closed_error(e):
                raise
        try:
            resp = self.b.goto(url, settle=False, referer=urls.mobile_home_url(blog_id))
            if resp is not None and resp.status == 200:
                return parse_post_list_json(resp.json(), blog_id)
        except (BlockedByNaver, *STEP_STOPS):
            raise
        except Exception as e:
            if is_closed_error(e):
                raise
        return None

    def latest_ref(self, blog_id: str, refs: list[PostRef] | None = None) -> PostRef:
        """공지·오래된 글 조건을 따져 답방할 최신 글 하나를 고른다(본문은 아직 안 읽음).

        refs: 미리 받아 둔 글 목록이 있으면 그걸 쓴다(브라우저 이동 없음).
        """
        if refs is not None and not refs:
            raise SkipVisit("게시글이 없어서 답방 대상에서 제외했어요(글이 없거나 비공개 블로그)", kind="no_posts")
        refs = refs or self.list_recent(blog_id)
        kw = self.b.sel["notice_keywords"]
        max_age = int(getattr(self.b.settings, "max_post_age_days", 0) or 0)
        for ref in refs[:6]:
            if is_notice(ref, kw):
                continue
            age = post_age_days(ref)
            if max_age and age is not None and age > max_age:
                raise SkipVisit(
                    f"최근 {max_age}일 동안 새 글이 없어서 답방 대상에서 제외했어요"
                    f"(마지막 글: {ref.published.astimezone().strftime('%Y-%m-%d')})", kind="too_old"
                )
            self._check_comment_count(blog_id, ref)
            return ref
        raise SkipVisit("최근 글이 모두 공지사항이에요")

    def comment_counts(self, blog_id: str) -> dict[str, int]:
        """모바일 블로그 글 목록(공개 정보)에서 최근 글들의 댓글 수를 읽는다. 못 읽으면 빈 dict."""
        if self.offline:
            return {}  # 모름 → 본문을 받을 때 함께 오는 댓글 수로 다시 확인
        try:
            resp = self.b.goto(urls.post_list_api_url(blog_id), settle=False, referer=urls.mobile_home_url(blog_id))
            if resp is None or resp.status != 200:
                return {}
            return {r.log_no: r.comments for r in parse_post_list_json(resp.json(), blog_id) if r.comments is not None}
        except (BlockedByNaver, *STEP_STOPS):
            raise
        except Exception as e:
            if is_closed_error(e):
                raise
            return {}

    def _check_comment_count(self, blog_id: str, ref: PostRef):
        """최신 글 댓글 수가 기준보다 적으면 답방 대상에서 뺀다(설정 0 = 확인 안 함)."""
        need = int(getattr(self.b.settings, "min_post_comments", 0) or 0)
        if need <= 0:
            return
        n = ref.comments
        if n is None:
            n = self.comment_counts(blog_id).get(ref.log_no)
        if n is None:
            return  # 댓글 수를 알 수 없으면 건너뛰지 않음(잘못 빼지 않게)
        if n < need:
            raise SkipVisit(f"최신 글 댓글이 {n}개뿐이라(기준 {need}개 이상) 건너뛰었어요")
