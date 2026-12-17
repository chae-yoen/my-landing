import json
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("KKAEBI_DATA_DIR", tempfile.mkdtemp(prefix="kkaebi_unit_"))

from kkaebi.ai.generator import Usage, _to_candidates, calc_cost  # noqa: E402
from kkaebi.ai.style_check import check_comment, count_emoji  # noqa: E402
from kkaebi.db import Database  # noqa: E402
from kkaebi.export import export_csv, export_xlsx  # noqa: E402
from kkaebi.naver import urls  # noqa: E402
from kkaebi.naver.comments import Comment, comments_from_payload, parse_jsonp, unique_commenters  # noqa: E402
from kkaebi.naver.posts import PostRef, clean_body, is_notice, parse_rss  # noqa: E402


def test_parse_post_url_variants():
    assert urls.parse_post_url("https://blog.naver.com/abc_12/223123456789") == ("abc_12", "223123456789")
    assert urls.parse_post_url("m.blog.naver.com/abc/223123456789?x=1") == ("abc", "223123456789")
    assert urls.parse_post_url("https://blog.naver.com/PostView.naver?blogId=abc&logNo=223123456789") == ("abc", "223123456789")
    assert urls.parse_post_url("https://m.blog.naver.com/PostView.nhn?blogId=abc&logNo=223123456789&proxyReferer=") == ("abc", "223123456789")
    assert urls.parse_post_url("https://blog.naver.com/abc") is None
    assert urls.parse_post_url("https://example.com/abc/223123456789") is None


def test_blog_id_from_href():
    assert urls.blog_id_from_href("https://blog.naver.com/neighbor01") == "neighbor01"
    assert urls.blog_id_from_href("https://m.blog.naver.com/neighbor01/223000000000") == "neighbor01"
    assert urls.blog_id_from_href("https://blog.naver.com/PostList.naver?blogId=nb_2") == "nb_2"
    assert urls.blog_id_from_href("https://blog.naver.com/MyBlog.naver") is None
    assert urls.blog_id_from_href("https://cafe.naver.com/abc") is None


def test_style_check_rules():
    ok = check_comment("바삭한 감자전에 수란이라니 넘 맛있겠어용ㅎㅎ 진미채 조합도 신선하네요 😋", [])
    assert ok.ok, ok.all_messages()
    bad = check_comment("정말 맛있어 보입니다ㅋㅋㅋ", [])
    assert any("습니다" in m for m in bad.hard)
    assert any("ㅋㅋㅋ" in m for m in bad.hard)
    assert any("이모지" in m for m in bad.hard)
    many = check_comment("좋네요 😋😋😋", [])
    assert any("이모지 3개" in m for m in many.hard)
    sim = check_comment("바삭한 감자전에 수란이라니 넘 맛있겠어용ㅎㅎ 😋", ["바삭한 감자전에 수란이라니 넘 맛있겠어요ㅎㅎ 😊"])
    assert any("비슷" in m for m in sim.hard)
    fab = check_comment("저도 가봤는데 넘 좋았어요 😊", [])
    assert any("지어낸" in m for m in fab.hard)
    assert count_emoji("🐿️ 귀여워요 🥐") == 2


def test_candidates_parse_and_dedupe():
    text = "전나무숲길 산책 넘 힐링이겠어용ㅎㅎ 다람쥐도 귀엽네요 🐿️"
    data = {"candidate_1": f"\"{text}\"", "mentioned_details": []}
    c = _to_candidates(data, [], 0.55)
    assert len(c) == 1 and not c[0].text.startswith('"')  # 댓글은 1개만
    c = _to_candidates(data, [text], 0.55)
    assert any("비슷" in w for w in c[0].warnings)  # 최근 댓글과 너무 비슷함


def test_cost():
    u = Usage(model="claude-opus-5-5", input_tokens=1_000_000, output_tokens=100_000)
    assert abs(calc_cost({"input": 4, "output": 20, "cache_read": 0.2}, u) - 6.0) < 1e-9


def test_jsonp_and_commenters():
    payload = parse_jsonp('/**/cb({"result":{"commentList":[{"commentNo":1,"userName":"A","profileUserId":"aaa","contents":"x"},'
                          '{"commentNo":2,"userName":"A","profileUserId":"aaa","contents":"y"},'
                          '{"commentNo":3,"userName":"me","profileUserId":"myid","contents":"z","mine":true},'
                          '{"commentNo":4,"userName":"M","maskedUserId":"mm****","contents":"w"},'
                          '{"commentNo":5,"userName":"","contents":"del","deleted":true}]}});')
    cs = comments_from_payload(payload)
    assert len(cs) == 5
    people, st = unique_commenters(cs, "myid")
    ids = [p.blog_id for p in people]
    assert ids == ["aaa", None]
    assert st["mine"] == 1 and st["deleted"] == 1 and st["no_blog"] == 1


def test_rss_and_notice_and_clean():
    xml = """<?xml version="1.0"?><rss><channel><item><title>[공지] 안내</title><link>https://blog.naver.com/x1/223000000001?fromRss=true</link><category>공지사항</category></item>
    <item><title>맛집</title><link>https://blog.naver.com/x1/223000000002?fromRss=true</link><category>맛집</category></item></channel></rss>"""
    refs = parse_rss(xml, "x1")
    assert [r.log_no for r in refs] == ["223000000001", "223000000002"]
    assert is_notice(refs[0], ["공지"]) and not is_notice(refs[1], ["공지"])
    assert is_notice(PostRef("a", "1", "공지 드려요"), [])
    body = clean_body("첫 줄\n\n#태그1 #태그2\n첫 줄\n 둘째 줄 \n공감\n")
    assert body == "첫 줄\n둘째 줄"


def test_db_flow_and_export(tmp_path):
    db = Database(tmp_path / "t.sqlite3")
    rid = db.get_or_create_run("https://blog.naver.com/me/223000000001", "me", 0)
    assert db.get_or_create_run("https://blog.naver.com/me/223000000001", "me", 0) == rid
    assert db.add_visit(rid, "이웃", "nb1", "https://blog.naver.com/nb1")
    assert not db.add_visit(rid, "이웃(새닉)", "nb1", "https://blog.naver.com/nb1")
    v = db.next_pending(rid)
    db.update_visit(v.id, status="generating", target_url="https://blog.naver.com/nb1/2231", candidates=[{"text": "a", "warnings": []}])
    assert db.reset_interrupted() == 1
    db.update_visit(v.id, status="done", comment_text="좋네요 😊", approved_at="2026-12-10T10:00:00", completed_at="2026-12-10T10:01:00", verify_method="auto")
    assert db.target_already_done("https://blog.naver.com/nb1/2231")
    assert not db.target_already_done("https://blog.naver.com/nb1/2231", exclude_visit=v.id)
    assert db.recent_comments() == ["좋네요 😊"]
    st = db.stats(rid)
    assert st["total"] == 1 and st["done"] == 1
    rows = db.search_visits()
    export_csv(rows, tmp_path / "a.csv")
    export_xlsx(rows, tmp_path / "a.xlsx")
    assert (tmp_path / "a.csv").read_text(encoding="utf-8-sig").startswith("답방 시작한 내 게시글")
    # 테스트 run 의 완료 기록은 실제 중복 검사에 영향 없음
    tid = db.get_or_create_run("https://blog.naver.com/me/223000000001", "me", 1)
    db.add_visit(tid, "t", "nb9", "")
    tv = db.next_pending(tid)
    db.update_visit(tv.id, status="done", target_url="https://blog.naver.com/nb9/1", verify_method="test", approved_at="2026-12-10T11:00:00")
    assert not db.target_already_done("https://blog.naver.com/nb9/1")
    db.close()


def test_settings_roundtrip(tmp_path):
    from kkaebi.config import SettingsStore

    st = SettingsStore(tmp_path / "s.json")
    st.update(model="claude-haiku-5-5", daily_comment_limit=5)
    st2 = SettingsStore(tmp_path / "s.json")
    assert st2.get().model == "claude-haiku-5-5" and st2.get().daily_comment_limit == 5
    raw = json.loads((tmp_path / "s.json").read_text(encoding="utf-8"))
    assert "api_key" not in json.dumps(raw).lower()


def test_real_cbox_json_shape():
    """2026-12 실제 네이버 cbox(web_naver_list_json) 응답 모양: 이미지 첨부 객체·<br> 본문 처리."""
    from kkaebi.naver.comments import comments_from_payload, merge_comments, Comment

    payload = {"success": True, "result": {"commentList": [
        {"commentNo": "1", "contents": "반갑습니다 <br>새이웃&amp;선물", "userName": "초코인",
         "profileUserId": "uncleeshop", "mine": False, "deleted": False, "blind": False, "visible": True,
         "status": 0, "imageList": [{"commentNo": "1", "url": "https://example.invalid/i.png"}]},
        {"commentNo": "2", "contents": "가려진 댓글", "userName": "숨김", "profileUserId": "hidden1",
         "blind": True, "visible": True, "status": 0},
    ], "bestList": [{"commentNo": "1", "contents": "반갑습니다 <br>새이웃&amp;선물", "userName": "초코인",
                     "profileUserId": "uncleeshop"}]}}
    cs = comments_from_payload(payload)
    assert len(cs) == 2
    assert cs[0].text == "반갑습니다 \n새이웃&선물"
    assert cs[0].blog_id == "uncleeshop"
    assert cs[1].deleted
    dom = [Comment("초코인", "uncleeshop", "반갑습니다\n새이웃&선물", source="dom")]
    assert len(merge_comments(cs, dom)) == 2


def test_post_age_from_rss():
    from datetime import datetime, timezone
    from kkaebi.naver.posts import parse_rss, post_age_days

    xml = ("<?xml version='1.0' encoding='UTF-8'?><rss version='2.0'><channel>"
           "<item><title>a</title><link>https://blog.naver.com/abc123/224500000001?fromRss=true</link>"
           "<pubDate>Tue, 01 Dec 2026 19:59:52 +0900</pubDate></item>"
           "<item><title>b</title><link>https://blog.naver.com/abc123/224500000000</link></item>"
           "</channel></rss>")
    refs = parse_rss(xml, "abc123")
    now = datetime(2026, 12, 11, 10, 59, 52, tzinfo=timezone.utc)
    assert round(post_age_days(refs[0], now)) == 10
    assert post_age_days(refs[1], now) is None  # 날짜를 모르면 제외하지 않음


def test_settings_migrates_old_slow_defaults(tmp_path):
    import json
    from kkaebi.config import SettingsStore

    p = tmp_path / "settings.json"
    p.write_text(json.dumps({"min_delay_sec": 4.0, "max_delay_sec": 9.0, "nav_gap_sec": 2.5,
                             "min_comment_interval_sec": 40, "daily_comment_limit": 25}), encoding="utf-8")
    s = SettingsStore(p).get()
    assert (s.min_delay_sec, s.max_delay_sec, s.nav_gap_sec, s.min_comment_interval_sec) == (0.8, 1.6, 1.2, 20)
    assert s.daily_comment_limit == 25  # 사용자가 바꾼 값은 유지
    p.write_text(json.dumps({"min_delay_sec": 6.0, "settings_rev": 1}), encoding="utf-8")
    assert SettingsStore(p).get().min_delay_sec == 6.0  # 직접 바꾼 값은 그대로


def test_settings_move_old_default_model_to_auto(tmp_path):
    import json
    from kkaebi.config import SettingsStore

    p = tmp_path / "settings.json"
    p.write_text(json.dumps({"model": "claude-opus-5-5", "settings_rev": 6}), encoding="utf-8")
    assert SettingsStore(p).get().model == "auto"  # 예전 기본값 → 자동(가장 빠른 모델)
    p.write_text(json.dumps({"model": "claude-sonnet-5-5", "settings_rev": 6}), encoding="utf-8")
    assert SettingsStore(p).get().model == "claude-sonnet-5-5"  # 직접 고른 모델은 그대로
    p.write_text(json.dumps({"model": "claude-opus-5-5", "settings_rev": 7}), encoding="utf-8")
    assert SettingsStore(p).get().model == "claude-opus-5-5"  # 자동 이후에 고른 Opus 는 그대로


def test_public_list_no_posts_is_confirmed_with_logged_in_list():
    """로그인 없이 받은 공개 목록이 '글 없음/오래됨'이면, 건너뛰기 전에 로그인한 목록으로 한 번 더 본다
    (이웃 공개 글만 있는 이웃을 놓치지 않게 — 첫 버전처럼)."""
    from types import SimpleNamespace

    from kkaebi.engine import Engine
    from kkaebi.naver.errors import SkipVisit
    from kkaebi.naver.posts import PostRef

    new = PostRef("nb", "222", "이웃 공개 새 글")

    class FakePR:
        def __init__(self, mine):
            self.mine, self.asked = mine, 0

        def latest_ref(self, blog_id, refs):
            if not refs:
                raise SkipVisit("게시글이 없어서", kind="no_posts")
            return refs[0]

        def logged_in_list(self, blog_id):
            self.asked += 1
            return self.mine

    v = SimpleNamespace(blog_id="nb")
    cur = {}
    # 로그인한 목록은 브라우저로 읽음(분석 스레드에선 엔진에 맡겨서 10초 안에서만)
    eng = SimpleNamespace(logged_in=True,
                          _browser_call=lambda kind, bid: getattr(cur["pr"], {"logged_list": "logged_in_list"}[kind])(bid))
    pr = cur["pr"] = FakePR([new])
    assert Engine._pick_post(eng, pr, v, []) is new and pr.asked == 1
    # 로그인해서 봐도 글이 없으면 그대로 건너뜀
    pr = cur["pr"] = FakePR([])
    try:
        Engine._pick_post(eng, pr, v, [])
        raise AssertionError("should skip")
    except SkipVisit as e:
        assert e.kind == "no_posts"
    # 로그인 안 했으면 다시 확인하지 않음 / 다른 이유(댓글 적음 등)도 다시 확인하지 않음
    eng.logged_in = False
    pr = cur["pr"] = FakePR([new])
    try:
        Engine._pick_post(eng, pr, v, [])
        raise AssertionError("should skip")
    except SkipVisit:
        assert pr.asked == 0


def test_secret_comments_are_counted_as_secret_not_deleted():
    """비밀댓글(작성자를 숨겨서 줌)은 '삭제'가 아니라 '비밀댓글'로 센다. 작성자가 보이면 이웃으로 넣는다."""
    from kkaebi.naver.comments import comment_from_json, unique_commenters

    hidden = comment_from_json({"commentNo": 1, "secret": True, "visible": False, "deleted": False,
                                "contents": "", "userName": "", "profileUserId": ""})
    shown = comment_from_json({"commentNo": 2, "secret": True, "visible": True, "deleted": False,
                               "contents": "비밀이에요", "userName": "꼬리", "profileUserId": "rksvndrl300"})
    gone = comment_from_json({"commentNo": 3, "deleted": True, "visible": False, "contents": ""})
    assert hidden.secret and hidden.deleted
    assert not shown.secret and shown.blog_id == "rksvndrl300"
    assert gone.deleted and not gone.secret
    people, st = unique_commenters([hidden, shown, gone], "me")
    assert st["secret"] == 1 and st["deleted"] == 1
    assert [p.blog_id for p in people] == ["rksvndrl300"]


def test_direct_comment_read_fetches_all_pages_in_one_round_when_count_is_known():
    from kkaebi.naver import comments as cm
    import json as _j

    def payload(n, last):
        return "cb(" + _j.dumps({"success": True, "result": {
            "pageModel": {"lastPage": last},
            "commentList": [{"commentNo": n * 1000 + i, "userName": f"u{n}_{i}", "profileUserId": f"b{n}x{i}",
                             "contents": "hi", "visible": True} for i in range(3)]}}) + ")"

    class FakeB:
        def __init__(self, last):
            self.last, self.rounds, self.single = last, [], 0

        def api_get_many(self, us, timeout_ms=0, conc=1):
            self.rounds.append(len(us))
            return [payload(int(u.split("page=")[1].split("&")[0]), self.last) for u in us]

        def api_get(self, u, ref=""):
            self.single += 1
            return payload(int(u.split("page=")[1].split("&")[0]), self.last)

    fb = FakeB(10)
    pg = cm.read_comments_direct(fb, "o", "123", "456", 15, strict=True, known_total=982)
    assert pg.pages_checked == 10 and fb.rounds == [10] and fb.single == 0  # 한 번에 10쪽
    fb = FakeB(12)  # 그새 댓글이 늘어 쪽이 더 많아짐 → 모자란 쪽만 더
    pg = cm.read_comments_direct(fb, "o", "123", "456", 15, strict=True, known_total=982)
    assert pg.pages_checked == 12 and fb.rounds == [10, 2]
    fb = FakeB(3)  # 댓글 수를 모르면 예전처럼 1쪽 먼저
    pg = cm.read_comments_direct(fb, "o", "123", "456", 15, strict=True)
    assert pg.pages_checked == 3 and fb.single == 1 and fb.rounds == [2]


def test_post_body_is_read_only_up_to_1000_chars_by_default(tmp_path):
    """상대 글 본문은 통째로가 아니라 앞 1000자만 분석한다(예전 기본값 4000자를 쓰던 사람도 옮겨 줌)."""
    import json
    from kkaebi.config import Settings, SettingsStore

    assert Settings().max_body_chars == 1000
    p = tmp_path / "settings.json"
    p.write_text(json.dumps({"max_body_chars": 4000, "settings_rev": 7}), encoding="utf-8")
    assert SettingsStore(p).get().max_body_chars == 1000
    p.write_text(json.dumps({"max_body_chars": 2500, "settings_rev": 7}), encoding="utf-8")
    assert SettingsStore(p).get().max_body_chars == 2500  # 직접 바꾼 값은 그대로

    from kkaebi.ai.generator import CommentGenerator

    seen = {}
    g = CommentGenerator.__new__(CommentGenerator)
    g.settings = Settings()

    def fake(title, body, recent, extra, order):
        seen["body"] = body
        raise RuntimeError("stop")

    g._call_auto = fake
    try:
        g.generate("제목", "가" * 5000, [])
    except Exception:
        pass
    assert len(seen.get("body", "")) == 1000


def test_post_body_ignores_photos_and_photo_captions():
    """상대 글 본문은 글만 읽는다: 사진 칸(사진·사진 설명·'존재하지 않는 이미지') 은 통째로 뺀다."""
    from playwright.sync_api import sync_playwright

    from kkaebi.naver.browser import load_selectors
    from kkaebi.naver.posts import _EXTRACT_JS

    html = """<div class='se-main-container'>
      <div class='se-component se-text'><p>오늘은 감자전을 부쳤어요 정말 맛있었어요</p></div>
      <div class='se-component se-image'><div class='se-module-image'><img alt='감자전 사진'></div>
        <div class='se-module se-module-text se-caption'><p>노릇노릇한 감자전 사진</p></div></div>
      <div class='se-component se-imageGroup'><p>존재하지 않는 이미지입니다.</p><p>가게 외관 모습</p></div>
      <div class='se-component se-imageStrip'><p>존재하지 않는 이미지입니다.</p></div>
      <figure><img src=''><figcaption>옛날 편집기 사진 설명</figcaption></figure>
      <div class='se-component se-text'><p>다음엔 김치전도 해 볼래요</p></div>
    </div>"""
    with sync_playwright() as pw:
        import glob

        import pytest
        exe = (glob.glob("/opt/pw-browsers/chromium-*/chrome-linux*/chrome") or [None])[0]
        tries = [{"executable_path": exe}] if exe else []
        tries += [{"channel": "chrome"}, {"channel": "msedge"}, {}]
        br = None
        for kw in tries:
            try:
                br = pw.chromium.launch(**kw)
                break
            except Exception:
                continue
        if br is None:
            pytest.skip("브라우저가 없는 환경")
        p = br.new_page()
        p.set_content(html)
        data = p.evaluate(_EXTRACT_JS, load_selectors())
        br.close()
    body = clean_body(data["body"])
    assert "감자전을 부쳤어요" in body and "김치전" in body
    for photo_text in ("노릇노릇한", "가게 외관", "존재하지 않는", "옛날 편집기", "감자전 사진"):
        assert photo_text not in body, body


def test_post_html_parser_reads_text_only_like_the_browser():
    from kkaebi.naver.browser import load_selectors
    from kkaebi.naver.postfetch import parse_post_html
    from kkaebi.naver.posts import clean_body

    html = """<!doctype html><html><head><meta property="og:title" content="제목 메타"><title>t</title></head><body>
    <div id="_post_property" style="display:none" commentCount="12" commentEnable="false"></div>
    <div class="blog_profile">프로필 이웃추가</div>
    <div class="se-main-container">
      <div class="se-component se-documentTitle"><div class="se-title-text">진짜 제목</div></div>
      <div class="se-component se-text"><p class="se-text-paragraph">첫 문단이에요 &amp; 반가워요</p>
      <p class="se-text-paragraph">둘째<br>줄</p></div>
      <div class="se-component se-image"><img src="x.jpg"><div class="se-module se-caption"><p>사진설명노릇노릇</p></div></div>
      <div class="se-component se-text"><p style="display:none">숨은글</p><p>마지막 문단</p></div>
      <script>var x = "스크립트";</script>
      <div class="revenue_unit_wrap">광고</div>
    </div>
    <div class="post_tag">#태그</div></body></html>"""
    d = parse_post_html(html, load_selectors())
    body = clean_body(d["body"])
    assert d["title"] == "진짜 제목"
    assert body.splitlines() == ["첫 문단이에요 & 반가워요", "둘째", "줄", "마지막 문단"], body
    assert d["comment_enable"] is False and d["comment_count"] == 12
    none = parse_post_html("<html><body><p>비공개 글입니다.</p></body></html>", load_selectors())
    assert none["body"] is None and "비공개" in none["pageText"] and none["comment_enable"] is None


def test_view_only_copy_for_phone_has_records_but_no_private_bits(tmp_path):
    """노트북이 꺼져 있어도 휴대폰으로 볼 기록 사본: 답방 기록은 담고, 상대 글 본문·데모 기록은 넣지 않는다."""
    import subprocess

    from kkaebi import cloud_copy
    from kkaebi.db import now

    db = Database(tmp_path / "t.sqlite3")
    rid = db.get_or_create_run("https://blog.naver.com/me/1", "me", 0)
    demo = db.get_or_create_run("https://blog.naver.com/kkaebi_demo/1", "kkaebi_demo", 2)
    db.add_visit(rid, "맛집탐방러", "food", "https://blog.naver.com/food")
    db.add_visit(rid, "카페투어중", "cafe", "https://blog.naver.com/cafe")
    db.add_visit(demo, "데모이웃", "demo1", "https://blog.naver.com/demo1")
    vs = {v.blog_id: v for v in db.list_visits(rid)}
    db.update_visit(vs["food"].id, status="done", target_title="감자전 맛집", comment_text="바삭해 보여요 😋",
                    completed_at=now(), target_body="상대 글 본문 비밀")
    db.update_visit(vs["cafe"].id, status="review", target_title="베이커리",
                    candidates=[{"text": "빵 결이 살아 있어요 🥐", "warnings": []}])
    h = cloud_copy.build_html(db)
    assert "맛집탐방러" in h and "바삭해 보여요" in h and "감자전 맛집" in h
    assert "카페투어중" in h and "빵 결이 살아 있어요" in h  # 검토 대기 AI 댓글도 보임
    assert "상대 글 본문 비밀" not in h and "데모이웃" not in h
    # PDF 만들기는 Qt 화면 앱이 필요해서 따로 띄운 파이썬에서(앞 테스트가 만든 Qt 앱과 섞이지 않게)
    code = ("import sys; from pathlib import Path; from PySide6.QtWidgets import QApplication; a = QApplication([]); "
            "from kkaebi.db import Database; from kkaebi import cloud_copy; db = Database(Path(sys.argv[1])); "
            "cloud_copy.save_copy(db, sys.argv[2]); cloud_copy.save_copy(db, sys.argv[2])")
    env = dict(os.environ, QT_QPA_PLATFORM="offscreen")
    r = subprocess.run([sys.executable, "-c", code, str(tmp_path / "t.sqlite3"), str(tmp_path / "drive")],
                       cwd=str(Path(__file__).resolve().parents[1]), env=env, capture_output=True, text=True, timeout=60)
    assert r.returncode == 0, r.stderr[-800:]
    p = tmp_path / "drive" / cloud_copy.SUBDIR / cloud_copy.FILE_NAME
    assert p.read_bytes()[:5] == b"%PDF-" and p.stat().st_size > 2000
    assert not list(p.parent.glob(".*.tmp"))  # 임시 파일은 남지 않음(두 번 저장 = 덮어쓰기도 괜찮음)
    assert isinstance(cloud_copy.detect_cloud_folders(), list)
