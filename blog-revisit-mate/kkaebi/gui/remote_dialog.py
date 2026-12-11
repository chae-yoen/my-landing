"""[📱 휴대폰으로 하기] 창: 휴대폰 리모컨 켜기/끄기 + 접속 QR."""
from __future__ import annotations

import secrets

from PySide6.QtCore import Qt
from PySide6.QtGui import QColor, QGuiApplication, QImage, QPainter, QPixmap
from PySide6.QtWidgets import (
    QCheckBox, QDialog, QFrame, QHBoxLayout, QLabel, QMessageBox, QPushButton, QScrollArea,
    QVBoxLayout, QWidget,
)

from ..remote.server import local_addresses
from . import style


def qr_pixmap(text: str, size: int = 220) -> QPixmap:
    import qrcode

    q = qrcode.QRCode(border=2, error_correction=qrcode.constants.ERROR_CORRECT_M)
    q.add_data(text)
    q.make(fit=True)
    m = q.get_matrix()
    n = len(m)
    img = QImage(n, n, QImage.Format_RGB32)
    img.fill(QColor("white"))
    p = QPainter(img)
    for y, row in enumerate(m):
        for x, on in enumerate(row):
            if on:
                p.fillRect(x, y, 1, 1, QColor("black"))
    p.end()
    return QPixmap.fromImage(img.scaled(size, size, Qt.KeepAspectRatio, Qt.FastTransformation))


def ensure_token(store) -> str:
    s = store.get()
    if not s.remote_token:
        store.update(remote_token=secrets.token_urlsafe(12))
    return store.get().remote_token


class RemoteDialog(QDialog):
    def __init__(self, window):
        super().__init__(window)
        self.w = window
        self.store = window.store
        self.setWindowTitle("휴대폰으로 하기")
        self.resize(640, 760)
        v = QVBoxLayout(self)
        title = QLabel("📱 휴대폰 리모컨")
        title.setObjectName("sectionTitle")
        v.addWidget(title)
        intro = QLabel(
            "PC 프로그램은 켜 둔 채로, 휴대폰에서 댓글을 고르고 → [복사하고 댓글 창 열기] → 휴대폰 네이버에서 붙여넣고 [등록]만 하면 돼요.\n"
            "PC 가 등록을 알아서 확인하고 다음 이웃으로 넘어가요. (네이버 로그인·API 키는 휴대폰으로 보내지 않아요)"
        )
        intro.setWordWrap(True)
        v.addWidget(intro)
        self.cb = QCheckBox("휴대폰 리모컨 켜기")
        self.cb.setChecked(bool(window.remote and window.remote.running))
        self.cb.toggled.connect(self._toggle)
        v.addWidget(self.cb)

        self.area = QScrollArea()
        self.area.setWidgetResizable(True)
        self.area.setFrameShape(QFrame.NoFrame)
        v.addWidget(self.area, 1)

        row = QHBoxLayout()
        self.btn_new = QPushButton("접속 코드 새로 만들기")
        self.btn_new.setToolTip("예전에 QR 을 찍은 휴대폰은 더 이상 들어올 수 없게 돼요.")
        self.btn_new.clicked.connect(self._new_token)
        row.addWidget(self.btn_new)
        row.addStretch()
        bb = QPushButton("닫기")
        bb.clicked.connect(self.accept)
        row.addWidget(bb)
        v.addLayout(row)
        self._fill()

    def _toggle(self, on: bool):
        if on:
            err = self.w.start_remote()
            if err:
                QMessageBox.warning(self, "휴대폰 리모컨", err)
                self.cb.blockSignals(True)
                self.cb.setChecked(False)
                self.cb.blockSignals(False)
        else:
            self.w.stop_remote()
        self._fill()

    def _new_token(self):
        r = QMessageBox.question(self, "접속 코드", "접속 코드를 새로 만들까요?\n전에 QR 을 찍은 휴대폰은 QR 을 다시 찍어야 들어올 수 있어요.")
        if r != QMessageBox.Yes:
            return
        self.store.update(remote_token=secrets.token_urlsafe(12))
        if self.w.remote and self.w.remote.running:
            self.w.stop_remote()
            self.w.start_remote()
        self._fill()

    def _fill(self):
        box = QWidget()
        lay = QVBoxLayout(box)
        lay.setContentsMargins(0, 6, 0, 6)
        running = bool(self.w.remote and self.w.remote.running)
        self.btn_new.setEnabled(True)
        if not running:
            lay.addWidget(self._muted("위의 [휴대폰 리모컨 켜기]를 체크하면 접속용 QR 이 나타나요."))
        else:
            addrs = local_addresses()
            if not addrs:
                lay.addWidget(self._muted("이 PC 의 네트워크 주소를 찾지 못했어요. 와이파이(또는 랜선)에 연결돼 있는지 확인해 주세요."))
            has_ts = any(lb.startswith("Tailscale") for lb, _ in addrs)
            for label, ip in addrs:
                url = self.w.remote.url(ip)
                card = QFrame()
                card.setObjectName("card")
                h = QHBoxLayout(card)
                q = QLabel()
                q.setPixmap(qr_pixmap(url, 200))
                h.addWidget(q)
                right = QVBoxLayout()
                t = QLabel(f"<b>{label}</b>")
                t.setTextFormat(Qt.RichText)
                right.addWidget(t)
                hint = ("데이터로도, 다른 와이파이에서도 돼요. 휴대폰 Tailscale 앱이 켜져 있어야 해요."
                        if label.startswith("Tailscale") else "휴대폰이 이 PC 와 같은 와이파이에 연결돼 있어야 해요.")
                right.addWidget(self._muted(hint))
                right.addWidget(self._muted("휴대폰 카메라로 QR 을 찍으면 바로 열려요. 열린 화면을 '홈 화면에 추가' 해 두면 다음부터 편해요."))
                cp = QPushButton("주소 복사")
                cp.clicked.connect(lambda _=False, u=url, b=cp: (QGuiApplication.clipboard().setText(u), b.setText("복사됐어요!")))
                right.addWidget(cp)
                right.addStretch()
                h.addLayout(right, 1)
                lay.addWidget(card)
            if not has_ts:
                lay.addWidget(self._muted("💡 밖에서(데이터로)도 쓰려면 아래 'Tailscale' 을 설치해 주세요. 설치 후 이 창을 다시 열면 Tailscale QR 이 생겨요."))
        guide = QLabel(
            "<b>밖에서도 쓰기: Tailscale 설치 (처음 한 번만, 무료)</b><br>"
            "Tailscale 은 <u>내 PC 와 내 휴대폰끼리만</u> 안전하게 이어 주는 앱이에요. PC 를 인터넷에 열어 두지 않아도 돼요.<br>"
            "1) PC: 인터넷에서 <b>tailscale.com/download</b> → Windows 용 설치 → 구글 계정 등으로 로그인<br>"
            "2) 갤럭시: Play 스토어에서 <b>Tailscale</b> 설치 → PC 와 <u>같은 계정</u>으로 로그인 → 연결 켜기<br>"
            "3) 이 창을 닫았다가 다시 열면 'Tailscale (밖에서도 접속)' QR 이 생겨요. 그걸 찍으면 끝!<br><br>"
            "<b>꼭 알아 둘 것</b><br>"
            "• PC 프로그램이 켜져 있어야 해요. PC 가 절전(잠자기)으로 들어가면 연결이 끊겨요 "
            "(Windows 설정 → 전원 → '절전 모드 전환'을 '안 함'으로 바꾸면 좋아요).<br>"
            "• 처음 켤 때 'Windows 보안 경고(방화벽)' 창이 뜨면 <b>[허용]</b>을 눌러 주세요.<br>"
            "• 휴대폰의 Chrome/삼성 인터넷과 네이버 앱에 <b>같은 네이버 계정</b>으로 로그인돼 있어야 해요.<br>"
            "• QR(접속 코드)은 다른 사람에게 보여 주지 마세요. 걱정되면 [접속 코드 새로 만들기]를 누르면 돼요."
        )
        guide.setTextFormat(Qt.RichText)
        guide.setWordWrap(True)
        guide.setStyleSheet(f"background:{style.GREEN_LIGHT}; border-radius:10px; padding:12px; color:#14532D;")
        lay.addWidget(guide)
        lay.addStretch()
        self.area.setWidget(box)

    @staticmethod
    def _muted(text: str) -> QLabel:
        lb = QLabel(text)
        lb.setWordWrap(True)
        lb.setStyleSheet("color:#6B7280;")
        return lb
