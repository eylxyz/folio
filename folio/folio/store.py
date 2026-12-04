"""Open-document sessions: the server holds each PDF in memory, applies edits,
and keeps on-disk snapshots for undo/redo."""
from __future__ import annotations
import json
import os
import shutil
import tempfile
import threading
import time
import uuid
from pathlib import Path

import pymupdf

from . import config

# MuPDF is not thread-safe: every touch of a Document goes through this lock.
LOCK = threading.RLock()


class NeedsPassword(Exception):
    pass


class Session:
    def __init__(self, data: bytes, name: str, path: str | None = None, source: str | None = None):
        self.id = uuid.uuid4().hex
        self.name = name or "document.pdf"
        self.path = path
        self.source = source
        self.password = None
        self.doc = pymupdf.open(stream=data, filetype="pdf")
        if not self.doc.is_pdf:
            raise ValueError("Not a PDF file")
        self.tmpdir = tempfile.mkdtemp(prefix="folio-")
        self.undo_stack: list[str] = []
        self.redo_stack: list[str] = []
        self.rev = 1
        self.struct_rev = 1
        self.page_rev = [1] * max(len(self.doc), 0)
        self.dirty = False
        self.backed_up = False
        self.last_access = time.time()
        self.mtime = os.path.getmtime(path) if path and os.path.exists(path) else None

    # ---------- password ----------
    @property
    def locked(self) -> bool:
        return bool(self.doc.is_encrypted and self.doc.needs_pass)

    def unlock(self, password: str) -> bool:
        with LOCK:
            if self.doc.authenticate(password):
                self.password = password
                self.page_rev = [self.rev] * len(self.doc)
                return True
            return False

    # ---------- snapshots ----------
    def _snapshot(self) -> str:
        fd, fn = tempfile.mkstemp(suffix=".pdf", dir=self.tmpdir)
        with os.fdopen(fd, "wb") as f:
            f.write(self.doc.tobytes())
        return fn

    def _restore(self, fn: str) -> None:
        with open(fn, "rb") as f:
            data = f.read()
        self.doc.close()
        self.doc = pymupdf.open(stream=data, filetype="pdf")
        if self.password:
            self.doc.authenticate(self.password)

    @staticmethod
    def _drop(fn: str) -> None:
        try:
            os.remove(fn)
        except OSError:
            pass

    def _bump(self, changed) -> None:
        self.rev += 1
        n = len(self.doc)
        if changed is None or n != len(self.page_rev):
            self.struct_rev += 1
            self.page_rev = [self.rev] * n
        else:
            for i in changed:
                if 0 <= i < n:
                    self.page_rev[i] = self.rev

    def mutate(self, fn):
        """Run fn(doc) as one undoable step. fn returns the set of changed page
        indices, or None if the page structure changed."""
        with LOCK:
            snap = self._snapshot()
            try:
                changed = fn(self.doc)
            except Exception:
                self._restore(snap)
                self._drop(snap)
                self._bump(None)
                raise
            self.undo_stack.append(snap)
            while len(self.undo_stack) > config.MAX_UNDO:
                self._drop(self.undo_stack.pop(0))
            for r in self.redo_stack:
                self._drop(r)
            self.redo_stack.clear()
            self._bump(changed)
            self.dirty = True
            return changed

    def undo(self) -> bool:
        with LOCK:
            if not self.undo_stack:
                return False
            self.redo_stack.append(self._snapshot())
            snap = self.undo_stack.pop()
            self._restore(snap)
            self._drop(snap)
            self._bump(None)
            self.dirty = True
            return True

    def redo(self) -> bool:
        with LOCK:
            if not self.redo_stack:
                return False
            self.undo_stack.append(self._snapshot())
            snap = self.redo_stack.pop()
            self._restore(snap)
            self._drop(snap)
            self._bump(None)
            self.dirty = True
            return True

    # ---------- output ----------
    def to_bytes(self, flatten: bool = False) -> bytes:
        with LOCK:
            if not flatten:
                return self.doc.tobytes(garbage=3, deflate=True)
            tmp = pymupdf.open(stream=self.doc.tobytes(), filetype="pdf")
            if self.password:
                tmp.authenticate(self.password)
            tmp.bake(annots=True, widgets=True)
            data = tmp.tobytes(garbage=3, deflate=True)
            tmp.close()
            return data

    def save_to_path(self) -> str:
        if not self.path:
            raise ValueError("This document has no file on disk; use Download instead.")
        target = Path(self.path)
        with LOCK:
            if target.exists() and not self.backed_up:
                _backup(target)
                self.backed_up = True
            data = self.doc.tobytes(garbage=3, deflate=True)
        tmp = target.with_name(f".{target.name}.folio-tmp")
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, target)
        self.dirty = False
        self.mtime = os.path.getmtime(target)
        return str(target)

    def close(self) -> None:
        with LOCK:
            try:
                self.doc.close()
            except Exception:
                pass
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    # ---------- info ----------
    def info(self) -> dict:
        with LOCK:
            self.last_access = time.time()
            pages = []
            if not self.locked:
                for i, p in enumerate(self.doc):
                    r = p.rect
                    pages.append({"w": round(r.width, 3), "h": round(r.height, 3),
                                  "rot": p.rotation, "rev": self.page_rev[i]})
            return {
                "id": self.id,
                "name": self.name,
                "path": self.path,
                "source": self.source,
                "locked": self.locked,
                "pages": pages,
                "rev": self.rev,
                "struct_rev": self.struct_rev,
                "dirty": self.dirty,
                "can_undo": bool(self.undo_stack),
                "can_redo": bool(self.redo_stack),
                "has_text": (not self.locked) and _has_text(self.doc),
                "has_fields": (not self.locked) and bool(self.doc.is_form_pdf),
            }


def _has_text(doc, sample: int = 6) -> bool:
    for i in range(min(sample, len(doc))):
        if doc[i].get_text("text").strip():
            return True
    return False


def _backup(path: Path) -> None:
    config.ensure_dirs()
    stamp = time.strftime("%Y%m%d-%H%M%S")
    shutil.copy2(path, config.BACKUP_DIR / f"{stamp}-{path.name}")
    backups = sorted(config.BACKUP_DIR.glob("*.pdf"), key=lambda p: p.stat().st_mtime)
    for old in backups[:-config.MAX_BACKUPS]:
        try:
            old.unlink()
        except OSError:
            pass


class Store:
    def __init__(self):
        self.sessions: dict[str, Session] = {}
        self.lock = threading.Lock()

    def get(self, sid: str) -> Session | None:
        s = self.sessions.get(sid)
        if s:
            s.last_access = time.time()
        return s

    def add(self, s: Session) -> Session:
        with self.lock:
            self._evict()
            self.sessions[s.id] = s
        if s.path:
            add_recent(s.path)
        return s

    def open_path(self, path: str) -> Session:
        p = Path(path).expanduser()
        if not p.is_file():
            raise FileNotFoundError(f"File not found: {p}")
        p = p.resolve()
        mtime = os.path.getmtime(p)
        with self.lock:
            for s in list(self.sessions.values()):
                if s.path == str(p):
                    if s.mtime == mtime:
                        return s  # same file, keep any unsaved edits
                    if not s.dirty:
                        s.close()
                        del self.sessions[s.id]
        with open(p, "rb") as f:
            head = f.read(1024)
            if b"%PDF" not in head:
                raise ValueError(f"Not a PDF file: {p}")
            data = head + f.read()
        return self.add(Session(data, p.name, path=str(p)))

    def _evict(self, max_idle: float = 12 * 3600) -> None:
        now = time.time()
        for sid, s in list(self.sessions.items()):
            if not s.dirty and now - s.last_access > max_idle:
                s.close()
                del self.sessions[sid]


def load_recent() -> list[dict]:
    try:
        items = json.loads(config.RECENT_FILE.read_text("utf-8"))
        return [i for i in items if isinstance(i, dict) and "path" in i]
    except Exception:
        return []


def add_recent(path: str) -> None:
    config.ensure_dirs()
    items = [i for i in load_recent() if i["path"] != path]
    items.insert(0, {"path": path, "name": os.path.basename(path), "time": time.time()})
    try:
        config.RECENT_FILE.write_text(json.dumps(items[:30], indent=1), "utf-8")
    except OSError:
        pass


STORE = Store()
