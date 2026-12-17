"""노트북이 꺼져 있어도 휴대폰으로 기록을 볼 수 있게: 답방 기록을 '보기 전용' PDF 로 만들어
사용자가 고른 폴더(보통 내 구글 드라이브·OneDrive 폴더)에 저장한다.

- 깨비가 인터넷으로 직접 보내지 않는다. 내 PC 의 그 폴더에 파일만 쓰고, 올리는 건 사용자의 구글 드라이브/OneDrive
  프로그램이 한다(사용자가 켰을 때만, 끄면 더 이상 쓰지 않음).
- 담는 것: 이웃 닉네임, 상태, 답방한 글 제목, 내가 단 댓글(승인한 문장), 날짜, 건너뛴 이유, AI 댓글(검토 대기).
- 담지 않는 것: 네이버 로그인 정보, API 키, 상대 글 본문, 데모 모드 기록.
"""
from __future__ import annotations

import html
import os
import sys
import time
from datetime import datetime
from pathlib import Path

from .db import STATUS_LABELS

SUBDIR = "깨비 답방 기록"
FILE_NAME = "깨비_답방기록.pdf"
_MODE = {0: "", 1: "[테스트] ", 2: "[데모] "}
DONE_LIMIT = 300
SKIP_LIMIT = 100


def detect_cloud_folders() -> list[tuple[str, str]]:
    """이 PC 에 있는 구글 드라이브·OneDrive 폴더 [(이름, 경로)]. 없으면 빈 목록."""
    out: list[tuple[str, str]] = []
    seen = set()

    def add(label, p):
        try:
            p = str(Path(p))
            if p.lower() not in seen and os.path.isdir(p):
                seen.add(p.lower())
                out.append((label, p))
        except Exception:
            pass

    home = Path.home()
    if sys.platform == "win32":
        import string

        # 'Google Drive 데스크톱'은 보통 G: 같은 드라이브로 붙는다(그 안에 '내 드라이브')
        for letter in string.ascii_uppercase[3:]:
            for name in ("내 드라이브", "My Drive"):
                p = f"{letter}:\\{name}"
                try:
                    if os.path.isdir(p):
                        add("구글 드라이브", p)
                except Exception:
                    pass
    for name in ("Google Drive", "GoogleDrive", "구글 드라이브"):
        for sub in ("내 드라이브", "My Drive", ""):
            p = home / name / sub if sub else home / name
            if p.is_dir() and (sub or not (p / "내 드라이브").is_dir() and not (p / "My Drive").is_dir()):
                add("구글 드라이브", p)
    for env in ("OneDrive", "OneDriveConsumer", "OneDriveCommercial"):
        v = os.environ.get(env)
        if v:
            add("OneDrive", v)
    add("OneDrive", home / "OneDrive")
    return out


def target_path(base_dir: str) -> Path:
    return Path(base_dir) / SUBDIR / FILE_NAME


def _e(s) -> str:
    return html.escape("" if s is None else str(s))


def _short_dt(s: str | None) -> str:
    if not s:
        return ""
    try:
        d = datetime.strptime(s[:16].replace("T", " "), "%Y-%m-%d %H:%M")
        return d.strftime("%m/%d %H:%M")
    except Exception:
        return s[:16].replace("T", " ")


def build_html(db, now: datetime | None = None) -> str:
    """휴대폰 화면에서 읽기 좋은 한 장짜리(세로로 긴) 기록 문서."""
    now = now or datetime.now()
    rows = [r for r in db.search_visits(include_test=True) if r.get("is_test") != 2]
    runs = [r for r in db.list_runs() if r["is_test"] != 2][:5]
    done = [r for r in rows if r["status"] == "done"]
    review = [r for r in rows if r["status"] == "review"]
    approved = [r for r in rows if r["status"] == "approved"]
    skipped = [r for r in rows if r["status"] in ("skipped", "error")]
    today = now.strftime("%Y-%m-%d")
    done_today = sum(1 for r in done if (r.get("completed_at") or "").startswith(today))

    css = ("body{font-size:11pt;color:#1F2937;} h1{font-size:15pt;color:#03A94D;margin:0;}"
           "h2{font-size:13pt;color:#111827;margin-top:14px;margin-bottom:4px;}"
           ".m{color:#6B7280;font-size:9pt;} .c{color:#374151;} .n{font-weight:bold;}"
           "td{padding:3px;vertical-align:top;}")
    h = [f"<html><head><meta charset='utf-8'><style>{css}</style></head><body>"]
    h.append("<h1>🧡 깨비 답방 기록</h1>")
    h.append(f"<p class='m'>보기 전용 · 노트북 깨비에서 {now.strftime('%Y-%m-%d %H:%M')}에 저장<br>"
             "답방(댓글 등록)은 노트북 깨비에서 해 주세요. 노트북이 켜지면 이 파일도 새로 바뀌어요.</p>")
    h.append("<table width='100%' cellspacing='0' cellpadding='6' style='background-color:#ECFDF3;'><tr>"
             f"<td align='center'><b style='font-size:15pt'>{done_today}</b><br><span class='m'>오늘 답방</span></td>"
             f"<td align='center'><b style='font-size:15pt'>{len(done)}</b><br><span class='m'>전체 답방</span></td>"
             f"<td align='center'><b style='font-size:15pt'>{len(review)}</b><br><span class='m'>검토 대기</span></td>"
             "</tr></table>")

    if runs:
        h.append("<h2>📋 최근 작업</h2><table width='100%' cellspacing='0'>")
        for r in runs:
            st = db.stats(r["id"])
            h.append(f"<tr><td><span class='n'>{_MODE.get(r['is_test'], '')}{_e(_short_dt(r['updated_at']))}</span> "
                     f"<span class='m'>{_e(r['source_url'])}</span><br>"
                     f"<span class='c'>전체 {st['total']} · 완료 {st['done']} · 검토 대기 {st['review']} · "
                     f"건너뜀 {st['skipped'] + st['error']}</span></td></tr>")
        h.append("</table>")

    if review or approved:
        h.append(f"<h2>📝 검토 대기 ({len(review)}명)" + (f" · 등록 확인 대기 {len(approved)}명" if approved else "")
                 + "</h2><table width='100%' cellspacing='0'>")
        for r in approved + review:
            text = r.get("comment_text") or ""
            if not text:
                try:
                    import json

                    c = json.loads(r.get("candidates") or "[]")
                    text = (c[0].get("text") if c and isinstance(c[0], dict) else (c[0] if c else "")) or ""
                except Exception:
                    text = ""
            lab = STATUS_LABELS.get(r["status"], r["status"])
            h.append(f"<tr><td style='border-bottom:1px solid #E5E7EB'><span class='n'>{_MODE.get(r.get('is_test'), '')}"
                     f"{_e(r['nickname'])}</span> <span class='m'>· {_e(lab)}</span><br>"
                     f"<span class='m'>{_e(r.get('target_title'))}</span><br>"
                     f"<span class='c'>💬 {_e(text)}</span></td></tr>")
        h.append("</table>")

    h.append(f"<h2>✅ 답방 완료 ({len(done)}명)</h2>")
    if not done:
        h.append("<p class='m'>아직 없어요.</p>")
    else:
        h.append("<table width='100%' cellspacing='0'>")
        for r in done[:DONE_LIMIT]:
            h.append(f"<tr><td style='border-bottom:1px solid #E5E7EB'><span class='n'>{_MODE.get(r.get('is_test'), '')}"
                     f"{_e(r['nickname'])}</span> <span class='m'>· {_e(_short_dt(r.get('completed_at')))}</span><br>"
                     f"<span class='m'>{_e(r.get('target_title'))}</span><br>"
                     f"<span class='c'>💬 {_e(r.get('comment_text'))}</span></td></tr>")
        h.append("</table>")
        if len(done) > DONE_LIMIT:
            h.append(f"<p class='m'>…최근 {DONE_LIMIT}명만 보여요. 전체는 노트북 깨비 [기록 보기]에서 볼 수 있어요.</p>")

    if skipped:
        h.append(f"<h2>⏭ 건너뜀·오류 (최근 {min(len(skipped), SKIP_LIMIT)}명)</h2><table width='100%' cellspacing='0'>")
        for r in skipped[:SKIP_LIMIT]:
            h.append(f"<tr><td><span class='n'>{_e(r['nickname'])}</span> "
                     f"<span class='m'>· {_e(r.get('error_reason') or STATUS_LABELS.get(r['status'], ''))}</span></td></tr>")
        h.append("</table>")
    h.append("<p class='m'><br>네이버 로그인 정보·API 키·상대 글 본문은 이 파일에 들어 있지 않아요.</p>")
    h.append("</body></html>")
    return "".join(h)


def write_pdf(doc_html: str, path: Path) -> None:
    """휴대폰 화면 폭에 맞춘 좁은 페이지로 PDF 를 만든다(Qt 기본 기능만 사용). 같은 폴더에 임시로 쓴 뒤 바꿔치기."""
    from PySide6.QtCore import QMarginsF, QSizeF
    from PySide6.QtGui import QPageLayout, QPageSize, QPdfWriter, QTextDocument

    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name("." + path.name + ".tmp")
    w = QPdfWriter(str(tmp))
    w.setResolution(150)
    w.setPageLayout(QPageLayout(QPageSize(QSizeF(100, 178), QPageSize.Millimeter), QPageLayout.Portrait,
                                QMarginsF(5, 5, 5, 5), QPageLayout.Millimeter))
    w.setTitle("깨비 답방 기록")
    w.setCreator("깨비의 블로그 답방 메이트")
    doc = QTextDocument()
    # 페이지 크기를 직접 정해 줘야 Qt 가 기본 2cm 여백을 붙이지 않고 폭을 꽉 채운다
    doc.documentLayout().setPaintDevice(w)
    doc.setHtml(doc_html)
    r = w.pageLayout().paintRectPixels(w.resolution())
    doc.setPageSize(QSizeF(r.width(), r.height()))
    doc.print_(w)
    del w  # 파일 닫기
    for i in range(3):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            time.sleep(0.3)  # 동기화 프로그램이 잠깐 붙잡고 있으면 조금 뒤 다시
    os.replace(tmp, path)


def save_copy(db, base_dir: str) -> Path:
    p = target_path(base_dir)
    write_pdf(build_html(db), p)
    return p
