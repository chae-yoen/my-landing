"""앱 아이콘(초록 말풍선 + 도깨비 뿔)을 코드로 그린다."""
from __future__ import annotations

from pathlib import Path

from PySide6.QtCore import QPointF, QRectF, Qt
from PySide6.QtGui import QBrush, QColor, QIcon, QImage, QPainter, QPainterPath, QPen, QPixmap

GREEN = QColor("#03C75A")


def draw_icon(size: int = 256) -> QImage:
    img = QImage(size, size, QImage.Format_ARGB32)
    img.fill(Qt.transparent)
    p = QPainter(img)
    p.setRenderHint(QPainter.Antialiasing)
    s = size / 256.0
    # 뿔 두 개
    p.setBrush(QBrush(QColor("#FFC83D")))
    p.setPen(Qt.NoPen)
    for x in (78, 178):
        horn = QPainterPath()
        horn.moveTo(QPointF((x - 22) * s, 70 * s))
        horn.lineTo(QPointF(x * s, 14 * s))
        horn.lineTo(QPointF((x + 22) * s, 70 * s))
        horn.closeSubpath()
        p.drawPath(horn)
    # 말풍선 몸통
    p.setBrush(QBrush(GREEN))
    bubble = QPainterPath()
    bubble.addRoundedRect(QRectF(16 * s, 52 * s, 224 * s, 160 * s), 56 * s, 56 * s)
    tail = QPainterPath()
    tail.moveTo(QPointF(70 * s, 200 * s))
    tail.lineTo(QPointF(56 * s, 246 * s))
    tail.lineTo(QPointF(116 * s, 206 * s))
    tail.closeSubpath()
    p.drawPath(bubble.united(tail))
    # 눈
    p.setBrush(QBrush(Qt.white))
    p.drawEllipse(QPointF(92 * s, 126 * s), 20 * s, 22 * s)
    p.drawEllipse(QPointF(164 * s, 126 * s), 20 * s, 22 * s)
    p.setBrush(QBrush(QColor("#1E1E1E")))
    p.drawEllipse(QPointF(96 * s, 130 * s), 9 * s, 10 * s)
    p.drawEllipse(QPointF(168 * s, 130 * s), 9 * s, 10 * s)
    # 웃는 입
    pen = QPen(Qt.white, 10 * s, Qt.SolidLine, Qt.RoundCap)
    p.setPen(pen)
    p.setBrush(Qt.NoBrush)
    p.drawArc(QRectF(100 * s, 140 * s, 56 * s, 40 * s), 200 * 16, 140 * 16)
    p.end()
    return img


def app_icon() -> QIcon:
    icon = QIcon()
    for sz in (16, 24, 32, 48, 64, 128, 256):
        icon.addPixmap(QPixmap.fromImage(draw_icon(sz)))
    return icon


def save_icon_files(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    img = draw_icon(256)
    img.save(str(folder / "icon.png"))
    img.save(str(folder / "icon.ico"))
