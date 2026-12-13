"""프로그램이 멈췄을 때 [새로고침]용: 깨비 전용 브라우저 창만 강제로 닫는다.

깨비는 자기만의 브라우저 프로필 폴더로 브라우저를 띄우므로, 그 폴더를 쓰는 프로세스만 골라 닫는다.
평소에 쓰는 Edge/Chrome 창은 건드리지 않는다. 로그인 정보는 프로필 폴더에 그대로 남는다.
"""
from __future__ import annotations

import logging
import os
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
                  "Where-Object { $_.ProcessId -ne $PID -and $_.Name -match '^(msedge|chrome|chromium)\\.exe$' "
                  "-and $_.CommandLine -and $_.CommandLine.Contains($p) } | "
                  "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }")
            subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps],
                           capture_output=True, timeout=30, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        else:
            # 브라우저 프로그램만(이 명령 자신이나 다른 프로그램은 제외)
            out = subprocess.run(["pgrep", "-f", p], capture_output=True, text=True, timeout=15).stdout.split()
            me = {str(os.getpid()), str(os.getppid())}
            for pid in out:
                if pid in me:
                    continue
                try:
                    name = subprocess.run(["ps", "-o", "comm=", "-p", pid], capture_output=True, text=True,
                                          timeout=5).stdout.strip().lower()
                except Exception:  # noqa: BLE001
                    name = ""
                if any(k in name for k in ("chrom", "edge", "headless")):
                    try:
                        os.kill(int(pid), 9)
                    except (OSError, ValueError):
                        pass
        return True
    except Exception as e:  # noqa: BLE001
        log.warning("kill browser failed: %s", e)
        return False
