"""Google Photos Picker API(가져오기)와 Library API(저장)의 얇은 포장. 2025-03-31 이후 규칙만 쓴다."""

from __future__ import annotations

import hashlib
import threading
from pathlib import Path
from urllib.parse import quote, urlencode, urlsplit

from .auth import Auth
from .http import Cancelled, GoogleError, with_retry

MAX_PHOTO = 200 * 1024 * 1024       # Library API의 사진 한 장 한도
MAX_DOWNLOAD = 1024 * 1024 * 1024
BATCH = 50


def seconds(v: str | None, default: float) -> float:
    """'5s', '3.5s' 같은 Google 시간 표기."""
    try:
        return float(str(v).rstrip("s"))
    except ValueError:
        return default


def sniff(head: bytes) -> str | None:
    """받은 파일의 실제 형식. 이름의 확장자와 내용이 다를 수 있다."""
    if head[:3] == b"\xff\xd8\xff":
        return ".jpg"
    if head[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return ".webp"
    if head[4:8] == b"ftyp" and head[8:12] in (b"heic", b"heix", b"hevc", b"heim", b"heis", b"mif1", b"msf1"):
        return ".heic"
    return None


class Photos:
    def __init__(self, auth: Auth, retry_scale: float = 1.0):
        self.auth, self.ep, self.http, self.scale = auth, auth.ep, auth.http, retry_scale

    def _call(self, method: str, url: str, cancel: threading.Event, notify=lambda t: None, idempotent: bool = True, **kw) -> dict:
        def once():
            try:
                return self.http.json(method, url, token=self.auth.access_token(), **kw)
            except GoogleError as e:
                if e.status == 401:
                    return self.http.json(method, url, token=self.auth.access_token(force=True), **kw)
                if not idempotent and e.status != 429:
                    e.code, e.status = "once", min(e.status or 499, 499)
                raise
        return with_retry(once, cancel, notify, scale=self.scale)

    # --- 고르기 ------------------------------------------------------------------
    def create_session(self, cancel, max_items: int = 2000) -> dict:
        return self._call("POST", f"{self.ep.picker}/sessions", cancel, body={"pickingConfig": {"maxItemCount": str(max_items)}})

    def get_session(self, sid: str, cancel, notify=lambda t: None) -> dict:
        return self._call("GET", f"{self.ep.picker}/sessions/{quote(sid, safe='')}", cancel, notify)

    def delete_session(self, sid: str) -> None:
        try:
            self.http.request("DELETE", f"{self.ep.picker}/sessions/{quote(sid, safe='')}", token=self.auth.access_token()).close()
        except GoogleError:
            pass        # 시간이 지나면 Google이 스스로 지운다

    def picked(self, sid: str, cancel, notify=lambda t: None) -> list[dict]:
        out, page = [], None
        while True:
            q = {"sessionId": sid, "pageSize": 100, **({"pageToken": page} if page else {})}
            d = self._call("GET", f"{self.ep.picker}/mediaItems?{urlencode(q)}", cancel, notify)
            out += d.get("mediaItems", [])
            page = d.get("nextPageToken")
            if not page:
                return out

    def download(self, base_url: str, dest: Path, cancel) -> tuple[str, bytes]:
        """=d: 크기를 줄이거나 자르지 않은 사진 파일. 위치를 뺀 EXIF가 남아 있다. (SHA-256, 앞부분)을 돌려준다."""
        u = urlsplit(base_url)
        host = u.hostname or ""
        if u.scheme != self.ep.media_scheme or not any(host == h or host.endswith("." + h) for h in self.ep.media_hosts):
            raise GoogleError("사진 주소가 Google 주소가 아니라서 받지 않았어요.")
        h, size, head = hashlib.sha256(), 0, b""
        with self.http.request("GET", base_url + "=d", token=self.auth.access_token()) as r, open(dest, "wb") as f:
            want = r.headers.get("Content-Length")
            try:
                while chunk := r.read(1 << 20):
                    if cancel.is_set():
                        raise Cancelled
                    size += len(chunk)
                    if size > MAX_DOWNLOAD:
                        raise GoogleError("파일이 너무 커요 (최대 1GB)")
                    head = head or chunk[:32]
                    h.update(chunk)
                    f.write(chunk)
            except OSError as e:
                raise GoogleError("사진을 받는 중에 연결이 끊겼어요.", "network") from e
        if not size or want and int(want) != size:
            raise GoogleError("사진을 끝까지 받지 못했어요.", "network")
        return h.hexdigest(), head

    # --- 저장 --------------------------------------------------------------------
    def create_album(self, title: str, cancel, notify=lambda t: None) -> dict:
        # 답을 못 받았을 때 다시 보내면 같은 앨범이 두 개 생길 수 있어 한 번만 보낸다
        return self._call("POST", f"{self.ep.library}/albums", cancel, notify, idempotent=False, body={"album": {"title": title[:500]}})

    def add_to_album(self, album_id: str, media_ids: list[str], cancel, notify=lambda t: None) -> None:
        self._call("POST", f"{self.ep.library}/albums/{quote(album_id, safe='')}:batchAddMediaItems", cancel, notify, body={"mediaItemIds": media_ids})

    def upload_bytes(self, data: bytes, mime: str, cancel, notify=lambda t: None) -> str:
        if len(data) > MAX_PHOTO:
            raise GoogleError("Google 포토는 사진 한 장에 200MB까지만 받아요.")
        head = {"Content-Type": "application/octet-stream", "X-Goog-Upload-Content-Type": mime, "X-Goog-Upload-Protocol": "raw"}

        def once(force=False):
            try:
                with self.http.request("POST", f"{self.ep.library}/uploads", token=self.auth.access_token(force), data=data, headers=head) as r:
                    return r.read().decode()
            except GoogleError as e:
                if e.status == 401 and not force:
                    return once(True)
                raise
            except OSError as e:
                raise GoogleError("사진을 보내는 중에 연결이 끊겼어요.", "network") from e
        token = with_retry(once, cancel, notify, scale=self.scale)
        if not token:
            raise GoogleError("Google이 업로드 확인을 보내지 않았어요.")
        return token

    def create_items(self, items: list[tuple[str, str]], album_id: str | None, cancel, notify=lambda t: None) -> list[dict]:
        """(업로드 토큰, 파일 이름) 최대 50개. 같은 파일은 Google이 같은 사진으로 처리해서 다시 보내도 안전하다."""
        body = {"newMediaItems": [{"simpleMediaItem": {"uploadToken": t, "fileName": n[:255]}} for t, n in items]}
        if album_id:
            body["albumId"] = album_id
        return self._call("POST", f"{self.ep.library}/mediaItems:batchCreate", cancel, notify, body=body, timeout=300).get("newMediaItemResults", [])
