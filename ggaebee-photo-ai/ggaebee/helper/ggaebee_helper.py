"""깨비 PC 도우미: 내 깨비 서버가 만든 라이트룸 전달 폴더를 이 PC로 받아 둔다.

파이썬 기본 기능만 쓴다. 서버에 보내는 것은 '다 받았다'는 표시와 받은 폴더 주소뿐이고,
이 PC의 다른 파일은 읽거나 보내지 않는다. 사진과 .xmp가 아닌 파일은 받지 않는다.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path, PurePosixPath
from urllib.parse import quote, urlsplit

VERSION = "1"
HOME = Path.home() / ".ggaebee" / "helper"
EVERY = 10
PORT = 47653        # 두 번 켜지지 않게 막는 용도. 밖에서는 접속할 수 없다
RUN_KEY, RUN_NAME = r"Software\Microsoft\Windows\CurrentVersion\Run", "GGAEBEE Helper"
ALLOWED = set(".jpg .jpeg .png .tif .tiff .dng .xmp .cr2 .cr3 .nef .nrw .arw .srf .sr2 .raf .rw2 .orf .pef .srw .rwl .3fr .erf .kdc .mrw .x3f .iiq .raw".split())


class Stop(Exception):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):        # 열쇠가 다른 서버로 따라가지 않게 한다
        return None


_open = urllib.request.build_opener(NoRedirect).open


def log(text: str) -> None:
    HOME.mkdir(parents=True, exist_ok=True)
    f = HOME / "helper.log"
    if f.exists() and f.stat().st_size > 200_000:
        f.replace(HOME / "helper.old.log")
    with open(f, "a", encoding="utf-8") as fp:
        fp.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {text}\n")


def pictures() -> Path:
    """사진 폴더. OneDrive가 옮겨 놓았으면 옮긴 곳을 따라간다."""
    if sys.platform == "win32":
        try:
            import winreg

            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders") as k:
                p = Path(os.path.expandvars(winreg.QueryValueEx(k, "My Pictures")[0]))
            if p.is_dir():
                return p
        except OSError:
            pass
    p = Path.home() / "Pictures"
    return p if p.is_dir() else Path.home()


def load_config(folder: Path) -> dict:
    c = json.loads((folder / "config.json").read_text(encoding="utf-8"))
    u = urlsplit(c["server"])
    if u.scheme != "https" and u.hostname != "127.0.0.1":
        raise ValueError("server address must start with https://")
    return c


def call(cfg: dict, path: str, body: dict | None = None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(cfg["server"] + path, data, {"Authorization": "Bearer " + cfg["token"], "Content-Type": "application/json", "User-Agent": "ggaebee-helper/" + VERSION})
    try:
        return _open(req, timeout=60)
    except urllib.error.HTTPError as e:
        if e.code == 401:
            raise Stop("서버에서 이 PC의 연결을 끊었어요. 화면에서 PC 도우미를 새로 받아 주세요.") from e
        raise


def safe_parts(rel: str) -> list[str]:
    """서버가 보낸 이름이 받는 폴더 밖을 가리키지 못하게 한다."""
    parts = PurePosixPath(rel).parts
    if not parts or len(parts) > 6:
        raise ValueError(f"bad path: {rel!r}")
    for p in parts:
        if p in (".", "..") or p.startswith("/") or p != p.strip(" .") or re.search(r'[\\:<>"|?*\x00-\x1f]', p) or re.fullmatch(r"(?i)(con|prn|aux|nul|com\d|lpt\d)(\..*)?", p):
            raise ValueError(f"bad path: {rel!r}")
    return list(parts)


def fetch(cfg: dict, d: dict, root: Path) -> Path:
    """묶음 하나를 임시 폴더에 다 받은 뒤 한 번에 제자리로 옮긴다."""
    dest = root.joinpath(*safe_parts(d["folder"]))
    part = root / f".받는 중 {int(d['id'])}"
    shutil.rmtree(part, ignore_errors=True)
    for f in d["files"]:
        out = part.joinpath(*safe_parts(f["name"]))
        if out.suffix.lower() not in ALLOWED:
            raise ValueError(f"not a photo: {f['name']!r}")
        out.parent.mkdir(parents=True, exist_ok=True)
        h = hashlib.sha256()
        with call(cfg, f"/api/device/file?id={int(d['id'])}&name={quote(f['name'], safe='')}") as r, open(out, "wb") as fp:
            while chunk := r.read(1 << 20):
                h.update(chunk)
                fp.write(chunk)
        if h.hexdigest() != f["sha256"]:
            raise OSError(f"download was cut off: {f['name']}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    n, final = 2, dest
    while final.exists():       # 이미 있는 폴더는 덮어쓰지 않는다
        final = dest.with_name(f"{dest.name} ({n})")
        n += 1
    part.rename(final)
    return final


def step(cfg: dict, root: Path, show: bool = True) -> int:
    with call(cfg, "/api/device/deliveries") as r:
        todo = json.load(r)
    done = 0
    for d in todo:
        try:
            place = fetch(cfg, d, root)
        except (ValueError, KeyError) as e:     # 이상한 묶음 하나 때문에 나머지가 막히지 않게 한다
            log(f"건너뜀: {e}")
            place = None
        with call(cfg, "/api/device/done", {"id": d["id"], "place": str(place) if place else "받지 못했어요"}):
            pass
        if place:
            done += 1
            log(f"받음: {place}")
            if show and sys.platform == "win32" and time.time() - d["created"] < 900:
                os.startfile(place)     # 방금 보낸 것이면 폴더를 열어 준다
    return done


def loop() -> None:
    cfg, root = load_config(HOME), pictures() / "GGAEBEE PHOTO AI"
    lock = socket.socket()
    try:
        lock.bind(("127.0.0.1", PORT))
    except OSError:
        return      # 이미 켜져 있다
    (HOME / "pid").write_text(str(os.getpid()))
    log("시작")
    wait = EVERY
    while True:
        try:
            root.mkdir(parents=True, exist_ok=True)
            step(cfg, root)
            wait = EVERY
        except Stop as e:
            log(str(e))
            return
        except Exception as e:
            if wait == EVERY:
                log(f"연결 실패: {type(e).__name__} {e}")
            wait = min(300, wait * 2)
        time.sleep(wait)


def install() -> None:
    src = Path(__file__).resolve().parent
    cfg = load_config(src)
    with call(cfg, "/api/device/deliveries"):
        pass
    HOME.mkdir(parents=True, exist_ok=True)
    stop_running()
    for f in ("ggaebee_helper.py", "config.json"):
        shutil.copyfile(src / f, HOME / f)
    exe = Path(sys.executable).with_name("pythonw.exe")
    exe = exe if exe.exists() else Path(sys.executable)
    script = HOME / "ggaebee_helper.py"
    if sys.platform == "win32":
        import winreg

        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, RUN_KEY) as k:
            winreg.SetValueEx(k, RUN_NAME, 0, winreg.REG_SZ, f'"{exe}" "{script}"')
    subprocess.Popen([str(exe), str(script)], cwd=HOME, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0),
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print("\n  설치했어요! 이제 이 창은 닫아도 돼요.")
    print("  PC를 켜면 저절로 시작되고, 받은 폴더는 여기에 쌓여요:")
    print(f"  {pictures() / 'GGAEBEE PHOTO AI'}\n")


def stop_running() -> None:
    """이전에 켜 둔 도우미를 끈다. 다른 프로그램을 끄지 않도록 도우미가 자리를 잡고 있을 때만 한다."""
    with socket.socket() as s:
        try:
            s.bind(("127.0.0.1", PORT))
            return
        except OSError:
            pass
    try:        # 자리를 잡고 있는 도우미가 시작할 때 적어 둔 번호
        pid = int((HOME / "pid").read_text())
        if sys.platform == "win32":
            subprocess.run(["taskkill", "/PID", str(pid), "/F"], capture_output=True)
        else:
            os.kill(pid, 15)
        time.sleep(1)
    except (OSError, ValueError):
        pass


def uninstall() -> None:
    if sys.platform == "win32":
        import winreg

        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY, 0, winreg.KEY_SET_VALUE) as k:
                winreg.DeleteValue(k, RUN_NAME)
        except OSError:
            pass
    stop_running()
    shutil.rmtree(HOME, ignore_errors=True)
    print("\n  도우미를 지웠어요. 받아 둔 사진 폴더는 그대로 있어요.\n")


if __name__ == "__main__":
    for s in (sys.stdout, sys.stderr):
        if s:
            s.reconfigure(encoding="utf-8", errors="replace")
    arg = sys.argv[1] if len(sys.argv) > 1 else ""
    try:
        {"--install": install, "--uninstall": uninstall}.get(arg, loop)()
    except (Stop, OSError, ValueError, KeyError) as e:
        if not arg:
            log(f"멈춤: {e}")
            raise SystemExit(1) from e
        print(f"\n  설치하지 못했어요: {e}\n")
        raise SystemExit(1) from e
