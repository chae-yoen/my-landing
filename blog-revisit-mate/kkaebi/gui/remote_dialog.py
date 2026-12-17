"""[📱 휴대폰으로 하기] 창: 휴대폰 리모컨 켜기/끄기 + 접속 QR."""
from __future__ import annotations

import secrets

import time

from PySide6.QtCore import Qt, QTimer
from PySide6.QtGui import QColor, QGuiApplication, QImage, QPainter, QPixmap
from PySide6.QtWidgets import (
    QCheckBox, QDialog, QFrame, QHBoxLayout, QLabel, QMessageBox, QPushButton, QScrollArea,
    QVBoxLayout, QWidget,
)

from ..remote import firewall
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

        # ---- 연결 점검 ----
        chk = QFrame()
        chk.setObjectName("card")
        cv = QVBoxLayout(chk)
        cv.setContentsMargins(12, 10, 12, 10)
        ct = QLabel("<b>🔎 연결 점검</b>")
        ct.setTextFormat(Qt.RichText)
        cv.addWidget(ct)
        fw_row = QHBoxLayout()
        self.fw_label = QLabel("")
        self.fw_label.setWordWrap(True)
        self.btn_fw = QPushButton("🔧 방화벽 허용하기")
        self.btn_fw.setToolTip("관리자 권한 창이 뜨면 [예]를 눌러 주세요. 집 와이파이·Tailscale 에서 오는 리모컨 접속만 허용해요.")
        self.btn_fw.clicked.connect(self._allow_firewall)
        fw_row.addWidget(self.fw_label, 1)
        fw_row.addWidget(self.btn_fw)
        cv.addLayout(fw_row)
        self.seen_label = QLabel("")
        self.seen_label.setWordWrap(True)
        self.seen_label.setTextFormat(Qt.RichText)
        cv.addWidget(self.seen_label)
        v.addWidget(chk)
        if not firewall.supported():
            self.fw_label.setText("방화벽 설정이 필요 없는 환경이에요.")
            self.btn_fw.setVisible(False)
        self._timer = QTimer(self)
        self._timer.timeout.connect(self._refresh_seen)
        self._timer.start(1500)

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
        self._refresh_seen()
        if firewall.supported():
            QTimer.singleShot(200, self._check_firewall)

    # ---------- 연결 점검 ----------
    def _check_firewall(self) -> bool | None:
        ok = firewall.rule_exists()
        if ok:
            self.fw_label.setText("✅ Windows 방화벽: 휴대폰 접속 허용됨")
            self.btn_fw.setText("🔧 방화벽 허용 다시 하기")
        elif ok is None:
            self.fw_label.setText("Windows 방화벽 상태를 확인하지 못했어요. 휴대폰에서 안 열리면 오른쪽 버튼을 눌러 주세요.")
        else:
            self.fw_label.setText("⚠ Windows 방화벽이 휴대폰 접속을 막고 있을 수 있어요. 오른쪽 버튼을 눌러 허용해 주세요.")
            self.btn_fw.setText("🔧 방화벽 허용하기")
        return ok

    def _allow_firewall(self):
        QMessageBox.information(
            self, "방화벽 허용",
            "이제 Windows '사용자 계정 컨트롤' 창이 떠요. [예]를 눌러 주세요.\n\n"
            "이 프로그램의 휴대폰 리모컨 포트만, 집 와이파이·Tailscale 에서 오는 접속만 허용해요.\n"
            "(인터넷의 다른 곳에서는 계속 막혀 있어요)")
        if not firewall.request_allow():
            QMessageBox.warning(self, "방화벽 허용", "관리자 권한 창을 열지 못했거나 [아니요]를 눌렀어요. 다시 시도해 주세요.")
            return
        for _ in range(16):  # 사용자가 [예]를 누를 때까지 잠깐 기다리며 확인
            time.sleep(0.5)
            QGuiApplication.processEvents()
            if firewall.rule_exists():
                break
        if self._check_firewall():
            QMessageBox.information(self, "방화벽 허용", "허용됐어요! 휴대폰에서 QR 을 다시 찍어 보세요 📱")

    def _refresh_seen(self):
        r = self.w.remote
        if not (r and r.running):
            self.seen_label.setText("")
            return
        att = list(r.attempts)
        if not att:
            self.seen_label.setText(
                "<span style='color:#B45309'>휴대폰 접속이 아직 PC 에 한 번도 도착하지 않았어요.</span><br>"
                "→ 위의 <b>방화벽 허용</b>을 먼저 해 보고, 아래 '안 열릴 때 확인할 것'을 봐 주세요.")
            return
        rows = []
        for t, ip, res in reversed(att[-4:]):
            ago = int(time.time() - t)
            rows.append(f"• {ago}초 전 · {ip} · {res}")
        self.seen_label.setText("최근 휴대폰 접속:<br>" + "<br>".join(rows))

    def _toggle(self, on: bool):
        if on:
            err = self.w.start_remote()
            if not err and firewall.supported() and not self._check_firewall():
                self._allow_firewall()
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
            "<b>안 열릴 때 확인할 것</b><br>"
            "① 위의 <b>[🔧 방화벽 허용하기]</b> → '예' (가장 흔한 원인이에요)<br>"
            "② Tailscale QR 을 찍었다면: 휴대폰 Tailscale 앱이 <b>Connected(연결됨)</b> 인지, PC 의 Tailscale 도 로그인돼 있는지<br>"
            "③ 같은 와이파이 QR 을 찍었다면: 휴대폰이 <b>데이터가 아니라 그 와이파이</b>에 연결돼 있는지. "
            "공유기의 '게스트 와이파이'는 기기끼리 연결이 막혀 있으니 Tailscale QR 을 써 주세요<br>"
            "④ 휴대폰에 '연결이 안전하지 않음/보안 연결 아님' 경고가 뜨면 [계속] 또는 [사이트로 이동]을 눌러도 돼요 (집 안 연결이라 괜찮아요)<br>"
            "⑤ PC 가 잠자기 상태가 아닌지, 이 창의 [휴대폰 리모컨 켜기]가 체크돼 있는지<br>"
            "⑥ '홈 화면에 추가'해 둔 아이콘으로만 안 열리면: 공유기가 PC 주소를 바꿨을 수 있어요 → 이 창의 QR 을 다시 찍어 주세요 "
            "(Tailscale QR 은 주소가 안 바뀌어서 한 번 찍어 두면 계속 돼요)<br><br>"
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
