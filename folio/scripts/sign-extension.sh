#!/usr/bin/env bash
# Sign the Folio Firefox extension with your (free) Mozilla account so regular
# Firefox will install it permanently. The add-on is signed as "unlisted":
# it is private to you and never appears on addons.mozilla.org.
#   bash scripts/sign-extension.sh
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FOLIO_DIR="${FOLIO_HOME:-$HOME/.folio}"
PY="$FOLIO_DIR/venv/bin/python"; [[ -x "$PY" ]] || PY="$(command -v python3)"

if ! command -v npx >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    read -r -p "Node.js is needed to sign the extension. Install it with Homebrew? [Y/n] " a </dev/tty || a=y
    if [[ -z "$a" || "$a" =~ ^[Yy] ]]; then brew install node; fi
  fi
  command -v npx >/dev/null 2>&1 || { echo "Install Node.js (https://nodejs.org), then run this again."; exit 1; }
fi

cat <<'EOF'

 1. Open https://addons.mozilla.org/developers/addon/api/key/
    (sign in or create a free Firefox account).
 2. Click "Generate new credentials".
 3. Paste the two values below. The secret is not shown or saved.

EOF
read -r -p "JWT issuer: " WEB_EXT_API_KEY </dev/tty
read -r -s -p "JWT secret: " WEB_EXT_API_SECRET </dev/tty; echo
export WEB_EXT_API_KEY WEB_EXT_API_SECRET

# Each person needs their own add-on ID; keep it stable so re-signing updates the same add-on.
mkdir -p "$FOLIO_DIR"
ID_FILE="$FOLIO_DIR/extension-id"
if [[ ! -s "$ID_FILE" ]]; then
  echo "folio-pdf-$("$PY" -c 'import secrets; print(secrets.token_hex(5))')@folio.local" > "$ID_FILE"
fi
ID="$(cat "$ID_FILE")"
VERSION="1.0.0.$(( $(date +%s) / 60 ))"   # every signed upload needs a new version number

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cp -R "$SRC/firefox-extension/." "$TMP/"
"$PY" - "$TMP/manifest.json" "$ID" "$VERSION" <<'PYEOF'
import json, sys
path, ext_id, version = sys.argv[1:]
m = json.load(open(path))
m["browser_specific_settings"]["gecko"]["id"] = ext_id
m["version"] = version
json.dump(m, open(path, "w"), indent=2)
PYEOF

OUT="$SRC/dist/signed"
mkdir -p "$OUT"
echo "Signing $ID v$VERSION - this usually takes 1-5 minutes..."
npx --yes web-ext@8 sign --channel=unlisted --source-dir "$TMP" --artifacts-dir "$OUT"

XPI="$(ls -t "$OUT"/*.xpi 2>/dev/null | head -1)"
[[ -n "$XPI" ]] || { echo "No signed file was produced - see the messages above."; exit 1; }
echo
echo "Signed extension: $XPI"
if [[ "$(uname -s)" == Darwin ]] && open -Ra Firefox 2>/dev/null; then
  open -a Firefox "$XPI"
  echo "Firefox will ask to add \"Folio PDF Editor\" - click Add."
else
  echo "Drag that file into a Firefox window and click Add."
fi
