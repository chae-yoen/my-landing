"""서버로 쓸 때만 켜지는 주소: 로그인, 전달 묶음 받기, PC 도우미."""

from __future__ import annotations

import shutil
import time
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

from .cloud import COOKIE, SESSION_DAYS, Cloud, clean_label, helper_zip
from .google.auth import Auth

STATIC = Path(__file__).with_name("static")
OPEN = ("/login", "/healthz")


class LoginIn(BaseModel):
    password: str = Field(max_length=300)


class DoneIn(BaseModel):
    id: int
    place: str = Field("", max_length=1000)


class DeviceIn(BaseModel):
    name: str = Field("내 PC", max_length=200)


def refuse(request: Request, cloud: Cloud, gate) -> Response | None:
    """들어와도 되는 요청이면 None. 다른 사이트의 요청과 로그인하지 않은 요청을 막는다."""
    path, h = request.url.path, request.headers
    if path == "/healthz":
        return None
    if h.get("host") != cloud.host:
        return JSONResponse({"error": "잘못된 주소예요"}, 403)
    if path.startswith("/api/device/"):
        d = gate.check(h.get("authorization", "").removeprefix("Bearer "), "device")
        request.state.device = d
        return None if d else JSONResponse({"error": "연결이 끊긴 기기예요"}, 401)
    if path == "/sw.js" or path == "/share" and request.method == "POST":      # 내용이 없는 주소라 로그인 전에도 열어 둔다
        return None
    origin, came = h.get("origin"), h.get("sec-fetch-site")
    entering = request.method == "GET" and path in ("/", "/api/google/callback")
    if origin and origin != cloud.url or came in ("cross-site", "same-site") and not entering:
        return JSONResponse({"error": "이 프로그램의 화면에서만 사용할 수 있어요"}, 403)
    if path in OPEN or path.startswith("/static/") or gate.check(request.cookies.get(COOKIE), "browser"):
        return None
    if path == "/" and request.method == "GET":
        return FileResponse(STATIC / "login.html")
    return JSONResponse({"error": "다시 로그인해 주세요"}, 401)


def add_cloud_routes(app: FastAPI, state: dict, cloud: Cloud) -> None:
    gate, box = (lambda: state["gate"]), (lambda: state["deliveries"])

    @app.get("/healthz")
    def health():
        return {"ok": True}

    @app.get("/login")
    def login_state():
        return {"ready": cloud.password_ok}

    @app.post("/login")
    def login(b: LoginIn):
        if not cloud.password_ok:
            return JSONResponse({"error": "서버의 비밀번호가 너무 짧아요. Render의 Environment에서 GGAEBEE_PASSWORD를 10자 이상으로 바꿔 주세요."}, 403)
        if gate().wait():
            return JSONResponse({"error": f"너무 여러 번 틀렸어요. {gate().wait() // 60 + 1}분 뒤에 다시 해 주세요."}, 429)
        token = gate().login(b.password)
        if not token:
            time.sleep(0.5)
            return JSONResponse({"error": "비밀번호가 맞지 않아요."}, 401)
        r = JSONResponse({"ok": True})
        r.set_cookie(COOKIE, token, max_age=SESSION_DAYS * 86400, secure=True, httponly=True, samesite="lax", path="/")
        return r

    @app.post("/api/logout")
    def logout(request: Request):
        gate().logout(request.cookies.get(COOKIE))
        r = JSONResponse({"ok": True})
        r.delete_cookie(COOKIE, secure=True, httponly=True, samesite="lax", path="/")
        return r

    @app.get("/api/google/callback")
    def google_back(request: Request):
        code, title, text = state["google"].auth.finish(dict(request.query_params))
        return Response(Auth.page(title, text), code, media_type="text/html", headers={"Referrer-Policy": "no-referrer"})

    # --- 전달 묶음 ---
    @app.get("/api/cloud")
    def info():
        s, use = state["studio"].store, shutil.disk_usage(state["studio"].store.home)
        return {"devices": s.all("SELECT rowid AS id, name, created, seen FROM sessions WHERE kind='device' ORDER BY rowid"),
                "deliveries": box().list(), "disk": {"used": use.used, "total": use.total}, "now": time.time()}

    @app.get("/api/deliveries/{did}/zip")
    def zipped(did: int):
        r = box().zip(did, state["studio"].store.cache)
        if not r:
            return JSONResponse({"error": "이미 지워진 묶음이에요. 다시 만들어 주세요."}, 404)
        return FileResponse(r[0], media_type="application/zip", filename=r[1], background=BackgroundTask(r[0].unlink, missing_ok=True))

    @app.get("/api/deliveries/{did}/file")
    def one_file(did: int, name: str):
        """폰에서 압축을 풀지 않고 한 장씩 받을 때."""
        f = box().file(did, name)
        return FileResponse(f, filename=f.name) if f else JSONResponse({"error": "이미 지워진 파일이에요. 다시 만들어 주세요."}, 404)

    @app.post("/api/devices")
    def add_device(b: DeviceIn):
        """전용 열쇠를 넣은 PC 도우미를 만든다. 열쇠는 묶음 받기에만 쓸 수 있다."""
        token = gate().issue("device", clean_label(b.name))
        return Response(helper_zip(cloud, token), media_type="application/zip")

    @app.delete("/api/devices/{rowid}")
    def del_device(rowid: int):
        state["studio"].store.run("DELETE FROM sessions WHERE rowid=? AND kind='device'", rowid)
        return {"ok": True}

    # --- PC 도우미가 부르는 주소 ---
    @app.get("/api/device/deliveries")
    def device_list(request: Request):
        state["studio"].store.run("UPDATE sessions SET seen=? WHERE rowid=?", time.time(), request.state.device["id"])
        return [{k: d[k] for k in ("id", "folder", "files", "created")} for d in box().waiting()]

    @app.get("/api/device/file")
    def device_file(id: int, name: str):
        f = box().file(id, name)
        return FileResponse(f, media_type="application/octet-stream") if f else JSONResponse({"error": "파일이 없어요"}, 404)

    @app.post("/api/device/done")
    def device_done(b: DoneIn):
        box().taken(b.id, b.place)
        return {"ok": True}
