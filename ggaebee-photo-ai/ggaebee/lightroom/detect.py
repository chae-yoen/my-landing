"""이 컴퓨터에 설치된 Lightroom을 찾아 알맞은 연동 방식을 고른다. 읽기만 한다."""

from __future__ import annotations

import os
import plistlib
import re
import subprocess
import sys
from pathlib import Path

CLOUD = "Lightroom"
CLASSIC = "Lightroom Classic"

GUIDE = {
    CLOUD: {
        "method": "보정값이 담긴 전달 폴더를 라이트룸에 추가하는 방식이에요. Adobe가 정식으로 보장한 문서는 찾지 못해서, 아래 테스트 파일로 먼저 확인해 주세요.",
        "steps": [
            "'라이트룸으로 보내기'를 누르면 보정값이 담긴 사본 폴더가 만들어져요.",
            "Lightroom에서 [파일 > 사진 추가]로 그 폴더를 골라요.",
            "사진을 열어 노출·색온도 슬라이더가 움직여 있는지 확인해요.",
            "클라우드 동기화가 끝나면 안드로이드 Lightroom에서 같은 보정이 보여요.",
        ],
        "limits": ["Lightroom Classic용 플러그인(SDK)은 이 버전에서 쓸 수 없어요."],
    },
    CLASSIC: {
        "method": "전달 폴더를 가져오면 보정값이 자동으로 읽혀요. 이미 가져온 사진은 [메타데이터 > 파일에서 메타데이터 읽기]를 써요.",
        "steps": [
            "'라이트룸으로 보내기'를 누르면 보정값이 담긴 사본 폴더가 만들어져요.",
            "라이브러리 모듈에서 [파일 > 사진 및 비디오 가져오기]로 그 폴더를 골라요. 가져올 때 현상 설정 프리셋은 '없음'으로 둬요.",
            "현상 모듈에서 슬라이더가 움직여 있는지 확인해요.",
            "안드로이드에서 보려면 사진을 컬렉션에 넣고 [Lightroom과 동기화]를 켜요.",
        ],
        "limits": ["Classic에서 동기화한 사진은 원본이 아니라 스마트 미리보기로 올라가요."],
    },
}


def _windows() -> list[dict]:
    found = []
    roots = {os.environ.get(k) for k in ("ProgramFiles", "ProgramW6432", "ProgramFiles(x86)")} - {None}
    for root in roots:
        base = Path(root) / "Adobe"
        if not base.is_dir():
            continue
        for d in base.glob("Adobe*Lightroom*"):
            for exe in ("lightroom.exe", "Lightroom.exe", "lightroomcc.exe"):
                if (d / exe).is_file():
                    found.append({"product": CLASSIC if "classic" in d.name.lower() else CLOUD, "path": str(d / exe)})
                    break
    for f in found:
        # 경로를 명령문에 끼워 넣지 않고 환경 변수로 넘긴다
        try:
            r = subprocess.run(
                ["powershell", "-NoProfile", "-Command", "(Get-Item -LiteralPath $env:GGAEBEE_EXE).VersionInfo.ProductVersion"],
                env={**os.environ, "GGAEBEE_EXE": f["path"]}, capture_output=True, text=True, timeout=15,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            f["version"] = _version(r.stdout)
        except (OSError, subprocess.TimeoutExpired):
            f["version"] = None
    return found


def _mac() -> list[dict]:
    found = []
    apps = Path("/Applications")
    for app in [*apps.glob("Adobe Lightroom*/*.app"), *apps.glob("Adobe Lightroom*.app")]:
        if "lightroom" not in app.name.lower():
            continue
        try:
            info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
        except Exception:
            info = {}
        classic = "classic" in str(app).lower()
        found.append({"product": CLASSIC if classic else CLOUD, "path": str(app),
                      "version": _version(info.get("CFBundleShortVersionString", ""))})
    return found


def _version(text: str) -> str | None:
    m = re.search(r"\d+(?:\.\d+)+", text or "")
    return m.group(0) if m else None


def detect() -> dict:
    if sys.platform == "win32":
        apps = _windows()
    elif sys.platform == "darwin":
        apps = _mac()
    else:
        apps = []
    seen, unique = set(), []
    for a in apps:
        if a["path"].lower() not in seen:
            seen.add(a["path"].lower())
            unique.append(a)
    return {"platform": sys.platform, "apps": unique, "supported_platform": sys.platform in ("win32", "darwin"), "guide": GUIDE}
