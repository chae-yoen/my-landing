"""Windows 방화벽: 휴대폰 리모컨 접속 허용.

처음 서버를 열 때 뜨는 'Windows 보안 경고'에서 [취소]를 눌렀거나 '개인 네트워크'만 허용하면,
Windows 가 이 프로그램의 들어오는 연결을 막는 규칙을 만들어 둔다(막는 규칙이 허용보다 우선).
그러면 같은 와이파이·Tailscale 에서도 휴대폰 화면이 열리지 않는다.

여기서는 관리자 권한(사용자가 '예' 한 번)으로
  1) 이 프로그램(exe)에 대해 Windows 가 자동으로 만든 들어오는 규칙을 지우고
  2) 리모컨 포트(8765~8774)만, 집 공유기(같은 네트워크)·Tailscale 주소에서만 들어오도록 허용한다.
인터넷의 다른 주소에서는 여전히 막힌다.
"""
from __future__ import annotations

import base64
import subprocess
import sys

RULE = "Kkaebi Phone Remote"
PORTS = "8765-8774"
REMOTE_ADDR = "LocalSubnet,100.64.0.0/10,fd7a:115c:a1e0::/48"


def supported() -> bool:
    return sys.platform == "win32"


def program_path() -> str | None:
    """설치본(exe)일 때만 그 exe 경로. 파이썬으로 실행 중이면 python.exe 규칙은 건드리지 않는다."""
    return sys.executable if getattr(sys, "frozen", False) else None


def _ps_quote(s: str) -> str:
    return "'" + s.replace("'", "''") + "'"


def build_script(exe: str | None, ports: str = PORTS) -> str:
    lines = [
        "$ErrorActionPreference = 'Continue'",
        f"Remove-NetFirewallRule -DisplayName {_ps_quote(RULE)} -ErrorAction SilentlyContinue",
    ]
    if exe:
        # Windows 가 만든 이 프로그램용 '들어오는' 규칙(막기 포함)을 정리
        lines.append(
            f"Get-NetFirewallApplicationFilter -Program {_ps_quote(exe)} -ErrorAction SilentlyContinue | "
            "Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.Direction -eq 'Inbound' } | "
            "Remove-NetFirewallRule -ErrorAction SilentlyContinue"
        )
    addrs = ",".join(_ps_quote(a) for a in REMOTE_ADDR.split(","))
    new = (f"New-NetFirewallRule -DisplayName {_ps_quote(RULE)} -Direction Inbound -Action Allow -Protocol TCP "
           f"-LocalPort {_ps_quote(ports)} -RemoteAddress {addrs} -Profile Any")
    if exe:
        new += f" -Program {_ps_quote(exe)}"
    lines.append(new + " | Out-Null")
    return "\n".join(lines)


def _encoded(script: str) -> str:
    return base64.b64encode(script.encode("utf-16-le")).decode("ascii")


def request_allow() -> bool:
    """관리자 권한 요청 창(UAC)을 띄워 허용 규칙을 만든다. 창이 떴으면 True."""
    if not supported():
        return False
    import ctypes

    args = f"-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand {_encoded(build_script(program_path()))}"
    r = ctypes.windll.shell32.ShellExecuteW(None, "runas", "powershell.exe", args, None, 0)
    return int(r) > 32


def rule_exists() -> bool | None:
    """허용 규칙이 있는지(관리자 권한 없이 읽기만). 확인 못 하면 None."""
    if not supported():
        return None
    try:
        out = subprocess.run(
            ["powershell.exe", "-NoProfile", "-Command",
             f"@(Get-NetFirewallRule -DisplayName {_ps_quote(RULE)} -ErrorAction SilentlyContinue).Count"],
            capture_output=True, text=True, timeout=15, creationflags=0x08000000,
        )
        return out.stdout.strip().isdigit() and int(out.stdout.strip()) > 0
    except Exception:
        return None


def run_script_directly(exe: str | None) -> int:
    """(설치 확인용) 이미 관리자인 환경에서 같은 스크립트를 바로 실행."""
    p = subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass",
                        "-EncodedCommand", _encoded(build_script(exe))], capture_output=True, timeout=60)
    out = (p.stdout + p.stderr).decode("utf-8", "replace")
    sys.stdout.write(out.encode("ascii", "backslashreplace").decode("ascii"))  # 어떤 콘솔에서도 깨지지 않게
    return p.returncode
