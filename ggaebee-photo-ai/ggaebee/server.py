"""웹 서버. 내 컴퓨터에서는 127.0.0.1에서만, 인터넷 서버(cloud)에서는 비밀번호로 로그인해야 쓸 수 있다."""

from __future__ import annotations

import base64
import errno
import os
import subprocess
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from urllib.parse import quote, unquote, urlsplit

from fastapi import FastAPI, Query, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import __version__, auto, categories, my_preset, params
from .ai import claude_vision
from .cloud import Cloud, Deliveries, FileSecrets, Gate
from .cloud_routes import add_cloud_routes, refuse
from .google.auth import Auth, Endpoints
from .google.http import GoogleError
from .google.sync import Sync
from .imaging import analyze as pixel
from .imaging import loader
from .lightroom import detect, embed
from .routes import add_routes, receive
from .store import Store, data_home, export_home
from .studio import NotFound, Studio, safe_name
from .watch import EVERY, Watcher

STATIC = Path(__file__).with_name("static")
MAX_UPLOAD = 1024 * 1024 * 1024
MAX_XMP = 4 * 1024 * 1024
STYLE_KEYS = {*auto.STYLES, my_preset.STYLE}


class NameIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class EditIn(BaseModel):
    values: dict
    strength: float = 100


class RenderIn(EditIn):
    size: int = Field(1000, ge=200, le=4096)
    full: bool = False


class AutoIn(BaseModel):
    style: str | None = None


class MyPresetIn(BaseModel):
    on: bool
    name: str = Field(min_length=1, max_length=80)
    categories: list[str]
    photo: int | None = None      # 이 사진의 지금 보정값으로 바꾼다
    values: dict | None = None    # 화면에서 직접 조절한 값


class MyPresetTry(BaseModel):
    photo: int
    values: dict
    size: int = Field(900, ge=200, le=2048)


class PhotoPatch(BaseModel):
    category: str


class IdsIn(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=5000)


class BatchAutoIn(IdsIn):
    overwrite_edits: bool = False


class PresetIn(IdsIn):
    scope: Literal["photo", "category", "personal"]
    name: str | None = Field(None, max_length=80)


class ExportIn(IdsIn):
    edge: int | None = Field(None, ge=600, le=12000)      # 긴 변 길이. 없으면 원본 크기
    no_gps: bool = False
    prefix: str | None = Field(None, max_length=60)       # 있으면 '이름_01_유형.jpg'로 정리


class FinalIn(BaseModel):
    edge: int | None = Field(None, ge=600, le=12000)
    no_gps: bool = False


class CleanupIn(BaseModel):
    ids: list[int] | None = None


class KeyIn(BaseModel):
    key: str = Field(min_length=10, max_length=300)


class ClaudeIn(IdsIn):
    model: str = claude_vision.DEFAULT_MODEL
    consent: bool = False
    google_consent: bool = False


class TestResultIn(BaseModel):
    check: Literal["desktop_metadata", "desktop_preset", "android_edit", "android_preset"]
    result: Literal["ok", "fail", "unknown"]


def create_app(home: Path | None = None, export_dir: Path | None = None, *, secret_store=None,
               endpoints: Endpoints = Endpoints(), retry_scale: float = 1.0, watch_every: float = EVERY, cloud: Cloud | None = None) -> FastAPI:
    state: dict = {}

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        store, out, box = Store(Path(home or data_home())), Path(export_dir or export_home()), secret_store
        if cloud:
            out.mkdir(parents=True, exist_ok=True)
            box = box or FileSecrets(store.home / "secrets.bin", cloud.secret)
            state["gate"], state["deliveries"] = Gate(store, cloud), Deliveries(store, out)
        claude_vision.use_secrets(box if cloud else None)
        # 서버는 메모리가 작아서 한 번에 한 장씩, 미리보기 보관도 적게 한다
        state["studio"] = Studio(store, out, lean=bool(cloud))
        state["google"] = Sync(state["studio"], Auth(store, box, endpoints, redirect=f"{cloud.url}/api/google/callback" if cloud else None), retry_scale, resume=bool(cloud))
        state["watch"] = Watcher(state["studio"], watch_every)
        app.state.studio, app.state.google = state["studio"], state["google"]
        yield
        state["watch"].close()
        state["google"].close()
        state["studio"].close()

    app = FastAPI(title="깨비 AI 포토 스튜디오", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    S = lambda: state["studio"]  # noqa: E731

    @app.middleware("http")
    async def guard(request: Request, call_next):
        """다른 웹사이트가 내 사진을 읽거나 조작하지 못하게 막는다."""
        if cloud:
            return secure(refuse(request, cloud, state["gate"]) or await call_next(request))
        host = urlsplit("//" + request.headers.get("host", "")).hostname
        origin = request.headers.get("origin")
        if (host not in ("127.0.0.1", "localhost")
                or request.headers.get("sec-fetch-site") in ("cross-site", "same-site") and request.url.path != "/"
                or origin and urlsplit(origin).netloc != request.headers["host"]):
            return JSONResponse({"error": "이 컴퓨터의 프로그램 화면에서만 사용할 수 있어요"}, 403)
        return secure(await call_next(request))

    def secure(r):
        if cloud:
            r.headers["Strict-Transport-Security"] = "max-age=31536000"
        r.headers.setdefault("Referrer-Policy", "same-origin")
        r.headers["Content-Security-Policy"] = "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'"
        r.headers["X-Content-Type-Options"] = "nosniff"
        r.headers.setdefault("Cache-Control", "no-store")
        return r

    def _error(status):
        async def handler(_, exc):
            return JSONResponse({"error": str(exc.args[0]) if exc.args else "문제가 생겼어요"}, status)
        return handler

    app.add_exception_handler(NotFound, _error(404))
    for exc in (loader.UnsupportedImage, embed.EmbedError, claude_vision.ClaudeError, GoogleError, ValueError):
        app.add_exception_handler(exc, _error(400))

    @app.exception_handler(OSError)
    async def disk_full(_, exc):
        full = exc.errno == errno.ENOSPC
        return JSONResponse({"error": "저장 공간이 가득 찼어요. 다 쓴 프로젝트를 지워 주세요." if full else "파일을 처리하는 중에 문제가 생겼어요"}, 507 if full else 500)

    def handed(r: dict, kind: str) -> dict:
        """서버에서는 만든 폴더를 PC와 폰에서 받을 수 있게 올려 둔다."""
        return {**r, **state["deliveries"].add(r["folder"], kind)} if cloud else r

    # --- 화면 ---
    @app.get("/")
    def index():
        return FileResponse(STATIC / "index.html")

    @app.get("/sw.js")
    def worker():
        return FileResponse(STATIC / "sw.js", media_type="text/javascript")

    @app.post("/share")
    def shared():
        """폰의 공유는 sw.js가 받는다. 여기까지 왔다면 아직 준비가 안 된 것이라 다시 공유해 달라고 한다."""
        return RedirectResponse("/?shared=again", 303)

    app.mount("/static", StaticFiles(directory=STATIC), name="static")

    # --- 상태 ---
    @app.get("/api/config")
    def config():
        return {
            "version": __version__, "cloud": bool(cloud),
            "spec": params.spec_json(),
            "categories": [{"key": k, "label": v[0], "style": S().style_for(k)} for k, v in categories.CATEGORIES.items()],
            "styles": [{"key": my_preset.STYLE, "label": my_preset.load(S().store)["name"], "note": "내가 정한 값을 그대로"}]
            + [{"key": s.key, "label": s.label, "note": s.note} for s in auto.STYLES.values()],
            "extensions": sorted(loader.SUPPORTED_EXTS),
            "models": [{"id": k, "label": v["label"], "price": v["price"]} for k, v in claude_vision.MODELS.items()],
            "default_model": claude_vision.DEFAULT_MODEL,
        }

    @app.get("/api/status")
    def status():
        s = S()
        use = s.store.one("SELECT COUNT(*) n, COALESCE(SUM(input),0) tin, COALESCE(SUM(output),0) tout, COALESCE(SUM(usd),0) usd FROM usage")
        month = s.store.one("SELECT COALESCE(SUM(usd),0) usd FROM usage WHERE strftime('%Y-%m',created,'unixepoch','localtime')=strftime('%Y-%m','now','localtime')")
        return {
            "local_ai": {"available": s.clip.available, **s.clip.download},
            "claude": {"key_source": claude_vision.get_key()[1], "job": s.claude_job, "calls": use["n"],
                       "input": use["tin"], "output": use["tout"], "usd": use["usd"], "usd_month": month["usd"]},
        }

    # --- 내 음식 프리셋 ---
    def preset_view(p: dict) -> dict:
        return {k: p[k] for k in ("on", "name", "source", "categories", "missing")} | {
            "list": my_preset.describe(p["values"]), "base": my_preset.blank(), "values": my_preset.blank() | p["values"],
            "first": my_preset.blank() | my_preset.DEFAULT["values"]}

    @app.get("/api/my-preset")
    def get_my_preset():
        return preset_view(my_preset.load(S().store))

    @app.put("/api/my-preset")
    def put_my_preset(b: MyPresetIn):
        s = S()
        change = {"on": b.on, "name": b.name.strip() or my_preset.DEFAULT["name"], "categories": b.categories}
        if b.photo is not None:
            p = s.get(b.photo)
            base = s._full(p, {})       # 손대지 않은 항목은 프리셋에 넣지 않는다
            change |= {"values": {k: v for k, v in s.effective(p).items() if v != base[k]}, "missing": [], "source": f"{p['name']} 사진의 보정값"}
        elif b.values is not None:
            change |= my_preset.tuned(my_preset.load(s.store), b.values)
        return preset_view(my_preset.save(s.store, **change))

    @app.post("/api/my-preset/preview")
    def try_my_preset(b: MyPresetTry):
        """저장하기 전에 이 값이 사진에 들어가면 어떻게 보이는지."""
        s = S()
        got = my_preset.result({**my_preset.load(s.store), "values": my_preset.clean(b.values)}, bool(s.get(b.photo)["is_raw"]))
        return Response(s.render(b.photo, got["values"], 100, b.size), media_type="image/jpeg")

    @app.post("/api/my-preset/xmp")
    async def upload_my_preset(request: Request):
        name = unquote(request.headers.get("x-filename", ""))
        tmp, _ = await receive(request, S().store.cache, MAX_XMP)
        try:
            got = my_preset.from_xmp(tmp.read_bytes())
        finally:
            tmp.unlink(missing_ok=True)
        return preset_view(my_preset.save(S().store, on=True, source=f"{name[:120] or 'XMP'} 파일", **got))

    # --- 프로젝트 ---
    @app.get("/api/projects")
    def projects():
        return S().store.all(
            "SELECT p.id, p.name, p.created, COUNT(f.id) photos FROM projects p LEFT JOIN photos f ON f.project_id=p.id GROUP BY p.id ORDER BY p.created DESC")

    @app.post("/api/projects")
    def add_project(b: NameIn):
        import time

        return {"id": S().store.run("INSERT INTO projects(name,created) VALUES(?,?)", b.name.strip() or "새 프로젝트", time.time())}

    @app.patch("/api/projects/{pid}")
    def rename_project(pid: int, b: NameIn):
        S().store.run("UPDATE projects SET name=? WHERE id=?", b.name.strip(), pid)
        return {"ok": True}

    @app.delete("/api/projects/{pid}")
    def delete_project(pid: int, record: bool = True):
        S().remove_project(pid, record)
        return {"ok": True}

    # --- 사진 ---
    def brief(p: dict) -> dict:
        return {"source": (p["origin"] or {}).get("type", "pc"), "v": int(p["created"] * 1000)} | {k: p[k] for k in ("id", "name", "folder", "status", "error", "category", "category_by", "style", "strength", "edited", "rev", "is_raw", "width", "height")}

    @app.get("/api/projects/{pid}/photos")
    def photos(pid: int):
        return [brief(p) for p in S().store.all("SELECT * FROM photos WHERE project_id=? ORDER BY id", pid)]

    @app.post("/api/projects/{pid}/photos")
    async def upload(pid: int, request: Request):
        name = unquote(request.headers.get("x-filename", ""))
        if Path(name).suffix.lower() not in loader.SUPPORTED_EXTS:
            raise loader.UnsupportedImage(f"지원하지 않는 형식이에요: {Path(name).suffix or '확장자 없음'}")
        tmp, sha = await receive(request, S().store.cache, MAX_UPLOAD)
        try:
            r = S().register(pid, name, tmp, sha)
        finally:
            tmp.unlink(missing_ok=True)
        return {"id": abs(r), "duplicate": r < 0}

    @app.get("/api/photos/{pid}")
    def photo(pid: int):
        s = S()
        p = s.get(pid)
        ai = s.ai_result(p["sha"])
        if ai:
            ai = {k: v for k, v in ai.items() if k != "embedding"}
        return {
            **brief(p), "bytes": p["bytes"], "origin": p["origin"], "meta": p["meta"], "as_shot": p["as_shot"], "style_user": p["style_user"],
            "values": s._full(p, p["vals"]) if p["vals"] is not None else None,
            "base": s.base(p), "reasons": (p["auto"] or {}).get("reasons", []), "check": (p["auto"] or {}).get("check"),
            "analysis": s.store.get_analysis(p["sha"], "pixel", pixel.VERSION), "ai": ai,
        }

    @app.patch("/api/photos/{pid}")
    def patch_photo(pid: int, b: PhotoPatch):
        if b.category not in categories.CATEGORIES:
            raise ValueError("알 수 없는 사진 유형이에요")
        s = S()
        edited = s.get(pid)["edited"]
        s.store.update_photo(pid, category=b.category, category_by="user")
        if not edited:      # 직접 만진 값은 유형을 바꿔도 덮어쓰지 않는다
            s.auto(pid)
        return {"ok": True}

    @app.delete("/api/photos/{pid}")
    def delete_photo(pid: int, record: bool = True):
        S().remove(pid, record)
        return {"ok": True}

    @app.get("/api/photos/{pid}/thumb/{kind}")
    def thumb(pid: int, kind: Literal["o", "e"]):
        f = S()._thumb_path(pid, kind)
        if not f.exists():
            raise NotFound("아직 준비 중이에요")
        return FileResponse(f, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=31536000"})

    @app.get("/api/photos/{pid}/original")
    def original(pid: int, size: int = 2048, full: bool = False):
        s = S()
        data = s.render_full(pid, None, None, original=True) if full else s.original(pid, max(200, size))
        return Response(data, media_type="image/jpeg")

    @app.post("/api/photos/{pid}/render")
    def render(pid: int, b: RenderIn):
        s = S()
        data = s.render_full(pid, b.values, b.strength) if b.full else s.render(pid, b.values, b.strength, b.size)
        return Response(data, media_type="image/jpeg")

    @app.put("/api/photos/{pid}/edit")
    def save(pid: int, b: EditIn):
        return brief(S().save_edit(pid, b.values, b.strength))

    @app.post("/api/photos/{pid}/auto")
    def auto_one(pid: int, b: AutoIn):
        if b.style and b.style not in STYLE_KEYS:
            raise ValueError("알 수 없는 스타일이에요")
        return S().auto(pid, b.style)

    @app.get("/api/photos/{pid}/style/{key}")
    def style_preview(pid: int, key: str):
        if key not in STYLE_KEYS:
            raise ValueError("알 수 없는 스타일이에요")
        s = S()
        r = s.suggest(s.get(pid), key)
        return {"values": r["values"], "image": "data:image/jpeg;base64," + base64.b64encode(s.render(pid, r["values"], 100, 420)).decode()}

    @app.post("/api/auto")
    def auto_many(b: BatchAutoIn):
        s, n, skipped = S(), 0, 0
        for pid in b.ids:
            p = s.store.photo(pid)
            if not p or p["status"] in ("queued", "working"):
                continue
            if p["edited"] and not b.overwrite_edits:
                skipped += 1
                continue
            s.store.update_photo(pid, status="queued")
            s.enqueue(pid, force_auto=True)
            n += 1
        return {"queued": n, "skipped_edited": skipped}

    # --- AI ---
    @app.post("/api/ai/local/download")
    def clip_download():
        S().clip.start_download()
        return {"ok": True}

    @app.put("/api/ai/claude/key")
    def set_key(b: KeyIn):
        claude_vision.save_key(b.key)
        return {"ok": True}

    @app.delete("/api/ai/claude/key")
    def del_key():
        claude_vision.delete_key()
        return {"ok": True}

    def _new_for_claude(ids):
        s = S()
        ps = [s.get(i) for i in ids]
        return [p for p in ps if p["width"] and not s.store.get_analysis(p["sha"], "claude", claude_vision.VERSION)]

    @app.post("/api/ai/claude/estimate")
    def claude_estimate(b: ClaudeIn):
        if b.model not in claude_vision.MODELS:
            raise ValueError("알 수 없는 모델이에요")
        ps = _new_for_claude(b.ids)
        return {**claude_vision.estimate(b.model, [(p["width"], p["height"]) for p in ps]), "cached": len(b.ids) - len(ps),
                "google": sum((p["origin"] or {}).get("type") == "google" for p in ps)}

    @app.post("/api/ai/claude/run")
    def claude_run(b: ClaudeIn):
        if not b.consent:
            raise ValueError("사진을 외부로 보내려면 먼저 확인이 필요해요")
        if b.model not in claude_vision.MODELS:
            raise ValueError("알 수 없는 모델이에요")
        if not claude_vision.get_key()[0]:
            raise claude_vision.ClaudeError("Claude API 키가 설정되지 않았어요")
        ps = _new_for_claude(b.ids)
        if not b.google_consent and any((p["origin"] or {}).get("type") == "google" for p in ps):
            raise ValueError("Google 포토에서 가져온 사진을 외부 AI로 보내려면 따로 동의해 주세요")
        return S().start_claude([p["id"] for p in ps], b.model)

    # --- 라이트룸 ---
    @app.get("/api/lightroom")
    def lightroom():
        return {**detect.detect(), "tests": S().store.setting("lightroom_tests", {})}

    @app.post("/api/lightroom/send")
    def lr_send(b: IdsIn):
        return handed(S().send_to_lightroom(b.ids), "lightroom")

    @app.post("/api/lightroom/testkit")
    def lr_testkit():
        return handed(S().make_testkit(), "testkit")

    @app.put("/api/lightroom/test")
    def lr_test(b: TestResultIn):
        t = S().store.setting("lightroom_tests", {})
        t[b.check] = b.result
        S().store.set_setting("lightroom_tests", t)
        return t

    # --- 보정한 사진 저장 ---
    @app.post("/api/export")
    def export_start(b: ExportIn):
        return S().start_export(b.ids, edge=b.edge, no_gps=b.no_gps, prefix=(b.prefix or "").strip() or None,
                                finish=lambda folder: handed({"folder": folder}, "photos"))

    @app.get("/api/export")
    def export_state():
        return S().export_job

    @app.post("/api/export/stop")
    def export_stop():
        S().stop_export()
        return {"ok": True}

    def attached(name: str) -> dict:
        return {"Content-Disposition": f"attachment; filename*=UTF-8''{quote(safe_name(name) + '.jpg', safe='')}"}

    # 휴대폰 갤러리: 먼저 만들어 두고(POST), 브라우저의 내려받기로 받는다(GET)
    @app.post("/api/photos/{pid}/final")
    def final_make(pid: int, b: FinalIn):
        s = S()
        return {"size": len(s.render_final(s._ready([pid])[0], b.no_gps, b.edge))}

    @app.get("/api/photos/{pid}/final")
    def final_get(pid: int, edge: int | None = Query(None, ge=600, le=12000), no_gps: bool = False, name: str = Query("", max_length=200)):
        s = S()
        p = s._ready([pid])[0]
        return Response(s.render_final(p, no_gps, edge), media_type="image/jpeg", headers=attached(name or Path(p["name"]).stem))

    # --- 보정 기록 ---
    @app.get("/api/records")
    def records():
        return S().records.list()

    @app.get("/api/records/{rid}/image")
    def record_image(rid: int, small: bool = False, name: str = Query("", max_length=200)):
        f = S().records.image(rid, small)
        if not f:
            raise NotFound("이미 지운 기록이에요")
        return FileResponse(f, media_type="image/jpeg", headers=attached(name) if name else {})

    @app.post("/api/records/delete")
    def record_delete(b: IdsIn):
        S().records.delete(b.ids)
        return {"ok": True}

    @app.post("/api/presets")
    def make_presets(b: PresetIn):
        return handed(S().export_presets(b.ids, b.scope, b.name), "preset")

    @app.get("/api/presets")
    def list_presets():
        return [{**r, "exists": Path(r["file"]).exists()} for r in S().store.all("SELECT * FROM presets ORDER BY id DESC LIMIT 500")]

    @app.post("/api/presets/cleanup")
    def cleanup(b: CleanupIn):
        return {"removed": S().cleanup_presets(b.ids)}

    @app.post("/api/open-folder")
    def open_folder(b: dict):
        """내보내기 폴더 안쪽만 파일 탐색기로 연다."""
        if cloud:
            raise ValueError("서버에서는 폴더를 열 수 없어요. 압축 파일로 받아 주세요.")
        root = S().export_dir.resolve()
        target = Path(str(b.get("path") or root)).resolve()
        if target != root and root not in target.parents or not target.is_dir():
            raise ValueError("열 수 없는 폴더예요")
        try:
            if sys.platform == "win32":
                os.startfile(target)  # noqa: S606
            else:
                subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(target)])
        except OSError as e:
            raise ValueError(f"폴더를 열지 못했어요. 직접 열어 주세요: {target}") from e
        return {"ok": True}

    add_routes(app, state, MAX_UPLOAD, local=not cloud)
    if cloud:
        add_cloud_routes(app, state, cloud)
    return app
