"""[📱 휴대폰으로 하기] 창: 휴대폰 리모컨 켜기/끄기 + 접속 QR."""
from __future__ import annotations

import secrets

import time

from PySide6.QtCore import Qt, QTimer
from PySide6.QtGui import QColor, QGuiApplication, QImage, QPainter, QPixmap
from PySide6.QtWidgets import (
    QCheckBox, QDialog, QFileDialog, QFrame, QHBoxLayout, QLabel, QLineEdit, QMessageBox, QPushButton,
    QScrollArea, QVBoxLayout, QWidget,
)

from .. import cloud_copy, secrets_store, server_upload
from ..config import db_path, settings_path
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

        # ---- 노트북 없이 휴대폰으로(서버판) ----
        sv = QFrame()
        sv.setObjectName("card")
        svv = QVBoxLayout(sv)
        svv.setContentsMargins(12, 10, 12, 10)
        svt = QLabel("<b>🌐 노트북이 꺼져 있어도 휴대폰으로 답방하기 (서버판)</b>")
        svt.setTextFormat(Qt.RichText)
        svv.addWidget(svt)
        svd = QLabel("내 서버(사용설명서의 '서버판 만들기')를 만든 뒤, 여기서 지금까지의 기록과 설정을 서버로 옮겨요. "
                     "네이버 로그인 정보는 보내지 않아요.")
        svd.setWordWrap(True)
        svv.addWidget(svd)
        r1 = QHBoxLayout()
        self.sv_url = QLineEdit(self.store.get().server_url)
        self.sv_url.setPlaceholderText("서버 주소  예) https://kkaebi-blog-mate.onrender.com")
        self.sv_pw = QLineEdit()
        self.sv_pw.setEchoMode(QLineEdit.Password)
        self.sv_pw.setPlaceholderText("서버 비밀번호 (저장돼 있음)" if secrets_store.get_server_password() else "서버 비밀번호")
        r1.addWidget(self.sv_url, 3)
        r1.addWidget(self.sv_pw, 2)
        svv.addLayout(r1)
        r2 = QHBoxLayout()
        self.sv_key = QCheckBox("AI API 키도 함께 보내기")
        self.sv_key.setChecked(bool(secrets_store.get_api_key()))
        self.sv_key.setEnabled(bool(secrets_store.get_api_key()))
        r2.addWidget(self.sv_key)
        r2.addStretch()
        self.btn_sv = QPushButton("서버로 기록·설정 보내기")
        self.btn_sv.clicked.connect(self._server_upload)
        r2.addWidget(self.btn_sv)
        svv.addLayout(r2)
        self.sv_sync = QCheckBox("🔄 노트북 ↔ 서버 자동 연동 켜기 (20초마다 기록을 주고받아서, 노트북·휴대폰 어디서든 이어서 해요)")
        self.sv_sync.setChecked(bool(self.store.get().server_sync))
        self.sv_sync.toggled.connect(self._sync_toggle)
        svv.addWidget(self.sv_sync)
        self.sv_sync_label = QLabel("")
        self.sv_sync_label.setWordWrap(True)
        svv.addWidget(self.sv_sync_label)
        self._sync_label_timer = QTimer(self)
        self._sync_label_timer.setInterval(1000)
        self._sync_label_timer.timeout.connect(self._sync_label)
        self._sync_label_timer.start()
        self._sync_label()
        v.addWidget(sv)

        # ---- 노트북이 꺼져 있어도 기록 보기 ----
        cc = QFrame()
        cc.setObjectName("card")
        ccv = QVBoxLayout(cc)
        ccv.setContentsMargins(12, 10, 12, 10)
        cct = QLabel("<b>📄 노트북이 꺼져 있어도 휴대폰으로 기록 보기 (보기 전용)</b>")
        cct.setTextFormat(Qt.RichText)
        ccv.addWidget(cct)
        self.cc_label = QLabel("")
        self.cc_label.setWordWrap(True)
        self.cc_label.setTextFormat(Qt.RichText)
        ccv.addWidget(self.cc_label)
        cc_row = QHBoxLayout()
        self.cc_btns = []
        for label, path in cloud_copy.detect_cloud_folders()[:2]:
            b = QPushButton(f"{label}에 저장하기")
            b.setToolTip(path)
            b.clicked.connect(lambda _=False, p=path, lb=label: self._cloud_on(p, lb))
            cc_row.addWidget(b)
            self.cc_btns.append(b)
        self.btn_cc_pick = QPushButton("폴더 직접 고르기…")
        self.btn_cc_pick.clicked.connect(self._cloud_pick)
        cc_row.addWidget(self.btn_cc_pick)
        self.btn_cc_now = QPushButton("지금 저장")
        self.btn_cc_now.clicked.connect(self._cloud_now)
        cc_row.addWidget(self.btn_cc_now)
        self.btn_cc_off = QPushButton("끄기")
        self.btn_cc_off.clicked.connect(self._cloud_off)
        cc_row.addWidget(self.btn_cc_off)
        cc_row.addStretch()
        ccv.addLayout(cc_row)
        v.addWidget(cc)
        self._cloud_refresh()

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

    # ---------- 서버판으로 옮기기 ----------
    def _server_upload(self):
        url = server_upload.normalize_url(self.sv_url.text())
        if not url:
            QMessageBox.warning(self, "서버 주소", "서버 주소를 https:// 로 시작하게 적어 주세요.\n예) https://kkaebi-blog-mate.onrender.com")
            return
        pw = self.sv_pw.text() or secrets_store.get_server_password()
        if not pw:
            QMessageBox.warning(self, "서버 비밀번호", "서버를 만들 때 정한 비밀번호(KKAEBI_PASSWORD)를 넣어 주세요.")
            return
        self.store.update(server_url=url)
        key = secrets_store.get_api_key() if self.sv_key.isChecked() else ""
        self.btn_sv.setEnabled(False)
        self.btn_sv.setText("보내는 중…")
        QGuiApplication.setOverrideCursor(Qt.WaitCursor)
        try:
            QGuiApplication.processEvents()
            res = server_upload.upload(url, pw, db_path(), settings_path(), key)
        finally:
            QGuiApplication.restoreOverrideCursor()
            self.btn_sv.setEnabled(True)
            self.btn_sv.setText("서버로 기록·설정 보내기")
        if res.get("ok"):
            QMessageBox.information(self, "옮기기 완료", (
                f"서버로 옮겼어요! 작업 {res.get('runs', 0)}개, 이웃 {res.get('visits', 0)}명 추가, {res.get('updated', 0)}명 갱신"
                + (", AI API 키 저장" if res.get("key") else "") + ".\n\n이제 휴대폰에서 서버 주소로 들어가면 돼요."))
        else:
            QMessageBox.warning(self, "옮기지 못했어요", res.get("error") or "알 수 없는 오류예요.")

    # ---------- 노트북 ↔ 서버 자동 연동 ----------
    def _sync_toggle(self, on: bool):
        if not on:
            self.store.update(server_sync=False)
            secrets_store.delete_server_password()
            self.sv_pw.setPlaceholderText("서버 비밀번호")
            self._sync_label()
            return
        url = server_upload.normalize_url(self.sv_url.text())
        pw = self.sv_pw.text() or secrets_store.get_server_password()
        if not url or not pw:
            QMessageBox.warning(self, "자동 연동", "서버 주소(https://…)와 서버 비밀번호를 먼저 넣어 주세요.")
            self.sv_sync.blockSignals(True)
            self.sv_sync.setChecked(False)
            self.sv_sync.blockSignals(False)
            return
        # 비밀번호는 코드·설정 파일이 아니라 Windows 자격 증명 관리자(보안 저장소)에만 저장
        secrets_store.set_server_password(pw)
        self.sv_pw.clear()
        self.sv_pw.setPlaceholderText("서버 비밀번호 (저장돼 있음)")
        self.store.update(server_url=url, server_sync=True)
        self.w.sync_status = "연결하는 중…"
        self.w.sync_now()
        self._sync_label()

    def _sync_label(self):
        on = bool(self.store.get().server_sync)
        if self.sv_sync.isChecked() != on:  # 비밀번호가 틀려서 저절로 꺼진 경우 등
            self.sv_sync.blockSignals(True)
            self.sv_sync.setChecked(on)
            self.sv_sync.blockSignals(False)
        status = getattr(self.w, "sync_status", "")
        if not on:
            self.sv_sync_label.setText((status + "\n" if status.startswith("⚠") else "")
                                       + "꺼져 있어요. 켜면 노트북에서 한 답방이 휴대폰(서버)에, 휴대폰에서 한 답방이 노트북에 저절로 생겨요. "
                                       "네이버 로그인 정보·AI API 키는 주고받지 않아요.")
            return
        self.sv_sync_label.setText(status or "곧 연동해요…")

    # ---------- 노트북이 꺼져 있어도 기록 보기 ----------
    def _cloud_refresh(self):
        d = self.store.get().cloud_copy_dir
        on = bool(d)
        self.btn_cc_now.setVisible(on)
        self.btn_cc_off.setVisible(on)
        if not on:
            found = cloud_copy.detect_cloud_folders()
            self.cc_label.setText(
                "켜 두면 기록이 바뀔 때마다(1분에 한 번까지) 답방 기록을 <b>보기 전용 PDF</b> 로 내 구글 드라이브·OneDrive 폴더에 "
                "저장해요. 휴대폰의 <b>구글 드라이브/OneDrive 앱</b>에서 '깨비 답방 기록' 폴더를 열면 노트북이 꺼져 있어도 볼 수 있어요. "
                "(답방·댓글 등록은 노트북 깨비에서만 돼요)"
                + ("" if found else "<br><span style='color:#B45309'>이 PC 에서 구글 드라이브·OneDrive 폴더를 못 찾았어요. "
                   "PC 용 'Google Drive' 프로그램을 설치·로그인한 뒤 이 창을 다시 열거나, [폴더 직접 고르기]를 눌러 주세요.</span>"))
            return
        p = cloud_copy.target_path(d)
        at = getattr(self.w, "cloud_saved_at", 0.0)
        when = time.strftime("%H:%M", time.localtime(at)) if at else "아직 안 함"
        self.cc_label.setText(f"✅ 켜져 있어요 · 마지막 저장 {when}<br><span style='color:#6B7280'>{p}</span><br>"
                              "휴대폰 구글 드라이브/OneDrive 앱 → '깨비 답방 기록' 폴더 → <b>깨비_답방기록.pdf</b>")

    def _cloud_on(self, folder: str, label: str = ""):
        r = QMessageBox.question(
            self, "휴대폰으로 기록 보기",
            f"이 폴더에 답방 기록 사본(PDF)을 저장할게요.\n{folder}\\{cloud_copy.SUBDIR}\n\n"
            "• 들어가는 것: 이웃 닉네임, 상태, 답방한 글 제목, 내가 단 댓글, 날짜, 검토 대기 AI 댓글, 건너뛴 이유\n"
            "• 안 들어가는 것: 네이버 로그인 정보, API 키, 상대 글 본문\n\n"
            + ("이 폴더는 내 구글 드라이브/OneDrive 계정으로 올라가요(그 계정에 로그인한 기기에서만 보여요). " if label else "")
            + "언제든 [끄기]로 멈출 수 있어요. 저장할까요?")
        if r != QMessageBox.Yes:
            return
        self.store.update(cloud_copy_dir=folder)
        self._cloud_now()

    def _cloud_pick(self):
        d = QFileDialog.getExistingDirectory(self, "기록 사본을 저장할 폴더(구글 드라이브·OneDrive 안 추천)")
        if d:
            self._cloud_on(d)

    def _cloud_now(self):
        try:
            p = self.w._cloud_tick(force=True)
        except Exception as e:  # noqa: BLE001
            QMessageBox.warning(self, "저장 실패", f"이 폴더에 저장하지 못했어요: {e}\n다른 폴더를 골라 주세요.")
            self._cloud_refresh()
            return
        self._cloud_refresh()
        if p:
            self.w._append_log(f"📄 휴대폰용 기록 사본을 저장했어요: {p}")

    def _cloud_off(self):
        self.store.update(cloud_copy_dir="")
        self.w._append_log("휴대폰용 기록 사본 저장을 껐어요. (이미 저장된 파일은 그 폴더에 남아 있어요. 필요 없으면 지워 주세요)")
        self._cloud_refresh()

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
