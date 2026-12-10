"""답방 기록 CSV / 엑셀 내보내기."""
from __future__ import annotations

import csv
from pathlib import Path

from .db import STATUS_LABELS

COLUMNS = [
    ("source_url", "답방 시작한 내 게시글"),
    ("nickname", "이웃 닉네임"),
    ("blog_id", "이웃 블로그 아이디"),
    ("blog_url", "이웃 블로그 주소"),
    ("target_title", "답방 대상 게시글 제목"),
    ("target_url", "답방 대상 게시글 주소"),
    ("comment_text", "작성한 댓글"),
    ("completed_at", "답방 완료 일시"),
    ("status", "진행 상태"),
    ("error_reason", "오류/건너뜀 사유"),
    ("verify_method", "확인 방법"),
    ("is_test", "모드"),
]
_VERIFY = {"auto": "자동 확인", "user": "사용자 직접 확인", "test": "테스트(미등록)"}
_MODE = {0: "실제", 1: "테스트", 2: "데모"}


def _row(r: dict) -> list:
    out = []
    for key, _ in COLUMNS:
        v = r.get(key)
        if key == "status":
            v = STATUS_LABELS.get(v, v)
        elif key == "verify_method":
            v = _VERIFY.get(v, v or "")
        elif key == "is_test":
            v = _MODE.get(v, v)
        elif key == "blog_id" and isinstance(v, str) and v.startswith("?"):
            v = ""
        out.append("" if v is None else v)
    return out


def export_csv(rows: list[dict], path: str | Path) -> None:
    # utf-8-sig: 엑셀에서 한글이 깨지지 않도록 BOM 포함
    with open(path, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.writer(f)
        w.writerow([h for _, h in COLUMNS])
        for r in rows:
            w.writerow(_row(r))


def export_xlsx(rows: list[dict], path: str | Path) -> None:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill

    wb = Workbook()
    ws = wb.active
    ws.title = "답방 기록"
    ws.append([h for _, h in COLUMNS])
    for c in ws[1]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="03C75A")
        c.alignment = Alignment(horizontal="center")
    for r in rows:
        ws.append(_row(r))
    widths = [40, 14, 16, 32, 36, 40, 60, 20, 12, 36, 14, 8]
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[ws.cell(row=1, column=i).column_letter].width = w
    ws.freeze_panes = "A2"
    wb.save(str(path))
