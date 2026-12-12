"""Router de fichas GeoJSON, encuestas Survey123 y multimedia por punto."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..cache import api_cache
from ..database import get_db
from ..file_validation import sanitize_codigo
from ..security import AuthenticatedUser, require_role
from ..services.fichas_service import (
    actualizar_punto_multimedia,
    eliminar_punto,
    eliminar_puntos_masivo,
    importar_geojson_masivo,
    subir_ficha,
)
from ..services.ifc_service import listar_historico, restaurar_desde_historico

router = APIRouter(prefix="/api", tags=["fichas"])


@router.post("/subir-ficha")
def post_subir_ficha(
    body: dict,
    user: AuthenticatedUser = Depends(require_role("admin", "editor")),
    db: Session = Depends(get_db),
):
    res = subir_ficha(db, body, user.username)
    api_cache.invalidate()
    return {"ok": True, **res}


@router.post("/geojson/importar-masivo")
def post_importar_masivo(
    body: dict,
    user: AuthenticatedUser = Depends(require_role("admin", "editor")),
    db: Session = Depends(get_db),
):
    res = importar_geojson_masivo(db, body, user.username)
    api_cache.invalidate()
    return res


@router.post("/punto/multimedia")
def post_punto_multimedia(
    body: dict,
    user: AuthenticatedUser = Depends(require_role("admin", "editor")),
    db: Session = Depends(get_db),
):
    res = actualizar_punto_multimedia(db, body, user.username)
    api_cache.invalidate()
    return res


@router.post("/punto/eliminar")
def post_punto_eliminar(
    body: dict,
    admin: AuthenticatedUser = Depends(require_role("admin")),
    db: Session = Depends(get_db),
):
    codigo = sanitize_codigo(body.get("codigoRegistro"))
    if not codigo:
        raise HTTPException(status_code=400, detail="codigoRegistro es obligatorio")
    res = eliminar_punto(
        db,
        codigo_registro=codigo,
        motivo=str(body.get("motivo") or ""),
        usuario=admin.username,
    )
    api_cache.invalidate()
    return res


@router.post("/puntos/eliminar-masivo")
def post_puntos_eliminar_masivo(
    body: dict,
    admin: AuthenticatedUser = Depends(require_role("admin")),
    db: Session = Depends(get_db),
):
    raw_codigos = body.get("codigos")
    if not isinstance(raw_codigos, list) or not raw_codigos:
        raise HTTPException(status_code=400, detail="codigos debe ser un arreglo con al menos un código")
    codigos = [c for c in (sanitize_codigo(x) for x in raw_codigos) if c]
    if not codigos:
        raise HTTPException(status_code=400, detail="No se enviaron códigos válidos")
    res = eliminar_puntos_masivo(
        db,
        codigos=codigos,
        motivo=str(body.get("motivo") or ""),
        usuario=admin.username,
    )
    api_cache.invalidate()
    return res


@router.post("/punto/restaurar")
def post_punto_restaurar(
    body: dict,
    admin: AuthenticatedUser = Depends(require_role("admin")),
    db: Session = Depends(get_db),
):
    carpeta = body.get("carpeta")
    archivo = body.get("archivo")
    if not carpeta or not archivo:
        raise HTTPException(status_code=400, detail="Indica la carpeta y el archivo a restaurar")
    res = restaurar_desde_historico(db, carpeta=str(carpeta), archivo=str(archivo), usuario=admin.username)
    api_cache.invalidate()
    return res


@router.get("/puntos/historico")
def get_puntos_historico(
    limit: int | None = Query(default=None, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    _user: AuthenticatedUser = Depends(require_role("admin", "editor")),
    db: Session = Depends(get_db),
):
    all_hist = listar_historico(db, limit=limit, offset=offset)
    fechas = []
    for f in all_hist.get("fechas", []):
        archivos = [
            a for a in f.get("archivos", [])
            if (a.get("evento") or {}).get("accion") in {"punto-eliminado", "puntos-eliminados"}
        ]
        if archivos:
            fechas.append({"fecha": f["fecha"], "total": len(archivos), "archivos": archivos})
    return {"ok": True, "fechas": fechas, "totalEventos": all_hist.get("totalEventos", 0)}
