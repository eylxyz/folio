"""Local HTTP server (127.0.0.1 only) serving the editor UI and its JSON API."""
from __future__ import annotations
import json
import mimetypes
import os
import re
import sys
import threading
import time
import traceback
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import __version__, config, ocr, ops
from .store import LOCK, STORE, Session, load_recent

STATIC = Path(__file__).parent / "static"


class HTTPError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


ROUTES = []


def route(method, pattern):
    def deco(fn):
        ROUTES.append((method, re.compile("^" + pattern + "$"), fn))
        return fn
    return deco


def _session(sid) -> Session:
    s = STORE.get(sid)
    if not s:
        raise HTTPError(404, "This document is no longer open. Re-open the file.")
    if s.locked:
        raise HTTPError(423, "Document is password-protected")
    return s


def _filename_from_url(url: str) -> str:
    name = os.path.basename(urllib.parse.unquote(urllib.parse.urlparse(url).path)) or "document.pdf"
    return name if name.lower().endswith(".pdf") else name + ".pdf"


class Handler(BaseHTTPRequestHandler):
    server_version = f"Folio/{__version__}"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # quiet by default
        if os.environ.get("FOLIO_DEBUG"):
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    # ---- plumbing ----
    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").lower()
        return host in (f"127.0.0.1:{config.PORT}", f"localhost:{config.PORT}")

    def _send(self, status, body: bytes, ctype="application/json", headers=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def json(self, obj, status=200):
        self._send(status, json.dumps(obj).encode("utf-8"))

    def redirect(self, url):
        self._send(302, b"", "text/plain", {"Location": url})

    def body(self) -> bytes:
        if self._raw is None:
            raise HTTPError(413, "File too large")
        return self._raw

    def _read_body(self) -> None:
        """Always drain the request body so keep-alive connections stay in sync."""
        n = int(self.headers.get("Content-Length") or 0)
        if n > config.MAX_UPLOAD:
            self._raw = None
            self.close_connection = True
            return
        self._raw = self.rfile.read(n) if n else b""

    def body_json(self) -> dict:
        raw = self.body()
        try:
            return json.loads(raw or b"{}")
        except json.JSONDecodeError:
            raise HTTPError(400, "Bad JSON")

    @property
    def query(self) -> dict:
        q = urllib.parse.urlparse(self.path).query
        return {k: v[-1] for k, v in urllib.parse.parse_qs(q).items()}

    def _dispatch(self, method):
        self._read_body()
        if not self._host_ok():
            return self._send(403, b"Forbidden host", "text/plain")
        path = urllib.parse.urlparse(self.path).path
        # API calls that change state must carry our custom header. Browsers refuse to
        # send custom headers cross-origin without a CORS preflight (which we never
        # approve), so other websites cannot drive this server.
        if method in ("POST", "PUT", "DELETE") and self.headers.get("X-Folio") != "1":
            return self._send(403, b"Missing X-Folio header", "text/plain")
        for m, rx, fn in ROUTES:
            if m != method and not (m == "GET" and method == "HEAD"):
                continue
            mt = rx.match(path)
            if mt:
                try:
                    return fn(self, *mt.groups())
                except HTTPError as e:
                    return self.json({"error": e.message}, e.status)
                except (ValueError, FileNotFoundError, RuntimeError, KeyError) as e:
                    return self.json({"error": str(e) or e.__class__.__name__}, 400)
                except (BrokenPipeError, ConnectionResetError):
                    return
                except Exception as e:  # noqa: BLE001
                    traceback.print_exc()
                    return self.json({"error": f"{e.__class__.__name__}: {e}"}, 500)
        self._send(404, b"Not found", "text/plain")

    def do_GET(self):
        self._dispatch("GET")

    def do_HEAD(self):
        self._dispatch("HEAD")

    def do_POST(self):
        self._dispatch("POST")

    def do_OPTIONS(self):
        self._send(403, b"", "text/plain")


# ------------------------------------------------------------------ pages / static

def _static(h, name, ctype=None):
    f = (STATIC / name).resolve()
    if STATIC.resolve() not in f.parents or not f.is_file():
        raise HTTPError(404, "Not found")
    ctype = ctype or mimetypes.guess_type(str(f))[0] or "application/octet-stream"
    if ctype.startswith("text/") or ctype.endswith("javascript"):
        ctype += "; charset=utf-8"
    h._send(200, f.read_bytes(), ctype, {"Cache-Control": "no-cache"})


@route("GET", "/")
def home(h):
    _static(h, "index.html")


@route("GET", "/edit/([0-9a-f]{32})")
def edit_page(h, sid):
    if not STORE.get(sid):
        return h.redirect("/?missing=1")
    _static(h, "editor.html")


@route("GET", "/static/(.+)")
def static(h, name):
    _static(h, name)


@route("GET", "/favicon.ico")
def favicon(h):
    _static(h, "icon.svg", "image/svg+xml")


@route("GET", "/open")
def open_get(h):
    """Entry point used by the launcher and the Firefox extension:
    /open?path=/abs/file.pdf  or  /open?url=https://…/file.pdf"""
    q = h.query
    if q.get("path"):
        path = q["path"]
        if path.startswith("file://"):
            path = urllib.request.url2pathname(urllib.parse.urlparse(path).path)
        if not path.lower().endswith(".pdf"):
            raise HTTPError(400, "Only .pdf files can be opened")
        s = STORE.open_path(path)
    elif q.get("url"):
        url = q["url"]
        if not url.startswith(("http://", "https://")):
            raise HTTPError(400, "Only http(s) URLs")
        req = urllib.request.Request(url, headers={"User-Agent": f"Folio/{__version__}"})
        with urllib.request.urlopen(req, timeout=60) as r:
            data = r.read(config.MAX_UPLOAD + 1)
        s = STORE.add(Session(data, _filename_from_url(url), source=url))
    else:
        return h.redirect("/")
    h.redirect(f"/edit/{s.id}")


# ------------------------------------------------------------------ app-level API

@route("GET", "/api/health")
def health(h):
    h.json({"app": "folio", "version": __version__, "ocr": ocr.status(), "pid": os.getpid()})


@route("GET", "/api/recent")
def recent(h):
    items = [i for i in load_recent() if os.path.exists(i["path"])]
    h.json({"recent": items[:20]})


@route("POST", "/api/upload")
def upload(h):
    q = h.query
    data = h.body()
    if b"%PDF" not in data[:1024]:
        raise HTTPError(400, "That file is not a PDF")
    name = q.get("name") or (_filename_from_url(q["source"]) if q.get("source") else "document.pdf")
    s = STORE.add(Session(data, name, source=q.get("source")))
    h.json({"id": s.id, "url": f"/edit/{s.id}"})


@route("POST", "/api/open-path")
def open_path(h):
    s = STORE.open_path(h.body_json().get("path", ""))
    h.json({"id": s.id, "url": f"/edit/{s.id}"})


@route("GET", "/api/jobs/([0-9a-f]+)")
def job(h, jid):
    j = ocr.JOBS.get(jid)
    if not j:
        raise HTTPError(404, "No such job")
    h.json(j)


@route("POST", "/api/shutdown")
def shutdown(h):
    h.json({"ok": True})
    threading.Thread(target=h.server.shutdown, daemon=True).start()


# ------------------------------------------------------------------ document API

@route("GET", "/api/doc/([0-9a-f]{32})")
def doc_info(h, sid):
    s = STORE.get(sid)
    if not s:
        raise HTTPError(404, "This document is no longer open. Re-open the file.")
    h.json(s.info())


@route("POST", "/api/doc/([0-9a-f]{32})/unlock")
def unlock(h, sid):
    s = STORE.get(sid)
    if not s:
        raise HTTPError(404, "Document not open")
    if not s.unlock(h.body_json().get("password", "")):
        raise HTTPError(403, "Wrong password")
    h.json(s.info())


@route("GET", r"/api/doc/([0-9a-f]{32})/page/(\d+)\.png")
def page_png(h, sid, n):
    s = _session(sid)
    scale = float(h.query.get("s", 1.5))
    with LOCK:
        png = ops.render(ops.get_page(s.doc, n), scale)
    h._send(200, png, "image/png", {"Cache-Control": "private, max-age=86400"})


@route("GET", r"/api/doc/([0-9a-f]{32})/page/(\d+)/(text|annots|fields)")
def page_data(h, sid, n, kind):
    s = _session(sid)
    with LOCK:
        page = ops.get_page(s.doc, n)
        data = {"text": ops.page_text, "annots": ops.page_annots, "fields": ops.page_fields}[kind](page)
    h.json({kind: data} if kind != "text" else data)


@route("GET", r"/api/doc/([0-9a-f]{32})/search")
def search(h, sid):
    s = _session(sid)
    q = h.query.get("q", "").strip()
    if not q:
        return h.json({"results": []})
    with LOCK:
        h.json({"results": ops.search(s.doc, q)})


@route("POST", r"/api/doc/([0-9a-f]{32})/op")
def doc_op(h, sid):
    s = _session(sid)
    p = h.body_json()
    fn = ops.OPS.get(p.get("op"))
    if not fn:
        raise HTTPError(400, f"Unknown operation {p.get('op')!r}")
    s.mutate(lambda doc: fn(doc, p))
    h.json(s.info())


@route("POST", r"/api/doc/([0-9a-f]{32})/(undo|redo)")
def undo_redo(h, sid, which):
    s = _session(sid)
    (s.undo if which == "undo" else s.redo)()
    h.json(s.info())


@route("POST", r"/api/doc/([0-9a-f]{32})/merge")
def merge(h, sid):
    s = _session(sid)
    data = h.body()
    at = h.query.get("at")
    s.mutate(lambda doc: ops.merge(doc, data, int(at) if at not in (None, "") else None))
    h.json(s.info())


@route("POST", r"/api/doc/([0-9a-f]{32})/ocr")
def ocr_start(h, sid):
    s = _session(sid)
    if not ocr.find_tesseract():
        raise HTTPError(400, "Tesseract OCR is not installed. Run the installer again or see README.")
    p = h.body_json()
    jid = ocr.start_job(s, p.get("lang", "eng"), p.get("pages"), bool(p.get("skip_text", True)),
                        int(p.get("dpi", 300)), bool(p.get("auto_rotate", True)))
    h.json({"job": jid})


@route("POST", r"/api/doc/([0-9a-f]{32})/ocr-region")
def ocr_region(h, sid):
    s = _session(sid)
    p = h.body_json()
    with LOCK:
        page = ops.get_page(s.doc, p["page"])
    h.json({"text": ocr.ocr_region(page, p["rect"], p.get("lang", "eng"))})


@route("POST", r"/api/doc/([0-9a-f]{32})/save")
def save(h, sid):
    s = _session(sid)
    path = s.save_to_path()
    h.json({"saved": path, **s.info()})


def _disposition(name, inline=False):
    quoted = urllib.parse.quote(name)
    ascii_name = name.encode("ascii", "replace").decode().replace('"', "")
    return f"{'inline' if inline else 'attachment'}; filename=\"{ascii_name}\"; filename*=UTF-8''{quoted}"


@route("GET", r"/api/doc/([0-9a-f]{32})/download")
def download(h, sid):
    s = _session(sid)
    q = h.query
    data = s.to_bytes(flatten=q.get("flatten") == "1")
    name = s.name if q.get("flatten") != "1" else re.sub(r"(\.pdf)?$", "-flattened.pdf", s.name, 1, re.I)
    h._send(200, data, "application/pdf", {"Content-Disposition": _disposition(name, q.get("inline") == "1")})


@route("GET", r"/api/doc/([0-9a-f]{32})/extract")
def extract(h, sid):
    s = _session(sid)
    pages = [int(x) for x in h.query.get("pages", "").split(",") if x.strip().isdigit()]
    with LOCK:
        for i in pages:
            ops.get_page(s.doc, i)
        data = ops.extract(s.doc, pages)
    base = re.sub(r"\.pdf$", "", s.name, flags=re.I)
    h._send(200, data, "application/pdf", {"Content-Disposition": _disposition(f"{base}-pages.pdf")})


@route("GET", r"/api/doc/([0-9a-f]{32})/text\.txt")
def export_text(h, sid):
    s = _session(sid)
    with LOCK:
        parts = [f"--- Page {i + 1} ---\n{p.get_text('text', sort=True)}" for i, p in enumerate(s.doc)]
    base = re.sub(r"\.pdf$", "", s.name, flags=re.I)
    h._send(200, "\n".join(parts).encode("utf-8"), "text/plain; charset=utf-8",
            {"Content-Disposition": _disposition(f"{base}.txt")})


# ------------------------------------------------------------------ run

class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = sys.platform != "win32"


def serve(open_browser: str | None = None):
    config.ensure_dirs()
    httpd = Server((config.HOST, config.PORT), Handler)
    print(f"Folio {__version__} running at {config.base_url()}  (Ctrl+C to stop)", flush=True)
    st = ocr.status()
    print("OCR:", st["version"] or "Tesseract NOT found - OCR disabled", flush=True)
    if open_browser:
        from .launcher import open_in_browser
        threading.Timer(0.3, open_in_browser, args=(open_browser,)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
