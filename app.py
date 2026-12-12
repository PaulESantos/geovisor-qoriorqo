"""Entrypoint ASGI raíz para Posit Connect Cloud (app:app)."""

from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

if os.getenv("CONNECT_SERVER") or os.getenv("RS_SERVER_URL") or os.getenv("POSIT_CONNECT_CLOUD"):
    os.environ.setdefault("POSIT_CONNECT_CLOUD", "true")
    os.environ.setdefault("COOKIE_SECURE", "true")

from backend.app.main import app  # noqa: E402

__all__ = ["app"]
