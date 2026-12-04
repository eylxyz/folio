"""Editing operations. The browser works in *display* coordinates (PDF points,
origin top-left of the page as shown, rotation applied). MuPDF works in
unrotated page coordinates, so everything is converted on the way in/out."""
from __future__ import annotations
import base64
import math
import re

import pymupdf

# ---------------------------------------------------------------- helpers

def color(c, default=(0, 0, 0)):
    if c is None or c == "":
        return default
    if isinstance(c, (list, tuple)):
        return tuple(float(x) for x in c[:3])
    s = str(c).lstrip("#")
    if len(s) == 3:
        s = "".join(ch * 2 for ch in s)
    return tuple(int(s[i:i + 2], 16) / 255 for i in (0, 2, 4))


def hexcolor(c) -> str | None:
    if not c:
        return None
    return "#" + "".join(f"{max(0, min(255, round(v * 255))):02x}" for v in c[:3])


def to_unrot_rect(page, r) -> pymupdf.Rect:
    return (pymupdf.Rect(r) * page.derotation_matrix).normalize()


def to_unrot_pt(page, p) -> pymupdf.Point:
    return pymupdf.Point(p) * page.derotation_matrix


def to_disp_rect(page, r) -> list:
    rr = (pymupdf.Rect(r) * page.rotation_matrix).normalize()
    return [round(rr.x0, 2), round(rr.y0, 2), round(rr.x1, 2), round(rr.y1, 2)]


def to_disp_pt(page, p) -> list:
    pp = pymupdf.Point(p) * page.rotation_matrix
    return [round(pp.x, 2), round(pp.y, 2)]


def unrot_delta(page, dx, dy) -> pymupdf.Point:
    m = page.derotation_matrix
    return pymupdf.Point(dx * m.a + dy * m.c, dx * m.b + dy * m.d)


def get_page(doc, n) -> pymupdf.Page:
    n = int(n)
    if not 0 <= n < len(doc):
        raise ValueError(f"Page {n + 1} does not exist")
    return doc[n]


def _opacity(p, default=1.0):
    try:
        return max(0.05, min(1.0, float(p.get("opacity", default))))
    except (TypeError, ValueError):
        return default


FREETEXT_FONTS = {"sans": "Helv", "serif": "TiRo", "mono": "Cour"}
BASE14 = {
    ("sans", False, False): "helv", ("sans", True, False): "hebo",
    ("sans", False, True): "heit", ("sans", True, True): "hebi",
    ("serif", False, False): "tiro", ("serif", True, False): "tibo",
    ("serif", False, True): "tiit", ("serif", True, True): "tibi",
    ("mono", False, False): "cour", ("mono", True, False): "cobo",
    ("mono", False, True): "coit", ("mono", True, True): "cobi",
}
DIR_TO_ROT = {(1, 0): 0, (0, -1): 90, (-1, 0): 180, (0, 1): 270}

# ---------------------------------------------------------------- read-only queries

def page_text(page) -> dict:
    words = []
    for w in page.get_text("words", sort=False):
        words.append(to_disp_rect(page, w[:4]) + [w[4], w[5], w[6]])
    spans = []
    # MuPDF also extracts text drawn by annotations/form fields; those are not editable page text
    skip = [a.rect for a in page.annots() if a.type[1] in ("FreeText", "Stamp", "Text", "Caret", "Redact")]
    skip += [w.rect for w in page.widgets()]
    d = page.get_text("dict", flags=pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES)
    for b in d["blocks"]:
        for line in b.get("lines", []):
            dx, dy = line["dir"]
            for s in line["spans"]:
                if not s["text"].strip():
                    continue
                c = pymupdf.Rect(s["bbox"])
                mid = pymupdf.Point((c.x0 + c.x1) / 2, (c.y0 + c.y1) / 2)
                if any(mid in r for r in skip):
                    continue
                spans.append({
                    "bbox": to_disp_rect(page, s["bbox"]),
                    "origin": to_disp_pt(page, s["origin"]),
                    "text": s["text"],
                    "size": round(s["size"], 2),
                    "font": s["font"],
                    "flags": s["flags"],
                    "color": "#%06x" % s["color"],
                    "dir": [round(dx), round(dy)],
                })
    return {"words": words, "spans": spans}


RESIZABLE = {"FreeText", "Square", "Circle", "Stamp", "Highlight"}


def page_annots(page) -> list:
    out = []
    for a in page.annots():
        t = a.type[1]
        if t in ("Popup", "Widget"):
            continue
        colors = a.colors or {}
        out.append({
            "xref": a.xref,
            "type": t,
            "rect": to_disp_rect(page, a.rect),
            "content": a.info.get("content", ""),
            "color": hexcolor(colors.get("stroke")),
            "fill": hexcolor(colors.get("fill")),
            "resizable": t in ("FreeText", "Square", "Circle", "Stamp"),
        })
    return out


def page_fields(page) -> list:
    out = []
    for w in page.widgets():
        f = {
            "xref": w.xref,
            "type": w.field_type_string,
            "name": w.field_name,
            "value": w.field_value,
            "rect": to_disp_rect(page, w.rect),
            "readonly": bool(w.field_flags & 1),
            "multiline": bool(w.field_flags & (1 << 12)),
        }
        if w.field_type in (pymupdf.PDF_WIDGET_TYPE_CHECKBOX, pymupdf.PDF_WIDGET_TYPE_RADIOBUTTON):
            f["on"] = w.on_state()
        if w.field_type in (pymupdf.PDF_WIDGET_TYPE_COMBOBOX, pymupdf.PDF_WIDGET_TYPE_LISTBOX):
            f["options"] = [o if isinstance(o, str) else o[1] for o in (w.choice_values or [])]
        out.append(f)
    return out


def search(doc, q: str, limit: int = 2000) -> list:
    res = []
    for i, page in enumerate(doc):
        for r in page.search_for(q):
            res.append({"page": i, "rect": to_disp_rect(page, r)})
            if len(res) >= limit:
                return res
    return res


# ---------------------------------------------------------------- annotation ops

def op_markup(doc, p):
    """Highlight / underline / strike-out over the given display rects."""
    page = get_page(doc, p["page"])
    quads = [to_unrot_rect(page, r).quad for r in p["rects"] if r]
    if not quads:
        raise ValueError("Nothing selected")
    kind = p.get("kind", "highlight")
    fn = {"highlight": page.add_highlight_annot, "underline": page.add_underline_annot,
          "strikeout": page.add_strikeout_annot, "squiggly": page.add_squiggly_annot}[kind]
    a = fn(quads)
    a.set_colors(stroke=color(p.get("color"), (1, 0.92, 0.23)))
    a.set_opacity(_opacity(p))
    a.update()
    return {page.number}


def op_ink(doc, p):
    page = get_page(doc, p["page"])
    paths = [[tuple(to_unrot_pt(page, pt)) for pt in path] for path in p["paths"] if len(path) > 1]
    if not paths:
        raise ValueError("Empty drawing")
    a = page.add_ink_annot(paths)
    a.set_border(width=float(p.get("width", 2)))
    a.set_colors(stroke=color(p.get("color")))
    a.set_opacity(_opacity(p))
    a.update()
    return {page.number}


def op_shape(doc, p):
    page = get_page(doc, p["page"])
    kind = p.get("kind", "rect")
    stroke = color(p.get("color"))
    fill = color(p["fill"]) if p.get("fill") else None
    width = float(p.get("width", 2))
    if kind in ("line", "arrow"):
        a = page.add_line_annot(to_unrot_pt(page, p["p1"]), to_unrot_pt(page, p["p2"]))
        if kind == "arrow":
            a.set_line_ends(pymupdf.PDF_ANNOT_LE_NONE, pymupdf.PDF_ANNOT_LE_OPEN_ARROW)
        a.set_colors(stroke=stroke, fill=stroke)
    else:
        r = to_unrot_rect(page, p["rect"])
        if r.is_empty or r.width < 1 or r.height < 1:
            raise ValueError("Shape too small")
        a = page.add_rect_annot(r) if kind == "rect" else page.add_circle_annot(r)
        a.set_colors(stroke=stroke, fill=fill)
    a.set_border(width=width)
    a.set_opacity(_opacity(p))
    a.update()
    return {page.number}


def _text_box(text, fontname, fontsize):
    lines = text.split("\n") or [""]
    font = {"Helv": "helv", "TiRo": "tiro", "Cour": "cour"}.get(fontname, "helv")
    w = max(pymupdf.get_text_length(l, fontname=font, fontsize=fontsize) for l in lines)
    h = len(lines) * fontsize * 1.2
    return w + fontsize * 0.6 + 4, h + fontsize * 0.4 + 4


def op_text(doc, p):
    """Add a free-text annotation whose top-left corner is at p['at']."""
    page = get_page(doc, p["page"])
    text = str(p.get("text", "")).rstrip()
    if not text:
        raise ValueError("Empty text")
    fs = float(p.get("size", 14))
    fontname = FREETEXT_FONTS.get(p.get("font", "sans"), "Helv")
    w, h = _text_box(text, fontname, fs)
    x, y = p["at"]
    r = to_unrot_rect(page, (x, y, x + w, y + h))
    a = page.add_freetext_annot(r, text, fontsize=fs, fontname=fontname,
                                text_color=color(p.get("color")), rotate=page.rotation,
                                fill_color=color(p["fill"]) if p.get("fill") else None)
    a.set_opacity(_opacity(p))
    a.update()
    return {page.number}


def op_annot_delete(doc, p):
    page = get_page(doc, p["page"])
    a = page.load_annot(int(p["xref"]))
    if not a:
        raise ValueError("Annotation not found")
    page.delete_annot(a)
    return {page.number}


def _copy_style(src, dst):
    c = src.colors or {}
    dst.set_colors(stroke=c.get("stroke"), fill=c.get("fill"))
    b = src.border or {}
    if b.get("width") is not None and b["width"] >= 0:
        dst.set_border(width=b["width"])
    if src.opacity is not None and src.opacity >= 0:
        dst.set_opacity(src.opacity)
    info = src.info
    dst.set_info(content=info.get("content", ""), title=info.get("title", ""))


def op_annot_update(doc, p):
    """Move (dx, dy), resize (rect), restyle (color) or re-text an annotation."""
    page = get_page(doc, p["page"])
    a = page.load_annot(int(p["xref"]))
    if not a:
        raise ValueError("Annotation not found")
    t = a.type[1]
    dx, dy = float(p.get("dx", 0)), float(p.get("dy", 0))
    if (dx or dy) and t in ("Ink", "Line", "PolyLine", "Polygon", "Highlight", "Underline",
                             "StrikeOut", "Squiggly"):
        d = unrot_delta(page, dx, dy)
        verts = a.vertices
        line_ends = a.line_ends
        if t == "Ink":
            new = page.add_ink_annot([[(x + d.x, y + d.y) for x, y in s] for s in verts])
        elif t == "Line":
            new = page.add_line_annot(pymupdf.Point(verts[0]) + d, pymupdf.Point(verts[1]) + d)
        elif t == "PolyLine":
            new = page.add_polyline_annot([(x + d.x, y + d.y) for x, y in verts])
        elif t == "Polygon":
            new = page.add_polygon_annot([(x + d.x, y + d.y) for x, y in verts])
        else:
            pts = [pymupdf.Point(v) + d for v in verts]
            quads = [pymupdf.Quad(*pts[i:i + 4]) for i in range(0, len(pts) - 3, 4)]
            fn = {"Highlight": page.add_highlight_annot, "Underline": page.add_underline_annot,
                  "StrikeOut": page.add_strikeout_annot, "Squiggly": page.add_squiggly_annot}[t]
            new = fn(quads)
        _copy_style(a, new)
        if line_ends and t == "Line":
            new.set_line_ends(*line_ends)
        page.delete_annot(a)
        new.update()
        a = new
    elif dx or dy or p.get("rect"):
        if p.get("rect"):
            r = to_unrot_rect(page, p["rect"])
        else:
            d = unrot_delta(page, dx, dy)
            r = a.rect + (d.x, d.y, d.x, d.y)
        a.set_rect(r)
    if "text" in p and t == "FreeText":
        a.set_info(content=str(p["text"]))
    if t == "FreeText":
        kw = {}
        if p.get("color"):
            kw["text_color"] = color(p["color"])
        if p.get("size"):
            kw["fontsize"] = float(p["size"])
        a.update(**kw)
    else:
        if p.get("color"):
            a.set_colors(stroke=color(p["color"]), fill=(a.colors or {}).get("fill"))
        a.update()
    return {page.number}


# ---------------------------------------------------------------- content ops

def op_redact(doc, p):
    """True removal of everything under the rect. style: 'black' (redact) or 'white' (erase)."""
    page = get_page(doc, p["page"])
    fill = (0, 0, 0) if p.get("style", "black") == "black" else (1, 1, 1)
    for r in p.get("rects") or [p["rect"]]:
        page.add_redact_annot(to_unrot_rect(page, r), fill=fill, cross_out=False)
    page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_PIXELS,
                          graphics=pymupdf.PDF_REDACT_LINE_ART_REMOVE_IF_COVERED)
    return {page.number}


def _strip_subset(name: str) -> str:
    return re.sub(r"^[A-Z]{6}\+", "", name or "")


def _embedded_font(doc, page, span_font: str, text: str):
    """Reuse the document's own font when it has every glyph we need."""
    want = _strip_subset(span_font)
    for xref, ext, ftype, basefont, *_ in page.get_fonts(full=False):
        if _strip_subset(basefont) != want or ext in ("n/a", "") or ftype == "Type3":
            continue
        try:
            _, _, _, buf = doc.extract_font(xref)
            if not buf:
                return None
            f = pymupdf.Font(fontbuffer=buf)
            if all(ch.isspace() or f.has_glyph(ord(ch)) for ch in text):
                return buf
        except Exception:
            return None
    return None


def op_edit_text(doc, p):
    """Replace a run of existing text: remove the original glyphs, write the new text
    at the same baseline with the closest matching font."""
    page = get_page(doc, p["page"])
    x0, y0, x1, y1 = p["bbox"]
    h = y1 - y0
    inner = (x0 + 0.5, y0 + h * 0.2, x1 - 0.5, y1 - h * 0.2)
    page.add_redact_annot(to_unrot_rect(page, inner), fill=False, cross_out=False)
    page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE,
                          graphics=pymupdf.PDF_REDACT_LINE_ART_NONE)
    text = str(p.get("text", ""))
    if text.strip():
        flags = int(p.get("flags", 0))
        fname = (p.get("font") or "").lower()
        family = "mono" if (flags & 8 or "cour" in fname or "mono" in fname) else \
                 "serif" if (flags & 4 or "times" in fname or "serif" in fname and "sans" not in fname) else "sans"
        bold = bool(flags & 16) or "bold" in fname or "black" in fname
        italic = bool(flags & 2) or "italic" in fname or "oblique" in fname
        size = float(p.get("size", 11))
        origin = to_unrot_pt(page, p["origin"])
        d = tuple(p.get("dir") or (1, 0))
        rot = DIR_TO_ROT.get(d, 0)  # keep the original run's direction (unrotated space)
        kwargs = dict(fontsize=size, color=color(p.get("color")), rotate=rot)
        buf = _embedded_font(doc, page, p.get("font", ""), text) if p.get("keep_font", True) else None
        if buf:
            try:
                fname = "FE%x" % (abs(hash(buf)) % 0xFFFFFF)
                page.insert_font(fontname=fname, fontbuffer=buf)
                page.insert_text(origin, text, fontname=fname, **kwargs)
                return {page.number}
            except Exception:
                pass
        page.insert_text(origin, text, fontname=BASE14[(family, bold, italic)], **kwargs)
    return {page.number}


def op_image(doc, p):
    page = get_page(doc, p["page"])
    data = p["data"]
    if "," in data[:100]:
        data = data.split(",", 1)[1]
    raw = base64.b64decode(data)
    page.insert_image(to_unrot_rect(page, p["rect"]), stream=raw, rotate=page.rotation,
                      keep_proportion=True)
    return {page.number}


def op_field(doc, p):
    page = get_page(doc, p["page"])
    xref = int(p["xref"])
    for w in page.widgets():
        if w.xref != xref:
            continue
        v = p.get("value")
        if w.field_type in (pymupdf.PDF_WIDGET_TYPE_CHECKBOX, pymupdf.PDF_WIDGET_TYPE_RADIOBUTTON):
            w.field_value = w.on_state() if v in (True, "true", "on", 1, "1") or v == w.on_state() else "Off"
        else:
            w.field_value = "" if v is None else str(v)
        w.update()
        # radio groups change sibling pages too, so refresh all
        return None if w.field_type == pymupdf.PDF_WIDGET_TYPE_RADIOBUTTON else {page.number}
    raise ValueError("Form field not found")


# ---------------------------------------------------------------- page ops

def _pages(doc, p):
    pages = sorted({int(i) for i in p.get("pages", [])})
    for i in pages:
        get_page(doc, i)
    if not pages:
        raise ValueError("No pages selected")
    return pages


def op_rotate(doc, p):
    delta = int(p.get("delta", 90))
    pages = _pages(doc, p)
    for i in pages:
        pg = doc[i]
        pg.set_rotation((pg.rotation + delta) % 360)
    return None


def op_delete_pages(doc, p):
    pages = _pages(doc, p)
    if len(pages) >= len(doc):
        raise ValueError("A PDF needs at least one page")
    doc.delete_pages(pages)
    return None


def op_move_pages(doc, p):
    """Move the selected pages so the block starts at final index `to`."""
    pages = _pages(doc, p)
    to = int(p["to"])
    order = [i for i in range(len(doc)) if i not in pages]
    to = max(0, min(to, len(order)))
    order[to:to] = pages
    doc.select(order)
    return None


def op_insert_blank(doc, p):
    at = int(p.get("at", len(doc)))
    ref = doc[min(max(at - 1, 0), len(doc) - 1)] if len(doc) else None
    w, h = (ref.rect.width, ref.rect.height) if ref else pymupdf.paper_size("letter")
    if ref and ref.rotation in (90, 270):
        w, h = h, w
    doc.new_page(pno=at if at < len(doc) else -1, width=w, height=h)
    return None


def op_duplicate(doc, p):
    pages = _pages(doc, p)
    for offset, i in enumerate(pages):
        src = i + offset
        doc.fullcopy_page(src, src + 1 if src + 1 < len(doc) else -1)
    return None


OPS = {
    "markup": op_markup, "ink": op_ink, "shape": op_shape, "text": op_text,
    "annot_delete": op_annot_delete, "annot_update": op_annot_update,
    "redact": op_redact, "edit_text": op_edit_text, "image": op_image, "field": op_field,
    "rotate": op_rotate, "delete_pages": op_delete_pages, "move_pages": op_move_pages,
    "insert_blank": op_insert_blank, "duplicate": op_duplicate,
}


def merge(doc, data: bytes, at: int | None = None):
    other = pymupdf.open(stream=data, filetype="pdf")
    if other.needs_pass:
        raise ValueError("That PDF is password-protected")
    at = len(doc) if at is None else max(0, min(int(at), len(doc)))
    doc.insert_pdf(other, start_at=at if at < len(doc) else -1)
    other.close()
    return None


def extract(doc, pages: list[int]) -> bytes:
    out = pymupdf.open()
    for i in pages:
        out.insert_pdf(doc, from_page=i, to_page=i)
    data = out.tobytes(garbage=3, deflate=True)
    out.close()
    return data


def render(page, scale: float) -> bytes:
    scale = max(0.05, min(float(scale), 6.0))
    pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False, annots=True)
    return pix.tobytes("png")
