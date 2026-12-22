"""실행: python -m ggaebee"""

from __future__ import annotations

import argparse
import os
import socket
import threading
import time
import urllib.request
import webbrowser

import uvicorn

from .cloud import Cloud
from .server import create_app
from .store import data_home, export_home


def _free_port(start: int) -> int:
    for port in range(start, start + 20):
        with socket.socket() as s:
            if s.connect_ex(("127.0.0.1", port)) != 0:
                return port
    raise SystemExit("사용할 수 있는 포트가 없어요. 다른 프로그램을 종료하고 다시 실행해 주세요.")


def _open_when_ready(url: str) -> None:
    for _ in range(100):
        try:
            urllib.request.build_opener(urllib.request.ProxyHandler({})).open(url, timeout=1)
            webbrowser.open(url)
            return
        except OSError:
            time.sleep(0.2)


def main() -> None:
    cloud = Cloud.from_env()
    if cloud:
        if not cloud.password_ok:
            print("GGAEBEE_PASSWORD가 10자보다 짧아서 아무도 로그인할 수 없어요. 환경변수에서 바꿔 주세요.", flush=True)
        # 주소에 로그인 코드가 섞일 수 있어 접속 기록은 남기지 않는다
        uvicorn.run(create_app(cloud=cloud), host="0.0.0.0", port=int(os.environ.get("PORT", "10000")), log_level="warning", access_log=False, timeout_graceful_shutdown=10)
        return
    ap = argparse.ArgumentParser(prog="ggaebee", description="깨비 AI 포토 스튜디오")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-browser", action="store_true", help="브라우저를 자동으로 열지 않음")
    a = ap.parse_args()
    port = _free_port(a.port)
    url = f"http://127.0.0.1:{port}/"
    print(f"\n  깨비 AI 포토 스튜디오\n  주소: {url}\n  보관함: {data_home()}\n  내보내기: {export_home()}\n  끝내려면 이 창에서 Ctrl+C 를 누르세요.\n")
    if not a.no_browser:
        threading.Thread(target=_open_when_ready, args=(url,), daemon=True).start()
    uvicorn.run(create_app(), host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()
