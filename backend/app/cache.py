"""Caché en memoria segura para hilos con TTL e invalidación global."""

from __future__ import annotations

import threading
import time
from typing import Any


class ResponseCache:
    """Caché simple en memoria para respuestas de lectura frecuente."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._store: dict[str, tuple[float, Any]] = {}

    def get(self, key: str) -> Any | None:
        now = time.monotonic()
        with self._lock:
            entry = self._store.get(key)
            if entry is None:
                return None
            expires_at, value = entry
            if now >= expires_at:
                self._store.pop(key, None)
                return None
            return value

    def set(self, key: str, value: Any, ttl_seconds: float = 60.0) -> Any:
        expires_at = time.monotonic() + ttl_seconds
        with self._lock:
            self._store[key] = (expires_at, value)
        return value

    def invalidate(self) -> None:
        with self._lock:
            self._store.clear()


api_cache = ResponseCache()
