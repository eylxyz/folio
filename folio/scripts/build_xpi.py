"""Package firefox-extension/ into dist/folio-firefox.xpi (an .xpi is a zip)."""
import pathlib
import zipfile

root = pathlib.Path(__file__).resolve().parent.parent
src = root / "firefox-extension"
out = root / "dist" / "folio-firefox.xpi"
out.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for f in sorted(src.rglob("*")):
        if f.is_file() and not f.name.startswith("."):
            z.write(f, f.relative_to(src).as_posix())
print(out)
