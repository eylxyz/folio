"""`folio-open FILE.pdf` - make sure the local server is running, then open the
file in the editor (in Firefox if it is installed). This is the program you
register as the PDF handler in Firefox / your OS."""
from __future__ import annotations
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

from . import config


def is_running(timeout: float = 0.6) -> bool:
    try:
        with urllib.request.urlopen(config.base_url() + "/api/health", timeout=timeout) as r:
            return json.load(r).get("app") == "folio"
    except Exception:
        return False


def start_background() -> None:
    config.ensure_dirs()
    log = open(config.LOG_FILE, "ab")
    exe = sys.executable
    kwargs = {"stdout": log, "stderr": log, "stdin": subprocess.DEVNULL, "close_fds": True}
    if sys.platform == "win32":
        pyw = Path(exe).with_name("pythonw.exe")
        if pyw.exists():
            exe = str(pyw)
        kwargs["creationflags"] = 0x00000008 | 0x00000200 | 0x08000000  # DETACHED | NEW_GROUP | NO_WINDOW
    else:
        kwargs["start_new_session"] = True
    subprocess.Popen([exe, "-m", "folio", "serve"], **kwargs)


def ensure_running() -> bool:
    if is_running():
        return True
    start_background()
    for _ in range(100):
        time.sleep(0.1)
        if is_running(0.3):
            return True
    return False


def _firefox() -> list[str] | None:
    env = os.environ.get("FOLIO_BROWSER")
    if env:
        return [env]
    if sys.platform == "darwin":
        for app in ("/Applications/Firefox.app", str(Path.home() / "Applications/Firefox.app"),
                    "/Applications/Firefox Developer Edition.app", "/Applications/Firefox Nightly.app"):
            if os.path.isdir(app):
                return ["open", "-a", app]
        return None
    if sys.platform == "win32":
        for base in (os.environ.get("ProgramFiles"), os.environ.get("ProgramFiles(x86)"),
                     os.environ.get("LOCALAPPDATA")):
            if base:
                for sub in ("Mozilla Firefox", "Firefox Developer Edition", "Firefox Nightly"):
                    exe = Path(base) / sub / "firefox.exe"
                    if exe.exists():
                        return [str(exe), "-new-tab"]
        return None
    for name in ("firefox", "firefox-esr", "firefox-developer-edition", "firefox-nightly"):
        exe = shutil.which(name)
        if exe:
            return [exe, "--new-tab"]
    return None


def open_in_browser(url: str) -> None:
    cmd = _firefox()
    if cmd:
        try:
            subprocess.Popen(cmd + [url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             start_new_session=(sys.platform != "win32"))
            return
        except OSError:
            pass
    webbrowser.open(url)


START_MARKER = ".folio-start"  # "open" this file to just start the server (used at login on macOS)


def open_files(paths: list[str]) -> int:
    background = any(p.endswith(START_MARKER) for p in paths)
    paths = [p for p in paths if not p.endswith(START_MARKER)]
    if not ensure_running():
        msg = f"Folio could not start. See {config.LOG_FILE}"
        print(msg, file=sys.stderr)
        if not background:
            _gui_error(msg)
        return 1
    if not paths and not background:
        open_in_browser(config.base_url() + "/")
    for p in paths:
        if p.startswith("file://"):
            p = urllib.request.url2pathname(urllib.parse.urlparse(p).path)
        full = str(Path(p).expanduser().resolve())
        open_in_browser(config.base_url() + "/open?path=" + urllib.parse.quote(full))
    return 0


def _gui_error(msg: str) -> None:
    try:
        if sys.platform == "win32":
            import ctypes
            ctypes.windll.user32.MessageBoxW(0, msg, "Folio", 0x10)
        elif sys.platform == "darwin":
            subprocess.run(["osascript", "-e", f'display alert "Folio" message {json.dumps(msg)}'])
    except Exception:
        pass


def main() -> int:
    return open_files([a for a in sys.argv[1:] if not a.startswith("-")])


if __name__ == "__main__":
    sys.exit(main())
