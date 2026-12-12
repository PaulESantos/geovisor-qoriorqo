"""Router para servir archivos IFC y multimedia desde storage/ privado (H-05)."""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import FileResponse

from ..config import settings
from ..file_validation import sanitize_codigo, sanitize_filename

router = APIRouter(prefix="/api/media", tags=["media"])


def _safe_resolve(base_dir: Path, *parts: str) -> Path:
    candidate = (base_dir.joinpath(*parts)).resolve()
    base_resolved = base_dir.resolve()
    if base_resolved not in candidate.parents and candidate != base_resolved:
        raise HTTPException(status_code=403, detail="Ruta no permitida")
    return candidate


def _serve_cached_file(
    path: Path,
    request: Request,
    *,
    media_type: str | None = None,
    filename: str | None = None,
    max_age: int = 3600,
) -> Response:
    st = path.stat()
    etag = f'W/"{st.st_mtime_ns}-{st.st_size}"'
    cache_control = f"public, max-age={max_age}, must-revalidate"
    if request.headers.get("if-none-match") == etag:
        return Response(
            status_code=304,
            headers={"ETag": etag, "Cache-Control": cache_control},
        )
    return FileResponse(
        path,
        media_type=media_type,
        filename=filename,
        headers={"ETag": etag, "Cache-Control": cache_control},
    )


@router.get("/ifc/{filename}")
def get_ifc_file(filename: str, request: Request):
    clean = sanitize_filename(filename)
    path = _safe_resolve(settings.ifc_dir, clean)
    if not path.exists():
        # Fallback de transición si aún hay IFCs heredados en public/ifc (nunca historico)
        fallback = _safe_resolve(settings.public_dir / "ifc", clean)
        if not fallback.exists():
            raise HTTPException(status_code=404, detail="Modelo IFC no encontrado")
        path = fallback
    return _serve_cached_file(
        path,
        request,
        media_type="application/octet-stream",
        filename=clean,
    )


@router.get("/punto/{codigo}/{filename}")
def get_point_media(codigo: str, filename: str, request: Request):
    clean_codigo = sanitize_codigo(codigo)
    clean_file = sanitize_filename(filename)
    if not clean_codigo or not clean_file:
        raise HTTPException(status_code=400, detail="Parámetros inválidos")

    path = _safe_resolve(settings.media_dir, clean_codigo, clean_file)
    if not path.exists():
        fallback = _safe_resolve(settings.public_dir / "media", clean_codigo, clean_file)
        if not fallback.exists():
            raise HTTPException(status_code=404, detail="Archivo multimedia no encontrado")
        path = fallback
    return _serve_cached_file(path, request)
