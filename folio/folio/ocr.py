"""OCR via the Tesseract command-line engine.

Pages are rendered upright (rotation applied), Tesseract returns word boxes,
and the words are written back onto the original page as invisible text
(render mode 3) - the page looks identical but becomes searchable/selectable."""
from __future__ import annotations
import csv
import re
import io
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor

import pymupdf

from .store import LOCK

_WIN_PATHS = [
    r"C:\Program Files\Tesseract-OCR\tesseract.exe",
    r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe",
    os.path.expandvars(r"%LOCALAPPDATA%\Programs\Tesseract-OCR\tesseract.exe"),
]
_UNIX_PATHS = ["/opt/homebrew/bin/tesseract", "/usr/local/bin/tesseract", "/usr/bin/tesseract",
               "/opt/local/bin/tesseract", "/snap/bin/tesseract"]
_NO_WINDOW = 0x08000000 if sys.platform == "win32" else 0


def find_tesseract() -> str | None:
    env = os.environ.get("FOLIO_TESSERACT")
    if env and os.path.isfile(env):
        return env
    found = shutil.which("tesseract")
    if found:
        return found
    for p in (_WIN_PATHS if sys.platform == "win32" else _UNIX_PATHS):
        if os.path.isfile(p):
            return p
    return None


def _run(args, timeout=600) -> subprocess.CompletedProcess:
    env = dict(os.environ, OMP_THREAD_LIMIT="1")
    return subprocess.run(args, capture_output=True, timeout=timeout, env=env,
                          creationflags=_NO_WINDOW)


_langs_cache: list[str] | None = None
_all_langs_cache: list[str] = []


def languages() -> list[str]:
    global _langs_cache, _all_langs_cache
    if _langs_cache is not None:
        return _langs_cache
    exe = find_tesseract()
    if not exe:
        return []
    try:
        out = _run([exe, "--list-langs"], timeout=20)
        text = (out.stdout or out.stderr).decode("utf-8", "replace")
        langs = [l.strip() for l in text.splitlines()[1:] if l.strip() and " " not in l.strip()]
        _all_langs_cache = langs
        _langs_cache = sorted(l for l in langs if l != "osd")
    except Exception:
        _langs_cache = []
    return _langs_cache


def status() -> dict:
    exe = find_tesseract()
    version = None
    if exe:
        try:
            out = _run([exe, "--version"], timeout=20)
            version = (out.stdout or out.stderr).decode("utf-8", "replace").splitlines()[0]
        except Exception:
            pass
    return {"available": bool(exe), "path": exe, "version": version, "languages": languages()}


def _clean_lang(lang: str) -> str:
    parts = [p for p in str(lang or "eng").replace(",", "+").split("+") if p]
    known = set(languages())
    parts = [p for p in parts if p in known] or (["eng"] if "eng" in known else list(known)[:1])
    if not parts:
        raise RuntimeError("No Tesseract language data installed")
    return "+".join(parts)


def tesseract_words(png_path: str, lang: str, psm: int = 3) -> list[dict]:
    exe = find_tesseract()
    if not exe:
        raise RuntimeError("Tesseract is not installed - see README for install steps")
    res = _run([exe, png_path, "stdout", "-l", lang, "--psm", str(psm), "tsv"])
    if res.returncode != 0:
        raise RuntimeError("Tesseract failed: " + res.stderr.decode("utf-8", "replace")[-400:])
    words = []
    reader = csv.DictReader(io.StringIO(res.stdout.decode("utf-8", "replace")), delimiter="\t",
                            quoting=csv.QUOTE_NONE)
    for row in reader:
        try:
            if row.get("level") != "5":
                continue
            text = (row.get("text") or "").strip()
            if not text or float(row.get("conf", -1)) < 0:
                continue
            words.append({
                "x": int(row["left"]), "y": int(row["top"]),
                "w": int(row["width"]), "h": int(row["height"]),
                "text": text, "conf": float(row["conf"]),
                "line": (row["block_num"], row["par_num"], row["line_num"]),
            })
        except (KeyError, ValueError, TypeError):
            continue
    return words


def detect_rotation(png_path: str) -> int:
    """Clockwise degrees needed to make the page upright (Tesseract OSD), or 0."""
    exe = find_tesseract()
    if not exe or "osd" not in _all_langs():
        return 0
    try:
        res = _run([exe, png_path, "stdout", "--psm", "0", "-l", "osd"], timeout=120)
        out = res.stdout.decode("utf-8", "replace")
        rot = int(re.search(r"Rotate:\s*(\d+)", out).group(1))
        conf = float(re.search(r"Orientation confidence:\s*([\d.]+)", out).group(1))
        return rot % 360 if conf >= 2.0 else 0
    except Exception:
        return 0


def _all_langs() -> list[str]:
    languages()
    return _all_langs_cache


def words_to_text(words: list[dict]) -> str:
    lines, cur, key = [], [], None
    for w in words:
        if w["line"] != key and cur:
            lines.append(" ".join(cur))
            cur = []
        key = w["line"]
        cur.append(w["text"])
    if cur:
        lines.append(" ".join(cur))
    return "\n".join(lines)


_CJK_FONT = None


def _cjk_font():
    global _CJK_FONT
    if _CJK_FONT is None:
        _CJK_FONT = pymupdf.Font("cjk")
    return _CJK_FONT


def add_text_layer(page, words: list[dict], zoom: float) -> int:
    """Write OCR words as invisible text, positioned over the page as displayed."""
    if not words:
        return 0
    needs_cjk = any(not _latin1(w["text"]) for w in words)
    if needs_cjk:
        page.insert_font(fontname="FolioOCR", fontbuffer=_cjk_font().buffer)
    shape = page.new_shape()
    rot = page.rotation
    count = 0
    for w in words:
        text = w["text"]
        x0, y0 = w["x"] / zoom, w["y"] / zoom
        wd, ht = w["w"] / zoom, w["h"] / zoom
        if wd <= 0 or ht <= 0:
            continue
        if _latin1(text):
            fontname, unit = "helv", pymupdf.get_text_length(text, fontname="helv", fontsize=1)
        else:
            fontname, unit = "FolioOCR", _cjk_font().text_length(text, fontsize=1)
        fs = wd / unit if unit > 0 else ht
        fs = max(1.0, min(fs, ht * 1.6))
        origin = pymupdf.Point(x0, y0 + ht * 0.82) * page.derotation_matrix
        shape.insert_text(origin, text, fontsize=fs, fontname=fontname, render_mode=3, rotate=rot)
        count += 1
    shape.commit(overlay=True)
    return count


def _latin1(s: str) -> bool:
    try:
        s.encode("latin-1")
        return True
    except UnicodeEncodeError:
        return False


# ------------------------------------------------------------------ jobs

JOBS: dict[str, dict] = {}


def start_job(session, lang: str, pages: list[int] | None, skip_text: bool, dpi: int,
              auto_rotate: bool = True) -> str:
    job_id = uuid.uuid4().hex[:12]
    job = {"id": job_id, "state": "running", "done": 0, "total": 0, "message": "Preparing…",
           "error": None, "pages_ocrd": 0, "words": 0, "skipped": 0, "rotated": 0}
    JOBS[job_id] = job
    t = threading.Thread(target=_job, args=(job, session, lang, pages, skip_text, dpi, auto_rotate),
                         daemon=True)
    t.start()
    return job_id


def _job(job, session, lang, pages, skip_text, dpi, auto_rotate):
    tmp = tempfile.mkdtemp(prefix="folio-ocr-")
    try:
        lang = _clean_lang(lang)
        dpi = max(100, min(int(dpi or 300), 600))
        zoom = dpi / 72
        with LOCK:
            n = len(session.doc)
            struct = session.struct_rev
            targets = [i for i in (pages if pages else range(n)) if 0 <= i < n]
            todo = []
            for i in targets:
                if skip_text and session.doc[i].get_text("text").strip():
                    job["skipped"] += 1
                    continue
                todo.append(i)
        job["total"] = len(todo)
        if not todo:
            job.update(state="done", message="All selected pages already have text - nothing to do.")
            return

        def work(i):
            fn = os.path.join(tmp, f"p{i}.png")
            fix = 0
            if auto_rotate:
                with LOCK:
                    session.doc[i].get_pixmap(dpi=150, colorspace=pymupdf.csGRAY, annots=False).save(fn)
                fix = detect_rotation(fn)
            with LOCK:
                src = session.doc[i]
                one = None
                if fix:  # render as it will look once rotated upright
                    one = pymupdf.open()
                    one.insert_pdf(session.doc, from_page=i, to_page=i, annots=False)
                    src = one[0]
                    src.set_rotation((src.rotation + fix) % 360)
                pix = src.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), colorspace=pymupdf.csGRAY,
                                     alpha=False, annots=False)
                pix.save(fn)
                del pix
                if one:
                    one.close()
            words = tesseract_words(fn, lang)
            os.remove(fn)
            job["done"] += 1
            job["message"] = f"Recognised {job['done']} of {len(todo)} pages"
            return i, (fix, words)

        workers = max(1, min(4, (os.cpu_count() or 2) - 1))
        with ThreadPoolExecutor(workers) as ex:
            results = dict(ex.map(work, todo))

        job["message"] = "Writing text layer…"

        def apply(doc):
            if session.struct_rev != struct:
                raise RuntimeError("The document's pages changed during OCR - please run it again.")
            for i, (fix, words) in results.items():
                if fix:
                    doc[i].set_rotation((doc[i].rotation + fix) % 360)
                    job["rotated"] += 1
                job["words"] += add_text_layer(doc[i], words, zoom)
            return None if job["rotated"] else set(results)

        session.mutate(apply)
        job["pages_ocrd"] = len(results)
        msg = f"Done - {job['words']} words on {len(results)} page(s)"
        if job["rotated"]:
            msg += f", {job['rotated']} page(s) auto-rotated upright"
        job.update(state="done", message=msg + ".")
    except Exception as e:  # noqa: BLE001
        job.update(state="error", error=str(e), message=str(e))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def ocr_region(page, rect_disp, lang: str, dpi: int = 300) -> str:
    """OCR just a rectangle (display coords) and return the text."""
    lang = _clean_lang(lang)
    with LOCK:
        pix = page.get_pixmap(dpi=dpi, clip=pymupdf.Rect(rect_disp), colorspace=pymupdf.csGRAY,
                              alpha=False)
        fd, fn = tempfile.mkstemp(suffix=".png")
        os.close(fd)
        pix.save(fn)
    try:
        return words_to_text(tesseract_words(fn, lang, psm=6))
    finally:
        os.remove(fn)
