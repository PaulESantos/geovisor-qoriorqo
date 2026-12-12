"""Servicio transaccional de fichas GeoJSON, encuestas Survey123 y multimedia."""

from __future__ import annotations

import base64
import json
import re
import time
from datetime import datetime, timezone
from pathlib import Path

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from ..config import settings
from ..file_validation import sanitize_codigo, sanitize_filename, validate_file_buffer
from ..models import CatalogoIFC, FichaGeoJSON
from .ifc_service import _fecha_local, _pick_at_year, _registrar_evento
from .modelos_service import asignar_o_mover, find_cercano, obtener_o_crear
from .storage_service import atomic_write_bytes, atomic_write_text


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _strip_data_uri(b64: str) -> bytes:
    raw = re.sub(r"^data:[^;]+;base64,", "", str(b64 or "").strip())
    if not raw:
        raise HTTPException(status_code=400, detail="Contenido base64 vacío")
    try:
        return base64.b64decode(raw, validate=True)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Contenido base64 inválido") from exc


def _sanitize_html_prop(props: dict) -> dict:
    """Elimina campo html libre heredado para prevenir XSS almacenado (H-04)."""
    if "html" in props:
        props = {k: v for k, v in props.items() if k != "html"}
    return props


_HEAVY_DETAIL_FIELDS = {
    "historial",
    "historiaTexto",
    "cambiosDetalle",
    "observacionesAdicionales",
    "historiaFutura",
}


def feature_from_row(row: FichaGeoJSON, *, resumen: bool = False) -> dict:
    props = json.loads(row.properties_json)
    if resumen:
        props = {k: v for k, v in props.items() if k not in _HEAVY_DETAIL_FIELDS}
    else:
        try:
            historial = json.loads(row.historial_json or "[]")
        except Exception:
            historial = []
        if historial:
            props["historial"] = historial
    return {
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [row.lng, row.lat]},
        "properties": props,
    }


def get_fichas_geojson(db: Session, anio: int | None = None, *, resumen: bool = False) -> dict:
    rows = db.query(FichaGeoJSON).all()
    if anio is None:
        return {
            "type": "FeatureCollection",
            "features": [feature_from_row(r, resumen=resumen) for r in rows],
        }

    features = []
    for r in rows:
        props = json.loads(r.properties_json)
        try:
            historial = json.loads(r.historial_json or "[]")
        except Exception:
            historial = []
        picked = _pick_at_year({**props, "__base": True}, historial, anio)
        if not picked:
            continue
        excluded = {"__base", "historial"} | (_HEAVY_DETAIL_FIELDS if resumen else set())
        clean_props = {k: v for k, v in picked.items() if k not in excluded}
        features.append({
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": [r.lng, r.lat]},
            "properties": clean_props,
        })
    return {"type": "FeatureCollection", "features": features}


def subir_ficha(db: Session, body: dict, usuario: str) -> dict:
    codigo = sanitize_codigo(body.get("codigoRegistro"))
    if not codigo:
        raise HTTPException(status_code=400, detail="codigoRegistro es obligatorio")

    settings.ensure_dirs()
    anio = int(body.get("anioRegistro") or datetime.now().year)
    ahora = _now_iso()

    existing = db.get(FichaGeoJSON, codigo)
    lat = body.get("lat")
    lng = body.get("lng")
    lat_f = float(lat) if lat not in (None, "") else (existing.lat if existing else None)
    lng_f = float(lng) if lng not in (None, "") else (existing.lng if existing else None)

    req_id_modelo = body.get("idModelo")
    if req_id_modelo is not None and int(req_id_modelo) > 0:
        modelo_reg = obtener_o_crear(
            db, int(req_id_modelo), lat_f, lng_f, body.get("nombre") or codigo, usuario
        )
    else:
        modelo_reg = asignar_o_mover(
            db,
            lat=lat_f,
            lng=lng_f,
            label=body.get("nombre") or codigo,
            user=usuario,
        )
    id_modelo = modelo_reg["id"]

    # IFC opcional en payload
    ifc_obj = body.get("ifc")
    if isinstance(ifc_obj, dict) and ifc_obj.get("base64"):
        buf = _strip_data_uri(ifc_obj["base64"])
        ext = validate_file_buffer(buf, "ifc", ifc_obj.get("filename") or "modelo.ifc")
        file_name = f"{id_modelo}{ext}"
        atomic_write_bytes(settings.ifc_dir / file_name, buf)
        size_mb = round(len(buf) / (1024 * 1024), 2)

        cat = db.get(CatalogoIFC, codigo)
        if cat:
            cat.file = file_name
            cat.id_modelo = id_modelo
            cat.name = body.get("nombre") or codigo
            cat.category = body.get("categoria") or "Vivienda"
            cat.group_name = body.get("grupo") or "general"
            cat.size_mb = size_mb
            cat.src = f"/api/media/ifc/{file_name}"
            cat.anio_registro = anio
            cat.actualizado_en = ahora
            cat.actualizado_por = usuario
            cat.estado = "activo"
        else:
            db.add(
                CatalogoIFC(
                    codigo_registro=codigo,
                    id_modelo=id_modelo,
                    file=file_name,
                    name=body.get("nombre") or codigo,
                    category=body.get("categoria") or "Vivienda",
                    group_name=body.get("grupo") or "general",
                    size_mb=size_mb,
                    src=f"/api/media/ifc/{file_name}",
                    auto_load=False,
                    anio_registro=anio,
                    estado="activo",
                    nombre_original=sanitize_filename(ifc_obj.get("filename") or file_name),
                    actualizado_en=ahora,
                    actualizado_por=usuario,
                )
            )

    if lat_f is None or lng_f is None:
        raise HTTPException(status_code=400, detail="Coordenadas lat/lng requeridas")

    prev_props = json.loads(existing.properties_json) if existing else {}
    new_props = _sanitize_html_prop({
        **prev_props,
        **(body.get("properties") if isinstance(body.get("properties"), dict) else {}),
        "codigoRegistro": codigo,
        "idModelo": id_modelo,
        "anioRegistro": anio,
        "actualizadoEn": ahora,
        "actualizadoPor": usuario,
    })

    if existing:
        existing.id_modelo = id_modelo
        existing.lat = lat_f
        existing.lng = lng_f
        existing.anio_registro = anio
        existing.properties_json = json.dumps(new_props, ensure_ascii=False)
        existing.actualizado_en = ahora
    else:
        db.add(
            FichaGeoJSON(
                codigo_registro=codigo,
                id_modelo=id_modelo,
                lng=lng_f,
                lat=lat_f,
                anio_registro=anio,
                properties_json=json.dumps(new_props, ensure_ascii=False),
                actualizado_en=ahora,
            )
        )

    db.commit()
    return {"idModelo": id_modelo, "codigoRegistro": codigo, "modelo": modelo_reg}


def importar_geojson_masivo(db: Session, body: dict, usuario: str) -> dict:
    settings.ensure_dirs()
    anio = int(body.get("anioRegistro") or datetime.now().year)
    ahora = _now_iso()

    geojson_obj = body.get("geojson") or {}
    if geojson_obj.get("base64"):
        raw_bytes = _strip_data_uri(geojson_obj["base64"])
        fc = json.loads(raw_bytes.decode("utf-8"))
    elif geojson_obj.get("data") is not None:
        raw_data = geojson_obj["data"]
        fc = json.loads(raw_data) if isinstance(raw_data, str) else raw_data
    else:
        fc = None

    if not isinstance(fc, dict) or fc.get("type") != "FeatureCollection" or not isinstance(fc.get("features"), list):
        raise HTTPException(status_code=400, detail="El archivo no es un FeatureCollection GeoJSON válido")

    id_modelo: int | None = None
    nuevo_ifc = body.get("nuevoIfc")
    if isinstance(nuevo_ifc, dict) and nuevo_ifc.get("base64"):
        first_coords = (fc["features"][0].get("geometry") or {}).get("coordinates") if fc["features"] else None
        lat = body.get("lat") if body.get("lat") is not None else (first_coords[1] if first_coords else None)
        lng = body.get("lng") if body.get("lng") is not None else (first_coords[0] if first_coords else None)
        nombre_modelo = nuevo_ifc.get("nombre") or body.get("nombreModelo") or "Nuevo Modelo IFC"
        modelo_reg = asignar_o_mover(
            db,
            lat=float(lat) if lat is not None else None,
            lng=float(lng) if lng is not None else None,
            label=nombre_modelo,
            user=usuario,
        )
        id_modelo = modelo_reg["id"]
        buf = _strip_data_uri(nuevo_ifc["base64"])
        ext = validate_file_buffer(buf, "ifc", nuevo_ifc.get("filename") or "modelo.ifc")
        file_name = f"{id_modelo}{ext}"
        atomic_write_bytes(settings.ifc_dir / file_name, buf)
        size_mb = round(len(buf) / (1024 * 1024), 2)
        db.add(
            CatalogoIFC(
                codigo_registro=f"MOD-{id_modelo}",
                id_modelo=id_modelo,
                file=file_name,
                name=nombre_modelo,
                category=nuevo_ifc.get("categoria") or "Manzanas",
                group_name=nuevo_ifc.get("grupo") or "manzanas",
                size_mb=size_mb,
                src=f"/api/media/ifc/{file_name}",
                auto_load=False,
                anio_registro=anio,
                estado="activo",
                nombre_original=sanitize_filename(nuevo_ifc.get("filename") or file_name),
                actualizado_en=ahora,
                actualizado_por=usuario,
            )
        )
    elif body.get("idModelo") not in (None, ""):
        id_modelo = int(body["idModelo"])
    else:
        for feat in fc["features"]:
            geom = feat.get("geometry") or {}
            if geom.get("type") == "Point" and isinstance(geom.get("coordinates"), list):
                p_lng, p_lat = geom["coordinates"][:2]
                cerca = find_cercano(db, float(p_lat), float(p_lng))
                if cerca:
                    id_modelo = cerca[0].id
                    break

    safe_name = sanitize_filename(geojson_obj.get("filename") or "masivo.geojson")
    atomic_write_text(
        settings.subidas_dir / f"{int(time.time() * 1000)}-{safe_name}",
        json.dumps(fc, ensure_ascii=False, indent=2),
    )

    importados = 0
    actualizados = 0
    for idx, feat in enumerate(fc["features"]):
        geom = feat.get("geometry") or {}
        coords = geom.get("coordinates") or []
        if geom.get("type") != "Point" or len(coords) < 2:
            continue
        props = _sanitize_html_prop(dict(feat.get("properties") or {}))
        codigo = sanitize_codigo(props.get("codigoRegistro") or props.get("codigo") or f"IMP-{int(time.time())}-{idx+1}")
        props["codigoRegistro"] = codigo
        if id_modelo is not None:
            props["idModelo"] = id_modelo
        props["anioRegistro"] = int(props.get("anioRegistro") or anio)
        props["actualizadoEn"] = ahora
        props["actualizadoPor"] = usuario

        row = db.get(FichaGeoJSON, codigo)
        if row:
            row.lng = float(coords[0])
            row.lat = float(coords[1])
            row.id_modelo = props.get("idModelo")
            row.anio_registro = props["anioRegistro"]
            row.properties_json = json.dumps(props, ensure_ascii=False)
            row.actualizado_en = ahora
            actualizados += 1
        else:
            db.add(
                FichaGeoJSON(
                    codigo_registro=codigo,
                    id_modelo=props.get("idModelo"),
                    lng=float(coords[0]),
                    lat=float(coords[1]),
                    anio_registro=props["anioRegistro"],
                    properties_json=json.dumps(props, ensure_ascii=False),
                    actualizado_en=ahora,
                )
            )
            importados += 1

    db.commit()
    return {
        "ok": True,
        "importados": importados,
        "actualizados": actualizados,
        "idModelo": id_modelo,
    }


def _save_media_items(
    items: list[dict],
    *,
    codigo: str,
    category: str,
    default_ext: str,
    prefix: str,
) -> list[dict]:
    out: list[dict] = []
    point_dir = settings.media_dir / codigo
    point_dir.mkdir(parents=True, exist_ok=True)
    ts = int(time.time() * 1000)

    for idx, item in enumerate(items):
        if item.get("url") and not item.get("base64"):
            out.append({"url": item["url"], "label": item.get("label") or f"{prefix} {idx + 1}"})
        elif item.get("base64"):
            buf = _strip_data_uri(item["base64"])
            filename = item.get("filename") or f"archivo{default_ext}"
            ext = validate_file_buffer(buf, category, filename)
            dest_name = f"{codigo}-{prefix.lower()}-{ts}-{idx + 1}{ext}"
            atomic_write_bytes(point_dir / dest_name, buf)
            out.append({
                "url": f"/api/media/punto/{codigo}/{dest_name}",
                "label": item.get("label") or f"{prefix} {idx + 1}",
            })
    return out


def actualizar_punto_multimedia(db: Session, body: dict, usuario: str) -> dict:
    codigo = sanitize_codigo(body.get("codigoRegistro"))
    if not codigo:
        raise HTTPException(status_code=400, detail="codigoRegistro es obligatorio")

    row = db.get(FichaGeoJSON, codigo)
    if not row:
        raise HTTPException(status_code=404, detail=f"No se encontró ningún punto con el código {codigo}")

    props = json.loads(row.properties_json)
    if isinstance(body.get("fotos"), list):
        props["fotos"] = _save_media_items(
            body["fotos"], codigo=codigo, category="image", default_ext=".jpg", prefix="Foto"
        )
    if isinstance(body.get("audios"), list):
        audios = _save_media_items(
            body["audios"], codigo=codigo, category="audio", default_ext=".mp3", prefix="Audio"
        )
        props["audios"] = audios
        props["audioHistoriaUrl"] = audios[0]["url"] if audios else None
    if isinstance(body.get("videos"), list):
        props["videos"] = _save_media_items(
            body["videos"], codigo=codigo, category="video", default_ext=".mp4", prefix="Video"
        )
    if isinstance(body.get("pdfs"), list):
        props["pdfs"] = _save_media_items(
            body["pdfs"], codigo=codigo, category="pdf", default_ext=".pdf", prefix="Documento"
        )

    props["actualizadoEn"] = _now_iso()
    props["actualizadoPor"] = usuario
    row.properties_json = json.dumps(props, ensure_ascii=False)
    row.actualizado_en = props["actualizadoEn"]
    db.commit()
    return {"ok": True, "codigoRegistro": codigo, "properties": props}


def eliminar_punto(db: Session, *, codigo_registro: str, motivo: str = "", usuario: str = "") -> dict:
    row = db.get(FichaGeoJSON, codigo_registro)
    if not row:
        raise HTTPException(status_code=404, detail=f"Punto {codigo_registro} no encontrado")

    feat = feature_from_row(row)
    _registrar_evento(
        db,
        fecha=_fecha_local(),
        archivo=f"punto-{codigo_registro}.geojson",
        accion="punto-eliminado",
        codigo_registro=codigo_registro,
        nombre_modelo="",
        motivo=motivo,
        usuario=usuario,
        metadata={"feature": feat},
    )
    db.delete(row)
    db.commit()
    return {"ok": True, "codigoRegistro": codigo_registro}


def eliminar_puntos_masivo(db: Session, *, codigos: list[str], motivo: str = "", usuario: str = "") -> dict:
    eliminados = 0
    for codigo in codigos:
        row = db.get(FichaGeoJSON, codigo)
        if not row:
            continue
        _registrar_evento(
            db,
            fecha=_fecha_local(),
            archivo=f"punto-{codigo}.geojson",
            accion="punto-eliminado",
            codigo_registro=codigo,
            nombre_modelo="",
            motivo=motivo,
            usuario=usuario,
            metadata={"feature": feature_from_row(row)},
        )
        db.delete(row)
        eliminados += 1
    db.commit()
    return {"ok": True, "eliminados": eliminados}
