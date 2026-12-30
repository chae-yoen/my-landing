"""시험용 가짜 Google 서버. 공식 문서와 API 명세의 요청·응답 모양을 따르고, 규칙을 어기면 오류를 준다.

실제 Google 계정으로 시험한 것을 대신하지 않는다.
"""

import base64
import hashlib
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlencode, urlsplit

from ggaebee.google.auth import PICK, SAVE, Endpoints

CLIENT, SECRET = "123-abc.apps.googleusercontent.com", "test-secret"


class MemorySecrets:
    persistent = True

    def __init__(self):
        self.d = {}

    def get(self, k):
        return self.d.get(k)

    def set(self, k, v):
        self.d[k] = v

    def delete(self, k):
        self.d.pop(k, None)


class FakeGoogle:
    def __init__(self, library=None, pick_after=1):
        self.library = library or []            # [{id, filename, mimeType, data, width, height, type, createTime}]
        self.pick_after = pick_after
        self.email, self.deny, self.withhold = "tester@example.com", False, set()
        self.codes, self.access, self.refresh, self.revoked = {}, {}, {}, []
        self.sessions, self.deleted, self.polls = {}, [], 0
        self.albums, self.items, self.uploads, self.creating = {}, {}, {}, 0
        self.lag, self.sending, self.most, self.clashes = 0, 0, 0, 0       # 보내는 데 걸리는 시간, 동시에 받은 수
        self.fail = []                          # [(경로 일부, 상태, 몇 번)]
        self.log, self.gen, self.n = [], 0, 0
        self.lock = threading.Lock()
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), self._handler())
        self.server.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    @property
    def endpoints(self):
        u = self.url
        return Endpoints(f"{u}/auth", f"{u}/token", f"{u}/revoke", f"{u}/picker/v1", f"{u}/library/v1", ("127.0.0.1",), "http")

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    def next(self, prefix):
        with self.lock:
            self.n += 1
            return f"{prefix}{self.n}"

    def expire_urls(self):
        self.gen += 1

    def count(self, part):
        return sum(part in line for line in self.log)

    def _handler(self):
        g = self

        class H(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):
                pass

            def out(self, code, body, kind="application/json"):
                if not isinstance(body, bytes):
                    body = json.dumps(body).encode()
                self.send_response(code)
                self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def err(self, code, status, msg="nope"):
                self.out(code, {"error": {"code": code, "status": status, "message": msg}})

            def scope(self, need):
                a = g.access.get(self.headers.get("Authorization", "").removeprefix("Bearer "))
                if not a or a["until"] < time.time():
                    self.err(401, "UNAUTHENTICATED")
                elif need not in a["scopes"]:
                    self.err(403, "PERMISSION_DENIED", "Request had insufficient authentication scopes.")
                else:
                    return True

            def handle_any(self):
                n = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(n) if n else b""
                u = urlsplit(self.path)
                g.log.append(f"{self.command} {u.path}")
                for f in g.fail:
                    if f[0] in f"{self.command} {u.path}" and f[2] > 0:
                        f[2] -= 1
                        return self.err(f[1], "FAKE", "fake failure")
                q = {k: v[0] for k, v in parse_qs(u.query).items()}
                p = u.path
                if p == "/auth":
                    return self.auth(q)
                if p == "/token":
                    return self.token({k: v[0] for k, v in parse_qs(body.decode()).items()})
                if p == "/revoke":
                    t = parse_qs(body.decode())["token"][0]
                    g.revoked.append(t)
                    g.refresh.pop(t, None)
                    return self.out(200, {})
                if p.startswith("/picker/v1/"):
                    return self.scope(PICK) and self.picker(p[11:], q, body)
                if p.startswith("/media/"):
                    return self.scope(PICK) and self.media(p)
                if p.startswith("/library/v1/"):
                    return self.scope(SAVE) and self.lib(p[12:], body)
                self.err(404, "NOT_FOUND")

            do_GET = do_POST = do_DELETE = handle_any

            def auth(self, q):
                assert q["client_id"] == CLIENT and q["code_challenge_method"] == "S256" and q["response_type"] == "code"
                assert q["redirect_uri"].startswith("http://127.0.0.1:")
                if g.deny:
                    r = {"error": "access_denied", "state": q["state"]}
                else:
                    code = g.next("code")
                    scopes = [s for s in q["scope"].split() if s not in g.withhold]
                    g.codes[code] = {**q, "scopes": scopes}
                    r = {"code": code, "state": q["state"], "scope": " ".join(scopes)}
                self.send_response(302)
                self.send_header("Location", f"{q['redirect_uri']}/?{urlencode(r)}")
                self.send_header("Content-Length", "0")
                self.end_headers()

            def token(self, f):
                if f.get("client_id") != CLIENT or f.get("client_secret") != SECRET:
                    return self.out(401, {"error": "invalid_client"})
                if f["grant_type"] == "authorization_code":
                    c = g.codes.pop(f["code"], None)
                    want = base64.urlsafe_b64encode(hashlib.sha256(f["code_verifier"].encode()).digest()).rstrip(b"=").decode()
                    if not c or c["code_challenge"] != want or c["redirect_uri"] != f["redirect_uri"]:
                        return self.out(400, {"error": "invalid_grant"})
                    r = g.next("refresh")
                    g.refresh[r] = c["scopes"]
                    claims = base64.urlsafe_b64encode(json.dumps({"email": g.email}).encode()).rstrip(b"=").decode()
                    extra = {"refresh_token": r, "id_token": f"x.{claims}.x"}
                    scopes = c["scopes"]
                else:
                    scopes, extra = g.refresh.get(f["refresh_token"]), {}
                    if scopes is None:
                        return self.out(400, {"error": "invalid_grant", "error_description": "Token has been expired or revoked."})
                a = g.next("access")
                g.access[a] = {"scopes": scopes, "until": time.time() + 3600}
                self.out(200, {"access_token": a, "expires_in": 3599, "token_type": "Bearer", "scope": " ".join(scopes), **extra})

            def picker(self, p, q, body):
                if p == "sessions" and self.command == "POST":
                    cfg = json.loads(body)["pickingConfig"]
                    assert int(cfg["maxItemCount"]) <= 2000
                    s = g.next("s")
                    g.sessions[s] = 0
                    return self.out(200, {"id": s, "pickerUri": f"{g.url}/pick/{s}", "mediaItemsSet": False,
                                          "pollingConfig": {"pollInterval": "5s", "timeoutIn": "1800s"}, "expireTime": "2099-01-01T00:00:00Z"})
                sid = q.get("sessionId") or p.split("/")[-1]
                if sid not in g.sessions:
                    return self.err(404, "NOT_FOUND")
                if self.command == "DELETE":
                    del g.sessions[sid]
                    g.deleted.append(sid)
                    return self.out(200, {})
                if p.startswith("sessions/"):
                    g.sessions[sid] += 1
                    ready = g.sessions[sid] >= g.pick_after
                    return self.out(200, {"id": sid, "mediaItemsSet": ready, **({} if ready else {"pollingConfig": {"pollInterval": "5s", "timeoutIn": "1700s"}})})
                if g.sessions[sid] < g.pick_after:
                    return self.err(400, "FAILED_PRECONDITION")
                at, size = int(q.get("pageToken") or 0), min(int(q["pageSize"]), 100)
                page = [{"id": m["id"], "type": m.get("type", "PHOTO"), "createTime": m.get("createTime", "2026-12-20T03:04:05Z"),
                         "mediaFile": {"baseUrl": f"{g.url}/media/{g.gen}/{m['id']}", "mimeType": m.get("mimeType", "image/jpeg"), "filename": m["filename"],
                                       "mediaFileMetadata": {"width": m["width"], "height": m["height"], "cameraMake": "samsung", "cameraModel": "SM-S928N", "photoMetadata": {}}}}
                        for m in g.library[at:at + size]]
                self.out(200, {"mediaItems": page, **({"nextPageToken": str(at + size)} if at + size < len(g.library) else {})})

            def media(self, p):
                _, _, gen, mid = p.split("/")
                if not mid.endswith("=d"):
                    return self.err(400, "INVALID_ARGUMENT", "missing size")
                if int(gen) != g.gen:
                    return self.err(403, "PERMISSION_DENIED", "url expired")
                self.out(200, next(m["data"] for m in g.library if m["id"] == mid[:-2]), "image/jpeg")

            def lib(self, p, body):
                if p == "uploads":
                    assert self.headers["X-Goog-Upload-Protocol"] == "raw" and self.headers["Content-Type"] == "application/octet-stream"
                    assert self.headers["X-Goog-Upload-Content-Type"].startswith("image/")
                    with g.lock:
                        g.sending += 1
                        g.most = max(g.most, g.sending)
                    time.sleep(g.lag)
                    with g.lock:
                        g.sending -= 1
                    t = g.next("up")
                    g.uploads[t] = body
                    return self.out(200, t.encode(), "text/plain")
                d = json.loads(body or b"{}")
                if p == "albums" and self.command == "POST":
                    a = {"id": g.next("album"), "title": d["album"]["title"], "productUrl": "https://photos.google.com/lr/album/x", "isWriteable": True}
                    g.albums[a["id"]] = {**a, "items": []}
                    return self.out(200, a)
                if p.endswith(":batchAddMediaItems"):
                    a = g.albums.get(p.split("/")[1].split(":")[0])
                    if not a or any(i not in g.items for i in d["mediaItemIds"]) or len(d["mediaItemIds"]) > 50:
                        return self.err(400, "INVALID_ARGUMENT")
                    a["items"] += d["mediaItemIds"]
                    return self.out(200, {})
                if p == "mediaItems:batchCreate":
                    with g.lock:
                        g.creating += 1
                        clash = g.creating > 1
                        g.clashes += clash
                    time.sleep(.02)
                    with g.lock:
                        g.creating -= 1
                    if clash:
                        return self.err(500, "INTERNAL", "concurrent write")
                    album = d.get("albumId")
                    if len(d["newMediaItems"]) > 50 or album and album not in g.albums:
                        return self.err(400, "INVALID_ARGUMENT", "Invalid album ID." if album else "too many")
                    res = []
                    for x in d["newMediaItems"]:
                        s = x["simpleMediaItem"]
                        data = g.uploads.get(s["uploadToken"])
                        shy = getattr(g, "flaky", {})
                        if data is None or s["fileName"] in getattr(g, "refuse", ()) or shy.get(s["fileName"]):
                            shy[s["fileName"]] = shy.get(s["fileName"], 1) - 1
                            res.append({"uploadToken": s["uploadToken"], "status": {"code": 13, "message": getattr(g, "why", "Internal error")}})
                            continue
                        mid = "m" + hashlib.sha256(data).hexdigest()[:12]       # 같은 파일은 같은 사진
                        g.items[mid] = {"name": s["fileName"], "data": data}
                        if album:
                            g.albums[album]["items"].append(mid)
                        res.append({"uploadToken": s["uploadToken"], "status": {"message": "Success"},
                                    "mediaItem": {"id": mid, "productUrl": f"https://photos.google.com/lr/photo/{mid}", "filename": s["fileName"]}})
                    return self.out(207 if any("mediaItem" not in r for r in res) else 200, {"newMediaItemResults": res})
                self.err(404, "NOT_FOUND")

        return H
