from __future__ import annotations

import os
from pathlib import Path

HOST = "127.0.0.1"
PORT = int(os.environ.get("FOLIO_PORT", "7311"))
DATA_DIR = Path(os.environ.get("FOLIO_HOME", Path.home() / ".folio"))
BACKUP_DIR = DATA_DIR / "backups"
RECENT_FILE = DATA_DIR / "recent.json"
LOG_FILE = DATA_DIR / "folio.log"

MAX_UNDO = 40
MAX_UPLOAD = 1024 * 1024 * 1024  # 1 GiB
MAX_BACKUPS = 50


def base_url() -> str:
    return f"http://{HOST}:{PORT}"


def ensure_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
