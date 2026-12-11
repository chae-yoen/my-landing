# -*- mode: python ; coding: utf-8 -*-
# PyInstaller 빌드 설정:  pyinstaller --noconfirm packaging/kkaebi.spec  (blog-revisit-mate 폴더에서 실행)
import sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_all

ROOT = Path(SPECPATH).parent
APP = "깨비의블로그답방메이트"

datas = [(str(ROOT / "kkaebi" / "naver" / "selectors.json"), "kkaebi/naver")]
binaries = []
hiddenimports = ["keyring.backends.Windows", "keyring.backends.macOS", "keyring.backends.SecretService",
                 "qrcode", "kkaebi.remote.server", "kkaebi.remote.page", "kkaebi.gui.remote_dialog", "kkaebi.gui.remote_api"]
for pkg in ("playwright",):
    d, b, h = collect_all(pkg)
    datas += d
    binaries += b
    hiddenimports += h

icon = ROOT / "assets" / ("icon.ico" if sys.platform == "win32" else "icon.png")

a = Analysis(
    [str(ROOT / "run_app.py")],
    pathex=[str(ROOT)],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    excludes=["tkinter", "pytest", "numpy", "PIL", "lxml", "matplotlib", "pandas", "PySide6.QtWebEngineCore", "PySide6.Qt3DCore", "PySide6.QtQuick"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name=APP,
    console=False,
    icon=str(icon) if icon.exists() else None,
)
coll = COLLECT(exe, a.binaries, a.datas, name=APP)

if sys.platform == "darwin":
    app = BUNDLE(
        coll,
        name=f"{APP}.app",
        icon=None,
        bundle_identifier="com.kkaebi.blogmate",
        info_plist={"CFBundleDisplayName": "깨비의 블로그 답방 메이트", "NSHighResolutionCapable": True},
    )
