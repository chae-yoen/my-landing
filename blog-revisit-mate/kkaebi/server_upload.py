"""노트북 프로그램의 기록·설정을 내 서버판(휴대폰용)으로 보낸다.

- 내가 만든 서버 주소와 서버 비밀번호로만 보낸다(HTTPS). 다른 곳으로는 보내지 않는다.
- 네이버 로그인 정보(브라우저 세션)는 보내지 않는다. AI API 키는 사용자가 고른 경우에만 보낸다.
"""
from __future__ import annotations

import base64
import http.cookiejar
import json
import os
import sqlite3
import tempfile
import urllib.error
import urllib.request
from urllib.parse import urlparse


def normalize_url(url: str) -> str | None:
    url = (url or "").strip().rstrip("/")
    if url and "://" not in url:
        url = "https://" + url
    u = urlparse(url)
    if not u.netloc:
        return None
    # 비밀번호가 그대로 보이지 않게 https 만(내 컴퓨터 안에서 시험할 때만 http 허용)
    if u.scheme != "https" and u.hostname not in ("127.0.0.1", "localhost"):
        return None
    return f"{u.scheme}://{u.netloc}"


def snapshot_db(db_path) -> bytes:
    """쓰는 중인 기록 파일도 깨지지 않게 복사본을 만들어 읽는다."""
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "snap.sqlite3")
        src = sqlite3.connect(str(db_path))
        dst = sqlite3.connect(p)
        try:
            src.backup(dst)
        finally:
            dst.close()
            src.close()
        with open(p, "rb") as f:
            return f.read()


def upload(base_url: str, password: str, db_path, settings_path=None, api_key: str = "",
           timeout: float = 120.0) -> dict:
    base = normalize_url(base_url)
    if not base:
        return {"ok": False, "error": "서버 주소를 확인해 주세요. 예) https://kkaebi-blog-mate.onrender.com"}
    cj = http.cookiejar.CookieJar()
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))

    def post(path, obj):
        req = urllib.request.Request(base + path, json.dumps(obj).encode("utf-8"),
                                     {"Content-Type": "application/json", "X-Kkaebi": "1"})
        try:
            with op.open(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            try:
                return json.loads(e.read().decode("utf-8"))
            except Exception:
                return {"ok": False, "error": f"서버가 {e.code} 오류로 답했어요."}

    try:
        r = post("/api/login", {"password": password})
        if not r.get("ok"):
            return {"ok": False, "error": r.get("error") or "서버 비밀번호가 맞지 않아요."}
        settings = ""
        if settings_path and os.path.exists(settings_path):
            with open(settings_path, encoding="utf-8") as f:
                settings = f.read()
        body = {"db": base64.b64encode(snapshot_db(db_path)).decode("ascii"), "settings": settings,
                "api_key": api_key or ""}
        return post("/api/import", body)
    except urllib.error.URLError as e:
        return {"ok": False, "error": f"서버에 연결하지 못했어요: {e.reason}"}
    except OSError as e:
        return {"ok": False, "error": f"서버에 연결하지 못했어요: {e}"}
