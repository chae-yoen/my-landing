"""네이버 블로그 주소 해석/생성."""
from __future__ import annotations

import re
from urllib.parse import parse_qs, urlencode, urlparse

# 네이버 블로그 아이디: 영문 소문자/숫자/-/_ (대문자·점이 들어간 경로는 시스템 페이지)
BLOG_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,29}$")
LOG_NO_RE = re.compile(r"^\d{6,}$")
_BLOG_HOSTS = {"blog.naver.com", "m.blog.naver.com"}
_RESERVED = {"api", "prologue", "neighborlog", "lib", "static", "openapi", "market", "clip"}


def is_valid_blog_id(s: str | None) -> bool:
    return bool(s) and bool(BLOG_ID_RE.match(s)) and s not in _RESERVED and "*" not in s


def parse_post_url(url: str) -> tuple[str, str] | None:
    """게시글 주소 → (블로그아이디, 글번호). 해석 불가면 None."""
    if not url:
        return None
    url = url.strip()
    if not re.match(r"^https?://", url):
        url = "https://" + url
    p = urlparse(url)
    host = p.netloc.lower().split(":")[0]
    if host not in _BLOG_HOSTS:
        return None
    q = parse_qs(p.query)
    if "blogId" in q and "logNo" in q:
        b, n = q["blogId"][0], q["logNo"][0]
        if is_valid_blog_id(b) and LOG_NO_RE.match(n):
            return b, n
    parts = [x for x in p.path.split("/") if x]
    if len(parts) >= 2 and is_valid_blog_id(parts[0]) and LOG_NO_RE.match(parts[1]):
        return parts[0], parts[1]
    return None


def blog_id_from_href(href: str | None) -> str | None:
    """댓글 작성자 링크 등에서 블로그 아이디만 뽑는다."""
    if not href:
        return None
    try:
        p = urlparse(href)
    except ValueError:
        return None
    host = p.netloc.lower().split(":")[0]
    if host not in _BLOG_HOSTS:
        return None
    q = parse_qs(p.query)
    if "blogId" in q and is_valid_blog_id(q["blogId"][0]):
        return q["blogId"][0]
    parts = [x for x in p.path.split("/") if x]
    if parts and is_valid_blog_id(parts[0]):
        return parts[0]
    return None


def blog_id_from_text(text: str | None) -> str | None:
    if not text:
        return None
    m = re.search(r"(?:m\.)?blog\.naver\.com/([A-Za-z0-9_\-]+)", text)
    if m and is_valid_blog_id(m.group(1)):
        return m.group(1)
    return None


def canonical_post_url(blog_id: str, log_no: str) -> str:
    return f"https://blog.naver.com/{blog_id}/{log_no}"


def mobile_post_url(blog_id: str, log_no: str) -> str:
    return f"https://m.blog.naver.com/{blog_id}/{log_no}"


def comment_list_url(blog_id: str, log_no: str) -> str:
    return "https://m.blog.naver.com/CommentList.naver?" + urlencode({"blogId": blog_id, "logNo": log_no})


def blog_home_url(blog_id: str) -> str:
    return f"https://blog.naver.com/{blog_id}"


def mobile_home_url(blog_id: str) -> str:
    return f"https://m.blog.naver.com/{blog_id}"


def rss_url(blog_id: str) -> str:
    return f"https://rss.blog.naver.com/{blog_id}.xml"


def sympathy_users_api_url(blog_id: str, log_no: str, before: str = "9999999999999") -> str:
    """글의 '공감한 사람' 목록(최근 공감부터 100명씩, 누구나 볼 수 있는 공개 목록)."""
    return (f"https://m.blog.naver.com/api/blogs/{blog_id}/posts/{log_no}/sympathy-users?"
            + urlencode({"itemCount": 100, "timeStamp": before}))


def cbox_list_api_url(blog_no: str, log_no: str, page: int = 1) -> str:
    """네이버 블로그 댓글 창이 부르는 댓글 목록(100개씩, 최신 댓글이 앞)."""
    return "https://apis.naver.com/commentBox/cbox/web_naver_list_json.json?" + urlencode({
        "ticket": "blog", "templateId": "default", "pool": "blogid", "_cv": "", "lang": "ko", "pageType": "more",
        "country": "", "objectId": f"{blog_no}_201_{log_no}", "categoryId": "", "pageSize": 100, "indexSize": 10,
        "groupId": blog_no, "listType": "OBJECT", "page": page, "initialize": "true", "followSize": 5,
        "userType": "", "useAltSort": "true", "replyPageSize": 10, "showReply": "true",
    })


def post_list_api_url(blog_id: str) -> str:
    return f"https://m.blog.naver.com/api/blogs/{blog_id}/post-list?categoryNo=0&itemCount=10&page=1"


LOGIN_URL = "https://nid.naver.com/nidlogin.login?mode=form&url=https%3A%2F%2Fm.blog.naver.com%2F"
MY_BLOG_URL = "https://blog.naver.com/MyBlog.naver"
