"""Configuración centralizada del backend Python."""

from __future__ import annotations

import os
import secrets
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent


def _load_dotenv(env_path: Path) -> None:
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip())


_load_dotenv(BACKEND_DIR / ".env")


class Settings:
    """Parámetros de ejecución cargados desde entorno."""

    def __init__(self) -> None:
        self.host: str = os.getenv("BACKEND_HOST", "127.0.0.1")
        self.port: int = int(os.getenv("BACKEND_PORT", "8000"))

        raw_origins = os.getenv(
            "CORS_ORIGINS",
            "http://localhost:3001,http://127.0.0.1:3001,http://localhost:8000,http://127.0.0.1:8000",
        )
        self.cors_origins: list[str] = [
            o.strip() for o in raw_origins.split(",") if o.strip() and o.strip() != "*"
        ]

        self.storage_dir: Path = Path(
            os.getenv("STORAGE_DIR") or (PROJECT_ROOT / "storage")
        ).resolve()
        self.public_dir: Path = Path(
            os.getenv("PUBLIC_DIR") or (PROJECT_ROOT / "public")
        ).resolve()

        self.ifc_dir: Path = self.storage_dir / "ifc"
        self.ifc_historico_dir: Path = self.storage_dir / "ifc_historico"
        self.media_dir: Path = self.storage_dir / "media"
        self.subidas_dir: Path = self.storage_dir / "subidas"

        default_db = f"sqlite:///{(self.storage_dir / 'geovisor.db').as_posix()}"
        self.database_url: str = os.getenv("DATABASE_URL") or default_db

        self.token_ttl_seconds: int = int(os.getenv("TOKEN_TTL_SECONDS", str(8 * 3600)))
        self.cookie_secure: bool = os.getenv("COOKIE_SECURE", "false").lower() == "true"
        self.posit_connect_cloud: bool = os.getenv("POSIT_CONNECT_CLOUD", "false").lower() == "true"
        self.allow_posit_iframe: bool = (
            self.posit_connect_cloud or os.getenv("ALLOW_POSIT_IFRAME", "false").lower() == "true"
        )
        raw_regex = os.getenv("CORS_ORIGIN_REGEX", "").strip()
        if raw_regex:
            self.cors_origin_regex: str | None = raw_regex
        elif self.posit_connect_cloud:
            self.cors_origin_regex = r"^https://([a-z0-9-]+\.)?connect\.posit\.cloud$"
        else:
            self.cors_origin_regex = None
        self.session_secret: str = self._resolve_secret()

    def _resolve_secret(self) -> str:
        env_secret = os.getenv("SESSION_SECRET", "").strip()
        if env_secret:
            return env_secret
        secret_file = self.storage_dir / ".session-secret"
        try:
            self.storage_dir.mkdir(parents=True, exist_ok=True)
            if secret_file.exists():
                val = secret_file.read_text(encoding="utf-8").strip()
                if val:
                    return val
            val = secrets.token_hex(48)
            secret_file.write_text(val, encoding="utf-8")
            return val
        except OSError:
            return secrets.token_hex(48)

    def ensure_dirs(self) -> None:
        for d in (
            self.storage_dir,
            self.ifc_dir,
            self.ifc_historico_dir,
            self.media_dir,
            self.subidas_dir,
        ):
            d.mkdir(parents=True, exist_ok=True)


settings = Settings()
