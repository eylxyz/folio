from __future__ import annotations

import argparse
import json
import sys
import urllib.request

from . import __version__, config


def main(argv=None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    # `folio file.pdf` is shorthand for `folio open file.pdf`
    if argv and argv[0] not in ("serve", "open", "stop", "status", "-h", "--help", "--version"):
        argv = ["open"] + argv
    ap = argparse.ArgumentParser(prog="folio", description="Folio - local PDF editor with OCR")
    ap.add_argument("--version", action="version", version=f"folio {__version__}")
    sub = ap.add_subparsers(dest="cmd")
    sv = sub.add_parser("serve", help="run the server in the foreground")
    sv.add_argument("--port", type=int)
    sv.add_argument("--browser", action="store_true", help="open the home page in the browser")
    op = sub.add_parser("open", help="open PDF file(s) in the editor (starts the server if needed)")
    op.add_argument("files", nargs="*")
    sub.add_parser("stop", help="stop the background server")
    sub.add_parser("status", help="is the server running?")
    a = ap.parse_args(argv)

    if a.cmd in (None, "serve"):
        if sys.stdout is None or sys.stderr is None:  # pythonw.exe on Windows has no console
            config.ensure_dirs()
            log = open(config.LOG_FILE, "a", buffering=1, encoding="utf-8")
            sys.stdout = sys.stdout or log
            sys.stderr = sys.stderr or log
        if getattr(a, "port", None):
            config.PORT = a.port
        from .server import serve
        serve(open_browser=config.base_url() + "/" if getattr(a, "browser", False) else None)
        return 0
    if a.cmd == "open":
        from .launcher import open_files
        return open_files(a.files)
    if a.cmd == "stop":
        req = urllib.request.Request(config.base_url() + "/api/shutdown", data=b"{}", method="POST",
                                     headers={"X-Folio": "1"})
        try:
            urllib.request.urlopen(req, timeout=3)
            print("Folio stopped.")
        except Exception:
            print("Folio is not running.")
        return 0
    if a.cmd == "status":
        try:
            with urllib.request.urlopen(config.base_url() + "/api/health", timeout=2) as r:
                info = json.load(r)
            print(f"Folio {info['version']} running at {config.base_url()} (pid {info['pid']})")
            o = info["ocr"]
            print("OCR:", (o["version"] + " - languages: " + ", ".join(o["languages"])) if o["available"]
                  else "Tesseract not found")
        except Exception:
            print("Folio is not running.")
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
