"""데모 모드 전체 흐름 검증 (실제 네이버 접속 없음, 실제 댓글 등록 없음).

수집 → 최신글 분석 → (모의) AI 생성 → 승인 → 데모 페이지에 사람이 등록하는 동작 흉내 → 등록 확인
"""
import glob
import os
import sys
import tempfile
import time
from datetime import datetime, timedelta
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ["KKAEBI_DATA_DIR"] = tempfile.mkdtemp(prefix="kkaebi_e2e_")
os.environ["KKAEBI_HEADLESS"] = "1"
os.environ.pop("ANTHROPIC_API_KEY", None)
_chromes = glob.glob("/opt/pw-browsers/chromium-*/chrome-linux*/chrome")
if _chromes and not os.environ.get("KKAEBI_CHROMIUM_PATH"):
    os.environ["KKAEBI_CHROMIUM_PATH"] = _chromes[0]

from kkaebi import secrets_store  # noqa: E402
from kkaebi.config import SettingsStore, settings_path  # noqa: E402
from kkaebi.db import Database, now  # noqa: E402
from kkaebi.demo.data import DEMO_POST_URL  # noqa: E402
from kkaebi.engine import Engine  # noqa: E402
from kkaebi.naver import urls  # noqa: E402


@pytest.fixture(scope="module")
def env():
    secrets_store.get_api_key = lambda: ""  # 키 없음 → 모의 생성기 사용
    store = SettingsStore(settings_path())
    store.update(demo_mode=True, browser_channel="chromium", min_delay_sec=0.0, max_delay_sec=0.0, nav_gap_sec=0.5)
    db = Database(Path(os.environ["KKAEBI_DATA_DIR"]) / "e2e.sqlite3")
    eng = Engine(db, store)
    yield eng, db, store
    if eng.browser:
        eng.browser.close()
    eng._pool.shutdown(wait=True)
    db.close()


def _by_blog(db, rid):
    return {v.blog_id: v for v in db.list_visits(rid)}


def test_full_demo_flow(env):
    eng, db, store = env
    alerts = []
    eng.sig.alert.connect(lambda t, m: alerts.append((t, m)))

    # 1) 댓글 작성자 수집 (2페이지 '더보기' 포함)
    eng._job_collect(DEMO_POST_URL)
    runs = db.list_runs()
    assert len(runs) == 1 and runs[0]["is_test"] == 2
    rid = runs[0]["id"]
    vs = _by_blog(db, rid)
    assert set(k for k in vs if not k.startswith("?")) == {
        "food_lover", "cafe_hopper", "forest_walk", "hotel_note", "secret_nb", "review_bear", "nocomment_blog"
    }, vs.keys()
    assert "kkaebi_demo" not in vs  # 내 계정 제외
    assert vs["?익명손님"].status == "skipped"

    # 2) 파이프라인 실행
    assert eng.start_pipeline(rid) is None
    for _ in range(30):
        if not eng.pipeline_on:
            break
        eng._next_step_at = 0
        eng._pipeline_step()
    deadline = time.time() + 20
    while time.time() < deadline and any(v.status == "generating" for v in db.list_visits(rid)):
        time.sleep(0.2)
    vs = _by_blog(db, rid)
    st = {k: (v.status, v.error_reason) for k, v in vs.items()}
    print(st)
    assert vs["food_lover"].status == "review"
    assert vs["cafe_hopper"].status == "review"
    assert vs["forest_walk"].status == "review" and "전나무" in vs["forest_walk"].target_title  # 공지 건너뛰고 다음 글
    assert vs["review_bear"].status == "review"
    assert vs["hotel_note"].status == "skipped" and "이미" in vs["hotel_note"].error_reason
    assert vs["secret_nb"].status == "skipped"
    assert vs["nocomment_blog"].status == "skipped" and "댓글" in vs["nocomment_blog"].error_reason
    assert not alerts, alerts
    # 분석용 탭 대신 보여 줄 안내 탭이 있어야 함
    assert eng.browser.has_home()
    # 건너뛴 블로그는 댓글 창을 띄우지 않음 (검토 대기만)
    eng._job_preload(vs["hotel_note"].id)
    eng._job_preload(vs["secret_nb"].id)
    assert eng._preload is None

    # 3) 본문 추출: 광고/링크 미리보기/해시태그/프로필/다른 글 목록 제외
    body = vs["food_lover"].target_body
    assert "옥수수 감자채전" in body
    assert "노릇노릇" not in body  # 사진 설명(캡션)은 사진과 함께 뺌: 글만 읽음
    for junk in ("광고 배너", "쿠폰", "#성수맛집", "이웃추가", "다른 글", "성수동 감자전 맛집"):
        assert junk not in body, junk
    assert len(vs["food_lover"].candidates) == 1  # 댓글은 1개만 만들고 그걸로 확정

    # 4) 승인 → (사람이 하는 동작 흉내) 데모 댓글창에 붙여넣고 등록 → 등록 확인
    v = vs["food_lover"]
    text = "바삭한 옥수수 감자채전에 수란 조합이라니 넘 맛있겠어용ㅎㅎ 😋"
    eng._job_preload(v.id)  # 검토 화면을 보는 동안 댓글 창을 미리 열어 둠
    pre_page = eng._preload["page"]
    db.update_visit(v.id, status="approved", comment_text=text, approved_at=now())
    results = []
    eng.sig.verify_result.connect(lambda vid, ok, msg: results.append(ok))
    eng._job_verify(v.id)  # 아직 등록 전 → 실패해야 함
    assert results[-1] is False and db.get_visit(v.id).status == "approved"

    # 프로그램이 댓글 칸에 '미리 써 두기'만 하고 [등록]은 누르지 않아야 함
    drafts = []
    eng.sig.draft_opened.connect(lambda vid, ok: drafts.append(ok))
    eng._job_draft(v.id)
    assert drafts == [True]
    w = eng._watch
    page = w["page"]
    assert page is pre_page and eng._preload is None  # 미리 열어 둔 탭을 그대로 사용
    assert text[:10] in page.inner_text("#naverComment__write_textarea")
    for _ in range(3):  # 사용자가 누르기 전에는 등록 감지가 일어나면 안 됨
        w["last"] = 0
        eng._poll_draft()
    assert db.get_visit(v.id).status == "approved" and eng._watch is w

    logs = []
    eng.sig.log.connect(logs.append)
    t0 = time.time()
    page.click("#demoUpload")  # ← 사람이 직접 [등록]을 누르는 동작 흉내
    for _ in range(20):
        if eng._watch is None:
            break
        page.wait_for_timeout(500) if not w["closed"] else time.sleep(0.5)
        eng._watch["last"] = 0
        eng._poll_draft()
    assert results[-1] is True
    # 네이버의 '등록 성공' 응답으로 바로 확인돼야 함(목록 다시 읽기 없이, 몇 초 안에)
    assert any("등록 성공 응답" in m for m in logs), logs
    assert time.time() - t0 < 5
    done = db.get_visit(v.id)
    assert done.status == "done" and done.verify_method == "auto" and done.completed_at
    # 공감 안내: 같은 탭이 그 글 화면으로 옮겨 가고 [공감] 버튼에 분홍 테두리. 프로그램은 누르지 않는다
    _like_guide_check(eng, page, v)
    # 등록 확인된 탭은 바로 닫지 않고 [▶ 다음 블로그로] 버튼을 띄움 → 누르면 다음 이웃으로(그때 이 탭은 닫힘)
    _press_next_in_browser(eng, page, v.id)
    assert done.target_body is None  # 완료 후 본문 삭제(개인정보 최소화)

    # 5) 재수집해도 중복 추가 없음
    before = len(db.list_visits(rid))
    eng._job_collect(DEMO_POST_URL)
    assert len(db.list_visits(rid)) == before


def test_keeps_going_after_user_closes_browser(env):
    """사용자가 브라우저 창을 닫아도 다시 열어서 하던 작업을 이어가야 한다."""
    eng, db, store = env
    alerts = []
    eng.sig.alert.connect(lambda t, m: alerts.append((t, m)))
    rid = db.list_runs()[0]["id"]
    for v in db.list_visits(rid):
        if v.blog_id in ("cafe_hopper", "forest_walk"):
            db.update_visit(v.id, status="pending", error_reason=None)
    eng._ensure_browser()
    eng.run_id, eng.pipeline_on, eng.paused, eng._processed = rid, True, False, 0

    eng.browser.ctx.close()  # ← 사용자가 브라우저 창을 닫음
    for _ in range(6):
        if db.next_pending(rid) is None:
            break
        eng._next_step_at = 0
        eng._pipeline_step()
    vs = _by_blog(db, rid)
    assert vs["cafe_hopper"].status in ("generating", "review")
    assert vs["forest_walk"].status in ("generating", "review")
    assert not eng.paused and not alerts, alerts
    assert eng.browser.alive

    # 닫힌 뒤 사용자 작업(원본 글 열기 등)도 자동으로 다시 열어서 처리
    eng.browser.ctx.close()
    eng._run_job("open", (urls.blog_home_url("food_lover"),))
    assert eng.browser.alive and not alerts, alerts
    eng.pipeline_on = False


def test_notices_comment_after_tab_closed(env):
    """댓글 탭을 닫아 버려도(또는 다른 기기에서 등록해도) 뒤에서 알아서 등록을 알아채야 한다."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    eng.logged_in = True
    v = _by_blog(db, rid)["review_bear"]
    text = "곰돌이 리뷰 넘 귀엽고 꼼꼼해서 저도 사보고 싶어졌어용ㅎㅎ"
    db.update_visit(v.id, status="approved", comment_text=text, approved_at=now())
    eng._job_draft(v.id)
    w = eng._watch
    logs = []
    eng.sig.log.connect(logs.append)

    w["page"].close()  # ← 사용자가 등록하지 않고 탭을 닫음
    w["last"] = 0
    eng._poll_draft()
    assert eng._watch is None and db.get_visit(v.id).status == "approved"
    assert any("뒤에서 알아서 확인" in m for m in logs), logs
    assert v.id in eng._bg

    # 아직 등록 안 했으니 뒤에서 확인해도 완료로 바뀌면 안 됨
    eng._bg[v.id]["next"] = 0
    eng._bg_last = 0
    eng._bg_verify_tick()
    assert db.get_visit(v.id).status == "approved"
    assert eng._bg[v.id]["next"] > time.time()

    # 나중에 다른 탭(또는 휴대폰)에서 직접 등록
    other = eng.browser.ctx.new_page()
    other.goto(urls.comment_list_url(v.blog_id, v.target_log_no))
    other.wait_for_selector("#naverComment__write_textarea")
    other.click(".u_cbox_guide", timeout=2000) if other.query_selector(".u_cbox_guide") else None
    other.focus("#naverComment__write_textarea")
    other.keyboard.insert_text(text)
    other.click("#demoUpload")
    other.wait_for_timeout(800)
    other.close()

    eng._bg[v.id]["next"] = 0
    eng._bg_last = 0
    eng._bg_verify_tick()
    done = db.get_visit(v.id)
    assert done.status == "done" and done.verify_method == "auto"
    assert v.id not in eng._bg

    # 다음 이웃 댓글 창은 앞쪽 탭으로 미리 열림
    nxt = _by_blog(db, rid)["forest_walk"]
    if nxt.status == "review":
        eng._job_preload(nxt.id)
        assert eng._preload and not eng._preload["page"].is_closed()


def test_fill_survives_closed_sheet_and_late_reset(env):
    """미리 열어 둔 댓글 창을 사용자가 닫아 버렸거나, 페이지가 늦게 초기화되며 입력칸을 지워도 결국 써 둬야 한다."""
    eng, db, store = env
    b = eng._ensure_browser()
    url = urls.comment_list_url("cafe_hopper", "223200000021")
    text = "빵 사진 보니까 바로 달려가고 싶어지네용ㅎㅎ"

    # 1) 미리 열어 둔 탭에서 댓글 시트가 사라진 경우 → 댓글 창을 새로 열어서 써 둠
    pre = b.preload_page(url)
    pre.wait_for_selector("#naverComment__write_textarea")
    pre.evaluate("document.querySelector('#naverComment__write_textarea').remove()")
    page, filled = b.open_comment_draft(url, text, page=pre)
    assert filled and text[:10] in page.inner_text("#naverComment__write_textarea")

    # 2) 써 넣은 직후 페이지가 입력칸을 한 번 지우는 경우 → 다시 써 넣음
    page.evaluate("""() => { const e = document.querySelector('#naverComment__write_textarea');
        e.innerText = ''; let once = true;
        e.addEventListener('input', () => { if (once) { once = false; setTimeout(() => { e.innerText = ''; }, 150); } }); }""")
    ok = b._fill_comment(page, text)
    assert ok and text[:10] in page.inner_text("#naverComment__write_textarea")
    page.close()


def test_user_posts_while_filling_is_not_refilled(env):
    """써 넣는 도중에 사용자가 [등록]을 눌러도, 등록된 댓글을 다시 써 넣지 않고 바로 완료 처리해야 한다."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    v = _by_blog(db, rid)["cafe_hopper"]
    text = "빵 사진만 봐도 고소한 냄새가 나는 것 같아요ㅎㅎ 주말에 꼭 가봐야겠어용"
    db.update_visit(v.id, status="review", comment_text=None)
    eng._watch = None
    eng._preload = None
    eng._job_preload(v.id)
    page = eng._preload["page"]
    page.wait_for_selector("#naverComment__write_textarea")
    # 글이 들어가자마자(0.2초 뒤) 사람이 [등록]을 누르는 상황 흉내
    page.evaluate("""() => { const e = document.querySelector('#naverComment__write_textarea'); let once = true;
        e.addEventListener('input', () => { if (once) { once = false;
            setTimeout(() => document.getElementById('demoUpload').click(), 200); } }); }""")
    db.update_visit(v.id, status="approved", comment_text=text, approved_at=now())
    t0 = time.time()
    eng._job_draft(v.id)
    for _ in range(10):
        if eng._watch is None:
            break
        eng._watch["last"] = 0
        eng._poll_draft()
        time.sleep(0.2)
    done = db.get_visit(v.id)
    assert done.status == "done", done.status
    assert time.time() - t0 < 6
    _press_next_in_browser(eng, page, v.id)
    # 등록된 댓글은 딱 한 번만
    mine = [c for c in eng.browser.demo_server.created_comments.get((v.blog_id, v.target_log_no), [])
            if c["contents"].startswith(text[:10])]
    assert len(mine) == 1


def test_draft_locks_submit_and_keeps_one_comment_tab(env):
    """스팸 방지 간격이 남았으면 바로 써 두되 [등록]을 잠가 두고, 댓글 창은 한 번에 하나만 열어 둔다."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    vs = _by_blog(db, rid)
    a, v, nxt = vs["cafe_hopper"], vs["forest_walk"], vs["food_lover"]
    for x in (a, v, nxt):
        db.update_visit(x.id, status="review", comment_text=None)
    eng._watch = None
    # 앞 이웃 댓글 창이 (등록 안 된 채) 열려 있던 상황
    db.update_visit(a.id, status="approved", comment_text="앞 이웃에게 써 둔 댓글이에요 빵 최고", approved_at=now())
    eng._job_draft(a.id)
    first = eng._watch["page"]
    db.update_visit(v.id, status="approved", comment_text="전나무 숲길 사진 보니까 마음이 차분해지네요 ㅎㅎ", approved_at=now())
    eng._job_draft(v.id, 3, nxt.id)
    page = eng._watch["page"]
    assert first.is_closed()  # 앞 이웃 탭은 닫힘
    assert eng._preload is None and list(eng._draft_pages) == [v.id]  # 다음 이웃 탭을 미리 띄우지 않음(하나씩)
    assert a.id in eng._bg  # 앞 이웃은 뒤에서 등록 여부 확인
    st = page.evaluate("() => [getComputedStyle(document.getElementById('demoUpload')).pointerEvents,"
                       " (document.getElementById('kkaebi-hold') || {}).textContent || '']")
    assert st[0] == "none" and "초" in st[1]
    page.wait_for_timeout(3600)
    st = page.evaluate("() => [getComputedStyle(document.getElementById('demoUpload')).pointerEvents,"
                       " !!document.getElementById('kkaebi-hold')]")
    assert st == ["auto", False]
    for x in (a, v):
        db.update_visit(x.id, status="review", comment_text=None)
    eng._bg.pop(a.id, None)
    eng._watch = None
    page.close()


def test_skips_neighbor_when_latest_post_has_few_comments(env):
    from kkaebi.demo import data
    from kkaebi.naver.errors import SkipVisit
    from kkaebi.naver.posts import PostReader

    eng, db, store = env
    reader = PostReader(eng._ensure_browser())
    post = data.POSTS["cafe_hopper"][0]
    old = post.get("comment_count")
    try:
        post["comment_count"] = 3
        with pytest.raises(SkipVisit) as e:
            reader.latest_ref("cafe_hopper")
        assert "3개" in str(e.value) and "10개" in str(e.value)
        post["comment_count"] = 10
        assert reader.latest_ref("cafe_hopper").log_no == post["logNo"]
        store.update(min_post_comments=0)
        eng._ensure_browser()  # 바뀐 설정 반영
        post["comment_count"] = 0
        assert reader.latest_ref("cafe_hopper").log_no == post["logNo"]
    finally:
        store.update(min_post_comments=10)
        eng._ensure_browser()
        if old is None:
            post.pop("comment_count", None)
        else:
            post["comment_count"] = old


def _post_in(page, text):
    page.wait_for_selector("#naverComment__write_textarea")
    if page.query_selector(".u_cbox_guide") and page.is_visible(".u_cbox_guide"):
        page.click(".u_cbox_guide")
    page.evaluate("t => { const e = document.querySelector('#naverComment__write_textarea'); e.innerText = t; }", text)
    page.click("#demoUpload")
    page.wait_for_timeout(700)


def _like_guide_check(eng, page, v):
    d = eng._done_tab
    assert d and d["like"] == "wait"
    logs = []
    eng.sig.log.connect(logs.append)
    d["like_at"] = 0
    d["last"] = 0
    # 등록 직후 네이버 화면이 몇 초 동안 바빠도(스크립트가 안 돎) 깨비는 여기서 붙잡히지 않아야 한다
    # (v34 까지는 공감 화면으로 옮기는 동작이 끝날 때까지 기다려서 40초 넘게 멈추고, 그동안 다음 블로그가 안 열렸음)
    page.evaluate("() => { setTimeout(() => { const e = Date.now() + 4000; while (Date.now() < e) {} }, 30); }")
    page.wait_for_timeout(150)
    t = time.time()
    eng._poll_done_tab()
    assert time.time() - t < 2.5, time.time() - t
    assert d["like"] == "guide"
    # 등록이 끝나면 댓글 창을 닫고 같은 탭이 그 글 화면으로 바뀐다(이동은 기다리지 않고 시작만 함)
    page.wait_for_url(lambda u: f"/{v.blog_id}/{v.target_log_no}" in u, timeout=5000)
    btn = page.locator(".u_likeit_button._face")
    end = time.time() + 6
    while time.time() < end:  # 글 화면이 뜨면 테두리. 몇 번 지켜봐도 프로그램이 대신 누르지 않음
        d["last"] = 0
        eng._poll_done_tab()
        if page.locator("#kkaebi-like-note").count() and "255, 64, 129" in btn.evaluate("e => getComputedStyle(e).outlineColor"):
            break
        time.sleep(0.2)
    for _ in range(2):
        d["last"] = 0
        eng._poll_done_tab()
    assert btn.get_attribute("aria-pressed") == "false"
    assert "255, 64, 129" in btn.evaluate("e => getComputedStyle(e).outlineColor")
    assert page.is_visible("#kkaebi-next") and "직접 눌러" in page.inner_text("#kkaebi-like-note")
    btn.click()  # ← 사람이 직접 [공감]을 누르는 동작 흉내
    d["last"] = 0
    eng._poll_done_tab()
    assert d["like"] == "on" and "공감 완료" in page.inner_text("#kkaebi-like-note")
    assert any("공감도 눌렀어요" in m for m in logs), logs
    d["last"] = 0
    eng._poll_done_tab()
    assert sum("공감도 눌렀어요" in m for m in logs) == 1
    eng.sig.log.disconnect()


def _press_next_in_browser(eng, page, vid):
    """답방을 마친 탭에 뜬 [▶ 다음 블로그로]를 사람이 누르는 동작 → 프로그램에 '다음' 요청이 가야 한다."""
    assert not page.is_closed() and eng._done_tab and eng._done_tab["visit_id"] == vid
    assert page.is_visible("#kkaebi-next")
    # 네이버가 화면을 새로 그려도(새로고침·글 화면으로 이동) 깨비를 기다리지 않고 화면이 스스로 배너를 다시 그린다
    page.reload()
    page.wait_for_selector("#kkaebi-next", timeout=3000)
    page.evaluate("() => document.getElementById('kkaebi-done').remove()")
    page.wait_for_selector("#kkaebi-next", timeout=2000)
    page.evaluate("() => { const b = document.getElementById('kkaebi-next'); b.disabled = false; }")  # 남은 이웃 수와 무관하게
    got = []
    eng.sig.next_requested.connect(lambda: got.append(1))
    t0 = time.time()
    page.click("#kkaebi-next")
    # 0.5초마다 묻지 않아도(분석 중이어도) 화면 신호로 바로 알아챔: 아무 브라우저 일이나 하는 사이에 도착
    for _ in range(20):
        if got:
            break
        page.wait_for_timeout(50)
    assert got and time.time() - t0 < 1.5, (got, time.time() - t0)
    for _ in range(2):  # 예전 방식(0.5초마다 확인)이 같은 클릭을 또 보내지 않음
        eng._done_tab["last"] = 0
        eng._poll_done_tab()
    assert len(got) == 1, got
    eng._job_done_note("다음 이웃이 아직 없어요")  # 바로 못 열면 탭에 이유를 보여 줌
    assert "아직 없어요" in page.inner_text("#kkaebi-done-note")
    eng._job_close_draft(vid)
    assert page.is_closed()
    eng._poll_done_tab()
    assert eng._done_tab is None
    eng.sig.next_requested.disconnect()


def _reset(eng, db, v):
    from kkaebi.demo import data

    eng.my_blog_id = eng.my_blog_id or data.MY_ID
    db.update_visit(v.id, status="review", comment_text=None, approved_at=None, completed_at=None)


def test_detects_edited_comment_without_create_signal(env):
    """써 둔 글을 직접 고쳐서 등록해도(글 내용이 달라도) '내 댓글'이 늘어난 걸로 알아채야 한다."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    v = _by_blog(db, rid)["review_bear"]
    _reset(eng, db, v)
    eng._watch = None
    eng._preload = None
    db.update_visit(v.id, status="approved", comment_text="원래 써 둔 댓글이에요 곰돌이 귀여워요", approved_at=now())
    eng._job_draft(v.id)
    w = eng._watch
    page = w["page"]
    page.remove_listener("response", eng._draft_listeners[v.id][0])  # 등록 응답 신호 없이도
    _post_in(page, "제가 직접 완전히 바꿔 쓴 댓글입니다~ 리뷰 최고!")
    for _ in range(8):
        if eng._watch is None:
            break
        w["last"] = 0
        w["mine_at"] = 0
        eng._poll_draft()
        time.sleep(0.3)
    assert db.get_visit(v.id).status == "done"
    _press_next_in_browser(eng, page, v.id)


def test_detects_comment_posted_in_preloaded_tab_without_approving(env):
    """승인하지 않고 미리 열린 댓글 창에서 직접 써서 등록해도 알아서 완료 + 탭 닫기."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    v = _by_blog(db, rid)["forest_walk"]
    _reset(eng, db, v)
    eng._watch = None
    eng._drop_preload()
    eng._job_preload(v.id)
    page = eng._preload["page"]
    _post_in(page, "숲길 사진 보고 저도 걷고 싶어졌어요 :)")
    for _ in range(6):
        if eng._preload is None:
            break
        eng._preload["last"] = 0
        eng._poll_preload()
        time.sleep(0.3)
    done = db.get_visit(v.id)
    assert done.status == "done" and "숲길" in (done.comment_text or "")
    assert page.is_closed() and eng._preload is None


def test_background_check_finds_comment_on_review_item(env):
    """다른 곳(휴대폰 등)에서 직접 댓글을 달아도, 쉬는 동안 '검토 대기' 이웃을 확인해서 완료 처리."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    v = _by_blog(db, rid)["food_lover"]
    _reset(eng, db, v)
    eng.logged_in = True
    eng._watch = None
    eng._drop_preload()
    other = eng.browser.ctx.new_page()
    other.goto(urls.comment_list_url(v.blog_id, v.target_log_no))
    _post_in(other, "휴대폰으로 직접 남긴 댓글이에요 감자전 최고")
    other.close()
    for _ in range(20):
        eng._review_last = 0
        eng._bg_review_tick()
        if db.get_visit(v.id).status == "done":
            break
    assert db.get_visit(v.id).status == "done"


def test_in_tab_watcher_catches_post_without_any_other_signal(env):
    """브라우저 응답 신호도, 내 블로그 주소도 없고 글까지 고쳐 써도: 탭 안 감시 스크립트가 등록 성공을 알아챔."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    v = _by_blog(db, rid)["cafe_hopper"]
    _reset(eng, db, v)
    eng._watch = None
    eng._drop_preload()
    db.update_visit(v.id, status="approved", comment_text="처음 써 둔 댓글 내용이에요 빵 맛있겠다", approved_at=now())
    eng._job_draft(v.id)
    w = eng._watch
    page = w["page"]
    page.remove_listener("response", eng._draft_listeners[v.id][0])
    saved, eng.my_blog_id = eng.my_blog_id, ""
    try:
        _post_in(page, "완전히 다른 내용으로 바꿔서 등록!!")
        w["last"] = 0
        eng._poll_draft(allow_reread=False)
        assert db.get_visit(v.id).status == "done"
    finally:
        eng.my_blog_id = saved


def test_post_noticed_while_engine_waits_between_pages(env):
    """분석이 다음 페이지로 넘어가려고 기다리는 동안에 등록해도 바로 알아채야 한다(밀리지 않게)."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    v = _by_blog(db, rid)["forest_walk"]
    _reset(eng, db, v)
    eng._watch = None
    eng._drop_preload()
    db.update_visit(v.id, status="approved", comment_text="숲길 산책 사진 덕분에 힐링하고 가요~", approved_at=now())
    eng._job_draft(v.id)
    page = eng._watch["page"]
    # 0.5초 뒤에 사람이 [등록]을 누름
    page.evaluate("() => setTimeout(() => document.getElementById('demoUpload').click(), 500)")
    b = eng.browser
    old_gap = b.settings.nav_gap_sec
    b.settings.nav_gap_sec = 3.0
    try:
        b._last_nav = time.time()
        t0 = time.time()
        b._respect_gap()  # 분석이 기다리는 중
        assert db.get_visit(v.id).status == "done"
        assert time.time() - t0 < 6
    finally:
        b.settings.nav_gap_sec = old_gap


def test_start_rechecks_review_items_and_skips_already_commented(env):
    """작업을 시작하면 '검토 대기' 이웃도 다시 보고, 내 댓글이 이미 있으면 알아서 건너뜀."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    vs = _by_blog(db, rid)
    v, other = vs["review_bear"], vs["cafe_hopper"]
    _reset(eng, db, v)
    db.update_visit(other.id, status="review", comment_text=None)
    eng._watch = None
    eng._drop_preload()
    # review_bear 글에는 (앞 테스트에서) 이미 내 댓글이 있음, cafe_hopper 글은 없게 새 글처럼 취급
    eng.logged_in = True
    assert eng.start_pipeline(rid) is None
    assert v.id in eng._recheck
    for _ in range(12):
        if not eng._recheck:
            break
        eng._next_step_at = 0
        eng._pipeline_step()
    got = db.get_visit(v.id)
    assert got.status == "skipped" and "이미 내 댓글" in got.error_reason
    eng.stop(silent=True)


def _phone_post(eng, v, text):
    """휴대폰에서 등록하는 것 흉내: PC 프로그램이 모르는 별도 탭에서 등록하고 닫는다."""
    page = eng.browser.ctx.new_page()
    page.goto(urls.comment_list_url(v.blog_id, v.target_log_no))
    _post_in(page, text)
    page.close()


def test_phone_registered_button_confirms_and_moves_on(env):
    """휴대폰 리모컨: 휴대폰에서 등록 → [등록했어요] → 완료 (PC 에 다른 댓글 창이 열려 있어도)."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    vs = _by_blog(db, rid)
    v, other = vs["cafe_hopper"], vs["review_bear"]
    _reset(eng, db, v)
    eng._watch = None
    eng._drop_preload()
    # PC 에는 다른 이웃 댓글 창이 열린 채(감시 중)
    _reset(eng, db, other)
    db.update_visit(other.id, status="approved", comment_text="PC 에 써 둔 댓글", approved_at=now())
    eng._job_draft(other.id)
    assert eng._watch_active()
    db.update_visit(v.id, status="approved", comment_text="휴대폰으로 붙여넣은 댓글이에요 카페 좋아요", approved_at=now())
    eng._job_phone_watch(v.id)
    # 휴대폰으로 넘어가면 PC 의 다른 댓글 창은 닫힌다(한 번에 하나만)
    assert not eng._watch_active() and other.id not in eng._draft_pages
    _phone_post(eng, v, "휴대폰으로 붙여넣은 댓글이에요 카페 좋아요")
    eng._job_phone_verify(v.id)
    assert db.get_visit(v.id).status == "done"
    eng._stop_watch()


def test_phone_post_detected_without_pressing_button(env):
    """휴대폰에서 등록만 하면 [등록했어요]를 안 눌러도 뒤에서 알아채야 한다(PC 댓글 창이 열려 있어도)."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    vs = _by_blog(db, rid)
    v, other = vs["forest_walk"], vs["food_lover"]
    _reset(eng, db, v)
    _reset(eng, db, other)
    eng._watch = None
    eng._drop_preload()
    eng.logged_in = True
    db.update_visit(v.id, status="approved", comment_text="폰에서 단 댓글", approved_at=now())
    eng._job_phone_watch(v.id)
    # 그 뒤에 PC 에서 다른 댓글 창을 열어 둬도(감시 중) 휴대폰 댓글은 계속 확인해야 한다
    db.update_visit(other.id, status="approved", comment_text="PC 에 써 둔 댓글2", approved_at=now())
    eng._job_draft(other.id)
    assert eng._watch_active()
    _phone_post(eng, v, "폰에서 단 댓글 (조금 고쳐서)")
    eng._bg[v.id]["next"] = 0
    eng._bg_last = 0
    for _ in range(40):
        if db.get_visit(v.id).status == "done":
            break
        eng._idle_tick()
        time.sleep(0.25)
    assert db.get_visit(v.id).status == "done"
    eng._stop_watch()


def test_comment_reader_fetches_remaining_pages_directly(env):
    """댓글 2쪽부터는 '더보기'를 누르지 않고 바로 받아 온다(빠른 길) — 결과는 클릭 방식과 같아야 함."""
    from kkaebi.demo.data import DEMO_POST_URL
    from kkaebi.naver.comments import CommentReader

    eng, db, store = env
    b = eng._ensure_browser()
    owner, log_no = urls.parse_post_url(DEMO_POST_URL)
    r = CommentReader(b)
    used = []
    orig = r._fetch_rest
    r._fetch_rest = lambda *a, **k: used.append(orig(*a, **k)) or used[-1]
    fast = r.read(owner, log_no, 15, owner_is_me=True)
    assert used and used[0] is not None and used[0][0] >= 1, used
    slow_r = CommentReader(b)
    slow_r._fetch_rest = lambda *a, **k: None
    slow = slow_r.read(owner, log_no, 15, owner_is_me=True)
    key = lambda c: (c.nickname, c.blog_id, c.text)  # noqa: E731
    assert sorted(map(key, fast.comments)) == sorted(map(key, slow.comments))
    assert fast.pages_checked == slow.pages_checked


def test_refresh_resets_stuck_items_and_reopens_browser(env):
    """[🔄 새로고침]: '분석 중'에 멈춘 이웃은 '대기'로, 브라우저는 새로 열기."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    v = _by_blog(db, rid)["review_bear"]
    db.update_visit(v.id, status="analyzing")
    old = eng._ensure_browser()
    eng._job_refresh(False, rid)
    assert db.get_visit(v.id).status == "pending"
    assert eng.browser is not None and eng.browser is not old and eng.browser.alive
    assert eng.refreshed_at > 0 and not eng.pipeline_on


def test_one_slow_neighbor_does_not_block_the_run(env, monkeypatch):
    """이웃 한 명 분석이 제한 시간(20초) 안에 안 끝나면 이유와 함께 건너뛰고 계속 진행."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    v = _by_blog(db, rid)["review_bear"]
    db.update_visit(v.id, status="pending", error_reason=None)
    for x in db.list_visits(rid):
        if x.id != v.id and x.status == "pending":
            db.update_visit(x.id, status="skipped")
    eng.logged_in = True
    assert eng.start_pipeline(rid) is None
    eng._recheck = []
    monkeypatch.setattr(type(eng), "_STEP_LIMIT", -1.0)  # 바로 시간 초과
    logs = []
    eng.sig.log.connect(logs.append)
    renew0 = eng.browser.work_tab_renewals if eng.browser else 0
    eng._next_step_at = 0
    eng._pipeline_step()
    # 20초 안에 안 끝나면: 다시 시도하지 않고 바로 건너뜀 + 어느 단계에서 막혔는지 이유를 적음
    got = db.get_visit(v.id)
    assert got.status == "skipped", got.status
    assert "초 안에 분석이 안 끝나서" in got.error_reason and "단계에서" in got.error_reason, got.error_reason
    assert "[다시 분석]" in got.error_reason
    # 본문을 바로 받는 방식이라 분석용 탭을 쓰지 않았으니 창을 새로 만들지도 않는다(창이 자꾸 떴다 닫히지 않게)
    assert eng.browser.work_tab_renewals == renew0
    assert any("⏱" in m and "건너뜀" in m for m in logs), logs
    assert eng._step_deadline == 0.0 and eng._stage == ""
    eng.stop(silent=True)


def test_frozen_work_tab_is_noticed_and_replaced(env, monkeypatch):
    """분석용 탭이 대답을 안 하면(엣지가 재운 탭 등) 몇 초 만에 알아채고 새 탭으로 바꾼다."""
    eng, db, store = env
    b = eng._ensure_browser()
    old = b.page
    assert b.ensure_work_tabs_ok() == ""  # 멀쩡한 탭은 그대로
    calls = []
    real = type(b)._tab_responds

    def fake(self, p, ms=3000):
        calls.append(ms)
        return False if p is old else real(self, p, ms)

    monkeypatch.setattr(type(b), "_tab_responds", fake)
    assert b.ensure_work_tabs_ok() == "renewed"
    assert old.is_closed() and b._work_page is None
    new = b.page
    assert new is not old and not new.is_closed()
    monkeypatch.setattr(type(b), "_tab_responds", real)
    assert b.ensure_work_tabs_ok() == ""


def test_old_pending_confirmations_are_judged_while_another_tab_is_open(env):
    """지난 '등록 확인 중' 이웃도 (지금 다른 이웃 댓글 창이 열려 있어도) 알아서 판단:
    등록했으면 답방 완료, 안 했으면 10분 뒤 '검토 대기'로 되돌림. 로그인 표시가 없어도 내 문장으로 찾음."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    vs = _by_blog(db, rid)
    posted, unposted, current = vs["cafe_hopper"], vs["review_bear"], vs["food_lover"]
    for v in (posted, unposted, current):
        _reset(eng, db, v)
    eng._watch = None
    eng._drop_preload()
    eng.logged_in = False  # 로그인 확인 전이어도
    old = (datetime.now() - timedelta(minutes=30)).isoformat(timespec="seconds")
    text = "지난번에 써 둔 카페 댓글이에요 빵이 정말 맛있어 보여요"
    db.update_visit(posted.id, status="approved", comment_text=text, approved_at=old)
    db.update_visit(unposted.id, status="approved", comment_text="등록 안 하고 둔 댓글이에요 곰돌이 귀여워요", approved_at=old)
    _phone_post(eng, posted, text)  # 예전에 등록해 둔 댓글
    db.update_visit(current.id, status="approved", comment_text="지금 쓰는 중인 댓글", approved_at=now())
    eng._job_draft(current.id)
    assert eng._watch_active()
    eng._bg_sync_at = 0
    logs = []
    eng.sig.log.connect(logs.append)
    for _ in range(80):
        if db.get_visit(posted.id).status == "done" and db.get_visit(unposted.id).status == "review":
            break
        for e in eng._bg.values():
            e["next"] = min(e["next"], time.time())
        eng._bg_last = 0
        eng._idle_tick()
        time.sleep(0.1)
    assert db.get_visit(posted.id).status == "done"
    got = db.get_visit(unposted.id)
    assert got.status == "review" and got.comment_text is None, got.status
    assert any("검토 대기'로 되돌렸어요" in m for m in logs), logs
    # 지금 열어 둔 이웃은 건드리지 않음
    assert db.get_visit(current.id).status == "approved"
    eng._stop_watch()


def test_close_draft_job_closes_the_users_tab(env):
    """[등록했어요]·[건너뛰기]를 누르면 그 이웃 댓글 탭을 닫는다."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    v = _by_blog(db, rid)["forest_walk"]
    _reset(eng, db, v)
    db.update_visit(v.id, status="approved", comment_text="숲길 사진이 정말 시원해 보여요", approved_at=now())
    eng._job_draft(v.id)
    page = eng._draft_pages[v.id]
    db.update_visit(v.id, status="done", verify_method="user", completed_at=now())
    eng._job_close_draft(v.id)
    assert page.is_closed() and eng._watch is None and v.id not in eng._draft_pages


def test_comment_is_written_back_after_tab_reloads(env):
    """엣지가 댓글 탭을 재웠다 깨우는 등으로 새로고침되면, 지워진 댓글을 다시 써 둔다(등록은 안 함)."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    v = _by_blog(db, rid)["forest_walk"]
    _reset(eng, db, v)
    text = "숲길 산책 사진 보니까 마음이 편해져요 다음 글도 기대할게요"
    db.update_visit(v.id, status="approved", comment_text=text, approved_at=now())
    eng._job_draft(v.id)
    w = eng._watch
    page = w["page"]
    box = "e => (e.value !== undefined ? e.value : e.innerText) || ''"
    assert text in page.eval_on_selector("#naverComment__write_textarea", box)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_selector("#naverComment__write_textarea")
    logs = []
    eng.sig.log.connect(logs.append)
    for _ in range(10):
        w["last"] = 0
        eng._poll_draft()
        if w["refills"]:
            break
        time.sleep(0.3)
    assert w["refills"] == 1, logs
    assert text in page.eval_on_selector("#naverComment__write_textarea", box)
    assert db.get_visit(v.id).status == "approved"  # 등록은 여전히 사용자가
    assert any("다시 써 뒀어요" in m for m in logs), logs
    # 그 뒤로는 새로고침이 없으면 또 쓰지 않음
    eng._poll_draft()
    assert w["refills"] == 1
    eng._job_close_draft(v.id)


def test_word_private_in_post_body_is_not_mistaken_for_private_post(env):
    """본문에 '비공개'·'이웃공개' 낱말이 있어도 댓글 창이 뜨기 전에 '비공개 글'로 잘못 판단하지 않는다(v22 버그).
    게시글 본문이 아예 없는 안내 화면일 때만 비공개/삭제로 본다."""
    from kkaebi.naver.comments import _READY_JS

    eng, db, store = env
    b = eng._ensure_browser()
    p = b.page
    sel = b.sel
    args = [",".join(sel["comment_item"] + sel["comment_write_area"]), list(sel["comment_disabled_texts"]),
            list(sel["unavailable_texts"]), ",".join(sel["post_content"])]
    p.set_content("<div class='se-main-container'><p>이웃공개로 쓰던 글을 비공개에서 풀었어요</p></div>")
    assert p.evaluate(_READY_JS, args) == ""  # 아직 댓글 창이 안 떴을 뿐 → 계속 기다림
    p.set_content("<p>비공개 블로그입니다. 이 블로그에 접근할 수 없어요.</p>")
    assert p.evaluate(_READY_JS, args) == "text"  # 진짜 안내 화면
    p.set_content("<div class='se-main-container'><p>본문</p></div><p>댓글을 사용하지 않는 글입니다</p>")
    assert p.evaluate(_READY_JS, args) == "text"


def _one_pending(eng, db, blog="review_bear"):
    rid = db.list_runs()[0]["id"]
    v = _by_blog(db, rid)[blog]
    db.update_visit(v.id, status="pending", error_reason=None)
    for x in db.list_visits(rid):
        if x.id != v.id and x.status == "pending":
            db.update_visit(x.id, status="skipped")
    eng.logged_in = True
    assert eng.start_pipeline(rid) is None
    eng._recheck = []
    return v


def test_time_limit_still_skips_even_if_a_step_swallows_the_signal(env, monkeypatch):
    """중간 단계가 '시간 초과' 신호를 삼켜도(v23 버그) 다음 확인 지점에서 또 끊겨서 결국 건너뛴다."""
    from kkaebi.naver import comments as cm

    eng, db, store = env
    monkeypatch.setattr(eng, "_http_off_until", float("inf"))  # 로그인한 브라우저로 읽는 길(공개 글이 아닐 때)을 시험
    v = _one_pending(eng, db)
    monkeypatch.setattr(type(eng), "_STEP_LIMIT", 0.6)
    real = cm.CommentReader.collect

    def slow_collect(self, h, *a, hook=None, **k):
        time.sleep(0.8)
        try:
            hook()  # 신호를 삼키는 단계 흉내
        except Exception:
            pass
        return real(self, h, *a, hook=hook, **k)

    monkeypatch.setattr(cm.CommentReader, "collect", slow_collect)
    eng._next_step_at = 0
    eng._pipeline_step()
    got = db.get_visit(v.id)
    assert got.status == "skipped" and "초 안에 분석이 안 끝나서" in got.error_reason, (got.status, got.error_reason)
    eng.stop(silent=True)


def test_user_can_skip_while_analyzing(env, monkeypatch):
    """분석 중에도 [건너뛰기]를 누르면 바로 끊고 '사용자가 건너뜀'으로."""
    from kkaebi.naver import comments as cm

    eng, db, store = env
    monkeypatch.setattr(eng, "_http_off_until", float("inf"))  # 로그인한 브라우저로 읽는 길(공개 글이 아닐 때)을 시험
    v = _one_pending(eng, db)
    real = cm.CommentReader.collect

    def collect(self, h, *a, hook=None, **k):
        eng.request_skip(v.id)  # 화면에서 누른 것처럼
        return real(self, h, *a, hook=hook, **k)

    monkeypatch.setattr(cm.CommentReader, "collect", collect)
    eng._next_step_at = 0
    t0 = time.time()
    eng._pipeline_step()
    got = db.get_visit(v.id)
    assert got.status == "skipped" and got.error_reason == "사용자가 건너뜀", (got.status, got.error_reason)
    assert time.time() - t0 < 8
    assert eng._skip_req is None and eng._cur_vid is None
    eng.stop(silent=True)


def test_analysis_tabs_live_in_their_own_window_and_stray_tabs_are_tidied(env):
    """분석용 탭은 사용자 창(안내 탭·댓글 창)이 아닌 따로 접어 둔 창에 열리고, 쌓인 탭은 정리된다."""
    eng, db, store = env
    b = eng._ensure_browser()
    home = b.show_home(front=False)
    work = b.page

    def win(p):
        s = b.ctx.new_cdp_session(p)
        try:
            return s.send("Browser.getWindowForTarget")["windowId"]
        finally:
            s.detach()

    assert win(work) != win(home)
    ahead = b.ahead_page
    assert win(ahead) == win(work)  # 분석용 탭 둘은 같은 분석용 창
    user = b._new_user_tab()
    assert win(user) == win(home)  # 사용자 탭은 늘 안내 탭 창에
    user.close()
    # 바뀐 옛 분석용 탭·안내 탭 중복은 정리
    b.renew_work_tabs()
    dup = b._plain_new_page()
    dup.goto(b._local_page("home.html", "<title>x</title>"))
    b._last_tidy = 0
    b.tidy_tabs()
    assert dup.is_closed()
    assert not home.is_closed()


def test_neighbors_skipped_by_old_mutual_filter_come_back(env):
    """v27 '서로이웃만 불러오기'로 빠진 이웃은 다시 불러오면 대기로 돌아온다(그 기능은 뺐음)."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    v = _by_blog(db, rid)["cafe_hopper"]
    keep = (v.status, v.error_reason)
    db.update_visit(v.id, status="skipped", error_reason=eng._NOT_MUTUAL)
    try:
        eng._job_collect(DEMO_POST_URL)
        assert db.get_visit(v.id).status == "pending"
    finally:
        db.update_visit(v.id, status=keep[0], error_reason=keep[1])


def test_redraft_reopens_closed_or_broken_tab_and_fills_again(env):
    """[✍ 다시 써 넣기]: 탭을 닫았거나 다른 화면·오류 화면이 돼 있어도 블로그를 다시 열고 댓글을 써 둔다."""
    eng, db, store = env
    rid = db.list_runs()[0]["id"]
    v = _by_blog(db, rid)["forest_walk"]
    _reset(eng, db, v)
    text = "숲길 사진이 너무 예뻐서 저도 걷고 싶어졌어요 좋은 하루 보내세요"
    db.update_visit(v.id, status="approved", comment_text=text, approved_at=now())
    box = "e => (e.value !== undefined ? e.value : e.innerText) || ''"
    eng._job_draft(v.id)
    page = eng._watch["page"]
    assert text in page.eval_on_selector("#naverComment__write_textarea", box)

    # 1) 댓글을 안 쓰고 탭을 닫아 버림 → 다시 써 넣기 → 새 탭으로 다시 열고 써 둠
    page.close()
    eng._watch["last"] = 0
    eng._poll_draft()
    assert db.get_visit(v.id).status == "approved"
    t0 = time.time()
    eng._job_draft(v.id)
    page2 = eng._watch["page"]
    assert page2 is not page and not page2.is_closed()
    assert text in page2.eval_on_selector("#naverComment__write_textarea", box)
    assert time.time() - t0 < 7

    # 2) 탭이 오류·다른 화면이 됨 → 다시 써 넣기 → 그 탭에서 댓글 창을 다시 열고 써 둠
    page2.goto("https://m.blog.naver.com/nowhere_error_page_x", wait_until="domcontentloaded")
    t0 = time.time()
    eng._job_draft(v.id)
    page3 = eng._watch["page"]
    assert page3 is page2 and "CommentList" in page3.url
    assert text in page3.eval_on_selector("#naverComment__write_textarea", box)
    assert time.time() - t0 < 7
    assert db.get_visit(v.id).status == "approved"  # [등록]은 여전히 사용자가
    eng._job_close_draft(v.id)


def test_approve_interrupts_slow_analysis_without_skipping_the_neighbor(env, monkeypatch):
    """분석 중인 이웃 화면이 느려도 [승인하고 등록하러 가기]를 누르면 바로 양보하고, 그 이웃은 건너뛰지 않고 다시 한다."""
    from kkaebi.naver import comments as cm

    eng, db, store = env
    monkeypatch.setattr(eng, "_http_off_until", float("inf"))  # 로그인한 브라우저로 읽는 길(공개 글이 아닐 때)을 시험
    rid = db.list_runs()[0]["id"]
    other = _by_blog(db, rid)["forest_walk"]
    _reset(eng, db, other)
    db.update_visit(other.id, status="approved", comment_text="천천히 걷기 좋은 길이네요 사진 잘 보고 가요", approved_at=now())
    v = _one_pending(eng, db)

    def collect(self, h, *a, hook=None, **k):
        eng.submit("draft", other.id)  # 분석 도중 사용자가 승인
        b = eng.browser
        b.ev(b._work_page, "() => new Promise(r => setTimeout(() => r(1), 8000))")  # 느린 블로그 흉내
        raise AssertionError("기다림이 끊기지 않았어요")

    monkeypatch.setattr(cm.CommentReader, "collect", collect)
    eng._next_step_at = 0
    t0 = time.time()
    eng._pipeline_step()
    assert time.time() - t0 < 4
    got = db.get_visit(v.id)
    assert got.status == "pending" and not got.error_reason, (got.status, got.error_reason)
    monkeypatch.undo()
    eng.stop(silent=True)
    jobs = []
    while not eng._q.empty():
        jobs.append(eng._q.get_nowait())
    job = next(j for j in jobs if j[0] == "draft")
    eng._run_job(*job)
    assert eng._watch and eng._watch["visit_id"] == other.id
    eng._job_close_draft(other.id)
    db.update_visit(v.id, status="skipped", error_reason="테스트")


def test_user_skip_cuts_a_slow_page_right_away(env, monkeypatch):
    """느린 블로그를 기다리는 도중에 [건너뛰기]를 눌러도 1~2초 안에 끊고, 쉬지 않고 바로 다음 이웃으로."""
    from kkaebi.naver import comments as cm

    eng, db, store = env
    monkeypatch.setattr(eng, "_http_off_until", float("inf"))  # 로그인한 브라우저로 읽는 길(공개 글이 아닐 때)을 시험
    v = _one_pending(eng, db)

    def collect(self, h, *a, hook=None, **k):
        eng.request_skip(v.id)  # 화면에서 누른 것처럼
        b = eng.browser
        b.ev(b._work_page, "() => new Promise(r => setTimeout(() => r(1), 8000))")  # 느린 블로그 흉내
        raise AssertionError("기다림이 끊기지 않았어요")

    monkeypatch.setattr(cm.CommentReader, "collect", collect)
    eng._next_step_at = 0
    t0 = time.time()
    eng._pipeline_step()
    took = time.time() - t0
    got = db.get_visit(v.id)
    assert got.status == "skipped" and got.error_reason == "사용자가 건너뜀", (got.status, got.error_reason)
    assert took < 2.5, took
    assert eng._next_step_at - time.time() < 0.5  # 다음 이웃은 바로
    eng.stop(silent=True)


def test_skip_pressed_mid_wait_on_frozen_page_cuts_fast_and_clears_tab(env, monkeypatch):
    """화면이 꽉 막힌(멈춘) 블로그를 기다리는 '도중에' [건너뛰기]를 눌러도 1초 안팎에 끊고,
    그 화면은 바로 비워서 다음 이웃 분석이 막힌 탭 때문에 버벅이지 않는다."""
    import threading

    from kkaebi.naver import comments as cm

    eng, db, store = env
    monkeypatch.setattr(eng, "_http_off_until", float("inf"))  # 로그인한 브라우저로 읽는 길(공개 글이 아닐 때)을 시험
    v = _one_pending(eng, db)
    seen = {}

    def collect(self, h, *a, hook=None, **k):
        b = eng.browser
        p = h["page"]
        threading.Timer(0.8, lambda: eng.request_skip(v.id)).start()  # 기다리는 도중에 누름
        seen["t"] = time.time()
        # 화면 스크립트가 6초 동안 브라우저를 꽉 붙잡는 무거운 블로그 흉내
        b.ev(p, "() => { const e = Date.now() + 6000; while (Date.now() < e) {} return 1; }")
        raise AssertionError("기다림이 끊기지 않았어요")

    monkeypatch.setattr(cm.CommentReader, "collect", collect)
    eng._next_step_at = 0
    eng._pipeline_step()
    took = time.time() - seen["t"]
    got = db.get_visit(v.id)
    assert got.status == "skipped" and got.error_reason == "사용자가 건너뜀", (got.status, got.error_reason)
    assert took < 2.0, took  # 0.8초에 누름 → 곧바로 끊김(전엔 6초 넘게 기다렸음)
    assert eng._next_step_at - time.time() < 0.5
    b = eng.browser
    deadline = time.time() + 5
    while time.time() < deadline and "work.html" not in (b._work_page.url or ""):
        time.sleep(0.1)
    assert "work.html" in b._work_page.url, b._work_page.url  # 건너뛴 화면은 비워 둠
    t0 = time.time()
    assert b.ensure_work_tabs_ok() in ("", "woke")  # 다음 이웃 전에 탭 점검도 바로 통과
    assert time.time() - t0 < 2.5
    eng.stop(silent=True)



def test_waits_are_cut_short_while_user_waits_for_comment_tab(env):
    """뒤에서 하는 등록 확인 등(분석 중이 아닐 때)도, 사용자가 승인하면 분석용 탭 기다림을 바로 끊는다."""
    eng, db, store = env
    b = eng._ensure_browser()
    wp = b._work_page or b.page
    old = (b.deadline_fn, b.urgent_fn)
    try:
        b.deadline_fn = None
        b.urgent_fn = lambda: True
        b.cut_short = False
        assert b.wait_ms(wp, 15000) <= 300 and b.cut_short
        t0 = time.time()
        with pytest.raises(Exception):
            b.ev(wp, "() => new Promise(r => setTimeout(() => r(1), 8000))")
        assert time.time() - t0 < 2
        b.urgent_fn = lambda: False
        assert b.wait_ms(wp, 15000) == 15000
    finally:
        b.deadline_fn, b.urgent_fn = old
        b.cut_short = False


def test_collect_does_not_wait_behind_slow_analysis(env, monkeypatch):
    """분석 중에 [댓글 작성자 불러오기]를 눌러도 느린 블로그를 기다리지 않고 바로 불러온다(그 이웃은 건너뛰지 않고 다시)."""
    from kkaebi.naver import comments as cm

    eng, db, store = env
    monkeypatch.setattr(eng, "_http_off_until", float("inf"))  # 로그인한 브라우저로 읽는 길(공개 글이 아닐 때)을 시험
    v = _one_pending(eng, db)

    def collect(self, h, *a, hook=None, **k):
        eng.submit("collect", DEMO_POST_URL)  # 분석 도중 사용자가 불러오기
        b = eng.browser
        b.ev(b._work_page, "() => new Promise(r => setTimeout(() => r(1), 8000))")  # 느린 블로그 흉내
        raise AssertionError("기다림이 끊기지 않았어요")

    monkeypatch.setattr(cm.CommentReader, "collect", collect)
    eng._next_step_at = 0
    t0 = time.time()
    eng._pipeline_step()
    assert time.time() - t0 < 4
    got = db.get_visit(v.id)
    assert got.status == "pending" and not got.error_reason, (got.status, got.error_reason)
    monkeypatch.undo()
    eng.stop(silent=True)
    jobs = []
    while not eng._q.empty():
        jobs.append(eng._q.get_nowait())
    job = next(j for j in jobs if j[0] == "collect")
    t0 = time.time()
    eng._run_job(*job)
    assert eng._urgent_at == 0.0 and time.time() - t0 < 6
    db.update_visit(v.id, status="skipped", error_reason="테스트")


def test_slow_but_moving_step_is_not_treated_as_frozen(env):
    """제한 시간을 넘겨도 엔진이 계속 움직이고 있으면(탭 정리·사용자 작업 등) '멈춤'으로 보지 않는다
    → 화면 쪽 감시가 브라우저를 껐다 켜서 브라우저가 저절로 닫히던 문제."""
    eng, db, store = env
    b = eng._ensure_browser()
    old = (eng._step_deadline, eng._beat, b.last_beat, eng._in_user_job)
    try:
        eng._step_deadline = time.time() - 30  # 제한 시간을 30초 넘김
        eng._beat = time.time()  # 그런데 방금도 확인 지점을 지남
        b.last_beat = 0.0
        assert eng.stuck_for() < 0.5
        eng._beat = 0.0
        b.last_beat = time.time() - 1  # 브라우저를 기다리는 중(0.3초마다 살아 있음 신호)
        assert eng.stuck_for() < 2
        b.last_beat = time.time() - 25  # 25초 동안 아무 신호 없음 → 진짜 멈춤
        assert 24 < eng.stuck_for() < 31
        eng._in_user_job = True  # 사용자 작업(댓글 창 열기) 중엔 멈춤으로 세지 않음
        assert eng.stuck_for() == 0.0
    finally:
        eng._step_deadline, eng._beat, b.last_beat, eng._in_user_job = old


def test_refresh_restarts_program_and_resumes_the_run():
    """[🔄 새로고침]은 프로그램을 다시 켜는 명령을 만들고, 그 명령에 하던 작업·이어서 분석 여부를 담는다."""
    from kkaebi.gui.main_window import restart_command

    prog, args = restart_command(7, True)
    assert prog and "--restarted" in args and "--resume=7" in args and "--autostart" in args
    prog, args = restart_command(None, False)
    assert "--restarted" in args and not any(a.startswith("--resume") for a in args) and "--autostart" not in args


def test_orphan_blank_tabs_are_closed_and_comment_tab_shows_opening_page_first(env, monkeypatch):
    """다음 블로그를 열 때 빈 창이 남거나 하얗게 보이지 않게:
    주인 없는 빈 탭은 잠깐 뒤 닫고, 새 댓글 창은 '여는 중' 안내부터 띄운 뒤 네이버를 연다."""
    eng, db, store = env
    b = eng._ensure_browser()
    stray = b.ctx.new_page()  # 늦게 열려서 아무도 안 쓰는 빈 탭 흉내
    b._last_tidy = 0
    b.tidy_tabs()
    assert not stray.is_closed()  # 막 생긴 빈 탭은 바로 닫지 않음
    b._blank_seen[id(stray)] = time.time() - 10
    b._last_tidy = 0
    b.tidy_tabs()
    assert stray.is_closed()

    seen = []
    real_goto = type(stray).goto

    def goto(self, url, *a, **k):
        seen.append(url)
        return real_goto(self, url, *a, **k)

    monkeypatch.setattr(type(stray), "goto", goto)
    from kkaebi.demo.data import POSTS
    from kkaebi.naver import urls as U

    bid = next(iter(POSTS))
    log_no = POSTS[bid][0]["logNo"]
    p = b._new_comment_tab(U.comment_list_url(bid, log_no), show=True)
    assert "opening.html" in seen[0] and "logNo" in seen[-1], seen
    p.close()


def test_analysis_reads_only_the_post_body_not_neighbor_comments(env, monkeypatch):
    """이웃 분석에선 상대 글의 댓글 목록을 기다리거나 더 받아 오지 않고 본문만 읽는다."""
    from kkaebi.naver import comments as cm

    eng, db, store = env
    monkeypatch.setattr(eng, "_http_off_until", float("inf"))  # 로그인한 브라우저로 읽는 길(공개 글이 아닐 때)을 시험
    v = _one_pending(eng, db)
    real = cm.CommentReader.collect
    calls, fetched = [], []

    def collect(self, h, max_pages, *a, **k):
        calls.append((max_pages, k.get("read_comments", True)))
        orig = self._fetch_rest
        self._fetch_rest = lambda *x, **y: fetched.append(1) or orig(*x, **y)
        return real(self, h, max_pages, *a, **k)

    monkeypatch.setattr(cm.CommentReader, "collect", collect)
    eng._next_step_at = 0
    eng._pipeline_step()
    assert calls == [(1, False)], calls
    assert not fetched
    got = db.get_visit(v.id)
    assert got.status in ("generating", "review") and got.target_body, (got.status, got.error_reason)
    eng.stop(silent=True)


def test_work_tab_navigation_is_cut_right_away_when_user_skips(env):
    """분석용 탭 화면 이동이 느려도(네이버가 늦게 답함) 건너뛰기를 누르면 0.3초 안팎에 끊긴다."""
    from playwright.sync_api import TimeoutError as PWTimeout

    eng, db, store = env
    b = eng._ensure_browser()
    page = b.page
    held = []
    page.route("**/demo_slow/**", lambda route: held.append(route))  # 네이버가 답을 안 주는 셈(응답 보류)
    calls = []
    t0 = time.time()
    b.deadline_fn = lambda: 0.0 if time.time() - t0 > 0.6 else 9.0  # 0.6초 뒤 건너뛰기를 누른 셈
    old_hook, b.wait_hook = b.wait_hook, lambda: calls.append(1)
    try:
        try:
            b._goto_sliced(page, "https://m.blog.naver.com/demo_slow/1", "domcontentloaded", 9000)
            raise AssertionError("끊기지 않음")
        except PWTimeout:
            pass
        assert time.time() - t0 < 2.0, time.time() - t0
        assert calls  # 기다리는 틈에 사용자 작업(승인·다음 블로그)을 처리함
    finally:
        b.deadline_fn = None
        b.wait_hook = old_hook
        b.stop_tab_loading(page)
        for r in held:
            try:
                r.abort()
            except Exception:
                pass
        page.unroute("**/demo_slow/**")


def test_comment_tab_opens_fast_even_if_naver_stalls_the_first_request(env):
    """[승인하고 등록하러 가기]: 네이버가 첫 요청에 답을 안 줘도(연결이 걸림) 몇 초 안에 다시 요청해서 연다
    (전엔 20초 + 25초를 기다려 1분 가까이 걸리기도 했음)."""
    from kkaebi.demo.data import POSTS

    eng, db, store = env
    b = eng._ensure_browser()
    bid = next(iter(POSTS))
    url = urls.comment_list_url(bid, POSTS[bid][0]["logNo"])
    held, seen = [], []

    def stall_first(route):
        seen.append(1)
        if len(seen) == 1:
            held.append(route)  # 첫 요청은 답을 안 줌
        else:
            route.fallback()

    b.ctx.route("**/CommentList*", stall_first)
    t0 = time.time()
    try:
        p = b.comment_page(url)
        took = time.time() - t0
        assert "CommentList" in p.url or POSTS[bid][0]["logNo"] in p.url, p.url
        assert took < 7.0, took
        assert len(seen) >= 2
        p.close()
    finally:
        b.ctx.unroute("**/CommentList*", stall_first)
        for r in held:
            try:
                r.abort()
            except Exception:
                pass


def test_post_is_read_without_the_browser_and_no_analysis_tab_is_opened(env):
    """공개 글 본문은 브라우저 탭 없이 바로 받아 읽는다 → 분석 중에 빈 창이 떴다 닫혔다 하지 않는다."""
    eng, db, store = env
    v = _one_pending(eng, db, "food_lover")
    b = eng._ensure_browser()
    pages0 = len(b.ctx.pages)
    nav0 = b._last_nav
    eng._next_step_at = 0
    t0 = time.time()
    eng._pipeline_step()
    got = db.get_visit(v.id)
    assert got.status in ("generating", "review") and got.target_body, (got.status, got.error_reason)
    assert "노릇노릇" not in got.target_body  # 사진 설명은 안 읽음
    assert time.time() - t0 < 3
    assert b._last_nav == nav0 and len(b.ctx.pages) == pages0  # 화면 이동도, 새 탭도 없음
    eng.stop(silent=True)


def test_skip_during_slow_post_download_moves_on_at_once(env):
    """본문을 받는 게 느려도 [건너뛰기]를 누르면 기다리지 않고 바로 '사용자가 건너뜀'으로 넘어간다."""
    import threading

    eng, db, store = env
    v = _one_pending(eng, db, "cafe_hopper")
    srv = eng._ensure_browser().demo_server
    srv.http_delay = 6.0
    try:
        threading.Timer(0.3, lambda: eng.request_skip(v.id)).start()
        eng._next_step_at = 0
        t0 = time.time()
        eng._pipeline_step()
        took = time.time() - t0
    finally:
        srv.http_delay = 0.0
    got = db.get_visit(v.id)
    assert got.status == "skipped" and got.error_reason == "사용자가 건너뜀", (got.status, got.error_reason)
    assert took < 1.2, took
    assert eng._cur_vid is None and eng._skip_req is None
    eng.stop(silent=True)


def test_ten_second_limit_holds_even_if_the_browser_thread_is_frozen(env, monkeypatch):
    """분석은 분석 스레드가 하므로, 브라우저(엔진 스레드)가 통째로 멈춰 있어도 제한 시간이 되면 이유와 함께 넘어간다.
    (로그인한 브라우저로 읽어야 하는 글인데 엔진이 대답이 없는 경우를 흉내: 엔진 쪽 일을 아무도 처리하지 않음)"""
    import threading

    eng, db, store = env
    eng._ensure_browser()
    v = _one_pending(eng, db, "forest_walk")
    monkeypatch.setattr(type(eng), "_STEP_LIMIT", 1.0)
    monkeypatch.setattr(eng, "_http_off_until", float("inf"))  # 본문을 바로 못 받음 → 브라우저로 읽어야 함
    monkeypatch.setattr(eng, "_browser_tid", threading.get_ident())  # 이 스레드 = 엔진(아무 일도 안 함 = 멈춤)
    res = {}

    def analyzer():
        t0 = time.time()
        eng._pipeline_step()
        res["took"] = time.time() - t0

    th = threading.Thread(target=analyzer)
    th.start()
    th.join(6)
    assert not th.is_alive()
    got = db.get_visit(v.id)
    assert got.status == "skipped" and "초 안에 분석이 안 끝나서" in got.error_reason, (got.status, got.error_reason)
    assert res["took"] < 1.6, res
    # 엔진에 맡겼던 일은 '그만둠' 표시가 돼 있어서, 나중에 엔진이 풀려도 아무것도 안 하고 끝난다
    import queue as _q
    left = []
    while True:
        try:
            left.append(eng._q.get_nowait())
        except _q.Empty:
            break
    jobs = [j for j in left if j[0] == "an_browser"]
    assert jobs and jobs[0][1][2]["abandoned"] is True
    monkeypatch.setattr(eng, "_browser_tid", None)
    eng._job_an_browser(*jobs[0][1])
    assert isinstance(jobs[0][1][2]["err"], Exception)
    assert db.get_visit(v.id).status == "skipped"
    eng.stop(silent=True)


def test_already_commented_and_comment_disabled_posts_are_skipped_without_the_browser(env):
    eng, db, store = env
    eng.my_blog_id = eng._ensure_browser().demo_server.MY_ID
    for blog, word in (("hotel_note", "이미"), ("nocomment_blog", "댓글을 쓸 수 없는")):
        v = _one_pending(eng, db, blog)
        nav0 = eng.browser._last_nav
        eng._next_step_at = 0
        eng._pipeline_step()
        got = db.get_visit(v.id)
        assert got.status == "skipped" and word in got.error_reason, (blog, got.status, got.error_reason)
        assert eng.browser._last_nav == nav0
        eng.stop(silent=True)


def test_done_banner_says_when_everything_is_done(env, monkeypatch):
    """남은 '검토 대기'가 없을 때: 분석 중이면 '준비 중', 멈췄으면 '재개', 다 끝났으면 '모두 답방했어요'."""
    eng, db, store = env
    monkeypatch.setattr(db, "review_ids", lambda rid: [])
    monkeypatch.setattr(eng, "_gen_inflight", {})
    monkeypatch.setattr(eng, "pipeline_on", True)
    monkeypatch.setattr(eng, "paused", False)
    assert eng._done_args(1) == [0, None, "wait"]
    monkeypatch.setattr(eng, "paused", True)
    assert eng._done_args(1)[2] == "paused"
    monkeypatch.setattr(eng, "pipeline_on", False)
    assert eng._done_args(1)[2] == "all"
    monkeypatch.setattr(db, "review_ids", lambda rid: [5, 6])
    assert eng._done_args(1, "x") == [2, "x", "wait"]
