# Folio — a local PDF editor with OCR

Folio runs on your own computer (a small background app on `127.0.0.1:7311`) and you use it
in Firefox. With the included Firefox extension, **every PDF you open in Firefox opens in
Folio** — links, downloads and local files. Nothing is uploaded anywhere.

**What it does**

| | |
|---|---|
| View | Fast page rendering, zoom, thumbnails, search, select & copy text |
| Annotate | Highlight / underline / strike-out, freehand pen, text boxes, rectangles, ellipses, lines, arrows — select any annotation to move, resize, recolour or delete it |
| Edit | **Edit existing text** in place (reuses the PDF's own font when it can), whiteout, true redaction (content is removed, not just covered) |
| Sign & fill | Draw a signature and stamp it, insert images, fill in PDF forms (text, checkboxes, dropdowns) |
| Pages | Reorder by drag-and-drop, rotate, duplicate, delete, insert blank pages, insert pages from other PDFs, extract pages |
| OCR | Make scanned PDFs searchable and selectable (invisible text layer, page looks unchanged), auto-rotates sideways scans, multi-language, "copy text from area" for any region |
| Save | Save straight back to the original file (a backup is kept automatically), download, flatten annotations, export text |
| Safety | Undo/redo (40 steps), unsaved-changes warning, server only listens on 127.0.0.1 |

Built from scratch: Python standard-library HTTP server + [PyMuPDF](https://pymupdf.readthedocs.io)
for PDF work + the [Tesseract](https://github.com/tesseract-ocr/tesseract) engine for OCR.
The editor UI is plain HTML/CSS/JavaScript with no external dependencies.

---

## 1. Install

The installers set up everything Folio needs: Python 3.9+ and the Tesseract OCR engine.
They also start Folio automatically at login and register it as a PDF app.

**macOS** (Terminal, from this folder):

```bash
bash install.sh
```

If you don't have [Homebrew](https://brew.sh), the installer offers to install it, because
Tesseract comes from Homebrew. Homebrew asks for your Mac login password once.

The installer creates `~/Applications/Folio.app`, a small background helper with no Dock icon.
It starts Folio when you log in and hands PDFs to it. The first time you open a PDF from
Downloads, Desktop or Documents, macOS asks whether **"Folio"** may access that folder:
click **Allow**.

**Linux** (terminal, from this folder): `bash install.sh`

**Windows** (PowerShell, from this folder):

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

When it finishes, open <http://127.0.0.1:7311> in Firefox to check it's running.

## 2. Make Firefox open every PDF in Folio

Pick **one** option.

### Option A — Firefox extension (recommended)

Catches every PDF: links, `Content-Disposition` downloads, and `file://` PDFs. If Folio isn't
running, PDFs open in Firefox's normal viewer, so nothing breaks. The toolbar button lets you
turn it off any time. The extension is `dist/folio-firefox.xpi` (source in `firefox-extension/`).

Regular Firefox only installs **signed** extensions. Signing your own copy is free. It takes a
few minutes, and the extension stays private to you; it never appears on the add-ons site.
Run:

```bash
bash scripts/sign-extension.sh
```

The script:

1. Installs Node.js through Homebrew if it's missing.
2. Asks you to create free API credentials at
   <https://addons.mozilla.org/developers/addon/api/key/>
   (**Generate new credentials**), then paste the *JWT issuer* and *JWT secret*.
3. Signs the extension with your own add-on ID.
4. Opens the signed file in Firefox. Click **Add**.

Other ways to install:

- **Firefox Developer Edition, Nightly or ESR:** in `about:config` set
  `xpinstall.signatures.required` to `false`. Then in `about:addons`, click the gear,
  choose **Install Add-on From File…** and pick `dist/folio-firefox.xpi`.
- **Quick try (removed when Firefox restarts):** open `about:debugging#/runtime/this-firefox`,
  click **Load Temporary Add-on…** and pick `firefox-extension/manifest.json`.

To let it handle local files you open in Firefox, nothing extra is needed. To use it in
private windows: `about:addons` → Folio → **Run in Private Windows**.

### Option B — No extension

Firefox **Settings → General → Applications → Portable Document Format (PDF) → Use other…**
and choose:

| OS | Choose |
|---|---|
| macOS | `~/Applications/Folio.app` |
| Linux | "Folio PDF Editor" (or `~/.folio/venv/bin/folio-open`) |
| Windows | `%LOCALAPPDATA%\Folio\venv\Scripts\folio-open.exe` |

Firefox then saves each PDF you open (to your Downloads folder) and opens it in Folio in a new
tab. Because the file is on disk, **Save** writes straight back to it.

### Double-click PDFs on your computer (optional)

- **macOS:** select a PDF in Finder → Get Info → Open with: **Folio** → **Change All**.
- **Windows:** right-click a PDF → Open with → Choose another app → **Folio PDF Editor** → Always.
- **Linux:** the installer offers to do this. Or run `xdg-mime default folio.desktop application/pdf`.

---

## 3. Using Folio

The tools are in the second toolbar. Each one has a single-key shortcut.

| Key | Tool | How |
|---|---|---|
| `V` | Select | Select and copy text. Click an annotation to move, resize (corner handle), recolour or delete it. Double-click a text box to edit it. Click form fields to fill them in. |
| `H` | Highlight | Drag across text. Switch to underline, strike-out or squiggly in the toolbar. Drag over a non-text area to highlight a box. |
| `D` | Draw | Freehand pen. Colour, width and opacity are in the toolbar. |
| `T` | Text | Click, type, then click elsewhere (or press `Ctrl+Enter`). |
| `R` | Shapes | Rectangle, ellipse, line or arrow. Hold `Shift` for a square or circle. |
| `E` | Edit text | Click any existing text, change it, press `Enter`. |
| `W` | Whiteout | Drag a box to permanently erase content (fills white). |
| `X` | Redact | Drag a box to permanently remove content (fills black). |
| `I` | Image | Choose a picture, then click or drag a box. |
| `S` | Sign | Draw your signature once (it's remembered), then click or drag a box. |
| `O` | Copy text | Drag a box around any area. Folio runs OCR on it and gives you the text to copy. |

Other shortcuts: `Ctrl+Z` undo · `Ctrl+Shift+Z` / `Ctrl+Y` redo · `Ctrl+S` save · `Ctrl+F` search ·
`Ctrl +/-/0` zoom · `Del` delete the selected annotation · `Esc` back to Select. Use `Cmd` instead of `Ctrl` on a Mac.

**Pages** (left sidebar): click to select. `Ctrl`/`Shift`-click selects several pages. Drag
thumbnails to reorder them. The buttons above rotate, duplicate, insert a blank page, insert
another PDF, or delete pages. Drop a PDF file onto the sidebar to insert it at that spot.
**Download → Selected pages only** extracts pages.

**OCR**: click **OCR** (or **Run OCR** on the banner shown for scanned files). Choose languages
and pages. Folio adds an invisible text layer, so the page looks identical but you can search,
select and copy its text. Sideways and upside-down scans are rotated upright automatically.

**Saving**: files opened from disk are saved back in place with **Save**. Before the first
overwrite, the original is copied to `~/.folio/backups/` (the last 50 are kept). PDFs that came
from the web are saved with **Save as…**, which downloads them.

### More OCR languages

`tesseract --list-langs` shows what you have installed. To add more:

- **macOS:** `brew install tesseract-lang` (installs all languages)
- **Debian/Ubuntu:** `sudo apt install tesseract-ocr-fra tesseract-ocr-deu tesseract-ocr-chi-sim …`
- **Fedora:** `sudo dnf install tesseract-langpack-fra …`
- **Windows:** re-run the Tesseract installer and tick the languages under *Additional language data*.

Restart Folio afterwards (`folio stop`; it starts again the next time you open a PDF or log in).

---

## Command line

```bash
folio file.pdf      # open a file (starts Folio if needed)
folio serve         # run in the foreground (Ctrl+C to stop)
folio status        # running? which OCR languages?
folio stop
```

| Setting | Default |
|---|---|
| `FOLIO_PORT` | `7311` (if you change it, set the same port in the extension's *Advanced* section) |
| `FOLIO_HOME` | `~/.folio` (backups, recent files, log) |
| `FOLIO_TESSERACT` | path to `tesseract` if it isn't found automatically |
| `FOLIO_BROWSER` | browser command for `folio-open` (default: Firefox if installed) |

## Security

- The server binds to `127.0.0.1` only, so other machines can't reach it.
- It rejects requests whose `Host` header isn't `127.0.0.1`/`localhost`, which blocks DNS-rebinding attacks.
- Every state-changing request needs an `X-Folio` header. Browsers won't let other websites send it, which blocks cross-site attacks.
- Open documents have random 128-bit IDs. **Save** only ever writes to the file the document was opened from.

## Troubleshooting

- **Firefox still uses its own viewer.** Check that the Folio toolbar button has no red `!`
  (that means Folio isn't running: run `folio status`). Also check that the extension is enabled.
- **macOS asks whether "Folio" may access Downloads/Documents/Desktop.** Click **Allow**. That's
  Folio opening the file you chose.
- **A PDF from Downloads/Documents won't open on macOS** (the log shows "Operation not permitted").
  You probably clicked *Don't Allow* earlier. Fix it in System Settings → Privacy & Security →
  Files and Folders → Folio. If Folio isn't listed there, add `~/Applications/Folio.app` under
  **Full Disk Access**.
- **OCR button says Tesseract is missing.** Install it (see above), then run `folio stop`.
- **Logs:** `~/.folio/folio.log`

## Uninstall

- **macOS / Linux:** run `bash uninstall.sh`. It removes Folio.app, the login item and the app files.
- **Windows:** delete `%LOCALAPPDATA%\Folio`, the *Folio* shortcut in `shell:startup`, and
  *Folio PDF Editor* in the Start menu.

Then remove the extension in `about:addons`. Your backups in `~/.folio/backups` are kept.

## Project layout

```
folio/            Python app
  server.py       HTTP server + JSON API
  store.py        open documents, undo/redo snapshots, saving & backups
  ops.py          editing operations (annotations, text edit, redaction, pages, forms)
  ocr.py          Tesseract integration, invisible text layer, auto-rotate
  launcher.py     `folio-open`: start the server if needed, open the PDF in Firefox
  static/         editor UI (HTML/CSS/JS)
firefox-extension/  WebExtension that sends PDFs to Folio
scripts/sign-extension.sh   sign the extension with your Mozilla account
install.sh / install.ps1 / uninstall.sh
```

Licence note: PyMuPDF is AGPL-3.0, which is fine for personal use. If you ever distribute a
modified Folio, follow the AGPL terms or buy a commercial PyMuPDF licence.
