#!/usr/bin/env bash
# Folio installer for macOS and Linux.
#   bash install.sh          interactive
#   bash install.sh --yes    accept all prompts
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FOLIO_DIR="${FOLIO_HOME:-$HOME/.folio}"
VENV="$FOLIO_DIR/venv"
OS="$(uname -s)"
YES=0
[[ "${1:-}" == "--yes" || "${1:-}" == "-y" ]] && YES=1

step() { printf '\n\033[1;34m==>\033[0m \033[1m%s\033[0m\n' "$*"; }
note() { printf '    %s\n' "$*"; }
ask() {
  [[ $YES == 1 ]] && return 0
  local a; read -r -p "    $1 [Y/n] " a </dev/tty || a=y
  [[ -z "$a" || "$a" =~ ^[Yy] ]]
}

# ---------------------------------------------------------------- Homebrew (macOS)
BREW=""
if [[ "$OS" == Darwin ]]; then
  step "Checking Homebrew"
  find_brew() {
    local b
    for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [[ -x "$b" ]] && { echo "$b"; return; }; done
    command -v brew 2>/dev/null || true
  }
  BREW="$(find_brew)"
  if [[ -z "$BREW" ]]; then
    note "Homebrew (https://brew.sh) is the standard Mac package manager; Folio uses it to install the OCR engine."
    if ask "Install Homebrew now? (it will ask for your Mac login password)"; then
      [[ $YES == 1 ]] && export NONINTERACTIVE=1
      /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" </dev/tty || true
      BREW="$(find_brew)"
    fi
  fi
  if [[ -n "$BREW" ]]; then
    eval "$("$BREW" shellenv)"
    note "Using $BREW"
  else
    note "Continuing without Homebrew - Folio will work, but OCR stays off until Tesseract is installed."
  fi
fi

# ---------------------------------------------------------------- Python
step "Checking Python (3.9 or newer)"
find_python() {
  local c
  for c in python3 python3.13 python3.12 python3.11 python3.10 python3.14 python3.9; do
    if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' 2>/dev/null; then
      command -v "$c"; return
    fi
  done
}
PY="$(find_python || true)"
if [[ -z "$PY" && -n "$BREW" ]] && ask "Python 3 not found. Install it with Homebrew?"; then
  brew install python
  PY="$(find_python || true)"
fi
if [[ -z "$PY" ]]; then
  note "Python 3.9+ not found. Install it, then run this script again:"
  if [[ "$OS" == Darwin ]]; then note "  brew install python    (or download from https://www.python.org/downloads/)"
  else note "  sudo apt install python3 python3-venv    (or your distro's equivalent)"; fi
  exit 1
fi
note "Using $PY ($("$PY" --version 2>&1))"

# ---------------------------------------------------------------- Tesseract
step "Checking the Tesseract OCR engine"
if command -v tesseract >/dev/null 2>&1; then
  note "Found: $(command -v tesseract)"
elif ask "Tesseract is not installed. Install it now (needed for OCR)?"; then
  if [[ "$OS" == Darwin ]]; then
    if [[ -n "$BREW" ]]; then brew install tesseract
    else note "Install Homebrew from https://brew.sh, then run: brew install tesseract"; fi
  elif command -v apt-get >/dev/null 2>&1; then sudo apt-get install -y tesseract-ocr tesseract-ocr-eng tesseract-ocr-osd || sudo apt-get install -y tesseract-ocr
  elif command -v dnf >/dev/null 2>&1; then sudo dnf install -y tesseract tesseract-langpack-eng tesseract-osd || sudo dnf install -y tesseract
  elif command -v pacman >/dev/null 2>&1; then sudo pacman -S --needed --noconfirm tesseract tesseract-data-eng tesseract-data-osd
  elif command -v zypper >/dev/null 2>&1; then sudo zypper install -y tesseract-ocr tesseract-ocr-traineddata-english
  else note "Unknown package manager - please install Tesseract yourself. Folio works without it, minus OCR."; fi
else
  note "Skipped. Folio will work, but OCR stays off until Tesseract is installed."
fi
if [[ "$OS" == Darwin ]]; then note "More OCR languages later:  brew install tesseract-lang"
else note "More OCR languages later:  sudo apt install tesseract-ocr-fra  (deu, spa, chi-sim, ...)"; fi

# ---------------------------------------------------------------- app
step "Installing Folio into $VENV"
mkdir -p "$FOLIO_DIR"
if [[ -x "$VENV/bin/folio" ]]; then "$VENV/bin/folio" stop >/dev/null 2>&1 || true; fi
if ! "$PY" -m venv --clear "$VENV"; then
  note "Could not create a virtual environment. On Debian/Ubuntu run: sudo apt install python3-venv"
  exit 1
fi
"$VENV/bin/python" -m pip install --quiet --upgrade pip
"$VENV/bin/python" -m pip install --quiet "$SRC"
cp "$SRC/folio/static/icon.svg" "$FOLIO_DIR/folio.svg"
"$VENV/bin/python" "$SRC/scripts/build_xpi.py" >/dev/null
for d in "$HOME/.local/bin" "${HOMEBREW_PREFIX:-/nonexistent}/bin" "/usr/local/bin"; do
  if [[ -d "$d" && -w "$d" ]]; then ln -sf "$VENV/bin/folio" "$d/folio"; note "Command 'folio' linked into $d"; break; fi
done

FOLIO="$VENV/bin/folio"
OPENER="$VENV/bin/folio-open"

# ---------------------------------------------------------------- autostart + PDF handler
if [[ "$OS" == Darwin ]]; then
  # Everything goes through Folio.app: because the app starts the server, macOS asks
  # once whether "Folio" may read your Downloads/Documents/Desktop (a server started
  # directly by launchd would be silently blocked from those folders).
  step "Creating ~/Applications/Folio.app"
  APP="$HOME/Applications/Folio.app"
  mkdir -p "$HOME/Applications"
  TMPD="$(mktemp -d)"
  cat > "$TMPD/folio.applescript" <<EOF
-- Folio: hands PDFs to the local Folio server (and starts it when needed).
on open theFiles
  repeat with f in theFiles
    do shell script quoted form of "$OPENER" & " " & quoted form of POSIX path of f & " >/dev/null 2>&1 &"
  end repeat
end open

on run
  do shell script quoted form of "$OPENER" & " >/dev/null 2>&1 &"
end run
EOF
  rm -rf "$APP"
  osacompile -o "$APP" "$TMPD/folio.applescript"
  PB=/usr/libexec/PlistBuddy
  INFO="$APP/Contents/Info.plist"
  pb_set() { $PB -c "Delete :$1" "$INFO" >/dev/null 2>&1 || true; $PB -c "Add :$1 $2 $3" "$INFO"; }
  pb_set CFBundleIdentifier string local.folio.app
  pb_set CFBundleName string Folio
  pb_set LSUIElement bool true
  $PB -c "Delete :CFBundleDocumentTypes" "$INFO" >/dev/null 2>&1 || true
  $PB -c "Add :CFBundleDocumentTypes array" \
      -c "Add :CFBundleDocumentTypes:0 dict" \
      -c "Add :CFBundleDocumentTypes:0:CFBundleTypeName string PDF Document" \
      -c "Add :CFBundleDocumentTypes:0:CFBundleTypeRole string Editor" \
      -c "Add :CFBundleDocumentTypes:0:LSHandlerRank string Alternate" \
      -c "Add :CFBundleDocumentTypes:0:LSItemContentTypes array" \
      -c "Add :CFBundleDocumentTypes:0:LSItemContentTypes:0 string com.adobe.pdf" \
      -c "Add :CFBundleDocumentTypes:1 dict" \
      -c "Add :CFBundleDocumentTypes:1:CFBundleTypeName string Folio start" \
      -c "Add :CFBundleDocumentTypes:1:CFBundleTypeRole string Viewer" \
      -c "Add :CFBundleDocumentTypes:1:CFBundleTypeExtensions array" \
      -c "Add :CFBundleDocumentTypes:1:CFBundleTypeExtensions:0 string folio-start" "$INFO"
  if "$VENV/bin/python" "$SRC/scripts/make_icns.py" "$SRC/folio/static/icon.svg" "$TMPD/Folio.iconset" >/dev/null 2>&1; then
    iconutil -c icns "$TMPD/Folio.iconset" -o "$APP/Contents/Resources/applet.icns" 2>/dev/null || true
  fi
  rm -rf "$TMPD"
  # Editing Info.plist breaks the app's signature; re-sign it (ad hoc, local only).
  codesign --force --sign - "$APP" >/dev/null 2>&1 || note "Could not re-sign Folio.app (it may still work)."
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP" 2>/dev/null || true

  step "Starting Folio automatically at login"
  OLD="$HOME/Library/LaunchAgents/local.folio.server.plist"   # from earlier Folio versions
  if [[ -f "$OLD" ]]; then launchctl bootout "gui/$(id -u)" "$OLD" >/dev/null 2>&1 || true; rm -f "$OLD"; fi
  MARKER="$FOLIO_DIR/login.folio-start"
  : > "$MARKER"
  PLIST="$HOME/Library/LaunchAgents/local.folio.login.plist"
  mkdir -p "$(dirname "$PLIST")"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>local.folio.login</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/open</string><string>-g</string><string>-j</string>
    <string>-a</string><string>$APP</string><string>$MARKER</string>
  </array>
  <key>RunAtLoad</key><true/>
</dict></plist>
EOF
  launchctl bootout "gui/$(id -u)" "$PLIST" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || launchctl load -w "$PLIST" 2>/dev/null || true
  sleep 2
  "$FOLIO" status >/dev/null 2>&1 || /usr/bin/open -g -j -a "$APP" "$MARKER" || true
  HANDLER="$APP"
else
  step "Starting Folio automatically at login"
  if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
    UNIT="$HOME/.config/systemd/user/folio.service"
    mkdir -p "$(dirname "$UNIT")"
    cat > "$UNIT" <<EOF
[Unit]
Description=Folio local PDF editor

[Service]
ExecStart=$FOLIO serve
Restart=on-failure
Environment=PATH=/usr/local/bin:/usr/bin:/bin

[Install]
WantedBy=default.target
EOF
    systemctl --user daemon-reload
    systemctl --user enable --now folio.service
    note "systemd user service 'folio' enabled"
  else
    mkdir -p "$HOME/.config/autostart"
    cat > "$HOME/.config/autostart/folio-server.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Folio server
Exec=$FOLIO serve
X-GNOME-Autostart-enabled=true
NoDisplay=true
EOF
    nohup "$FOLIO" serve >>"$FOLIO_DIR/folio.log" 2>&1 &
    note "Added to ~/.config/autostart"
  fi

  step "Registering Folio as a PDF application"
  APPS="$HOME/.local/share/applications"
  mkdir -p "$APPS"
  cat > "$APPS/folio.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Folio PDF Editor
GenericName=PDF Editor
Comment=Edit, annotate, sign and OCR PDFs
Exec=$OPENER %F
Icon=$FOLIO_DIR/folio.svg
Terminal=false
MimeType=application/pdf;
Categories=Office;Viewer;
EOF
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS" >/dev/null 2>&1 || true
  if command -v xdg-mime >/dev/null 2>&1 && ask "Make Folio the default app for PDF files (double-click opens Folio)?"; then
    xdg-mime default folio.desktop application/pdf && note "Done."
  fi
  HANDLER="$OPENER"
fi

# ---------------------------------------------------------------- verify
step "Checking that Folio is running"
for _ in $(seq 1 80); do "$FOLIO" status >/dev/null 2>&1 && break; sleep 0.25; done
if "$FOLIO" status; then :; else note "Folio did not start - see $FOLIO_DIR/folio.log"; fi

GREEN=$(printf '\033[1;32m'); RESET=$(printf '\033[0m')
cat <<EOF

${GREEN}Folio is installed.${RESET}  Open http://127.0.0.1:7311 in Firefox.

Make Firefox open every PDF in Folio - pick ONE:

  A) Firefox extension (recommended - catches links, downloads and local files)
     Run:  bash "$SRC/scripts/sign-extension.sh"
     (signs it with a free Mozilla account so regular Firefox accepts it - see README)

  B) No extension: Firefox Settings > General > Applications >
     "Portable Document Format (PDF)" > "Use other..." and choose:
       $HANDLER
EOF
if [[ "$OS" == Darwin ]]; then
  cat <<EOF

  The first time you open a PDF from Downloads, Desktop or Documents, macOS asks
  whether "Folio" may access that folder - click Allow.

  Optional - double-click PDFs in Finder to open them in Folio:
  select a PDF > File > Get Info > "Open with": Folio > Change All...
EOF
fi
cat <<EOF

Command line:  folio file.pdf  |  folio status  |  folio stop
EOF
