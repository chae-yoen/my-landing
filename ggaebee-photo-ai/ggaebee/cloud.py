"""인터넷 서버로 쓸 때 필요한 것: 비밀번호 로그인, 암호화 저장, PC로 보낼 묶음.

내 컴퓨터에서 실행할 때는 이 파일을 쓰지 않는다.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import tempfile
import threading
import time
import zipfile
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

from .store import Store

COOKIE = "__Host-ggaebee"
SESSION_DAYS = 60
MIN_PASSWORD = 10
TRIES, WINDOW = 8, 15 * 60
KEEP_TAKEN, KEEP_NEW = 3 * 86400, 14 * 86400
HELPER = Path(__file__).with_name("helper")


@dataclass(frozen=True)
class Cloud:
    url: str                # https://....onrender.com
    password: str
    secret: str = ""        # 저장하는 비밀을 암호화할 열쇠. 디스크에는 두지 않는다

    @property
    def host(self) -> str:
        return urlsplit(self.url).netloc

    @property
    def password_ok(self) -> bool:
        return len(self.password) >= MIN_PASSWORD

    @staticmethod
    def from_env() -> "Cloud | None":
        if os.environ.get("GGAEBEE_CLOUD") != "1":
            return None
        url = (os.environ.get("GGAEBEE_URL") or os.environ.get("RENDER_EXTERNAL_URL") or "").rstrip("/")
        if not url.startswith("https://"):
            raise SystemExit("GGAEBEE_URL에 https://로 시작하는 서버 주소가 필요해요.")
        return Cloud(url, os.environ.get("GGAEBEE_PASSWORD", ""), os.environ.get("GGAEBEE_SECRET", ""))


class FileSecrets:
    """토큰을 암호화해 디스크에 둔다. 열쇠는 서버 환경변수에만 있어서 디스크만으로는 풀 수 없다."""

    label = "서버 암호화 저장소"

    def __init__(self, path: Path, secret: str):
        from cryptography.fernet import Fernet

        self.path, self.persistent, self._lock = path, bool(secret), threading.Lock()
        key = hashlib.sha256(b"ggaebee-secrets:" + secret.encode()).digest() if secret else secrets.token_bytes(32)
        self._box, self._d = Fernet(base64.urlsafe_b64encode(key)), {}
        if self.persistent and path.exists():
            try:
                self._d = json.loads(self._box.decrypt(path.read_bytes()))
            except Exception:       # 열쇠가 바뀌면 풀 수 없다. 다시 로그인하면 된다
                self._d = {}

    def _save(self) -> None:
        if self.persistent:
            tmp = self.path.with_suffix(".tmp")
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "wb") as f:
                f.write(self._box.encrypt(json.dumps(self._d).encode()))
            os.replace(tmp, self.path)

    def get(self, name: str) -> str | None:
        return self._d.get(name)

    def set(self, name: str, value: str) -> None:
        with self._lock:
            self._d[name] = value
            self._save()

    def delete(self, name: str) -> None:
        with self._lock:
            if self._d.pop(name, None) is not None:
                self._save()


class Gate:
    """비밀번호 하나로 여는 문. 로그인 토큰은 해시만 저장한다."""

    def __init__(self, store: Store, cloud: Cloud):
        self.store, self.cloud = store, cloud
        self._fails: deque = deque(maxlen=TRIES)
        self._lock = threading.Lock()

    def _hash(self, token: str, kind: str) -> str:
        # 비밀번호를 바꾸면 이전 로그인이 모두 풀린다. PC 도우미는 화면에서 따로 끊는다
        return hashlib.sha256(f"{kind}:{token}:{self.cloud.password if kind == 'browser' else ''}".encode()).hexdigest()

    def wait(self) -> int:
        """너무 많이 틀렸으면 기다려야 하는 초."""
        with self._lock:
            return max(0, int(self._fails[0] + WINDOW - time.time()) + 1) if len(self._fails) == TRIES else 0

    def login(self, password: str) -> str | None:
        ok = self.cloud.password_ok and hmac.compare_digest(password.encode(), self.cloud.password.encode())
        if not ok:
            with self._lock:
                self._fails.append(time.time())
            return None
        with self._lock:
            self._fails.clear()
        self.store.run("DELETE FROM sessions WHERE kind='browser' AND created<?", time.time() - SESSION_DAYS * 86400)
        return self.issue("browser", "")

    def issue(self, kind: str, name: str) -> str:
        token = secrets.token_urlsafe(32)
        self.store.run("INSERT INTO sessions(hash,kind,name,created,seen) VALUES(?,?,?,?,NULL)", self._hash(token, kind), kind, name, time.time())
        return token

    def check(self, token: str | None, kind: str) -> dict | None:
        if not token:
            return None
        r = self.store.one("SELECT rowid AS id, * FROM sessions WHERE hash=? AND kind=?", self._hash(token, kind), kind)
        if r and kind == "browser" and r["created"] < time.time() - SESSION_DAYS * 86400:
            return None
        return r

    def logout(self, token: str | None) -> None:
        if token:
            self.store.run("DELETE FROM sessions WHERE hash=?", self._hash(token, "browser"))


class Deliveries:
    """라이트룸 전달 폴더와 프리셋을 내 PC나 폰으로 보낸다."""

    def __init__(self, store: Store, root: Path):
        self.store, self.root = store, root.resolve()
        self.clean()

    def add(self, folder: str, kind: str) -> dict:
        """만들어진 폴더를 보낼 목록에 올린다."""
        self.clean()
        d = Path(folder).resolve()
        rel = d.relative_to(self.root).as_posix()
        files = []
        for f in sorted(x for x in d.rglob("*") if x.is_file()):
            with open(f, "rb") as fp:
                files.append({"name": f.relative_to(d).as_posix(), "size": f.stat().st_size, "sha256": hashlib.file_digest(fp, "sha256").hexdigest()})
        did = self.store.run("INSERT INTO deliveries(folder,kind,files,created) VALUES(?,?,?,?)", rel, kind, json.dumps(files, ensure_ascii=False), time.time())
        return {"delivery": did, "folder": rel}

    def get(self, did: int) -> dict | None:
        r = self.store.one("SELECT * FROM deliveries WHERE id=?", did)
        return {**r, "files": json.loads(r["files"])} if r else None

    def waiting(self) -> list[dict]:
        return [self.get(r["id"]) for r in self.store.all("SELECT id FROM deliveries WHERE taken IS NULL AND gone=0 ORDER BY id")]

    def list(self) -> list[dict]:
        rows = self.store.all("SELECT * FROM deliveries ORDER BY id DESC LIMIT 20")
        return [{k: r[k] for k in ("id", "folder", "kind", "created", "taken", "place", "gone")} | {"count": len(json.loads(r["files"]))} for r in rows]

    def file(self, did: int, name: str) -> Path | None:
        r = self.get(did)
        if not r or r["gone"] or name not in {f["name"] for f in r["files"]}:
            return None
        f = (self.root / r["folder"] / name).resolve()
        return f if self.root in f.parents and f.is_file() else None

    def taken(self, did: int, place: str) -> None:
        self.store.run("UPDATE deliveries SET taken=?, place=? WHERE id=? AND taken IS NULL", time.time(), place[:300], did)

    def zip(self, did: int, tmp_dir: Path) -> tuple[Path, str] | None:
        r = self.get(did)
        if not r or r["gone"]:
            return None
        base = Path(r["folder"]).name
        fd, name = tempfile.mkstemp(dir=tmp_dir, suffix=".zip")
        with os.fdopen(fd, "wb") as f, zipfile.ZipFile(f, "w", zipfile.ZIP_STORED) as z:
            for x in r["files"]:
                p = self.file(did, x["name"])
                if p:
                    z.write(p, f"{base}/{x['name']}")
        return Path(name), f"{base}.zip"

    def clean(self) -> None:
        """보낸 묶음은 3일, 안 받아 간 묶음은 14일 뒤에 서버에서 지운다. 사진과 보정값은 그대로라 다시 만들 수 있다."""
        now = time.time()
        for r in self.store.all("SELECT * FROM deliveries WHERE gone=0 AND (taken<? OR created<?)", now - KEEP_TAKEN, now - KEEP_NEW):
            d = (self.root / r["folder"]).resolve()
            if self.root in d.parents:
                shutil.rmtree(d, ignore_errors=True)
            self.store.run("UPDATE deliveries SET gone=1 WHERE id=?", r["id"])


def helper_zip(cloud: Cloud, token: str) -> bytes:
    """내 서버 주소와 전용 열쇠가 들어 있는 PC 도우미."""
    import io

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for f in ("ggaebee_helper.py", "install.bat", "uninstall.bat"):
            z.writestr(f"ggaebee-helper/{f}", (HELPER / f).read_bytes())
        z.writestr("ggaebee-helper/config.json", json.dumps({"server": cloud.url, "token": token}, indent=1))
    return buf.getvalue()


def clean_label(text: str) -> str:
    return re.sub(r"[\x00-\x1f<>]", "", text).strip()[:60] or "내 PC"
