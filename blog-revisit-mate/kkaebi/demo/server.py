"""데모 모드: 네이버로 가는 요청을 가로채 내장 샘플 페이지로 응답한다.

실제 네이버에는 어떤 요청도 보내지 않는다. 화면 구조는 네이버 모바일 블로그/댓글(cbox)과
비슷하게 만들어, 실제 코드 경로(수집·분석·검증)를 그대로 시험할 수 있다.
"""
from __future__ import annotations

import html
import json
import threading
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from urllib.parse import parse_qs, urlparse

from . import data

_STYLE = """
<style>body{font-family:sans-serif;max-width:720px;margin:20px auto;padding:0 16px;color:#222}
.demo-banner{background:#e9f9ef;border:1px solid #03c75a;padding:8px 12px;border-radius:8px;font-size:13px;margin-bottom:12px}
.u_cbox_comment{border-bottom:1px solid #eee;padding:10px 0;list-style:none}
.u_cbox_nick{font-weight:bold;margin-right:8px}.u_cbox_btn_more{display:block;margin:12px 0;padding:8px;text-align:center;border:1px solid #ccc;border-radius:6px;cursor:pointer}
textarea.u_cbox_text{width:100%;height:70px}.u_cbox_btn_upload{background:#03c75a;color:#fff;border:0;padding:8px 16px;border-radius:6px}
.revenue_unit_wrap{background:#fffbe6;padding:10px;margin:12px 0}</style>
"""
_BANNER = '<div class="demo-banner">🧪 데모 모드 화면이에요. 실제 네이버가 아니며, 여기서 등록한 댓글은 프로그램 안에서만 저장돼요.</div>'


class DemoNaver:
    MY_ID = data.MY_ID

    def __init__(self):
        self._lock = threading.Lock()
        self.created_comments: dict[tuple[str, str], list[dict]] = {}
        self._next_no = 9000

    def install_login_cookie(self, ctx):
        ctx.add_cookies([
            {"name": "NID_AUT", "value": "demo", "domain": ".naver.com", "path": "/"},
            {"name": "NID_SES", "value": "demo", "domain": ".naver.com", "path": "/"},
        ])

    # ------------------------------------------------------------------
    def handle(self, route, request):
        u = urlparse(request.url)
        host = u.netloc.lower()
        if u.scheme == "file":  # 프로그램 안내 화면(내 PC 파일)은 그대로 연다
            return route.continue_()
        if not (host == "naver.com" or host.endswith(".naver.com")):
            return route.abort()
        try:
            status, ctype, body = self._dispatch(host, u, request)
        except Exception as e:  # 데모 서버 내부 오류
            status, ctype, body = 500, "text/plain; charset=utf-8", f"demo error: {e}"
        headers = {}
        if host == "apis.naver.com":
            # 실제 네이버처럼: 블로그 화면에서 로그인 쿠키와 함께 부르는 요청 허용
            origin = (request.headers or {}).get("origin")
            headers = ({"Access-Control-Allow-Origin": origin, "Access-Control-Allow-Credentials": "true"}
                       if origin else {"Access-Control-Allow-Origin": "*"})
        route.fulfill(status=status, content_type=ctype, body=body, headers=headers)

    def _page(self, title: str, inner: str) -> tuple[int, str, str]:
        doc = f"<!doctype html><html lang='ko'><head><meta charset='utf-8'><title>{html.escape(title)}</title>{_STYLE}</head><body>{_BANNER}{inner}</body></html>"
        return 200, "text/html; charset=utf-8", doc

    def _dispatch(self, host, u, request):
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        path = u.path.strip("/")
        parts = [p for p in path.split("/") if p]

        if host == "rss.blog.naver.com":
            bid = path.replace(".xml", "")
            return self._rss(bid)
        if host == "nid.naver.com":
            return self._page("로그인", "<h2>데모 로그인</h2><p>데모 모드에서는 자동으로 로그인된 것으로 처리돼요.</p>")
        if host == "apis.naver.com":
            if "create" in path:
                return self._create_comment(request)
            return self._comment_jsonp(q)
        if host in ("m.blog.naver.com", "blog.naver.com"):
            if path.startswith("CommentList.naver"):
                return self._comment_page(q.get("blogId", ""), q.get("logNo", ""))
            if path.startswith("api/blogs/") and len(parts) >= 4 and parts[3] == "my-buddies":
                return self._my_buddies(parts[2])
            if path.startswith("api/blogs/") and len(parts) >= 3:
                return self._post_list(parts[2])
            if path.startswith("PostView"):
                return self._post_page(q.get("blogId", ""), q.get("logNo", ""))
            if len(parts) >= 2 and parts[1].isdigit():
                return self._post_page(parts[0], parts[1])
            if len(parts) == 1:
                return self._home(parts[0])
        return self._page("데모", "<p>데모 페이지</p>")

    # ------------------------------------------------------------------
    def _find(self, blog_id, log_no):
        for p in data.POSTS.get(blog_id, []):
            if p["logNo"] == log_no:
                return p
        return None

    def _rss(self, bid):
        posts = data.POSTS.get(bid)
        if bid == data.MY_ID:
            posts = [{"logNo": data.MY_POST_LOG_NO, "title": "깨비의 주말 기록", "category": "일상"}]
        if not posts:
            return 404, "text/html; charset=utf-8", "<html><body>존재하지 않는 블로그이거나 비공개 블로그입니다.</body></html>"
        def pub(p):
            # 데모 글은 항상 '최근 글'이 되도록 오늘 기준 며칠 전으로 날짜를 만든다
            return format_datetime(datetime.now(timezone.utc) - timedelta(days=p.get("days_ago", 2)))

        items = "".join(
            f"<item><title><![CDATA[{p['title']}]]></title><link>https://blog.naver.com/{bid}/{p['logNo']}?fromRss=true&amp;trackingCode=rss</link>"
            f"<category><![CDATA[{p['category']}]]></category><pubDate>{pub(p)}</pubDate></item>"
            for p in posts
        )
        xml = f"<?xml version='1.0' encoding='UTF-8'?><rss version='2.0'><channel><title>{bid}</title>{items}</channel></rss>"
        return 200, "text/xml; charset=utf-8", xml

    def _post_list(self, bid):
        items = [{"logNo": p["logNo"], "titleWithInspectMessage": p["title"],
                  "commentCnt": p.get("comment_count", 12), "categoryName": p.get("category", ""),
                  "addDate": int((datetime.now(timezone.utc) - timedelta(days=p.get("days_ago", 2))).timestamp() * 1000)}
                 for p in data.POSTS.get(bid, [])]
        return 200, "application/json", json.dumps({"isSuccess": True, "result": {"items": items}}, ensure_ascii=False)

    def _my_buddies(self, bid):
        ids = []
        for pg in data.MY_POST_COMMENTS:
            for c in pg:
                u = c.get("profileUserId")
                if u and u != data.MY_ID and u not in ids:
                    ids.append(u)
        items = [{"blogId": u, "nickName": u, "relation": 0 if u in data.ONE_WAY_NEIGHBORS else 1} for u in ids]
        return 200, "application/json", json.dumps({"isSuccess": True, "result": {
            "blogId": bid, "totalPageCount": 1, "currentPage": 1, "buddyList": items}}, ensure_ascii=False)

    def _home(self, bid):
        if bid not in data.POSTS and bid != data.MY_ID:
            return self._page("비공개", "<p>비공개 블로그입니다. 이 블로그에 접근할 수 없어요.</p>")
        links = "".join(f"<li><a href='https://m.blog.naver.com/{bid}/{p['logNo']}'>{html.escape(p['title'])}</a></li>" for p in data.POSTS.get(bid, []))
        return self._page(bid, f"<h2>{bid} 블로그</h2><ul>{links}</ul>")

    def _post_page(self, bid, log_no):
        if bid == data.MY_ID:
            return self._page("내 글", "<div class='se-main-container'><div class='se-title-text'>깨비의 주말 기록</div><p class='se-text-paragraph'>주말 기록이에요.</p></div>")
        p = self._find(bid, log_no)
        if not p:
            return self._page("없음", "<p>존재하지 않는 게시글입니다.</p>")
        paras = "".join(
            f"<div class='se-component se-text'><div class='se-module se-module-text'><p class='se-text-paragraph'>{html.escape(t)}</p></div></div>"
            for t in p["paragraphs"]
        )
        img = (
            f"<div class='se-component se-image'><div class='se-module se-module-image'><img alt=''></div>"
            f"<div class='se-module se-module-text se-caption'><p class='se-text-paragraph'>{html.escape(p['caption'])}</p></div></div>"
            if p.get("caption") else ""
        )
        tags = " ".join(f"<span>{html.escape(t)}</span>" for t in p.get("tags", []))
        inner = f"""
<div class="blog_profile">프로필 · 이웃 1,234명 · 이웃추가</div>
<div class="se-viewer">
 <div class="se-main-container">
  <div class="se-component se-documentTitle"><div class="se-title-text">{html.escape(p['title'])}</div></div>
  {paras}{img}
  <div class="se-component se-oglink"><div class="se-module-oglink">[링크 미리보기] 쿠폰 받으러 가기</div></div>
  <div class="revenue_unit_wrap">광고 배너 — 지금 가입하면 50% 할인!</div>
 </div>
 <div class="post_tag">{tags}</div>
</div>
<div class="post_footer"><div class="u_likeit_list_module"><a href="#" class="u_likeit_button _face off" aria-pressed="false"
 onclick="event.preventDefault();this.classList.remove('off');this.classList.add('on');this.setAttribute('aria-pressed','true');">공감 12</a></div> · 댓글 3</div>
<div class="other_posts"><h3>이 블로그의 다른 글</h3><ul><li>지난 주 이야기</li><li>여름 휴가 정리</li></ul></div>
"""
        return self._page(p["title"], inner)

    # ------------------------------------------------------------------
    def _comments_for(self, bid, log_no) -> list[list[dict]]:
        if bid == data.MY_ID and log_no == data.MY_POST_LOG_NO:
            pages = [list(x) for x in data.MY_POST_COMMENTS]
        else:
            p = self._find(bid, log_no)
            pages = [list(p.get("existing_comments", []))] if p else [[]]
        with self._lock:
            extra = list(self.created_comments.get((bid, log_no), []))
        if extra:
            pages[-1] = pages[-1] + extra
        return pages

    def _comment_jsonp(self, q):
        object_id = q.get("objectId", "")
        bid, _, log_no = object_id.partition(":")
        page = int(q.get("page", "1"))
        pages = self._comments_for(bid, log_no)
        lst = pages[page - 1] if 0 < page <= len(pages) else []
        out = []
        for c in lst:
            c2 = dict(c)
            c2.setdefault("mine", c2.get("profileUserId") == data.MY_ID)
            c2.setdefault("deleted", False)
            out.append(c2)
        payload = {"success": True, "result": {"commentList": out, "pageModel": {"page": page, "totalPages": len(pages)}}}
        cb = q.get("_callback", "callback")
        return 200, "application/javascript; charset=utf-8", f"/**/{cb}({json.dumps(payload, ensure_ascii=False)});"

    def _create_comment(self, request):
        try:
            body = json.loads(request.post_data or "{}")
        except json.JSONDecodeError:
            body = {}
        bid, _, log_no = str(body.get("objectId", "")).partition(":")
        text = str(body.get("contents", "")).strip()
        if not text:
            return 400, "application/json", '{"success":false}'
        with self._lock:
            self._next_no += 1
            c = {"commentNo": self._next_no, "userName": "깨비", "profileUserId": data.MY_ID, "contents": text, "mine": True}
            self.created_comments.setdefault((bid, log_no), []).append(c)
        return 200, "application/json", json.dumps({"success": True, "result": {"comment": c}}, ensure_ascii=False)

    def _comment_page(self, bid, log_no):
        p = self._find(bid, log_no)
        if bid != data.MY_ID and not p:
            return self._page("없음", "<p>존재하지 않는 게시글입니다.</p>")
        disabled = bool(p and p.get("comments_disabled"))
        object_id = f"{bid}:{log_no}"
        if disabled:
            write = "<div class='u_cbox'><p class='u_cbox_comment_none'>댓글을 사용하지 않는 게시글입니다.</p></div>"
            return self._page("댓글", write)
        inner = f"""
<h3>댓글</h3>
<div class="u_cbox">
  <div class="u_cbox_write_wrap"><div class="u_cbox_write_box"><div class="u_cbox_inbox" style="position:relative">
    <div id="naverComment__write_textarea" class="u_cbox_text" contenteditable="true"
         style="min-height:70px;border:1px solid #ccc;border-radius:6px;padding:6px"></div>
    <div class="u_cbox_guide" style="position:absolute;top:8px;left:8px;color:#999">댓글을 입력해 주세요 (데모)</div>
  </div>
    <button type="button" class="u_cbox_btn_upload" id="demoUpload">등록</button>
  </div></div>
  <ul class="u_cbox_list" id="list"></ul>
  <a class="u_cbox_btn_more" id="more" style="display:none">더보기</a>
</div>
<script>
let page = 0, total = 1, seq = 0;
function render(res) {{
  total = res.result.pageModel.totalPages;
  const ul = document.getElementById('list');
  for (const c of res.result.commentList) {{
    const li = document.createElement('li');
    li.className = 'u_cbox_comment' + (c.deleted ? ' u_cbox_type_delete' : '');
    const href = c.profileUserId ? 'https://blog.naver.com/' + c.profileUserId : '';
    li.innerHTML = (c.deleted ? '' : (href ? '<a class="u_cbox_name" href="' + href + '"><span class="u_cbox_nick"></span></a>' : '<span class="u_cbox_nick"></span>'))
      + '<span class="u_cbox_contents"></span>';
    const nick = li.querySelector('.u_cbox_nick'); if (nick) nick.textContent = c.userName || '';
    li.querySelector('.u_cbox_contents').textContent = c.contents;
    ul.appendChild(li);
  }}
  document.getElementById('more').style.display = page < total ? 'block' : 'none';
}}
function load() {{
  page += 1; seq += 1;
  const cb = 'cbox_cb_' + seq;
  window[cb] = render;
  const s = document.createElement('script');
  s.src = 'https://apis.naver.com/commentBox/cbox/web_naver_list_jsonp.json?ticket=blog&objectId={object_id}&page=' + page + '&_callback=' + cb;
  document.body.appendChild(s);
}}
document.getElementById('more').addEventListener('click', load);
document.querySelector('.u_cbox_guide').addEventListener('click', (e) => {{
  e.target.style.display = 'none'; document.getElementById('naverComment__write_textarea').focus();
}});
document.getElementById('demoUpload').addEventListener('click', async () => {{
  const t = document.getElementById('naverComment__write_textarea').innerText.trim();
  if (!t) return;
  const r = await fetch('https://apis.naver.com/commentBox/cbox/web_naver_create_json.json', {{method: 'POST', body: JSON.stringify({{objectId: '{object_id}', contents: t}})}});
  if (r.ok) {{  // 실제 네이버처럼 새로고침 없이 입력칸을 비우고 목록을 다시 그린다
    document.getElementById('naverComment__write_textarea').innerText = '';
    document.getElementById('list').innerHTML = ''; page = 0; load();
  }}
}});
load();
</script>
"""
        return self._page("댓글", inner)
