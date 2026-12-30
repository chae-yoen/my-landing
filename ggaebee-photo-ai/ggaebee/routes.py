"""Google 포토, 완성 사진, 폴더 지켜보기, 진행 단계 API."""

from __future__ import annotations

import hashlib
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Literal
from urllib.parse import unquote

from fastapi import FastAPI, Request
from pydantic import BaseModel, Field

from . import finals, flow
from .imaging import loader


class ClientIn(BaseModel):
    client_id: str = Field("", max_length=300)
    client_secret: str = Field("", max_length=300)
    json_text: str | None = Field(None, max_length=20000)


class LoginIn(BaseModel):
    features: list[Literal["import", "upload"]] = Field(min_length=1)
    change_account: bool = False
    consent: bool = False


class ProjectIn(BaseModel):
    project_id: int


class PlanIn(ProjectIn):
    source: Literal["app", "lightroom"]
    ids: list[int] | None = Field(None, max_length=20000)


class UploadIn(PlanIn):
    album_id: str | None = None
    album_title: str | None = Field(None, max_length=500)
    remove_location: bool = False
    edge: int | None = Field(None, ge=600, le=12000)
    again: bool = False         # 전에 올린 사진도 다시 올린다
    consent: bool = False


class WatchIn(ProjectIn):
    folder: str = Field(min_length=1, max_length=1000)
    role: Literal["new", "final"]
    include_existing: bool = False


class OnIn(BaseModel):
    on: bool


async def receive(request: Request, cache: Path, limit: int) -> tuple[Path, str]:
    """요청 본문을 임시 파일로 받는다. (파일, SHA-256)"""
    h, size = hashlib.sha256(), 0
    fd, tmp = tempfile.mkstemp(dir=cache, suffix=".upload")
    try:
        with os.fdopen(fd, "wb") as f:
            async for chunk in request.stream():
                size += len(chunk)
                if size > limit:
                    raise loader.UnsupportedImage(f"파일이 너무 커요 (최대 {limit // 1024 ** 2:,}MB)")
                f.write(chunk)
                h.update(chunk)
        if not size:
            raise loader.UnsupportedImage("빈 파일이에요")
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
    return Path(tmp), h.hexdigest()


_PICK = """
import sys, tkinter
from tkinter import filedialog
r = tkinter.Tk(); r.withdraw(); r.attributes("-topmost", True)
sys.stdout.reconfigure(encoding="utf-8")
print(filedialog.askdirectory(parent=r, title="폴더 고르기") or "", end="")
"""


def add_routes(app: FastAPI, state: dict, max_upload: int, local: bool = True) -> None:
    S, G, W = (lambda: state["studio"]), (lambda: state["google"]), (lambda: state["watch"])

    # --- Google 계정 ---
    @app.get("/api/google")
    def google():
        g = G()
        job = lambda j: {k: v for k, v in j.items() if k != "session"} | {"can_retry": bool(j.get("session") and j["failed"])} if j else None  # noqa: E731
        return {**g.auth.status(), "import": job(g.importing), "upload": job(g.uploading), "albums": g.albums()}

    @app.put("/api/google/client")
    def google_client(b: ClientIn):
        if b.json_text:
            G().auth.set_client_json(b.json_text)
        else:
            G().auth.set_client(b.client_id, b.client_secret)
        return G().auth.status()

    @app.delete("/api/google/client")
    def google_forget():
        G().auth.forget_client()
        return {"ok": True}

    @app.post("/api/google/login")
    def google_login(b: LoginIn):
        if not b.consent:
            raise ValueError("연결하기 전에 안내를 읽고 동의해 주세요")
        return {"url": G().auth.start_login(b.features, b.change_account)}

    @app.delete("/api/google/login")
    def google_login_cancel():
        G().auth.cancel_login()
        return {"ok": True}

    @app.post("/api/google/disconnect")
    def google_disconnect():
        return {"revoked": G().auth.disconnect()}

    # --- 가져오기와 저장 ---
    @app.post("/api/google/import")
    def google_import(b: ProjectIn):
        return {"url": G().start_import(b.project_id)["url"]}

    @app.post("/api/google/import/retry")
    def google_import_retry():
        G().retry_import()
        return {"ok": True}

    @app.post("/api/google/plan")
    def google_plan(b: PlanIn):
        return G().plan(b.project_id, b.source, b.ids)

    @app.post("/api/google/upload")
    def google_upload(b: UploadIn):
        if not b.consent:
            raise ValueError("Google 포토에 저장하려면 먼저 확인이 필요해요")
        G().start_upload(b.project_id, b.source, b.ids, {"id": b.album_id, "title": b.album_title or ""}, b.remove_location, b.edge, b.again)
        return {"ok": True}

    @app.post("/api/google/upload/retry")
    def google_upload_retry(b: ProjectIn):
        G().retry_upload(b.project_id)
        return {"ok": True}

    @app.post("/api/google/cancel/{kind}")
    def google_cancel(kind: Literal["import", "upload"]):
        G().cancel(kind)
        return {"ok": True}

    @app.get("/api/projects/{pid}/uploads")
    def uploads(pid: int):
        return G().history(pid)

    # --- 라이트룸에서 내보낸 완성 사진 ---
    @app.get("/api/projects/{pid}/finals")
    def list_finals(pid: int):
        return S().store.all("SELECT f.id, f.name, f.photo_id, f.width, f.height, f.bytes, p.name AS photo FROM finals f LEFT JOIN photos p ON p.id=f.photo_id WHERE f.project_id=? ORDER BY f.id", pid)

    @app.post("/api/projects/{pid}/finals")
    async def add_final(pid: int, request: Request):
        name = unquote(request.headers.get("x-filename", ""))
        tmp, sha = await receive(request, S().store.cache, max_upload)
        try:
            r = finals.register(S(), pid, name, tmp, sha)
        finally:
            tmp.unlink(missing_ok=True)
        return {"id": abs(r), "duplicate": r < 0}

    @app.delete("/api/finals/{fid}")
    def delete_final(fid: int):
        finals.remove(S().store, fid)
        return {"ok": True}

    # --- 폴더 지켜보기 ---
    @app.get("/api/watch")
    def watches():
        return W().list()

    @app.post("/api/watch")
    def add_watch(b: WatchIn):
        if not local:
            raise ValueError("서버에서는 내 PC의 폴더를 지켜볼 수 없어요.")
        return {"id": W().add(b.folder, b.role, b.project_id, b.include_existing)}

    @app.patch("/api/watch/{wid}")
    def set_watch(wid: int, b: OnIn):
        W().set_enabled(wid, b.on)
        return {"ok": True}

    @app.delete("/api/watch/{wid}")
    def del_watch(wid: int):
        W().remove(wid)
        return {"ok": True}

    @app.post("/api/pick-folder")
    def pick_folder():
        """브라우저는 폴더의 실제 주소를 알려 주지 않아서, 컴퓨터의 폴더 고르기 창을 띄운다."""
        if not local:
            raise ValueError("서버에서는 내 PC의 폴더를 고를 수 없어요.")
        try:
            r = subprocess.run([sys.executable, "-c", _PICK], capture_output=True, timeout=300)
        except subprocess.TimeoutExpired:
            return {"folder": ""}
        if r.returncode:
            raise ValueError("폴더 고르기 창을 열 수 없어요. 폴더 주소를 직접 붙여 넣어 주세요.")
        return {"folder": r.stdout.decode("utf-8", "replace")}

    # --- 진행 단계 ---
    @app.get("/api/projects/{pid}/flow")
    def get_flow(pid: int):
        return flow.steps(S(), pid)

    @app.put("/api/projects/{pid}/reviewed")
    def reviewed(pid: int, b: OnIn):
        S().store.set_setting(f"reviewed:{pid}", b.on)
        return {"ok": True}
