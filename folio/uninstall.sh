#!/usr/bin/env bash
# Removes Folio's app, autostart entries and PDF-handler registration.
# Your backups in ~/.folio/backups are kept.
set -uo pipefail
FOLIO_DIR="${FOLIO_HOME:-$HOME/.folio}"
"$FOLIO_DIR/venv/bin/folio" stop >/dev/null 2>&1
if [[ "$(uname -s)" == Darwin ]]; then
  for label in local.folio.login local.folio.server; do
    PLIST="$HOME/Library/LaunchAgents/$label.plist"
    launchctl bootout "gui/$(id -u)" "$PLIST" >/dev/null 2>&1
    rm -f "$PLIST"
  done
  rm -rf "$HOME/Applications/Folio.app"
  rm -f "$FOLIO_DIR/login.folio-start"
else
  systemctl --user disable --now folio.service >/dev/null 2>&1
  rm -f "$HOME/.config/systemd/user/folio.service" "$HOME/.config/autostart/folio-server.desktop" \
        "$HOME/.local/share/applications/folio.desktop"
fi
for d in "$HOME/.local/bin" /opt/homebrew/bin /usr/local/bin; do
  [[ -L "$d/folio" && "$(readlink "$d/folio")" == "$FOLIO_DIR/venv/bin/folio" ]] && rm -f "$d/folio"
done
rm -rf "$FOLIO_DIR/venv"
echo "Folio removed. Backups kept in $FOLIO_DIR/backups. Remove the Firefox extension in about:addons."
