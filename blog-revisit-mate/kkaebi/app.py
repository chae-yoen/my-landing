"""프로그램 시작점."""
from __future__ import annotations

import logging
import sys
from logging.handlers import RotatingFileHandler


def setup_logging():
    from .config import logs_dir

    h = RotatingFileHandler(logs_dir() / "app.log", maxBytes=1_000_000, backupCount=3, encoding="utf-8")
    h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    root.addHandler(h)


def main() -> int:
    if "--selftest" in sys.argv:
        from .selftest import run

        return run()

    from PySide6.QtCore import QLockFile
    from PySide6.QtWidgets import QApplication, QMessageBox

    from .config import APP_NAME, SettingsStore, data_dir, db_path
    from .db import Database
    from .engine import Engine
    from .gui.icon import app_icon
    from .gui.main_window import MainWindow
    from .gui.style import QSS

    setup_logging()
    app = QApplication(sys.argv)
    app.setApplicationName(APP_NAME)
    app.setWindowIcon(app_icon())
    app.setStyleSheet(QSS)
    # 창을 닫아도(작업 표시줄 오른쪽 아래 트레이로 숨음) 프로그램은 계속 돈다. 완전히 끄는 건 트레이 메뉴 [종료]
    app.setQuitOnLastWindowClosed(False)

    # 같은 브라우저 프로필을 두 프로그램이 동시에 쓰지 않도록 1개만 실행
    lock = QLockFile(str(data_dir() / "app.lock"))
    lock.setStaleLockTime(0)
    restarted = "--restarted" in sys.argv  # [🔄 새로고침]으로 다시 켜짐 → 앞 프로그램이 끝나기를 잠깐 기다림
    if not lock.tryLock(25000 if restarted else 100):
        if restarted:
            lock.removeStaleLockFile()
        if not (restarted and lock.tryLock(3000)):
            QMessageBox.information(None, APP_NAME, "프로그램이 이미 실행 중이에요. 작업 표시줄 오른쪽 아래(트레이)의 깨비 아이콘을 확인해 주세요.")
            return 0
    app._kkaebi_lock = lock

    store = SettingsStore()
    db = Database(db_path())
    engine = Engine(db, store)
    engine.start()
    win = MainWindow(db, store, engine)
    win.show()
    if restarted:
        run_id = next((int(a.split("=", 1)[1]) for a in sys.argv if a.startswith("--resume=")
                       and a.split("=", 1)[1].isdigit()), None)
        win.resume_after_restart(run_id, "--autostart" in sys.argv)
    try:
        return app.exec()
    finally:
        db.close()
        lock.unlock()


if __name__ == "__main__":
    sys.exit(main())
