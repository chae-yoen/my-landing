"""프로그램이 멈췄을 때 [새로고침]용: 깨비 전용 브라우저 창만 강제로 닫는다.

깨비는 자기만의 브라우저 프로필 폴더로 브라우저를 띄우므로, 그 폴더를 쓰는 프로세스만 골라 닫는다.
평소에 쓰는 Edge/Chrome 창은 건드리지 않는다. 로그인 정보는 프로필 폴더에 그대로 남는다.
"""
from __future__ import annotations

import logging
import subprocess
import sys
from pathlib import Path

log = logging.getLogger(__name__)


def kill_profile_browsers(profile: Path) -> bool:
    p = str(profile)
    try:
        if sys.platform == "win32":
            q = p.replace("'", "''")
            ps = (f"$p='{q}'; Get-CimInstance Win32_Process | "
                  "Where-Object { $_.CommandLine -and $_.CommandLine.Contains($p) } | "
                  "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }")
            subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps],
                           capture_output=True, timeout=30, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        else:
            subprocess.run(["pkill", "-f", p], capture_output=True, timeout=15)
        return True
    except Exception as e:  # noqa: BLE001
        log.warning("kill browser failed: %s", e)
        return False
