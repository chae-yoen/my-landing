"""촬영부터 블로그까지 11단계 중 지금 어디까지 왔는지. 확인할 수 없는 단계는 확인했다고 하지 않는다."""

from __future__ import annotations


def steps(studio, project_id: int) -> list[dict]:
    st = studio.store
    ps = st.all("SELECT id, status, vals IS NOT NULL AS ready, origin FROM photos WHERE project_id=?", project_id)
    n = len(ps)
    google = sum(1 for p in ps if (p["origin"] or {}).get("type") == "google")
    done = sum(1 for p in ps if p["status"] == "done")
    failed = sum(1 for p in ps if p["status"] == "error")
    good = n - failed
    one = lambda sql: st.one(sql, project_id)["n"]  # noqa: E731
    sent = one("SELECT COUNT(*) n FROM sent s JOIN photos p ON p.id=s.photo_id WHERE p.project_id=?")
    lr = one("SELECT COUNT(*) n FROM finals WHERE project_id=?")
    up = one("SELECT COUNT(*) n FROM google_uploads WHERE project_id=? AND state='done'")
    bad = one("SELECT COUNT(*) n FROM google_uploads WHERE project_id=? AND state='error'")
    seen = bool(st.setting(f"reviewed:{project_id}"))

    def count(x, total):
        return "done" if total and x >= total else "doing" if x else "todo"

    return [
        {"title": "스마트폰으로 촬영", "state": "outside", "text": "휴대폰에서 하는 일이라 프로그램이 확인할 수 없어요"},
        {"title": "Google 포토에 백업", "state": "outside", "text": "휴대폰의 Google 포토 앱에서 백업이 끝났는지 확인해 주세요"},
        {"title": "Google 포토에서 고르기", "state": "done" if google else "todo", "text": f"{google}장 골라 옴" if google else "PC 사진만 쓴다면 건너뛰어도 돼요"},
        {"title": "사진 가져오기", "state": "done" if n else "todo", "text": f"모두 {n}장" + (f" (Google 포토 {google}장)" if google else "")},
        {"title": "분석", "state": count(done, good), "text": f"{done} / {n}장" + (f", 열지 못한 사진 {failed}장" if failed else "") + ". 자동 선별은 아직 없어요"},
        {"title": "자동 보정", "state": count(sum(1 for p in ps if p["ready"] and p["status"] == "done"), good), "text": "사진마다 따로 계산해요. 내 색감 학습은 아직 없어요"},
        {"title": "보정 전후 확인", "state": "done" if seen else "todo", "text": "직접 보고 확인했어요" if seen else "비교해 보고 괜찮으면 확인을 눌러 주세요", "action": "review"},
        {"title": "Lightroom으로 전달", "state": count(sent, good), "text": f"전달 파일을 만든 사진 {sent}장"},
        {"title": "Lightroom에서 내보낸 사진 등록", "state": "done" if lr else "todo", "text": f"{lr}장 등록함" if lr else "Lightroom을 거치지 않으면 건너뛰어도 돼요"},
        {"title": "Google 포토에 저장", "state": "doing" if bad and up else "done" if up else "todo", "text": f"{up}장 저장함" + (f", 실패 {bad}장" if bad else "")},
        {"title": "블로그 메이트로 전달", "state": "later", "text": "아직 만들지 않았어요 (4차 개발)"},
    ]
