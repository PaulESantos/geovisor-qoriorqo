"""Servicio transaccional de modelos IFC (reemplaza server/db-modelos.js)."""

from __future__ import annotations

import math
from datetime import datetime, timezone

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..models import ModeloIFC


def utcnow_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6_371_000.0
    rad = math.pi / 180.0
    d_lat = (lat2 - lat1) * rad
    d_lng = (lng2 - lng1) * rad
    a = (
        math.sin(d_lat / 2.0) ** 2
        + math.cos(lat1 * rad) * math.cos(lat2 * rad) * math.sin(d_lng / 2.0) ** 2
    )
    return r * 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def modelo_to_dict(m: ModeloIFC) -> dict:
    return {
        "id": m.id,
        "label": m.label,
        "src": m.src,
        "version": m.version,
        "lat": m.lat,
        "lng": m.lng,
        "radioM": m.radio_m,
        "creadoEn": m.creado_en,
        "actualizadoEn": m.actualizado_en,
        "subidoPor": m.subido_por,
        "historial": [],
    }


def find_cercano(db: Session, lat: float, lng: float) -> tuple[ModeloIFC, float] | None:
    modelos = db.query(ModeloIFC).filter(ModeloIFC.lat.isnot(None), ModeloIFC.lng.isnot(None)).all()
    best: tuple[ModeloIFC, float] | None = None
    for m in modelos:
        dist = haversine_m(lat, lng, float(m.lat), float(m.lng))
        radio = float(m.radio_m) if (m.radio_m and m.radio_m > 0) else 30.0
        if dist <= radio and (best is None or dist < best[1]):
            best = (m, dist)
    return best


def peek_next_id(db: Session) -> int:
    max_id = db.query(func.max(ModeloIFC.id)).scalar()
    return (max_id or 0) + 1


def asignar_o_mover(
    db: Session,
    *,
    lat: float | None = None,
    lng: float | None = None,
    label: str = "",
    user: str = "",
    radio_m: float = 30.0,
) -> dict:
    ahora = utcnow_iso()
    cerca = find_cercano(db, lat, lng) if (lat is not None and lng is not None) else None

    if cerca is not None:
        m, dist = cerca
        m.version = (m.version or 1) + 1
        m.actualizado_en = ahora
        if user:
            m.subido_por = user
        if label:
            m.label = label
        if lat is not None:
            m.lat = lat
        if lng is not None:
            m.lng = lng
        db.commit()
        db.refresh(m)
        out = modelo_to_dict(m)
        out["reemplazo"] = True
        out["distM"] = round(dist)
        return out

    m = ModeloIFC(
        label=label or "Modelo nuevo",
        src="/api/ifc/archivo/pending",
        version=1,
        lat=lat,
        lng=lng,
        radio_m=radio_m,
        subido_por=user or "",
        creado_en=ahora,
        actualizado_en=ahora,
    )
    db.add(m)
    db.flush()
    m.src = f"/api/media/ifc/{m.id}.ifc"
    if not label:
        m.label = f"Modelo {m.id}"
    db.commit()
    db.refresh(m)
    out = modelo_to_dict(m)
    out["reemplazo"] = False
    return out


def obtener_o_crear(
    db: Session,
    modelo_id: int,
    lat: float | None = None,
    lng: float | None = None,
    label: str = "",
    user: str = "",
) -> dict:
    if modelo_id <= 0:
        raise ValueError("idModelo inválido")
    m = db.get(ModeloIFC, modelo_id)
    ahora = utcnow_iso()
    if m is None:
        m = ModeloIFC(
            id=modelo_id,
            label=label or f"Modelo {modelo_id}",
            src=f"/api/media/ifc/{modelo_id}.ifc",
            version=1,
            lat=lat,
            lng=lng,
            radio_m=30.0,
            subido_por=user or "",
            creado_en=ahora,
            actualizado_en=ahora,
        )
        db.add(m)
        db.commit()
        db.refresh(m)
    out = modelo_to_dict(m)
    out["reemplazo"] = True
    return out


def list_modelos(db: Session) -> list[dict]:
    rows = db.query(ModeloIFC).order_by(ModeloIFC.id.asc()).all()
    return [modelo_to_dict(m) for m in rows]
