"""Validación de archivos por extensión, tamaño y firma/magic bytes (H-08)."""

from __future__ import annotations

import re
from pathlib import Path

from fastapi import HTTPException, status

FILE_SIZE_LIMITS: dict[str, int] = {
    "ifc": 300 * 1024 * 1024,
    "image": 20 * 1024 * 1024,
    "audio": 50 * 1024 * 1024,
    "video": 200 * 1024 * 1024,
    "pdf": 30 * 1024 * 1024,
    "geojson": 50 * 1024 * 1024,
}

ALLOWED_EXTENSIONS: dict[str, set[str]] = {
    "ifc": {".ifc"},
    "image": {".jpg", ".jpeg", ".png", ".gif", ".webp"},
    "audio": {".mp3", ".wav", ".ogg", ".m4a", ".opus", ".aac"},
    "video": {".mp4", ".webm", ".mov"},
    "pdf": {".pdf"},
    "geojson": {".geojson", ".json"},
}


def sanitize_filename(name: str, default: str = "archivo") -> str:
    cleaned = re.sub(r'[/\\?%*:|"<>]', "_", str(name or default))
    cleaned = re.sub(r"\.\.+", ".", cleaned).strip(" .")
    return cleaned or default


def sanitize_codigo(raw: str | None) -> str:
    s = str(raw or "").strip()
    s = re.sub(r"[^a-zA-Z0-9_-]", "-", s)
    s = re.sub(r"-+", "-", s).strip("-")
    return s[:80]


def validate_file_header(head: bytes, category: str, filename: str) -> str:
    """Valida extensión y firma binaria sobre el primer bloque de un stream."""
    ext = Path(filename or "").suffix.lower()
    allowed = ALLOWED_EXTENSIONS.get(category, set())
    if ext not in allowed:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Extensión no permitida para {category}: {ext or '(sin extensión)'}",
        )
    if not head:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f'Archivo "{filename}" vacío',
        )
    _validate_magic_bytes(head, category, ext, filename)
    return ext


def validate_file_buffer(data: bytes, category: str, filename: str) -> str:
    ext = validate_file_header(data[:64], category, filename)

    limit = FILE_SIZE_LIMITS.get(category)
    if limit and len(data) > limit:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f'Archivo "{filename}" supera el límite de {limit // (1024 * 1024)} MB',
        )

    return ext


def _validate_magic_bytes(data: bytes, category: str, ext: str, filename: str) -> None:
    head = data[:64]

    if category == "ifc":
        # IFC STEP files comienzan con ISO-10303-21; o son XML (ifcXML)
        text_head = head.decode("ascii", errors="ignore").lstrip()
        if not (text_head.startswith("ISO-10303-21") or text_head.startswith("<?xml")):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f'"{filename}" no tiene cabecera IFC válida (ISO-10303-21)',
            )
        return

    if category == "pdf":
        if not head.startswith(b"%PDF-"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f'"{filename}" no es un PDF válido',
            )
        return

    if category == "image":
        is_valid = (
            (ext in {".jpg", ".jpeg"} and head.startswith(b"\xff\xd8\xff"))
            or (ext == ".png" and head.startswith(b"\x89PNG\r\n\x1a\n"))
            or (ext == ".gif" and (head.startswith(b"GIF87a") or head.startswith(b"GIF89a")))
            or (ext == ".webp" and head[:4] == b"RIFF" and head[8:12] == b"WEBP")
        )
        if not is_valid:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f'"{filename}" no coincide con la firma binaria de {ext}',
            )
        return

    if category == "audio":
        is_valid = (
            (ext == ".mp3" and (head.startswith(b"ID3") or (len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0)))
            or (ext == ".wav" and head[:4] == b"RIFF" and head[8:12] == b"WAVE")
            or (ext in {".ogg", ".opus"} and head.startswith(b"OggS"))
            or (ext == ".m4a" and head[4:8] == b"ftyp")
            or (ext == ".aac" and len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xF0) == 0xF0)
        )
        if not is_valid:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f'"{filename}" no coincide con una firma de audio válida ({ext})',
            )
        return

    if category == "video":
        is_valid = (
            (ext in {".mp4", ".mov"} and head[4:8] == b"ftyp")
            or (ext == ".webm" and head.startswith(b"\x1a\x45\xdf\xa3"))
        )
        if not is_valid:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f'"{filename}" no coincide con una firma de video válida ({ext})',
            )
