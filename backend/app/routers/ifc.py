"""Router de modelos IFC, gestor de versiones e histórico."""

from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import re
import tempfile

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session

from ..cache import api_cache
from ..config import settings
from ..database import get_db
from ..file_validation import FILE_SIZE_LIMITS, validate_file_header
from ..models import FichaGeoJSON
from ..security import AuthenticatedUser, require_role
from ..services.ifc_service import (
    archivar_modelo,
    listar_gestion,
    listar_historico,
    restaurar_desde_historico,
    subir_ifc,
    subir_ifc_from_path,
    vincular_puntos,
)
from ..services.modelos_service import find_cercano, list_modelos, peek_next_id

router = APIRouter(prefix="/api", tags=["ifc"])


@router.get("/modelos")
def get_modelos(
    _user: AuthenticatedUser = Depends(require_role("admin", "editor")),
    db: Session = Depends(get_db),
):
    counts: dict[int, int] = {}
    for row in db.query(FichaGeoJSON).all():
        props = json.loads(row.properties_json)
        id_m = props.get("idModelo")
        if id_m is not None:
            counts[int(id_m)] = counts.get(int(id_m), 0) + 1
    modelos = [{**m, "fichasCount": counts.get(m["id"], 0)} for m in list_modelos(db)]
    return {"ok": True, "modelos": modelos, "nextId": peek_next_id(db)}


@router.post("/modelos/ubicar")
def post_modelos_ubicar(
    body: dict,
    _user: AuthenticatedUser = Depends(require_role("admin", "editor")),
    db: Session = Depends(get_db),
):
    try:
        lat = float(body.get("lat"))
        lng = float(body.get("lng"))
    except (TypeError, ValueError) as exc:
        raise HTTPException(
            status_code=400,
            detail="Coordenadas lat/lng requeridas y dentro de rango válido (-90..90, -180..180)",
        ) from exc

    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        raise HTTPException(
            status_code=400,
            detail="Coordenadas lat/lng requeridas y dentro de rango válido (-90..90, -180..180)",
        )

    cerca = find_cercano(db, lat, lng)
    if cerca:
        m, dist = cerca
        return {
            "ok": True,
            "match": {"id": m.id, "label": m.label, "distM": round(dist), "version": m.version},
            "modo": "reemplazar",
            "sugeridoId": m.id,
        }
    return {
        "ok": True,
        "match": None,
        "modo": "nuevo",
        "sugeridoId": peek_next_id(db),
    }


@router.get("/ifc/gestion")
def get_ifc_gestion(
    _user: AuthenticatedUser = Depends(require_role("admin", "editor")),
    db: Session = Depends(get_db),
):
    return listar_gestion(db)


@router.get("/ifc/historico")
def get_ifc_historico(
    limit: int | None = Query(default=None, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    _user: AuthenticatedUser = Depends(require_role("admin", "editor")),
    db: Session = Depends(get_db),
):
    return listar_historico(db, limit=limit, offset=offset)


@router.post("/ifc/subir")
def post_ifc_subir(
    body: dict,
    admin: AuthenticatedUser = Depends(require_role("admin")),
    db: Session = Depends(get_db),
):
    archivos = body.get("archivos")
    if not isinstance(archivos, list) or not archivos:
        raise HTTPException(status_code=400, detail="No se recibió ningún archivo")

    resultados = []
    for a in archivos:
        filename = str(a.get("filename") or "modelo.ifc")
        try:
            raw_b64 = re.sub(r"^data:[^;]+;base64,", "", str(a.get("base64") or "").strip())
            if not raw_b64:
                raise HTTPException(status_code=400, detail="Contenido vacío")
            buf = base64.b64decode(raw_b64, validate=True)
            r = subir_ifc(
                db,
                filename=filename,
                buffer=buf,
                modo=a.get("modo") or "reemplazar",
                codigo_registro=a.get("codigoRegistro"),
                nombre=a.get("nombre"),
                categoria=a.get("categoria"),
                grupo=a.get("grupo"),
                motivo=str(body.get("motivo") or a.get("motivo") or ""),
                usuario=admin.username,
            )
            resultados.append({"filename": filename, "ok": True, **r})
        except HTTPException as exc:
            resultados.append({"filename": filename, "ok": False, "error": exc.detail})
        except Exception as exc:
            resultados.append({"filename": filename, "ok": False, "error": str(exc)})

    errores = sum(1 for r in resultados if not r["ok"])
    if errores < len(resultados):
        api_cache.invalidate()
    return {"ok": errores == 0, "resultados": resultados, "errores": errores}


@router.post("/ifc/subir-multipart")
async def post_ifc_subir_multipart(
    file: UploadFile = File(...),
    modo: str = Form("reemplazar"),
    codigoRegistro: str | None = Form(None),
    nombre: str | None = Form(None),
    categoria: str | None = Form(None),
    grupo: str | None = Form(None),
    motivo: str = Form(""),
    admin: AuthenticatedUser = Depends(require_role("admin")),
    db: Session = Depends(get_db),
):
    """Endpoint multipart streaming por bloques hacia archivo temporal (H-07/H-08)."""
    filename = file.filename or "modelo.ifc"
    settings.ifc_dir.mkdir(parents=True, exist_ok=True)
    fd, raw_tmp = tempfile.mkstemp(prefix=".upload_", suffix=".ifc", dir=str(settings.ifc_dir))
    temp_path = Path(raw_tmp)

    chunk_size = 1024 * 1024  # 1 MiB
    max_bytes = FILE_SIZE_LIMITS["ifc"]
    total_bytes = 0
    header_checked = False

    try:
        with os.fdopen(fd, "wb") as tmp_out:
            while True:
                chunk = await file.read(chunk_size)
                if not chunk:
                    break
                if not header_checked:
                    validate_file_header(chunk[:64], "ifc", filename)
                    header_checked = True
                total_bytes += len(chunk)
                if total_bytes > max_bytes:
                    raise HTTPException(
                        status_code=413,
                        detail=f'Archivo "{filename}" supera el límite de {max_bytes // (1024 * 1024)} MB',
                    )
                tmp_out.write(chunk)

        if total_bytes == 0:
            raise HTTPException(status_code=400, detail="Archivo vacío")

        r = await run_in_threadpool(
            subir_ifc_from_path,
            db,
            filename=filename,
            temp_path=temp_path,
            size_bytes=total_bytes,
            modo=modo,
            codigo_registro=codigoRegistro,
            nombre=nombre,
            categoria=categoria,
            grupo=grupo,
            motivo=motivo,
            usuario=admin.username,
        )
        api_cache.invalidate()
        return {"ok": True, **r, "storedName": r["modelo"]["file"]}
    except Exception:
        if temp_path.exists():
            temp_path.unlink(missing_ok=True)
        raise
    finally:
        await file.close()


@router.post("/ifc/archivar")
def post_ifc_archivar(
    body: dict,
    admin: AuthenticatedUser = Depends(require_role("admin")),
    db: Session = Depends(get_db),
):
    codigo = body.get("codigoRegistro")
    modo_puntos = body.get("modoPuntos")
    if not codigo:
        raise HTTPException(status_code=400, detail="Falta indicar el modelo a archivar")
    if modo_puntos not in ("mantener", "eliminar"):
        raise HTTPException(
            status_code=400,
            detail="Indica qué hacer con los puntos vinculados (mantener | eliminar)",
        )
    res = archivar_modelo(
        db,
        codigo_registro=str(codigo),
        modo_puntos=modo_puntos,
        motivo=str(body.get("motivo") or ""),
        usuario=admin.username,
    )
    api_cache.invalidate()
    return res


@router.post("/ifc/restaurar")
def post_ifc_restaurar(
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


@router.post("/ifc/vincular")
def post_ifc_vincular(
    body: dict,
    admin: AuthenticatedUser = Depends(require_role("admin")),
    db: Session = Depends(get_db),
):
    codigo = body.get("codigoRegistro")
    puntos = body.get("puntos")
    if not codigo or not isinstance(puntos, list):
        raise HTTPException(status_code=400, detail="codigoRegistro y puntos[] son requeridos")
    res = vincular_puntos(
        db,
        codigo_registro=str(codigo),
        puntos=[str(p) for p in puntos],
        usuario=admin.username,
    )
    api_cache.invalidate()
    return res
