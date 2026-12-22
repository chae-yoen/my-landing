"""메인 대시보드 화면."""
from __future__ import annotations

import json
import logging
import sys
import threading
import time

from PySide6.QtCore import Qt, QTimer, QUrl
from PySide6.QtGui import QAction, QDesktopServices, QGuiApplication
from PySide6.QtWidgets import (
    QAbstractItemView, QApplication, QMenu, QSystemTrayIcon, QButtonGroup, QCheckBox, QComboBox, QFrame, QGridLayout, QHBoxLayout, QHeaderView,
    QLabel, QLineEdit, QMainWindow, QMessageBox, QPlainTextEdit, QProgressBar, QPushButton, QRadioButton,
    QScrollArea, QSizePolicy, QSplitter, QTableWidget, QTableWidgetItem, QVBoxLayout, QWidget,
)

from .. import secrets_store
from ..ai.style_check import check_comment
from ..config import APP_NAME, MODEL_CHOICES, SettingsStore
from ..db import Database, Visit, now
from ..demo.data import DEMO_POST_URL
from ..engine import MODE_DEMO, MODE_LABELS, MODE_REAL, MODE_TEST, Engine
from ..naver import urls
from . import style
from .dialogs import AddNeighborsDialog, HistoryDialog, SettingsDialog
from .remote_api import RemoteApi
from .icon import app_icon

log = logging.getLogger(__name__)

FILTERS = [
    ("전체", None),
    ("검토 대기", ("review",)),
    ("진행 중", ("pending", "analyzing", "generating", "approved")),
    ("답방 완료", ("done",)),
    ("건너뜀", ("skipped",)),
    ("오류", ("error",)),
]


def _allow_browser_to_front():
    """윈도우는 다른 프로그램이 창을 맨 앞으로 가져오는 걸 막는다. 사용자가 버튼을 누른 이 순간에만
    브라우저 창이 앞으로 나올 수 있게 허락해 둔다(안 그러면 블로그가 열려도 이 창 뒤에 숨어 '안 열린' 것처럼 보임)."""
    if sys.platform != "win32":
        return
    try:
        import ctypes

        ctypes.windll.user32.AllowSetForegroundWindow(-1)  # ASFW_ANY
    except Exception:
        pass


def _set_keep_awake(on: bool):
    """윈도우: 작업 중엔 PC가 잠자기에 들어가지 않게(화면 끄기는 그대로 허용). 다른 운영체제는 아무것도 안 함."""
    if sys.platform != "win32":
        return
    try:
        import ctypes

        ES_CONTINUOUS, ES_SYSTEM_REQUIRED = 0x80000000, 0x00000001
        flags = ES_CONTINUOUS | ES_SYSTEM_REQUIRED if on else ES_CONTINUOUS
        ctypes.windll.kernel32.SetThreadExecutionState(ctypes.c_uint(flags))
    except Exception:
        pass


def restart_command(run_id: int | None, autostart: bool) -> tuple[str, list[str]]:
    """지금 프로그램을 다시 켜는 명령(설치본 exe 또는 파이썬)."""
    import os

    args = ["--restarted"]
    if run_id is not None:
        args.append(f"--resume={run_id}")
    if autostart:
        args.append("--autostart")
    if getattr(sys, "frozen", False):
        return sys.executable, args
    script = os.path.abspath(sys.argv[0]) if sys.argv and sys.argv[0].endswith(".py") else ""
    return sys.executable, ([script] if script else ["-m", "kkaebi.app"]) + args


def restart_program(run_id, autostart: bool, demo: bool, engine=None, remote=None, tray=None):
    """깨비를 껐다가 다시 켠다: 작업 정리 → 깨비 브라우저 닫기 → 새 프로그램 실행 → 이 프로그램 끝."""
    import os

    from PySide6.QtCore import QProcess

    from ..config import browser_profile_dir
    from ..naver.proc import kill_profile_browsers

    _set_keep_awake(False)
    try:
        if remote:
            remote.stop()
    except Exception:
        pass
    if engine is not None:
        try:
            engine.stop(silent=True)
            engine.shutdown()
            engine.wait(3000)  # 멈춰 있으면 오래 기다리지 않음(어차피 아래에서 브라우저를 닫음)
        except Exception:
            pass
    kill_profile_browsers(browser_profile_dir(demo=demo))
    app = QApplication.instance()
    lock = getattr(app, "_kkaebi_lock", None)
    if lock is not None:
        lock.unlock()  # 새 프로그램이 바로 켜질 수 있게
    prog, args = restart_command(run_id, autostart)
    ok = QProcess.startDetached(prog, args)
    if isinstance(ok, tuple):
        ok = ok[0]
    if not ok:
        QMessageBox.warning(None, APP_NAME, "다시 켜지 못했어요. 깨비를 직접 다시 실행해 주세요. (하던 작업은 그대로 이어서 할 수 있어요)")
    if tray is not None:
        tray.hide()
    os._exit(0)  # 멈춘 작업 스레드가 있어도 확실히 끝냄(기록은 이미 저장돼 있음)


def card(obj_name: str = "card") -> QFrame:
    f = QFrame()
    f.setObjectName(obj_name)
    return f


class StatCard(QFrame):
    def __init__(self, title: str, color: str):
        super().__init__()
        self.setObjectName("statCard")
        v = QVBoxLayout(self)
        v.setContentsMargins(14, 6, 14, 6)
        v.setSpacing(0)
        t = QLabel(title)
        t.setObjectName("muted")
        self.value = QLabel("0")
        self.value.setStyleSheet(f"font-size: 21px; font-weight: 800; color: {color};")
        v.addWidget(t)
        v.addWidget(self.value)

    def set(self, n: int):
        self.value.setText(str(n))


class CandidateCard(QFrame):
    def __init__(self, idx: int, group: QButtonGroup, on_select):
        super().__init__()
        self.setObjectName("candCard")
        self.idx = idx
        v = QVBoxLayout(self)
        v.setContentsMargins(10, 8, 10, 8)
        h = QHBoxLayout()
        # 댓글은 1개만 만들고 그걸로 확정한다(후보를 고르지 않음). 선택 버튼은 안 보이게 두고 이름표만 보여 줌
        self.radio = QRadioButton(f"후보 {idx + 1}")
        group.addButton(self.radio, idx)
        self.radio.setVisible(False)
        self.title = QLabel("✍ AI 댓글 (직접 고쳐 써도 돼요)")
        self.title.setStyleSheet("font-weight: 700;")
        self.counter = QLabel("")
        self.counter.setObjectName("muted")
        h.addWidget(self.radio)
        h.addWidget(self.title)
        h.addStretch()
        h.addWidget(self.counter)
        v.addLayout(h)
        self.edit = QPlainTextEdit()
        self.edit.setFixedHeight(66)
        self.edit.setPlaceholderText("AI 댓글이 여기에 표시돼요. 직접 고쳐 쓸 수도 있어요.")
        self.edit.textChanged.connect(self._changed)
        v.addWidget(self.edit)
        self.warn = QLabel("")
        self.warn.setWordWrap(True)
        self.warn.setStyleSheet(f"color: {style.ORANGE}; font-size: 12px;")
        v.addWidget(self.warn)
        self._on_select = on_select
        self.radio.toggled.connect(lambda on: on and on_select(idx))

    def _changed(self):
        self.counter.setText(f"{len(self.edit.toPlainText())}자")

    def mousePressEvent(self, e):
        self.radio.setChecked(True)
        super().mousePressEvent(e)

    def set_selected(self, on: bool):
        self.setProperty("selected", "true" if on else "false")
        self.style().unpolish(self)
        self.style().polish(self)


class MainWindow(QMainWindow):
    def __init__(self, db: Database, store: SettingsStore, engine: Engine):
        super().__init__()
        self.db = db
        self.store = store
        self.engine = engine
        self.run_id: int | None = None
        self.visits: list[Visit] = []
        self.current: Visit | None = None
        self._shown_sig = None
        self._guide_shown = False
        self._verify_failed: set[int] = set()
        self._changed_vids: set[int] = set()
        self._refresh_timer = QTimer(self)
        self._refresh_timer.setSingleShot(True)
        self._refresh_timer.setInterval(150)
        self._refresh_timer.timeout.connect(self._flush_changes)
        self._prog_select = False
        # 분석이 한 곳에서 꼼짝 않고 멈추면(제한 시간이 지나도 안 끝남) 깨비 브라우저만 다시 열어 풀어 준다
        self._unstick_at = 0.0
        self._stuck_hinted = 0.0
        self._stuck_timer = QTimer(self)
        self._stuck_timer.setInterval(1_000)
        self._stuck_timer.timeout.connect(self._check_stuck)
        # 다른 일을 하거나 자리를 비워도 분석이 계속되게: 작업 중엔 PC가 절전(잠자기)에 들어가지 않게 한다
        self._awake = False
        self._awake_timer = QTimer(self)
        self._awake_timer.setInterval(20000)
        self._awake_timer.timeout.connect(self._keep_awake_tick)
        self._awake_timer.start()
        self._stuck_timer.start()
        # 노트북이 꺼져 있어도 휴대폰으로 볼 수 있게: 기록이 바뀌면 (1분에 한 번까지) 보기 전용 PDF 를 고른 폴더에 저장
        self._cloud_dirty = True
        self._cloud_last = 0.0
        self.cloud_saved_at = 0.0
        self._cloud_err_at = 0.0
        self._cloud_timer = QTimer(self)
        self._cloud_timer.setInterval(15000)
        self._cloud_timer.timeout.connect(self._cloud_tick)
        self._cloud_timer.start()
        # 노트북 ↔ 내 서버판 자동 연동(20초마다 뒤에서 주고받음)
        self.sync_status = ""
        self._sync_busy = False
        self._sync_result = None
        self._sync_last = 0.0
        self._sync_err_at = 0.0
        self._sync_client = None
        self._sync_timer = QTimer(self)
        self._sync_timer.setInterval(1000)
        self._sync_timer.timeout.connect(self._sync_tick)
        self._sync_timer.start()
        # 휴대폰 리모컨
        self.remote = None
        self.remote_api = None
        from .. import RELEASE

        self.setWindowTitle(f"{APP_NAME}  {RELEASE}")  # 어떤 버전을 켰는지 바로 보이게
        self.setWindowIcon(app_icon())
        self.resize(1320, 900)
        self._build()
        self._connect()
        self.reset_count = self.db.reset_interrupted()
        self._reload_runs(select_latest=True)
        self._apply_mode_ui()
        QTimer.singleShot(300, self._startup_notice)
        if self.store.get().remote_enabled:
            QTimer.singleShot(500, self._autostart_remote)

    # ================================================================ UI
    def _build(self):
        central = QWidget()
        central.setObjectName("central")
        self.setCentralWidget(central)
        root = QVBoxLayout(central)
        root.setContentsMargins(18, 12, 18, 12)
        root.setSpacing(10)

        # ---- 헤더 ----
        header = QHBoxLayout()
        logo = QLabel()
        logo.setPixmap(app_icon().pixmap(34, 34))
        title = QLabel(f"깨비의 블로그 <span style='color:{style.GREEN}'>답방 메이트</span>")
        title.setObjectName("appTitle")
        title.setTextFormat(Qt.RichText)
        self.mode_chip = QLabel()
        self.mode_chip.setObjectName("chip")
        header.addWidget(logo)
        header.addWidget(title)
        header.addSpacing(8)
        header.addWidget(self.mode_chip)
        header.addStretch()
        self.login_chip = QLabel("● 로그인 확인 전")
        self.login_chip.setObjectName("chip")
        self.btn_login = QPushButton("네이버 로그인")
        self.btn_login.setObjectName("primary")
        self.btn_history = QPushButton("답방 기록")
        self.btn_settings = QPushButton("설정")
        self.btn_api = QPushButton("AI API 키")
        self.btn_phone = QPushButton("📱 휴대폰으로 하기")
        for w in (self.login_chip, self.btn_login, self.btn_phone, self.btn_history, self.btn_api, self.btn_settings):
            header.addWidget(w)
        root.addLayout(header)

        # ---- URL 입력 ----
        url_card = card()
        uc = QGridLayout(url_card)
        uc.setContentsMargins(14, 12, 14, 12)
        lab = QLabel("내 블로그 게시글 주소")
        lab.setObjectName("sectionTitle")
        self.url_edit = QLineEdit()
        self.url_edit.setPlaceholderText("댓글을 받은 내 게시글 주소를 붙여넣어 주세요  예) https://blog.naver.com/내아이디/223123456789")
        self.btn_collect = QPushButton("댓글 작성자 불러오기")
        self.btn_collect.setObjectName("primary")
        self.btn_add = QPushButton("이웃 직접 추가")
        uc.addWidget(lab, 0, 0)
        uc.addWidget(self.url_edit, 0, 1)
        uc.addWidget(self.btn_collect, 0, 2)
        uc.addWidget(self.btn_add, 0, 3)
        self.run_combo = QComboBox()
        self.run_combo.setMinimumWidth(420)
        self.cb_test = QCheckBox("테스트 모드 (실제 등록 없이 기록만)")
        self.cb_demo = QCheckBox("데모 모드 (네이버 대신 샘플 데이터)")
        lab2 = QLabel("작업 목록")
        lab2.setObjectName("muted")
        uc.addWidget(lab2, 1, 0)
        uc.addWidget(self.run_combo, 1, 1)
        modes = QHBoxLayout()
        modes.addWidget(self.cb_test)
        modes.addWidget(self.cb_demo)
        uc.addLayout(modes, 1, 2, 1, 2)
        uc.setColumnStretch(1, 1)
        root.addWidget(url_card)

        # ---- 통계 ----
        stats = QHBoxLayout()
        self.st_total = StatCard("전체 수집 계정", style.TEXT)
        self.st_done = StatCard("답방 완료", style.GREEN)
        self.st_wait = StatCard("답방 대기", style.ORANGE)
        self.st_skip = StatCard("건너뛴 계정", "#9CA3AF")
        self.st_err = StatCard("오류 발생", style.RED)
        for c in (self.st_total, self.st_done, self.st_wait, self.st_skip, self.st_err):
            stats.addWidget(c)
        prog_card = card("statCard")
        pv = QVBoxLayout(prog_card)
        pv.setContentsMargins(14, 10, 14, 10)
        self.prog_label = QLabel("진행률 0%")
        self.prog_label.setObjectName("muted")
        self.progress = QProgressBar()
        self.progress.setTextVisible(False)
        self.progress.setFixedHeight(12)
        pv.addWidget(self.prog_label)
        pv.addWidget(self.progress)
        prog_card.setMinimumWidth(220)
        stats.addWidget(prog_card, 2)
        root.addLayout(stats)

        # ---- 작업 제어 ----
        ctl = QHBoxLayout()
        self.btn_start = QPushButton("▶  작업 시작")
        self.btn_start.setObjectName("primary")
        self.btn_pause = QPushButton("⏸  일시정지")
        self.btn_resume = QPushButton("⏵  재개")
        self.btn_stop = QPushButton("⏹  종료")
        self.btn_stop.setObjectName("danger")
        self.btn_refresh = QPushButton("🔄  새로고침")
        self.btn_refresh.setToolTip("멈추거나 꼬였을 때: 깨비 프로그램을 껐다가 바로 다시 켜요(브라우저도 새로).\n"
                                    "분석 중이었다면 다시 켜진 뒤 멈춘 이웃부터 이어서 해요. (로그인·기록·검토 대기는 그대로)")
        for b in (self.btn_start, self.btn_pause, self.btn_resume, self.btn_stop, self.btn_refresh):
            ctl.addWidget(b)
        ctl.addSpacing(12)
        self.state_label = QLabel("준비됨")
        self.state_label.setObjectName("muted")
        ctl.addWidget(self.state_label)
        ctl.addStretch()
        self.busy_label = QLabel("")
        self.busy_label.setStyleSheet(f"color: {style.BLUE}; font-weight: 600;")
        ctl.addWidget(self.busy_label)
        root.addLayout(ctl)

        # ---- 본문: 목록 + 상세 ----
        split = QSplitter(Qt.Horizontal)
        left = card()
        lv = QVBoxLayout(left)
        lv.setContentsMargins(12, 12, 12, 12)
        lh = QHBoxLayout()
        lt = QLabel("이웃 블로그 목록")
        lt.setObjectName("sectionTitle")
        self.filter = QComboBox()
        for name, _ in FILTERS:
            self.filter.addItem(name)
        lh.addWidget(lt)
        lh.addStretch()
        lh.addWidget(self.filter)
        lv.addLayout(lh)
        self.table = QTableWidget(0, 4)
        self.table.setHorizontalHeaderLabels(["닉네임", "블로그 아이디", "상태", "최신 게시글"])
        self.table.verticalHeader().setVisible(False)
        self.table.setSelectionBehavior(QAbstractItemView.SelectRows)
        self.table.setSelectionMode(QAbstractItemView.SingleSelection)
        self.table.setEditTriggers(QAbstractItemView.NoEditTriggers)
        hh = self.table.horizontalHeader()
        hh.setSectionResizeMode(0, QHeaderView.ResizeToContents)
        hh.setSectionResizeMode(1, QHeaderView.ResizeToContents)
        hh.setSectionResizeMode(2, QHeaderView.ResizeToContents)
        hh.setSectionResizeMode(3, QHeaderView.Stretch)
        lv.addWidget(self.table)
        split.addWidget(left)

        right_card = card()
        rv0 = QVBoxLayout(right_card)
        rv0.setContentsMargins(0, 0, 0, 0)
        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        inner = QWidget()
        rv = QVBoxLayout(inner)
        rv.setContentsMargins(16, 14, 16, 14)
        rv.setSpacing(8)
        self.lbl_neighbor = QLabel("왼쪽 목록에서 이웃을 선택해 주세요")
        self.lbl_neighbor.setStyleSheet("font-size: 16px; font-weight: 800;")
        self.lbl_status = QLabel("")
        self.lbl_status.setObjectName("chip")
        nh = QHBoxLayout()
        nh.addWidget(self.lbl_neighbor)
        nh.addWidget(self.lbl_status)
        nh.addStretch()
        self.btn_blog = QPushButton("블로그 열기")
        nh.addWidget(self.btn_blog)
        rv.addLayout(nh)
        self.lbl_reason = QLabel("")
        self.lbl_reason.setWordWrap(True)
        self.lbl_reason.setObjectName("muted")
        rv.addWidget(self.lbl_reason)

        pt = QLabel("최신 게시글")
        pt.setObjectName("sectionTitle")
        rv.addWidget(pt)
        self.btn_post_link = QPushButton("-")
        self.btn_post_link.setObjectName("link")
        self.btn_post_link.setCursor(Qt.PointingHandCursor)
        self.btn_post_link.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Preferred)
        rv.addWidget(self.btn_post_link)

        ct = QLabel("AI 댓글")
        ct.setObjectName("sectionTitle")
        rv.addWidget(ct)
        self.cand_group = QButtonGroup(self)
        self.cands = [CandidateCard(0, self.cand_group, self._on_cand_selected)]
        for c in self.cands:
            rv.addWidget(c)

        bt = QLabel("AI에 전달한 게시글 본문 (광고·해시태그·프로필 등 제외)")
        bt.setObjectName("muted")
        rv.addWidget(bt)
        self.body_view = QPlainTextEdit()
        self.body_view.setReadOnly(True)
        self.body_view.setMinimumHeight(90)
        self.body_view.setPlaceholderText("분석이 끝나면 AI에 전달한 본문 내용이 여기에 표시돼요.")
        rv.addWidget(self.body_view, 1)
        inner.setStyleSheet("background: #FFFFFF;")
        scroll.setWidget(inner)
        rv0.addWidget(scroll, 1)

        # 하단 고정 버튼 영역 (스크롤해도 항상 보임)
        actions = QFrame()
        actions.setStyleSheet(f"QFrame {{ border-top: 1px solid {style.BORDER}; background: #FFFFFF; border-bottom-left-radius: 12px; border-bottom-right-radius: 12px; }}")
        av = QVBoxLayout(actions)
        av.setContentsMargins(16, 10, 16, 12)
        av.setSpacing(8)
        self.guide = QLabel("")
        self.guide.setWordWrap(True)
        self.guide.setStyleSheet(f"background: {style.GREEN_LIGHT}; border: none; border-radius: 8px; padding: 8px 10px; color: #14532D;")
        av.addWidget(self.guide)
        r1 = QHBoxLayout()
        self.btn_regen = QPushButton("🔄 다시 생성")
        self.btn_copy = QPushButton("📋 댓글 복사")
        self.btn_open_post = QPushButton("🔗 원본 게시글 열기")
        self.btn_skip = QPushButton("⏭ 건너뛰기")
        self.btn_requeue = QPushButton("↺ 다시 분석")
        for b in (self.btn_regen, self.btn_copy, self.btn_open_post, self.btn_skip, self.btn_requeue):
            r1.addWidget(b)
        r1.addStretch()
        av.addLayout(r1)
        r2 = QHBoxLayout()
        self.btn_approve = QPushButton("✅ 승인하고 등록하러 가기")
        self.btn_approve.setObjectName("primary")
        self.btn_next = QPushButton("▶ 다음 블로그 열기")
        self.btn_next.setObjectName("primary")
        self.btn_next.setToolTip("다음 '검토 대기' 이웃 블로그 댓글 창을 열고, AI 댓글을 댓글 칸에 써 둬요. [등록]은 직접 눌러 주세요.")
        self.btn_verify = QPushButton("✅ 등록했어요 (답방 완료)")
        self.btn_verify.setToolTip("브라우저에서 [등록]을 눌렀으면 눌러 주세요. 바로 답방 완료로 기록하고 그 탭은 닫아요.\n"
                                   "다음 이웃은 [▶ 다음 블로그 열기]를 누르면 열려요.\n"
                                   "(누르지 않아도 프로그램이 뒤에서 내 댓글이 올라왔는지 알아서 확인해요)")
        self.btn_manual = QPushButton("직접 확인했어요")
        self.btn_refill = QPushButton("✍ 다시 써 넣기")
        self.btn_refill.setToolTip("댓글 칸이 비었거나, 블로그가 안 열렸거나, 탭을 닫아 버렸으면 눌러 주세요. 그 블로그 댓글 창을 (필요하면 다시 열어서) 댓글을 써 넣어요.")
        self.btn_unapprove = QPushButton("↩ 승인 취소")
        self.btn_unapprove.setToolTip("댓글 내용을 고치고 싶을 때. 검토 대기로 되돌려요.")
        for b in (self.btn_approve, self.btn_next, self.btn_refill, self.btn_verify, self.btn_unapprove, self.btn_manual):
            r2.addWidget(b)
        r2.addStretch()
        av.addLayout(r2)
        rv0.addWidget(actions)
        split.addWidget(right_card)
        split.setStretchFactor(0, 5)
        split.setStretchFactor(1, 6)
        root.addWidget(split, 1)

        # ---- 로그 / 사용량 ----
        bottom = QHBoxLayout()
        self.log_view = QPlainTextEdit()
        self.log_view.setReadOnly(True)
        self.log_view.setFixedHeight(84)
        self.log_view.setMaximumBlockCount(500)
        self.log_view.setStyleSheet("font-size: 12px; background: #FAFAFA;")
        bottom.addWidget(self.log_view, 4)
        self.usage_label = QLabel("")
        self.usage_label.setObjectName("muted")
        self.usage_label.setWordWrap(True)
        self.usage_label.setAlignment(Qt.AlignTop)
        self.usage_label.setMinimumWidth(260)
        bottom.addWidget(self.usage_label, 1)
        root.addLayout(bottom)
        self._update_usage()
        self._show_visit(None)

    def _connect(self):
        sig = self.engine.sig
        sig.log.connect(self._append_log)
        sig.visit_changed.connect(self._on_visit_changed)
        sig.run_changed.connect(lambda rid: rid == self.run_id and self._on_visit_changed(-1))
        sig.run_changed.connect(lambda rid: setattr(self, "_cloud_dirty", True))
        sig.login_changed.connect(self._on_login_changed)
        sig.alert.connect(self._on_alert)
        sig.finished.connect(self._notify)
        sig.state_changed.connect(self._on_state)
        sig.collect_done.connect(self._on_collect_done)
        sig.verify_result.connect(self._on_verify_result)
        sig.usage_changed.connect(self._update_usage)
        sig.busy.connect(self.busy_label.setText)

        self.btn_login.clicked.connect(lambda: self.engine.submit("login"))
        self.btn_phone.clicked.connect(self._open_remote)
        self.btn_settings.clicked.connect(lambda: self._open_settings(2))
        self.btn_api.clicked.connect(lambda: self._open_settings(0))
        self.btn_history.clicked.connect(lambda: HistoryDialog(self.db, self).exec())
        self.btn_collect.clicked.connect(self._collect)
        self.url_edit.returnPressed.connect(self._collect)
        self.btn_add.clicked.connect(self._add_manual)
        self.run_combo.currentIndexChanged.connect(self._on_run_selected)
        self.cb_test.toggled.connect(self._on_test_toggled)
        self.cb_demo.toggled.connect(self._on_demo_toggled)
        self.btn_start.clicked.connect(self._start)
        self.btn_pause.clicked.connect(self.engine.pause)
        self.btn_resume.clicked.connect(self.engine.resume)
        self.btn_stop.clicked.connect(self.engine.stop)
        self.btn_refresh.clicked.connect(self._refresh_everything)
        self.filter.currentIndexChanged.connect(lambda _: self._refresh_table())
        self.table.itemSelectionChanged.connect(self._on_table_select)
        self.btn_blog.clicked.connect(lambda: self.current and self._open_in_browser(urls.blog_home_url(self.current.blog_id)))
        self.btn_post_link.clicked.connect(self._open_post)
        self.btn_open_post.clicked.connect(self._open_post)
        self.btn_regen.clicked.connect(self._regen)
        self.btn_copy.clicked.connect(self._copy)
        self.btn_skip.clicked.connect(self._skip)
        self.btn_requeue.clicked.connect(self._requeue)
        self.btn_approve.clicked.connect(self._approve)
        self.btn_next.clicked.connect(self._open_next)
        self.btn_verify.clicked.connect(self._manual_confirm)
        self.btn_manual.clicked.connect(self._manual_confirm)
        self.btn_refill.clicked.connect(self._refill)
        self.btn_unapprove.clicked.connect(self._unapprove)
        sig.draft_opened.connect(self._on_draft_opened)
        sig.next_requested.connect(self._open_next_from_browser)
        self._on_state("idle")
        self._quitting = False
        self._tray_hint_shown = False
        self.tray = None
        self._setup_tray()

    # ================================================================ 시작 안내
    def _startup_notice(self):
        from .. import RELEASE

        self._append_log(f"깨비 답방 메이트 {RELEASE} 를 켰어요.")
        if self.reset_count:
            self._append_log(f"이전에 중단된 작업 {self.reset_count}건을 '대기'로 되돌렸어요. [작업 시작]으로 이어서 할 수 있어요.")
        if not secrets_store.get_api_key():
            self._append_log("AI API 키가 아직 없어요. [AI API 키] 버튼에서 등록해 주세요. (테스트/데모 모드는 키 없이 모의 댓글로 동작)")
        self._append_log("시작하려면 [네이버 로그인] → 내 게시글 주소 입력 → [댓글 작성자 불러오기] → [작업 시작] 순서로 진행해 주세요.")

    # ================================================================ 모드
    def _apply_mode_ui(self):
        s = self.store.get()
        self.cb_test.blockSignals(True)
        self.cb_demo.blockSignals(True)
        self.cb_test.setChecked(s.test_mode or s.demo_mode)
        self.cb_test.setEnabled(not s.demo_mode)
        self.cb_demo.setChecked(s.demo_mode)
        self.cb_test.blockSignals(False)
        self.cb_demo.blockSignals(False)
        if s.demo_mode:
            txt, bg, fg = "🧪 데모 모드", "#EEF2FF", "#4338CA"
        elif s.test_mode:
            txt, bg, fg = "🧪 테스트 모드 · 실제 등록 안 함", "#FFF7E6", "#B45309"
        else:
            txt, bg, fg = "실제 모드", style.GREEN_LIGHT, style.GREEN_DARK
        self.mode_chip.setText(txt)
        self.mode_chip.setStyleSheet(f"background:{bg}; color:{fg};")

    def _on_test_toggled(self, on: bool):
        self.store.update(test_mode=on)
        self._apply_mode_ui()
        self._append_log("테스트 모드를 켰어요. 승인한 댓글은 실제로 등록하지 않고 기록만 남겨요." if on else "테스트 모드를 껐어요.")

    def _on_demo_toggled(self, on: bool):
        if self.engine.pipeline_on:
            QMessageBox.information(self, "모드 변경", "작업을 종료한 뒤에 모드를 바꿀 수 있어요.")
            self._apply_mode_ui()
            return
        self.store.update(demo_mode=on)
        self._apply_mode_ui()
        if on:
            self.url_edit.setText(DEMO_POST_URL)
            self._append_log("데모 모드: 실제 네이버 대신 내장 샘플 블로그로 전체 흐름을 체험해요. [댓글 작성자 불러오기]를 눌러 보세요!")
        else:
            self.url_edit.clear()
            self._append_log("데모 모드를 껐어요. 다음 작업부터 실제 네이버를 사용해요.")
        self._on_login_changed(False, "")

    # ================================================================ 작업 목록
    def _reload_runs(self, select_latest=False, select_id=None):
        runs = self.db.list_runs()
        self.run_combo.blockSignals(True)
        self.run_combo.clear()
        if not runs:
            self.run_combo.addItem("아직 작업이 없어요 — 게시글 주소를 넣고 [댓글 작성자 불러오기]를 눌러 주세요", None)
        for r in runs:
            mode = MODE_LABELS.get(r["is_test"], "")
            self.run_combo.addItem(
                f"[{mode}] {r['source_url']} · 이웃 {r['total']}명 · 대기 {r['waiting']}명 · {r['updated_at'][:16].replace('T', ' ')}",
                r["id"],
            )
        self.run_combo.blockSignals(False)
        target = select_id
        if target is None and select_latest and runs:
            pending = [r for r in runs if r["waiting"]]
            target = (pending or runs)[0]["id"]
        if target is not None:
            idx = self.run_combo.findData(target)
            if idx >= 0:
                self.run_combo.setCurrentIndex(idx)
        self._on_run_selected()

    def _on_run_selected(self, *_):
        rid = self.run_combo.currentData()
        if self.engine.pipeline_on and rid != self.engine.run_id:
            QMessageBox.information(self, "작업 진행 중", "진행 중인 작업을 종료한 뒤에 다른 작업을 선택해 주세요.")
            idx = self.run_combo.findData(self.engine.run_id)
            self.run_combo.blockSignals(True)
            self.run_combo.setCurrentIndex(idx)
            self.run_combo.blockSignals(False)
            return
        self.run_id = rid
        self._refresh_run()

    def _refresh_run(self):
        if self.run_id is None:
            self.visits = []
            self._refresh_table()
            self._update_stats({"total": 0, "done": 0, "waiting": 0, "skipped": 0, "error": 0})
            return
        self.visits = self.db.list_visits(self.run_id)
        self._refresh_table()
        self._update_stats(self.db.stats(self.run_id))

    def _update_stats(self, st: dict):
        self.st_total.set(st["total"])
        self.st_done.set(st["done"])
        self.st_wait.set(st["waiting"])
        self.st_skip.set(st["skipped"])
        self.st_err.set(st["error"])
        total = st["total"] or 0
        finished = st["done"] + st["skipped"] + st["error"]
        pct = int(finished * 100 / total) if total else 0
        self.progress.setValue(pct)
        review = st.get("review", 0)
        self.prog_label.setText(f"진행률 {pct}%  ({finished}/{total})" + (f" · 검토 대기 {review}건" if review else ""))

    def _refresh_table(self):
        allowed = FILTERS[self.filter.currentIndex()][1]
        rows = [v for v in self.visits if allowed is None or v.status in allowed]
        keep = self.current.id if self.current else None
        sig = [(v.id, v.nickname, v.blog_id, v.status_label, v.target_title, v.error_reason) for v in rows]
        if sig == getattr(self, "_table_sig", None):
            # 목록 내용이 그대로면 표를 새로 만들지 않고 상세 화면만 갱신
            if keep is not None and keep in [v.id for v in rows]:
                self._show_visit(next(v for v in self.visits if v.id == keep))
            return
        self._table_sig = sig
        self.table.setUpdatesEnabled(False)
        self.table.blockSignals(True)
        self.table.setRowCount(len(rows))
        select_row = -1
        for i, v in enumerate(rows):
            items = [
                QTableWidgetItem(v.nickname or ""),
                QTableWidgetItem("" if v.blog_id.startswith("?") else v.blog_id),
                QTableWidgetItem(v.status_label),
                QTableWidgetItem(v.target_title or (v.error_reason or "")),
            ]
            items[0].setData(Qt.UserRole, v.id)
            items[2].setForeground(Qt.white)
            items[2].setBackground(self._qcolor(style.STATUS_COLORS.get(v.status, "#999")))
            items[2].setTextAlignment(Qt.AlignCenter)
            if not v.target_title and v.error_reason:
                items[3].setForeground(self._qcolor("#9CA3AF"))
            for j, it in enumerate(items):
                it.setToolTip(v.error_reason or v.target_title or "")
                self.table.setItem(i, j, it)
            if v.id == keep:
                select_row = i
        self.table.blockSignals(False)
        self.table.setUpdatesEnabled(True)
        if select_row >= 0:
            self.table.blockSignals(True)
            self.table.selectRow(select_row)
            self.table.blockSignals(False)
            self._show_visit(self.db.get_visit(keep))
        elif self.current is not None and keep not in [v.id for v in rows]:
            self._show_visit(None)

    @staticmethod
    def _qcolor(hexstr):
        from PySide6.QtGui import QColor

        return QColor(hexstr)

    # ================================================================ 이벤트
    def _append_log(self, msg: str):
        self.log_view.appendPlainText(msg)

    def _on_login_changed(self, ok: bool, my_id: str):
        if ok and getattr(self, "_resume_pending", False):
            self._resume_pending = False
            QTimer.singleShot(300, self._start)  # 새로고침 전에 하던 분석 이어서
        if ok:
            self.login_chip.setText(f"● 로그인됨 · {my_id or '아이디 확인 중'}")
            self.login_chip.setStyleSheet(f"background:{style.GREEN_LIGHT}; color:{style.GREEN_DARK};")
            self.btn_login.setText("로그인 상태 확인")
        else:
            self.login_chip.setText("● 로그인 필요")
            self.login_chip.setStyleSheet("background:#F3F4F6; color:#6B7280;")
            self.btn_login.setText("네이버 로그인")

    def _refresh_everything(self):
        """[🔄 새로고침]: 깨비 프로그램 전체를 껐다가 바로 다시 켠다(멈추거나 꼬인 게 확실히 풀리게).

        전엔 하던 일만 정리했는데, 꼬인 경우엔 풀리지 않고 브라우저도 다시 안 열리기도 했다.
        다시 켜지면 같은 작업을 고르고, 분석 중이었다면 로그인을 확인한 뒤 멈춘 이웃부터 이어서 한다.
        (기록·검토 대기·승인한 댓글은 모두 저장돼 있어서 그대로)
        """
        e = self.engine
        run_id = self.run_id if self.run_id is not None else e.run_id
        autostart = bool(e.pipeline_on and not e.paused)
        if any(k for k in list(e._draft_pages) if not (e._done_tab and e._done_tab["visit_id"] == k)):
            r = QMessageBox.question(
                self, "새로고침", "지금 열려 있는 댓글 창이 있어요. 새로고침하면 브라우저도 닫혔다가 다시 열려요.\n"
                "(써 둔 댓글은 저장돼 있어서 다시 써 넣을 수 있어요) 새로고침할까요?")
            if r != QMessageBox.Yes:
                return
        self._append_log("🔄 깨비를 다시 켜는 중이에요… 잠깐만요! 하던 작업은 그대로 이어서 할게요.")
        self.btn_refresh.setEnabled(False)
        QApplication.processEvents()
        restart_program(run_id, autostart, self.store.get().demo_mode, engine=e, remote=self.remote, tray=self.tray)

    def resume_after_restart(self, run_id: int | None, autostart: bool):
        """[🔄 새로고침]으로 다시 켜졌을 때: 같은 작업을 고르고, 분석 중이었으면 이어서 한다."""
        if run_id is not None and self.db.get_run(run_id) is not None:
            self._reload_runs(select_id=run_id)
        self._append_log("🔄 깨비를 다시 켰어요." + (" 로그인을 확인하고 하던 분석을 이어서 할게요." if autostart else ""))
        if not autostart or self.run_id is None:
            return
        run = self.db.get_run(self.run_id)
        if run is not None and run["is_test"] == MODE_DEMO:
            QTimer.singleShot(300, self._start)
            return
        self._resume_pending = True
        self.engine.submit("login")  # 브라우저를 다시 열고 로그인 상태를 확인(되어 있으면 바로 이어서 분석)

    def _on_state(self, st: str):
        running, paused = st == "running", st == "paused"
        self.btn_start.setEnabled(st == "idle")
        self.btn_pause.setEnabled(running)
        self.btn_resume.setEnabled(paused)
        self.btn_stop.setEnabled(running or paused)
        self.btn_collect.setEnabled(st == "idle")
        self.cb_demo.setEnabled(st == "idle")
        self.state_label.setText({"idle": "준비됨", "running": "🟢 분석 진행 중", "paused": "🟡 일시정지됨"}[st])

    def _on_collect_done(self, run_id: int):
        self._reload_runs(select_id=run_id)
        st = self.db.stats(run_id)
        if st["waiting"]:
            self._append_log(f"대기 중인 이웃 {st['waiting']}명 — [작업 시작]을 누르면 최신 글 분석과 AI 댓글 생성을 시작해요.")

    def _on_visit_changed(self, vid: int):
        """분석 중엔 변경 신호가 아주 자주 와서, 잠깐(0.15초) 모았다가 한 번에 화면을 고친다(버벅임 방지)."""
        self._cloud_dirty = True
        if self.run_id is None:
            return
        self._changed_vids.add(vid)
        if not self._refresh_timer.isActive():
            self._refresh_timer.start()

    def _flush_changes(self):
        vids, self._changed_vids = self._changed_vids, set()
        if self.run_id is None:
            return
        was = self.current.status if self.current else None
        self._refresh_run()
        cur = self.db.get_visit(self.current.id) if self.current else None
        if cur is not None and cur.id in vids and was in ("review", "approved") and cur.status in ("done", "skipped"):
            if was == "approved" and cur.status == "done":
                # 내가 댓글을 등록해서 끝남(그 탭은 엔진이 이미 닫음). 다음 이웃은 저절로 열지 않고
                # 완료 화면에 [▶ 다음 블로그 열기]를 보여 줌 → 사용자가 누를 때 연다
                self._show_visit(cur)
            else:
                self._select_next_review()  # 건너뛴 경우: 다음 '검토 대기' 이웃을 골라 보여 주기만
            return
        # 새 '검토 대기' 이웃이 생기면 목록에서 골라 보여 주기만 한다(브라우저엔 절대 안 엶 →
        # [승인하고 등록하러 가기] 또는 [▶ 다음 블로그 열기]를 눌러야 열림).
        # 답방을 막 마친 완료 화면, [다시 분석]하려고 고른 '오류' 이웃은 그대로 둔다.
        if self.current is not None and self.current.status == "done":
            self._show_visit(self.db.get_visit(self.current.id))  # 남은 수만 새로
            return
        idle = self.current is None or self.current.status in ("skipped", "pending")
        if idle:
            for vid in vids:
                v = self.db.get_visit(vid)
                if v is not None and v.run_id == self.run_id and v.status == "review":
                    self._select_next_review()
                    break

    def _on_table_select(self):
        rows = self.table.selectionModel().selectedRows()
        if not rows:
            return
        vid = self.table.item(rows[0].row(), 0).data(Qt.UserRole)
        self._shown_sig = None
        self._show_visit(self.db.get_visit(vid))

    def _update_usage(self):
        s = self.store.get()
        u = self.db.usage_summary()
        t, m = u["today"], u["month"]
        model = dict(MODEL_CHOICES).get(s.model, s.model)
        self.usage_label.setText(
            f"<b>AI 사용량</b> · {model.split(' (')[0]}<br>"
            f"오늘 {t['calls']}회 · ${t['cost']:.3f} (약 {t['cost'] * s.usd_krw:,.0f}원)<br>"
            f"이번 달 ${m['cost']:.3f} (약 {m['cost'] * s.usd_krw:,.0f}원)"
        )

    # ================================================================ 상세 패널
    def _show_visit(self, v: Visit | None):
        self.current = v
        # 고르기만 해서는 브라우저에 아무것도 열지 않는다: [승인하고 등록하러 가기]를 눌러야 그 이웃 댓글 창이 열림
        has = v is not None
        for b in (self.btn_blog, self.btn_regen, self.btn_copy, self.btn_open_post, self.btn_skip,
                  self.btn_approve, self.btn_verify, self.btn_manual, self.btn_requeue,
                  self.btn_refill, self.btn_unapprove, self.btn_next):
            b.setEnabled(False)
        self.btn_next.setVisible(False)
        self.btn_manual.setVisible(False)
        self.btn_refill.setVisible(False)
        self.btn_unapprove.setVisible(False)
        self.btn_requeue.setVisible(False)
        if not has:
            self.lbl_neighbor.setText("왼쪽 목록에서 이웃을 선택해 주세요")
            self.lbl_status.setText("")
            self.lbl_status.setStyleSheet("")
            self.lbl_reason.setText("")
            self.btn_post_link.setText("-")
            self.body_view.setPlainText("")
            for c in self.cands:
                c.edit.setPlainText("")
                c.warn.setText("")
            self.guide.setText("💡 [작업 시작]을 누르면 이웃의 최신 글을 하나씩 천천히 분석하고 AI 댓글을 만들어요. "
                               "'검토 대기' 항목을 골라 댓글을 고른 뒤 승인해 주세요.")
            self._shown_sig = None
            return

        self.lbl_neighbor.setText(f"{v.nickname or '(이름 없음)'}  ·  {'' if v.blog_id.startswith('?') else v.blog_id}")
        color = style.STATUS_COLORS.get(v.status, "#999")
        self.lbl_status.setText(v.status_label)
        self.lbl_status.setStyleSheet(f"background:{color}; color:white;")
        reason = v.error_reason or ""
        if v.status == "done":
            how = {"auto": "자동 확인", "user": "직접 확인", "test": "테스트(실제 미등록)"}.get(v.verify_method or "", "")
            reason = f"완료 일시 {(v.completed_at or '').replace('T', ' ')} · {how}"
        self.lbl_reason.setText(reason)
        self.btn_post_link.setText(v.target_title or "(아직 분석 전이에요)")
        body = v.target_body or ("" if v.status != "done" else "(완료된 항목은 개인정보 보호를 위해 본문을 저장하지 않아요)")
        if body != self.body_view.toPlainText():  # 같은 내용이면 다시 그리지 않음(스크롤 유지·버벅임 방지)
            self.body_view.setPlainText(body)

        sig = (v.id, json.dumps(v.candidates, ensure_ascii=False), v.status, v.comment_text)
        if sig != self._shown_sig:
            self._shown_sig = sig
            texts = [c.get("text", "") for c in v.candidates] + ["", ""]
            warns = [c.get("warnings", []) for c in v.candidates] + [[], []]
            if v.status in ("approved", "done") and v.comment_text:
                texts = [v.comment_text, ""]
                warns = [[], []]
            for i, c in enumerate(self.cands):
                c.edit.setPlainText(texts[i])
                c.warn.setText(("⚠ " + " / ".join(warns[i])) if warns[i] else "")
            self.cands[0].radio.setChecked(True)
            self._on_cand_selected(0)

        busy = v.status in ("analyzing", "generating")
        editable = v.status in ("review", "error") and bool(v.candidates)
        for c in self.cands:
            c.edit.setReadOnly(not editable)
        self.btn_blog.setEnabled(not v.blog_id.startswith("?"))
        self.btn_open_post.setEnabled(bool(v.target_url))
        self.btn_post_link.setEnabled(bool(v.target_url))
        self.btn_copy.setEnabled(bool(v.candidates) or bool(v.comment_text))
        self.btn_regen.setEnabled(v.status in ("review", "error") and bool(v.target_body))
        self.btn_skip.setEnabled(v.status in ("pending", "review", "error", "approved", "analyzing", "generating"))
        self.btn_approve.setEnabled(v.status == "review" and bool(v.candidates))
        self.btn_verify.setEnabled(v.status == "approved")
        if v.status in ("skipped", "error") and not v.blog_id.startswith("?"):
            self.btn_requeue.setVisible(True)
            self.btn_requeue.setEnabled(True)
        left = self._next_review_id(v.id)
        if v.status == "approved":
            self.btn_approve.setVisible(False)
            for b in (self.btn_refill, self.btn_unapprove):
                b.setVisible(True)
                b.setEnabled(True)
        elif v.status in ("done", "skipped"):
            # 답방을 마친(또는 건너뛴) 이웃: 다음 이웃은 사용자가 이 버튼을 눌러야 열린다
            self.btn_approve.setVisible(False)
            self.btn_next.setVisible(True)
            n = self._review_left()
            self.btn_next.setEnabled(left is not None)
            self.btn_next.setText(f"▶ 다음 블로그 열기 (남은 {n}명)" if n else "▶ 다음 블로그 열기")
        else:
            self.btn_approve.setVisible(True)

        run = self.db.get_run(v.run_id)
        mode = run["is_test"] if run else MODE_REAL
        if busy:
            g = "⏳ 분석 중이에요. 잠시만 기다려 주세요."
        elif v.status == "review":
            g = ("📝 AI 댓글을 확인하고 필요하면 직접 고친 뒤 [승인하고 등록하러 가기]를 눌러 주세요.\n"
                 + ("테스트 모드라 승인해도 실제 등록하지 않고 기록만 남겨요." if mode == MODE_TEST else
                    "누르면 브라우저에 이 이웃 글의 댓글 창이 열리고 입력칸에 댓글이 바로 써져요. 확인 후 [등록]만 직접 눌러 주세요."))
        elif v.status == "approved":
            g = ("1) 브라우저 댓글 칸에 미리 써 둔 내용을 확인하고 (비어 있으면 [✍ 다시 써 넣기], 내용을 고치려면 [↩ 승인 취소])\n"
                 "2) 빨간 테두리 [등록] 버튼을 직접 클릭\n"
                 "3) 등록되면 자동으로 확인해서 답방 완료로 기록하고, 브라우저 창 위쪽에 [▶ 다음 블로그로] 버튼을 띄워요. 누르면 다음 이웃 블로그가 열려요.\n"
                 "자동 확인이 늦으면 [✅ 등록했어요]를 누르면 바로 답방 완료로 기록돼요. 등록 안 하고 둔 이웃은 10분쯤 뒤 '검토 대기'로 돌아와요.")
        elif v.status == "done":
            g = ("🎉 답방 완료! 브라우저 창 위쪽의 [▶ 다음 블로그로] (또는 여기 [▶ 다음 블로그 열기])를 누르면 "
                 "다음 '검토 대기' 이웃 블로그가 열리고 댓글 칸에 AI 댓글이 써져요."
                 if left is not None else "🎉 답방 완료! 다음 '검토 대기' 이웃이 아직 없어요. 분석이 끝나면 [▶ 다음 블로그 열기]가 켜져요.")
        elif v.status == "pending":
            g = "대기 중이에요. [작업 시작]을 누르면 순서대로 분석해요."
        elif v.status == "skipped":
            g = "건너뛴 이웃이에요. 사유를 확인하고, 필요하면 [다시 분석]을 눌러 주세요. 다음 이웃은 [▶ 다음 블로그 열기]로 열 수 있어요."
        else:
            g = "오류가 발생했어요. [다시 생성] 또는 [다시 분석]을 시도하거나 건너뛰어 주세요."
        self.guide.setText(g)

    def _on_cand_selected(self, idx: int):
        for i, c in enumerate(self.cands):
            c.set_selected(i == idx)

    def _selected_text(self) -> str:
        idx = max(0, self.cand_group.checkedId())
        return self.cands[idx].edit.toPlainText().strip()

    # ================================================================ 버튼 동작
    def _open_settings(self, tab: int):
        dlg = SettingsDialog(self.store, self.db, self, tab)
        if dlg.exec():
            self._append_log("설정을 저장했어요.")
        self._update_usage()

    def _collect(self):
        url = self.url_edit.text().strip()
        if not url:
            QMessageBox.information(self, "게시글 주소", "댓글을 받은 내 블로그 게시글 주소를 입력해 주세요.")
            return
        if not urls.parse_post_url(url) and "naver.me" not in url:
            QMessageBox.warning(self, "주소 확인", "네이버 블로그 게시글 주소가 아닌 것 같아요.\n예) https://blog.naver.com/내아이디/223123456789")
            return
        self.engine.submit("collect", url)

    def _add_manual(self):
        s = self.store.get()
        if self.run_id is None:
            url = self.url_edit.text().strip()
            parsed = urls.parse_post_url(url)
            if not parsed:
                QMessageBox.information(self, "이웃 직접 추가", "먼저 내 게시글 주소를 입력해 주세요. 그 게시글의 작업 목록에 이웃이 추가돼요.")
                return
            mode = MODE_DEMO if s.demo_mode else (MODE_TEST if s.test_mode else MODE_REAL)
            self.run_id = self.db.get_or_create_run(urls.canonical_post_url(*parsed), self.engine.my_blog_id or parsed[0], mode)
        dlg = AddNeighborsDialog(self)
        if not dlg.exec():
            return
        n = 0
        for bid in dlg.blog_ids():
            if bid == self.engine.my_blog_id:
                continue
            if self.db.add_visit(self.run_id, bid, bid, urls.blog_home_url(bid)):
                n += 1
        self._append_log(f"이웃 {n}명을 직접 추가했어요.")
        self._reload_runs(select_id=self.run_id)

    def _start(self):
        if self.run_id is None:
            QMessageBox.information(self, "작업 시작", "먼저 [댓글 작성자 불러오기]로 이웃 목록을 만들어 주세요.")
            return
        err = self.engine.start_pipeline(self.run_id)
        if err:
            QMessageBox.warning(self, "작업을 시작할 수 없어요", err)

    def _open_in_browser(self, url: str):
        self.engine.submit("open", url)

    def _open_post(self):
        if self.current and self.current.target_url:
            self._open_in_browser(self.current.target_url)

    def _copy(self):
        if not self.current:
            return
        text = self.current.comment_text if self.current.status in ("approved", "done") else self._selected_text()
        if text:
            QGuiApplication.clipboard().setText(text)
            self._append_log("댓글을 클립보드에 복사했어요.")

    def _regen(self):
        if not self.current:
            return
        err = self.engine.regenerate(self.current.id)
        if err:
            QMessageBox.information(self, "다시 생성", err)
        else:
            self._shown_sig = None
            self._append_log(f"{self.current.nickname}님 댓글을 다시 생성하는 중이에요…")

    def _skip(self):
        if not self.current:
            return
        was_open = self.current.status == "approved"
        if self.current.status in ("analyzing", "generating"):
            # 분석·생성 도중에도 바로 끊고 다음 이웃으로(분석 중이면 보통 1초 안에 넘어감)
            self.engine.request_skip(self.current.id)
        self.db.update_visit(self.current.id, status="skipped", error_reason="사용자가 건너뜀", target_body=None)
        if was_open:
            self.engine.submit("close_draft", self.current.id)  # 열려 있던 그 이웃 댓글 탭도 닫기
        self._append_log(f"{self.current.nickname}님을 건너뛰었어요.")
        self._select_next_review()

    def _requeue(self):
        if not self.current:
            return
        self.db.update_visit(self.current.id, status="pending", error_reason=None, candidates=None)
        self._append_log(f"{self.current.nickname}님을 다시 분석 대기열에 넣었어요. [작업 시작]을 눌러 주세요.")
        self._refresh_run()

    def _approve(self, auto: bool = False):
        """auto=True: 답방을 끝내고 다음 이웃으로 넘어갈 때 AI 댓글을 자동으로 써 두기(확인 창 없이)."""
        v = self.current
        if not v or v.status != "review":
            return
        text = self._selected_text()
        if not text:
            if not auto:
                QMessageBox.information(self, "승인", "등록할 댓글 내용이 비어 있어요.")
            return
        s = self.store.get()
        run = self.db.get_run(v.run_id)
        if auto and (run is None or run["is_test"] == MODE_TEST):
            return  # 테스트 모드는 승인 = 완료라서 자동으로 줄줄이 넘어가지 않게
        chk = check_comment(text, self.db.recent_comments(s.recent_compare_count), s.similarity_threshold)
        if auto:
            if chk.hard:
                self._append_log(f"{v.nickname}님 댓글에 확인할 점이 있어서 자동으로 써 두지 않았어요: "
                                 + " / ".join(chk.hard) + " → 내용을 보고 [승인]을 눌러 주세요.")
                return
            if run["is_test"] == MODE_REAL and self.db.approvals_today() >= s.daily_comment_limit:
                self._append_log(f"오늘 승인 한도({s.daily_comment_limit}개)에 도달해서 자동으로 써 두지 않았어요.")
                return
            if run["is_test"] == MODE_REAL and self.db.target_already_done(v.target_url, exclude_visit=v.id):
                self._append_log(f"{v.nickname}님 글은 이미 답방한 글이라 자동으로 써 두지 않았어요.")
                return
        if text.startswith("[모의]") and not auto:
            chk.hard.append("모의 댓글이에요(실제 AI 아님)")
        if chk.hard:
            r = QMessageBox.question(self, "규칙 확인", "아래 항목이 감지됐어요. 그래도 승인할까요?\n\n- " + "\n- ".join(chk.hard))
            if r != QMessageBox.Yes:
                return
        run = self.db.get_run(v.run_id)
        mode = run["is_test"]
        if mode == MODE_TEST:
            self.db.update_visit(v.id, status="done", comment_text=text, approved_at=now(), completed_at=now(),
                                 verify_method="test", target_body=None)
            self._append_log(f"[테스트] {v.nickname}님 댓글을 승인했어요(실제 등록 안 함, 기록만 저장).")
            self._select_next_review()
            return
        wait_sec = 0
        if mode == MODE_REAL:
            if self.db.approvals_today() >= s.daily_comment_limit:
                if auto:
                    return
                QMessageBox.warning(self, "하루 한도", f"오늘 승인 한도({s.daily_comment_limit}개)에 도달했어요.\n스팸으로 보이지 않도록 내일 이어서 해 주세요. (설정에서 변경 가능)")
                return
            last = self.db.last_approval_time()
            if last is not None:
                from datetime import datetime

                gap = (datetime.now() - last).total_seconds()
                if gap < s.min_comment_interval_sec:
                    # 다시 누르게 하지 않고, 남은 시간만큼 기다렸다가 알아서 댓글 창을 연다
                    wait_sec = int(s.min_comment_interval_sec - gap) + 1
        if self.db.target_already_done(v.target_url, exclude_visit=v.id) and mode == MODE_REAL:
            if not auto:
                QMessageBox.warning(self, "중복 방지", "이미 답방(댓글) 처리한 게시글이에요. 건너뛰기를 권장해요.")
            return
        self.db.update_visit(v.id, status="approved", comment_text=text, approved_at=now())
        QGuiApplication.clipboard().setText(text)
        who = (f"다음 이웃 {v.nickname}님 블로그를 열고 AI 댓글을" if auto
               else f"{v.nickname}님 댓글을 승인했어요. 블로그를 열고 댓글 칸에")
        _allow_browser_to_front()
        # 바로 써 두고, 스팸 방지 간격이 남았으면 그 시간 동안만 브라우저의 [등록] 버튼을 잠가 둔다
        self.engine.submit("draft", v.id, wait_sec)
        self._append_log(f"{who} 바로 써 둘게요(복사도 해 뒀어요)."
                         + (f" 스팸 방지로 {wait_sec}초 동안은 [등록]이 잠겨 있어요." if wait_sec else "")
                         + (" 고치려면 [↩ 승인 취소]를 눌러 주세요." if auto else ""))
        self._shown_sig = None
        self._refresh_run()
        if not self._guide_shown and not auto:
            self._guide_shown = True
            QMessageBox.information(
                self, "등록 안내",
                "브라우저에 이웃 글의 댓글 창을 열고, 입력칸에 댓글을 미리 써 둘게요.\n\n"
                "1) 브라우저에서 내용을 한 번 확인하고\n2) 빨간 테두리가 있는 [등록] 버튼을 직접 눌러 주세요.\n\n"
                "등록되면 프로그램이 알아서 확인하고 '답방 완료'로 기록해요.\n"
                "그러면 그 브라우저 창 위쪽에 [▶ 다음 블로그로] 버튼이 떠요. 누르면 그 탭은 닫히고\n"
                "다음 이웃 블로그가 열리면서 댓글이 써져 있어요.\n"
                "(입력칸에 안 써져 있으면 붙여넣기 Ctrl+V / ⌘+V 를 해 주세요)\n\n"
                "※ 네이버 정책상 [등록] 버튼은 프로그램이 대신 누르지 않아요.",
            )

    def _verify(self):
        if self.current and self.current.status == "approved":
            self.engine.submit("verify", self.current.id)

    def _on_verify_result(self, vid: int, ok: bool, msg: str):
        if ok:
            self._verify_failed.discard(vid)
            self._append_log(msg)
            self._refresh_run()
            cur = self.db.get_visit(self.current.id) if self.current else None
            if cur is not None:
                self._show_visit(cur)  # 완료 화면 → 다음 이웃은 [▶ 다음 블로그 열기]로
        else:
            self._verify_failed.add(vid)
            QMessageBox.information(self, "등록 확인", msg + "\n\n화면에서 직접 확인했다면 [직접 확인했어요]를 눌러도 돼요.")
            if self.current and self.current.id == vid:
                self._shown_sig = None
                self._show_visit(self.db.get_visit(vid))

    def _refill(self):
        v = self.current
        if v and v.status == "approved":
            if v.comment_text:
                QGuiApplication.clipboard().setText(v.comment_text)
            self.engine.submit("draft", v.id)
            self._append_log(f"{v.nickname}님 댓글 칸에 다시 써 넣을게요(복사도 해 뒀어요).")

    def _unapprove(self):
        v = self.current
        if not v or v.status != "approved":
            return
        self.db.update_visit(v.id, status="review", comment_text=None, approved_at=None)
        self._verify_failed.discard(v.id)
        self._append_log(f"{v.nickname}님 승인을 취소했어요. 댓글을 고친 뒤 다시 [승인]을 눌러 주세요. (브라우저 탭은 그대로 다시 써요)")
        self._shown_sig = None
        self._refresh_run()

    def _on_draft_opened(self, vid: int, filled: bool):
        if filled:
            return
        v = self.db.get_visit(vid)
        if v and v.comment_text:
            QGuiApplication.clipboard().setText(v.comment_text)
            self._append_log(f"⚠ {v.nickname}님 댓글 칸에 자동으로 못 써서 댓글을 복사해 뒀어요. "
                             "[✍ 다시 써 넣기]를 누르거나, 브라우저 댓글 칸에 붙여넣기(Ctrl+V) 해 주세요.")

    def _manual_confirm(self):
        """[등록했어요]: 사용자가 직접 등록했다고 알려 주면 확인 창 없이 바로 답방 완료로 기록한다."""
        v = self.db.get_visit(self.current.id) if self.current else None
        if not v or v.status != "approved":
            return
        self.db.update_visit(v.id, status="done", completed_at=now(), verify_method="user", target_body=None)
        self._verify_failed.discard(v.id)
        self.engine.submit("close_draft", v.id)  # 그 이웃 댓글 탭은 닫고
        self._append_log(f"✅ {v.nickname}님 답방 완료로 기록했어요(직접 등록 확인). 다음 이웃은 [▶ 다음 블로그 열기]를 눌러 주세요.")
        self._refresh_run()
        self._show_visit(self.db.get_visit(v.id))

    def _next_review_id(self, after_id: int) -> int | None:
        """이 이웃을 끝낸 뒤 _select_next_review 가 고를 '검토 대기' 이웃(목록 위에서부터)."""
        for i in range(self.table.rowCount()):
            vid = self.table.item(i, 0).data(Qt.UserRole)
            v = next((x for x in self.visits if x.id == vid), None)
            if v and v.id != after_id and v.status == "review" and v.target_log_no:
                return v.id
        return None

    def _review_left(self) -> int:
        return sum(1 for x in self.visits if x.status == "review" and x.target_log_no)

    def _select_next_review(self) -> bool:
        """다음 '검토 대기' 이웃을 목록에서 골라 보여 주기만 한다(브라우저엔 열지 않음)."""
        self._refresh_run()
        for i in range(self.table.rowCount()):
            vid = self.table.item(i, 0).data(Qt.UserRole)
            v = next((x for x in self.visits if x.id == vid), None)
            if v and v.status == "review":
                self._prog_select = True
                try:
                    self.table.selectRow(i)
                finally:
                    self._prog_select = False
                return True
        self._show_visit(self.db.get_visit(self.current.id) if self.current else None)
        return False

    def _select_row_of(self, vid: int) -> bool:
        for i in range(self.table.rowCount()):
            if self.table.item(i, 0).data(Qt.UserRole) == vid:
                self._prog_select = True
                try:
                    self.table.selectRow(i)
                finally:
                    self._prog_select = False
                return True
        return False

    def _open_next(self) -> str:
        """[▶ 다음 블로그 열기]: 다음 '검토 대기' 이웃을 고르고, 그 블로그 댓글 창을 열어 AI 댓글을 써 둔다.

        다음 이웃 댓글에 확인할 점이 있어서(비슷한 댓글 등) 자동으로 못 써 두면, 멈추지 않고 그다음 이웃으로 넘어간다
        (그 이웃은 '검토 대기'로 남아서 깨비에서 보고 직접 승인하면 돼요). 바로 열지 못하면 그 이유를 돌려준다.
        """
        self._refresh_run()
        held = []
        for _ in range(50):
            vid = next((x.id for x in self._rows_in_order() if x.status == "review" and x.target_log_no
                        and x.id not in held), None)
            if vid is None:
                break
            self._select_row_of(vid)
            if not self.current or self.current.id != vid:
                self._show_visit(self.db.get_visit(vid))
            run = self.db.get_run(self.current.run_id)
            if run is None or run["is_test"] == MODE_TEST:
                return "테스트 모드라 블로그를 열지 않아요. 깨비 프로그램에서 확인해 주세요."
            s = self.store.get()
            if run["is_test"] == MODE_REAL and self.db.approvals_today() >= s.daily_comment_limit:
                msg = f"오늘 승인 한도({s.daily_comment_limit}개)에 도달했어요. 스팸으로 보이지 않게 내일 이어서 해 주세요."
                self._append_log(msg)
                return msg
            self._approve(auto=True)
            v = self.db.get_visit(vid)
            if v is not None and v.status == "approved":
                return ""
            held.append(vid)
        if held:
            names = ", ".join(f"{self.db.get_visit(x).nickname}님" for x in held[:3]) + (" 등" if len(held) > 3 else "")
            msg = f"{names} 댓글은 확인할 점이 있어서 자동으로 열지 않았어요. 깨비 프로그램에서 보고 [승인]을 눌러 주세요."
        else:
            msg = "다음 '검토 대기' 이웃이 아직 없어요. 분석이 끝나면 다시 눌러 주세요."
            self._select_next_review()
        self._append_log(msg)
        return msg

    def _rows_in_order(self) -> list:
        """목록에 보이는 순서대로의 이웃들."""
        out = []
        for i in range(self.table.rowCount()):
            vid = self.table.item(i, 0).data(Qt.UserRole)
            v = next((x for x in self.visits if x.id == vid), None)
            if v is not None:
                out.append(v)
        return out

    def _open_next_from_browser(self):
        """브라우저 댓글 창의 [▶ 다음 블로그로]를 눌렀을 때."""
        msg = self._open_next()
        if msg:
            self.engine.submit("done_note", msg)

    def _cloud_tick(self, force: bool = False) -> str | None:
        """기록 사본(보기 전용 PDF) 저장. 저장한 파일 경로를 돌려준다(끔·저장 안 함이면 None)."""
        d = self.store.get().cloud_copy_dir
        if not d:
            return None
        if not force and (not self._cloud_dirty or time.time() - self._cloud_last < 60):
            return None
        from .. import cloud_copy

        self._cloud_last = time.time()
        try:
            p = cloud_copy.save_copy(self.db, d)
        except Exception as e:  # noqa: BLE001
            log.warning("cloud copy failed: %s", e)
            if force or time.time() - self._cloud_err_at > 1800:
                self._cloud_err_at = time.time()
                self._append_log(f"⚠ 휴대폰용 기록 사본을 저장하지 못했어요({type(e).__name__}). "
                                 "[📱 휴대폰으로 하기]에서 저장할 폴더를 다시 골라 주세요.")
            if force:
                raise
            return None
        self._cloud_dirty = False
        self.cloud_saved_at = time.time()
        return str(p)

    # ================================================================ 서버판 자동 연동
    SYNC_EVERY = 20

    def sync_now(self):
        self._sync_tick(force=True)

    def _sync_tick(self, force: bool = False):
        res, self._sync_result = self._sync_result, None
        if res is not None:
            self._sync_done(res)
        s = self.store.get()
        if not (s.server_sync and s.server_url) or self._sync_busy:
            return
        if not force and time.time() - self._sync_last < self.SYNC_EVERY:
            return
        self._sync_last = time.time()
        pw = secrets_store.get_server_password()
        if not pw:
            self.store.update(server_sync=False)
            self.sync_status = "⚠ 서버 비밀번호가 없어서 자동 연동을 껐어요. [📱 휴대폰으로 하기]에서 다시 켜 주세요."
            self._append_log(self.sync_status)
            return
        if self._sync_client is None:
            from ..config import data_dir
            from ..sync import SyncClient

            self._sync_client = SyncClient(self.db, data_dir() / "sync_state.json")
        self._sync_busy = True
        url, client = s.server_url, self._sync_client

        def work():
            try:
                r = client.sync_once(url, pw)
            except Exception as e:  # noqa: BLE001
                log.exception("sync failed")
                r = {"ok": False, "error": f"{type(e).__name__}: {e}"}
            self._sync_result = r
            self._sync_busy = False

        threading.Thread(target=work, daemon=True, name="server-sync").start()

    def _sync_done(self, res: dict):
        t = time.strftime("%H:%M:%S")
        if not res.get("ok"):
            self.sync_status = f"⚠ {t} 연동하지 못했어요: {res.get('error')}"
            if res.get("auth"):
                # 틀린 비밀번호로 계속 시도하면 서버가 접속을 막아요 → 바로 끔
                self.store.update(server_sync=False)
                secrets_store.delete_server_password()
                self.sync_status += "\n서버 비밀번호가 맞지 않아 자동 연동을 껐어요. 다시 켜 주세요."
                self._append_log("⚠ 서버 비밀번호가 맞지 않아 서버 자동 연동을 껐어요. [📱 휴대폰으로 하기]에서 다시 켜 주세요.")
            elif time.time() - self._sync_err_at > 1800:
                self._sync_err_at = time.time()
                self._append_log(f"⚠ 서버와 연동하지 못했어요(잠시 뒤 다시 해요): {res.get('error')}")
            return
        self.sync_status = f"✅ {t} 연동됨 · 보냄 {res.get('sent', 0)} · 받음 {res.get('got', 0)}"
        deleted = set(res.get("deleted_run_ids") or ())
        if not (res.get("got") or res.get("new_runs") or deleted):
            return
        if deleted and self.engine.pipeline_on and self.engine.run_id in deleted:
            self.engine.stop(silent=True)
        if self.run_id in deleted:
            self.run_id = None
            self._reload_runs(select_latest=True)
        else:
            self._reload_runs(select_id=self.run_id)
        self._cloud_dirty = True
        parts = []
        if res.get("got"):
            parts.append(f"이웃 {res['got']}명 갱신")
        if res.get("new_runs"):
            parts.append(f"새 작업 {res['new_runs']}개")
        if deleted:
            parts.append(f"지운 작업 {len(deleted)}개")
        self._append_log("🔄 휴대폰(서버)에서 한 것을 가져왔어요: " + ", ".join(parts))

    def _keep_awake_tick(self):
        """분석·AI 생성이 돌아가는 동안만 윈도우가 PC를 잠자기로 보내지 않게 한다(화면은 꺼져도 됨).
        작업이 끝나거나 멈추면 원래대로 돌려놓는다."""
        e = self.engine
        want = bool((e.pipeline_on and not e.paused) or e._gen_inflight)
        if want != self._awake:
            self._awake = want
            _set_keep_awake(want)

    def _check_stuck(self):
        """엔진이 분석 대신 브라우저로 읽어 주다가 그 이웃의 10초를 넘기고도 3초 넘게 아무 진척이 없으면,
        브라우저가 대답을 안 하는 것(그동안 댓글 창 열기 등이 밀림). 깨비 브라우저만 닫았다가 다시 연다.
        분석 자체는 분석 스레드가 10초 시계대로 이미 다음 이웃으로 넘어가 있다.
        단, 사용자가 댓글을 쓰는 중인 탭이 있으면 그 글이 날아가지 않게 닫지 않고 알려만 준다."""
        e = self.engine
        if not e.pipeline_on or e.paused or e.stuck_for() < 3 or time.time() - self._unstick_at < 30:
            return
        done = e._done_tab["visit_id"] if e._done_tab else None
        if any(k != done for k in list(e._draft_pages)):
            if time.time() - self._stuck_hinted > 300:
                self._stuck_hinted = time.time()
                self._append_log("⚠ 브라우저가 잠깐 멈춰 있어요. 지금 댓글을 등록한 뒤 [🔄 새로고침]을 누르면 바로 풀려요. (분석은 계속 다음 이웃으로 넘어가요)")
            return
        self._unstick_at = time.time()
        import threading

        from ..config import browser_profile_dir
        from ..naver.proc import kill_profile_browsers

        log.info("engine stuck %.1fs in a browser read; restarting the work browser", e.stuck_for())
        self._append_log("🔧 브라우저가 대답을 안 해서 깨비 브라우저만 다시 열게요. (분석은 이미 다음 이웃으로 넘어갔고, 평소 쓰는 브라우저는 그대로예요)")
        prof = browser_profile_dir(demo=self.store.get().demo_mode)
        # 닫는 데 몇 초 걸릴 수 있어서 화면이 굳지 않게 뒤에서
        threading.Thread(target=kill_profile_browsers, args=(prof,), daemon=True).start()

    # ================================================================ 휴대폰 리모컨
    def remote_active(self) -> bool:
        """휴대폰으로 작업 중이면(최근 접속) PC 쪽 자동 탭 열기·자동 써 두기를 쉬어 서로 엉키지 않게."""
        return bool(self.remote and self.remote.active)

    def start_remote(self) -> str | None:
        from ..remote.server import RemoteServer
        from .remote_dialog import ensure_token

        if self.remote and self.remote.running:
            return None
        token = ensure_token(self.store)
        if self.remote_api is None:
            self.remote_api = RemoteApi(self)
        self.remote = RemoteServer(self.remote_api, self.store.get().remote_port, token)
        try:
            port = self.remote.start()
        except OSError as e:
            self.remote = None
            return str(e)
        self.store.update(remote_enabled=True)
        self.btn_phone.setText("📱 휴대폰 연결 켜짐")
        self._append_log(f"📱 휴대폰 리모컨을 켰어요(포트 {port}). [📱 휴대폰 연결 켜짐]에서 QR 을 찍어 주세요.")
        return None

    def stop_remote(self):
        if self.remote:
            self.remote.stop()
        self.remote = None
        self.store.update(remote_enabled=False)
        self.btn_phone.setText("📱 휴대폰으로 하기")
        self._append_log("📱 휴대폰 리모컨을 껐어요.")

    def _autostart_remote(self):
        err = self.start_remote()
        if err:
            self._append_log(f"휴대폰 리모컨을 켜지 못했어요: {err}")

    def _open_remote(self):
        from .remote_dialog import RemoteDialog

        RemoteDialog(self).exec()

    # ================================================================ 트레이(창을 닫아도 계속) · 알림
    def _setup_tray(self):
        """작업 표시줄 오른쪽 아래(트레이)에 깨비 아이콘. 창을 닫으면 여기로 숨고 하던 일은 계속한다."""
        if not QSystemTrayIcon.isSystemTrayAvailable():
            return
        t = QSystemTrayIcon(app_icon(), self)
        t.setToolTip(f"{APP_NAME} — 창을 닫아도 계속 일해요")
        m = QMenu(self)
        a_show = QAction("🏠 깨비 창 열기", m)
        a_show.triggered.connect(self._show_window)
        a_quit = QAction("⏻ 깨비 완전히 끄기", m)
        a_quit.triggered.connect(self._quit_app)
        m.addAction(a_show)
        m.addSeparator()
        m.addAction(a_quit)
        t.setContextMenu(m)
        t.activated.connect(self._on_tray_activated)
        t.messageClicked.connect(self._show_window)
        t.show()
        self.tray = t
        self._tray_menu = m

    def _on_tray_activated(self, reason):
        if reason in (QSystemTrayIcon.ActivationReason.Trigger, QSystemTrayIcon.ActivationReason.DoubleClick):
            self._show_window()

    def _show_window(self):
        if self.isMinimized():
            self.showNormal()
        else:
            self.show()
        self.raise_()
        self.activateWindow()

    def _notify(self, title: str, msg: str):
        """윈도우 알림(오른쪽 아래)으로 알려 준다. 창이 열려 있으면 작업 표시줄 아이콘도 깜빡인다."""
        self._append_log(f"🔔 {msg}")
        if self.tray is not None:
            self.tray.showMessage(title, msg, app_icon(), 10000)
        if self.isVisible():
            QApplication.alert(self, 0)

    def _on_alert(self, title: str, msg: str):
        if not self.isVisible() or self.isMinimized():
            self._notify(f"깨비: {title}", msg.split("\n")[0])
        QMessageBox.warning(self, title, msg)

    def _quit_app(self):
        """트레이 메뉴 [깨비 완전히 끄기]."""
        self._quitting = True
        if self.engine.pipeline_on:
            self._show_window()
        if not self.close():
            self._quitting = False

    # ================================================================ 종료
    def closeEvent(self, e):
        if self.tray is not None and not self._quitting:
            # 창만 숨긴다: 분석·등록 확인·휴대폰 리모컨은 계속 돈다
            e.ignore()
            self.hide()
            if not self._tray_hint_shown:
                self._tray_hint_shown = True
                self.tray.showMessage(
                    APP_NAME, "깨비는 계속 일하고 있어요! 오른쪽 아래 깨비 아이콘을 누르면 창이 다시 열려요. "
                    "완전히 끄려면 아이콘을 오른쪽 클릭 → [깨비 완전히 끄기].", app_icon(), 8000)
            return
        if self.engine.pipeline_on:
            r = QMessageBox.question(self, "종료", "분석 작업이 진행 중이에요. 종료할까요?\n(남은 작업은 다음 실행 때 이어서 할 수 있어요)")
            if r != QMessageBox.Yes:
                e.ignore()
                return
        _set_keep_awake(False)
        if self._cloud_dirty:
            try:
                self._cloud_tick(force=True)  # 끄기 전에 마지막 기록까지 휴대폰용 사본에 남김
            except Exception:
                pass
        if self.remote:
            self.remote.stop()
        self.engine.stop()
        self.engine.shutdown()
        self.engine.wait(8000)
        if self.tray is not None:
            self.tray.hide()
        e.accept()
        QApplication.quit()
