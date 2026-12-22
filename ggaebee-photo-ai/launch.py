"""설치와 실행을 맡는다. run.bat(윈도우)과 run.sh/run.command(맥·리눅스)가 부른다.

부품은 이 폴더가 아니라 사용자 폴더의 .ggaebee에 설치한다. 바탕 화면이나 OneDrive처럼
경로가 긴 곳에 두면 윈도우의 260자 제한을 넘어 설치가 실패하기 때문이다.
"""

import os
import shutil
import subprocess
import sys
import venv
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENV = Path.home() / ".ggaebee" / "venv"
PYTHON = ENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
STAMP = ENV / "installed.txt"


def works() -> bool:
    if not PYTHON.exists():
        return False
    # 예전에 쓰던 Python을 지웠거나 설치가 중간에 끊겼으면 새로 만든다
    return subprocess.run([str(PYTHON), "-m", "pip", "--version"], capture_output=True).returncode == 0


def prepare() -> None:
    need = (HERE / "requirements.txt").read_bytes()
    if works():
        if STAMP.exists() and STAMP.read_bytes() == need:
            return
    else:
        print("[1/2] 실행 환경을 만드는 중이에요.", flush=True)
        if ENV.exists():
            shutil.rmtree(ENV)
        venv.create(ENV, with_pip=True)
    print("[2/2] 필요한 부품을 설치하는 중이에요. 처음 한 번만 몇 분 걸려요.", flush=True)
    r = subprocess.run([str(PYTHON), "-m", "pip", "install", "--disable-pip-version-check", "--progress-bar", "off",
                        "--quiet", "-r", str(HERE / "requirements.txt")])
    if r.returncode:
        raise RuntimeError("부품을 설치하지 못했어요. 인터넷 연결을 확인하고 다시 실행해 주세요.")
    STAMP.write_bytes(need)


def main() -> int:
    try:
        prepare()
    except KeyboardInterrupt:
        return 1
    except (OSError, RuntimeError, subprocess.CalledProcessError) as e:
        print(f"\n설치 중 문제가 생겼어요: {e}\n이 창 전체를 캡처해서 보내 주세요.")
        return 1
    try:
        return subprocess.run([str(PYTHON), "-m", "ggaebee", *sys.argv[1:]], cwd=HERE).returncode
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    sys.exit(main())
