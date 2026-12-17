"""서버판 시작: python -m kkaebi.server

환경 변수
- KKAEBI_PASSWORD  (꼭 필요) 휴대폰에서 들어갈 때 쓰는 비밀번호, 8자 이상
- KKAEBI_DATA_DIR  기록·설정을 저장할 폴더(서버의 고정 디스크, 예: /data)
- ANTHROPIC_API_KEY (선택) AI API 키. 없으면 휴대폰 [설정]에서 넣어도 됨
- PORT             접속 포트(호스팅 회사가 정해 줌, 기본 8080)
- KKAEBI_TRUST_PROXY=1  호스팅 회사의 HTTPS 프록시 뒤에서 돌 때(접속 주소·https 여부를 프록시 헤더로 판단)
"""
from __future__ import annotations

import logging
import os
import signal
import sys

from ..config import SettingsStore, data_dir, db_path
from ..db import Database
from .api import Api
from .web import MIN_PASSWORD, Auth, WebServer
from .worker import Worker


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", stream=sys.stdout)
    log = logging.getLogger("kkaebi.server")
    d = data_dir()
    db = Database(db_path())
    store = SettingsStore()
    worker = Worker(db, store)
    worker.start()
    pw = os.environ.get("KKAEBI_PASSWORD", "")
    if len(pw) < MIN_PASSWORD:
        log.warning("KKAEBI_PASSWORD is missing or shorter than %d characters: the site stays locked.", MIN_PASSWORD)
    auth = Auth(pw)
    port = int(os.environ.get("PORT", "8080"))
    web = WebServer(Api(db, store, worker), auth, port=port, trust_proxy=os.environ.get("KKAEBI_TRUST_PROXY") == "1")
    def _term(*_):
        # 호스팅이 새 버전으로 바꿀 때 보내는 종료 신호: 기록은 이미 저장돼 있고, 다시 켜지면 이어서 한다
        worker.stop_all()
        raise SystemExit(0)
    signal.signal(signal.SIGTERM, _term)
    log.info("kkaebi server on port %d, data in %s", port, d)
    web.start(block=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
