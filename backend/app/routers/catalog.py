"""Router público y de configuración (catálogo, fichas, años, apariencia, popup-config)."""

from __future__ import annotations

import json
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..cache import api_cache
from ..database import get_db
from ..models import AppSetting, CatalogoIFC
from ..security import AuthenticatedUser, require_role
from ..services.fichas_service import get_fichas_geojson
from ..services.ifc_service import catalog_at_year, catalog_row_to_dict, collect_available_years

router = APIRouter(prefix="/api", tags=["catalog"])

VALID_BASEMAPS = {"streets", "satellite", "topo", "white"}
POPUP_SECTIONS = [
    "foto", "fichaObs", "fotos", "audios", "videos", "pdfs",
    "relato", "materiales", "patologias", "patrimonio", "historico",
]


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


@router.get("/catalogo")
def get_catalogo(anio: int | None = Query(default=None), db: Session = Depends(get_db)):
    key = f"catalogo:{anio}"
    cached = api_cache.get(key)
    if cached is not None:
        return cached
    rows = db.query(CatalogoIFC).all()
    catalog = [catalog_row_to_dict(r) for r in rows]
    result = catalog_at_year(catalog, anio) if anio is not None else [c for c in catalog if c.get("estado") != "archivado"]
    return api_cache.set(key, result, ttl_seconds=60)


@router.get("/fichas")
def get_fichas(
    anio: int | None = Query(default=None),
    resumen: bool = Query(default=False),
    db: Session = Depends(get_db),
):
    key = f"fichas:{anio}:{resumen}"
    cached = api_cache.get(key)
    if cached is not None:
        return cached
    return api_cache.set(key, get_fichas_geojson(db, anio=anio, resumen=resumen), ttl_seconds=60)


@router.get("/anios")
def get_anios(db: Session = Depends(get_db)):
    cached = api_cache.get("anios")
    if cached is not None:
        return cached
    rows = db.query(CatalogoIFC).all()
    catalog = [catalog_row_to_dict(r) for r in rows]
    fc = get_fichas_geojson(db)
    return api_cache.set("anios", collect_available_years(catalog, fc["features"]), ttl_seconds=60)


@router.get("/apariencia")
def get_apariencia(db: Session = Depends(get_db)):
    cached = api_cache.get("apariencia")
    if cached is not None:
        return cached
    row = db.get(AppSetting, "apariencia")
    cfg = json.loads(row.value_json) if row else {}
    basemap = cfg.get("basemap") if cfg.get("basemap") in VALID_BASEMAPS else "streets"
    opacity = cfg.get("basemapOpacity")
    basemap_opacity = min(1.0, max(0.15, float(opacity))) if isinstance(opacity, (int, float)) else 1.0
    survey_style = cfg.get("surveyStyle") if isinstance(cfg.get("surveyStyle"), dict) else None
    result = {
        "ok": True,
        "basemap": basemap,
        "basemapOpacity": basemap_opacity,
        "surveyStyle": survey_style,
        "actualizadoEn": cfg.get("actualizadoEn"),
    }
    return api_cache.set("apariencia", result, ttl_seconds=60)


@router.post("/apariencia")
def post_apariencia(
    body: dict,
    _admin: AuthenticatedUser = Depends(require_role("admin")),
    db: Session = Depends(get_db),
):
    row = db.get(AppSetting, "apariencia")
    prev = json.loads(row.value_json) if row else {}

    basemap = body.get("basemap") if body.get("basemap") in VALID_BASEMAPS else prev.get("basemap", "streets")
    if basemap not in VALID_BASEMAPS:
        basemap = "streets"

    raw_op = body.get("basemapOpacity")
    if isinstance(raw_op, (int, float)):
        opacity = min(1.0, max(0.15, float(raw_op)))
    else:
        opacity = float(prev.get("basemapOpacity", 1.0))

    if "surveyStyle" in body:
        survey_style = body["surveyStyle"] if isinstance(body["surveyStyle"], dict) else None
    else:
        survey_style = prev.get("surveyStyle") if isinstance(prev.get("surveyStyle"), dict) else None

    ahora = _now_iso()
    cfg = {
        "basemap": basemap,
        "basemapOpacity": opacity,
        "surveyStyle": survey_style,
        "actualizadoEn": ahora,
    }
    if row:
        row.value_json = json.dumps(cfg, ensure_ascii=False)
        row.actualizado_en = ahora
    else:
        db.add(AppSetting(key="apariencia", value_json=json.dumps(cfg, ensure_ascii=False), actualizado_en=ahora))
    db.commit()
    api_cache.invalidate()
    return {"ok": True, **cfg}


@router.get("/popup-config")
def get_popup_config(db: Session = Depends(get_db)):
    cached = api_cache.get("popup-config")
    if cached is not None:
        return cached
    row = db.get(AppSetting, "popup-config")
    guardado = json.loads(row.value_json) if row else {}
    guardadas = guardado.get("sections") if isinstance(guardado.get("sections"), dict) else {}
    sections = {}
    for k in POPUP_SECTIONS:
        if k in ("foto", "fichaObs"):
            sections[k] = True
        else:
            sections[k] = guardadas[k] if isinstance(guardadas.get(k), bool) else True
    return api_cache.set(
        "popup-config",
        {"ok": True, "sections": sections, "actualizadoEn": guardado.get("actualizadoEn")},
        ttl_seconds=60,
    )


@router.post("/popup-config")
def post_popup_config(
    body: dict,
    _admin: AuthenticatedUser = Depends(require_role("admin")),
    db: Session = Depends(get_db),
):
    if not isinstance(body.get("sections"), dict):
        raise HTTPException(status_code=400, detail="Falta la lista de secciones")

    row = db.get(AppSetting, "popup-config")
    prev = json.loads(row.value_json) if row else {}
    prev_s = prev.get("sections") if isinstance(prev.get("sections"), dict) else {}

    sections = {}
    for k in POPUP_SECTIONS:
        if k in ("foto", "fichaObs"):
            sections[k] = True
        elif isinstance(body["sections"].get(k), bool):
            sections[k] = body["sections"][k]
        elif isinstance(prev_s.get(k), bool):
            sections[k] = prev_s[k]
        else:
            sections[k] = True

    ahora = _now_iso()
    val = {"sections": sections, "actualizadoEn": ahora}
    if row:
        row.value_json = json.dumps(val, ensure_ascii=False)
        row.actualizado_en = ahora
    else:
        db.add(AppSetting(key="popup-config", value_json=json.dumps(val, ensure_ascii=False), actualizado_en=ahora))
    db.commit()
    api_cache.invalidate()
    return {"ok": True, "sections": sections}
