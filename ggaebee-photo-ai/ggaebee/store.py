"""프로젝트·사진·분석 결과·보정값을 보관하는 로컬 저장소."""

from __future__ import annotations

import json
import os
import sqlite3
import sys
import threading
import time
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY, name TEXT NOT NULL, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS photos(
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL, folder TEXT NOT NULL DEFAULT '', sha TEXT NOT NULL, file TEXT NOT NULL, bytes INTEGER NOT NULL,
  width INTEGER, height INTEGER, is_raw INTEGER NOT NULL DEFAULT 0, as_shot TEXT, meta TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued', error TEXT,
  category TEXT, category_by TEXT, style TEXT, style_user TEXT,
  auto TEXT, vals TEXT, strength REAL NOT NULL DEFAULT 100, edited INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL DEFAULT 0, created REAL NOT NULL);
CREATE INDEX IF NOT EXISTS photos_project ON photos(project_id, id);
CREATE INDEX IF NOT EXISTS photos_sha ON photos(sha);
CREATE TABLE IF NOT EXISTS analyses(sha TEXT, kind TEXT, version TEXT, data TEXT, created REAL, PRIMARY KEY(sha, kind, version));
CREATE TABLE IF NOT EXISTS presets(id INTEGER PRIMARY KEY, name TEXT, grp TEXT, scope TEXT, file TEXT, temp INTEGER, created REAL);
CREATE TABLE IF NOT EXISTS usage(id INTEGER PRIMARY KEY, created REAL, model TEXT, input INTEGER, output INTEGER, usd REAL);
CREATE TABLE IF NOT EXISTS sent(photo_id INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE, created REAL);
CREATE TABLE IF NOT EXISTS finals(
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL, name TEXT NOT NULL, sha TEXT NOT NULL, file TEXT NOT NULL,
  bytes INTEGER NOT NULL, width INTEGER, height INTEGER, created REAL NOT NULL, UNIQUE(project_id, sha));
CREATE TABLE IF NOT EXISTS watches(
  id INTEGER PRIMARY KEY, folder TEXT NOT NULL, role TEXT NOT NULL, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1, added INTEGER NOT NULL DEFAULT 0, created REAL NOT NULL);
CREATE TABLE IF NOT EXISTS watch_seen(
  watch_id INTEGER NOT NULL REFERENCES watches(id) ON DELETE CASCADE, path TEXT, size INTEGER, mtime REAL, PRIMARY KEY(watch_id, path));
CREATE TABLE IF NOT EXISTS google_albums(id TEXT PRIMARY KEY, title TEXT, url TEXT, account TEXT, client TEXT, created REAL);
CREATE TABLE IF NOT EXISTS google_uploads(
  id INTEGER PRIMARY KEY, project_id INTEGER, photo_id INTEGER, final_id INTEGER, name TEXT, key TEXT, album_id TEXT, album TEXT,
  account TEXT, client TEXT, no_gps INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL, token TEXT, token_at REAL,
  media_id TEXT, url TEXT, error TEXT, created REAL, edge INTEGER);
CREATE INDEX IF NOT EXISTS google_uploads_key ON google_uploads(key, state);
CREATE TABLE IF NOT EXISTS sessions(hash TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, name TEXT, created REAL NOT NULL, seen REAL);
CREATE TABLE IF NOT EXISTS deliveries(
  id INTEGER PRIMARY KEY, folder TEXT NOT NULL, kind TEXT NOT NULL, files TEXT NOT NULL, created REAL NOT NULL,
  taken REAL, place TEXT, gone INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS records(
  id INTEGER PRIMARY KEY, project TEXT, name TEXT, category TEXT, created REAL NOT NULL, sha TEXT, todo TEXT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TRIGGER IF NOT EXISTS photos_last AFTER INSERT ON photos BEGIN
  INSERT INTO settings(key,value) VALUES('last_photo',NEW.id) ON CONFLICT(key) DO UPDATE SET value=excluded.value; END;
"""
JSON_COLS = {"as_shot", "meta", "auto", "vals", "origin"}


def data_home() -> Path:
    if os.environ.get("GGAEBEE_HOME"):
        return Path(os.environ["GGAEBEE_HOME"])
    if sys.platform == "win32" and os.environ.get("LOCALAPPDATA"):
        return Path(os.environ["LOCALAPPDATA"]) / "GGAEBEE PHOTO AI"
    if sys.platform == "darwin":
        return Path.home() / "Library/Application Support/GGAEBEE PHOTO AI"
    return Path.home() / ".local/share/ggaebee-photo-ai"


def export_home() -> Path:
    if os.environ.get("GGAEBEE_EXPORT"):
        return Path(os.environ["GGAEBEE_EXPORT"])
    pics = Path.home() / "Pictures"
    return (pics if pics.is_dir() else Path.home()) / "GGAEBEE PHOTO AI"


class Store:
    def __init__(self, home: Path):
        self.home = Path(home)
        self.originals, self.cache, self.models = (self.home / d for d in ("originals", "cache", "models"))
        for d in (self.originals, self.cache, self.models):
            d.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._db = sqlite3.connect(self.home / "library.db", check_same_thread=False, isolation_level=None)
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA foreign_keys=ON")
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.executescript(SCHEMA)
        if "origin" not in {r["name"] for r in self._db.execute("PRAGMA table_info(photos)")}:   # 0.1.x에서 만든 보관함
            self._db.execute("ALTER TABLE photos ADD COLUMN origin TEXT")
        if "edge" not in {r["name"] for r in self._db.execute("PRAGMA table_info(google_uploads)")}:      # 0.7.0까지
            self._db.execute("ALTER TABLE google_uploads ADD COLUMN edge INTEGER")

    def close(self) -> None:
        with self._lock:
            self._db.close()

    def all(self, sql: str, *args) -> list[dict]:
        with self._lock:
            rows = [dict(r) for r in self._db.execute(sql, args).fetchall()]
        for r in rows:
            for k in JSON_COLS & r.keys():
                r[k] = json.loads(r[k]) if r[k] else None
        return rows

    def one(self, sql: str, *args) -> dict | None:
        rows = self.all(sql, *args)
        return rows[0] if rows else None

    def run(self, sql: str, *args) -> int:
        with self._lock:
            return self._db.execute(sql, args).lastrowid or 0

    def photo(self, pid: int) -> dict | None:
        return self.one("SELECT * FROM photos WHERE id=?", pid)

    def update_photo(self, pid: int, **cols) -> None:
        cols = {k: json.dumps(v, ensure_ascii=False) if k in JSON_COLS and v is not None else v for k, v in cols.items()}
        sets = ", ".join(f"{k}=?" for k in cols)   # 열 이름은 코드에서만 온다
        self.run(f"UPDATE photos SET {sets}, rev=rev+1 WHERE id=?", *cols.values(), pid)

    def get_analysis(self, sha: str, kind: str, version) -> dict | None:
        r = self.one("SELECT data FROM analyses WHERE sha=? AND kind=? AND version=?", sha, kind, str(version))
        return json.loads(r["data"]) if r else None

    def put_analysis(self, sha: str, kind: str, version, data: dict) -> None:
        self.run("INSERT OR REPLACE INTO analyses VALUES(?,?,?,?,?)", sha, kind, str(version),
                 json.dumps(data, ensure_ascii=False), time.time())

    def setting(self, key: str, default=None):
        r = self.one("SELECT value FROM settings WHERE key=?", key)
        return json.loads(r["value"]) if r else default

    def set_setting(self, key: str, value) -> None:
        self.run("INSERT OR REPLACE INTO settings VALUES(?,?)", key, json.dumps(value, ensure_ascii=False))
