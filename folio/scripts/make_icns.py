"""Render the Folio SVG logo into a macOS .iconset folder (turned into .icns by `iconutil`)."""
import pathlib
import sys

import pymupdf

svg, outdir = sys.argv[1], pathlib.Path(sys.argv[2])
outdir.mkdir(parents=True, exist_ok=True)
page = pymupdf.open(svg)[0]
for size in (16, 32, 128, 256, 512):
    for scale in (1, 2):
        px = size * scale
        pix = page.get_pixmap(matrix=pymupdf.Matrix(px / page.rect.width, px / page.rect.height), alpha=True)
        name = f"icon_{size}x{size}{'@2x' if scale == 2 else ''}.png"
        pix.save(outdir / name)
print(outdir)
