"""Servicio transaccional del gestor de modelos IFC e histórico (reemplaza server/ifc-store.js)."""

from __future__ import annotations

import json
import os
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from ..config import settings
from ..file_validation import sanitize_codigo, sanitize_filename, validate_file_buffer
from ..models import CatalogoIFC, FichaGeoJSON, HistoricoEvento
from .storage_service import atomic_write_bytes


def _fecha_local() -> str:
    return datetime.now().strftime("%Y-%m-%d")


def _hora_local() -> str:
    return datetime.now().strftime("%H:%M:%S")


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _slug_camel(s: str) -> str:
    parts = [p for p in re.split(r"[^a-zA-Z0-9]+", str(s or "").strip()) if p]
    return "".join(p[:1].upper() + p[1:] for p in parts)


def catalog_row_to_dict(row: CatalogoIFC) -> dict:
    try:
        historial = json.loads(row.historial_archivos_json or "[]")
    except Exception:
        historial = []

    ifc_path = _resolve_ifc_path(row.file) if row.file else None
    if ifc_path is not None:
        st = ifc_path.stat()
        version_hash = f"{st.st_size}-{st.st_mtime_ns}"
    else:
        version_hash = f"{row.size_mb}-{row.actualizado_en}"

    out = {
        "file": row.file,
        "idModelo": row.id_modelo,
        "name": row.name,
        "category": row.category,
        "group": row.group_name,
        "sizeMB": row.size_mb,
        "src": row.src,
        "versionHash": version_hash,
        "autoLoad": row.auto_load,
        "anioRegistro": row.anio_registro,
        "actualizadoEn": row.actualizado_en,
        "actualizadoPor": row.actualizado_por,
        "estado": row.estado,
        "nombreOriginal": row.nombre_original,
        "codigoRegistro": row.codigo_registro,
    }
    if row.anio_archivado is not None:
        out["anioArchivado"] = row.anio_archivado
    if historial:
        out["historialArchivos"] = historial
    return out


def _pick_at_year(base_item: dict, historial: list[dict] | None, year: int) -> dict | None:
    if not historial:
        item_year = int(base_item.get("anioRegistro") or 0)
        return base_item if item_year <= year else None
    candidates = [base_item] + list(historial)
    valid = [c for c in candidates if int(c.get("anioRegistro") or 0) <= year]
    if not valid:
        return None
    valid.sort(key=lambda c: int(c.get("anioRegistro") or 0), reverse=True)
    return valid[0]


def catalog_at_year(catalog: list[dict], year: int) -> list[dict]:
    out: list[dict] = []
    for entry in catalog:
        if entry.get("estado") == "archivado" and int(entry.get("anioArchivado") or 9999) <= year:
            continue
        base = {**entry, "__base": True}
        picked = _pick_at_year(base, entry.get("historialArchivos"), year)
        if not picked:
            continue
        if not picked.get("__base"):
            merged = {
                **entry,
                "src": picked.get("src", entry["src"]),
                "file": picked.get("file", entry["file"]),
                "sizeMB": picked.get("sizeMB", entry["sizeMB"]),
                "anioRegistro": picked.get("anioRegistro", entry["anioRegistro"]),
            }
            out.append(merged)
        else:
            out.append(entry)
    return out


def collect_available_years(catalog: list[dict], features: list[dict]) -> list[int]:
    years: set[int] = {datetime.now().year}
    for e in catalog:
        if e.get("anioRegistro"):
            years.add(int(e["anioRegistro"]))
        for h in e.get("historialArchivos") or []:
            if h.get("anioRegistro"):
                years.add(int(h["anioRegistro"]))
    for f in features:
        p = f.get("properties") or {}
        if p.get("anioRegistro"):
            years.add(int(p["anioRegistro"]))
        for h in p.get("historial") or []:
            if h.get("anioRegistro"):
                years.add(int(h["anioRegistro"]))
    return sorted(years, reverse=True)


def _registrar_evento(
    db: Session,
    *,
    fecha: str,
    archivo: str,
    accion: str,
    codigo_registro: str,
    nombre_modelo: str,
    motivo: str,
    usuario: str,
    metadata: dict | None = None,
) -> dict:
    ts = _now_iso()
    ev_dict = {
        "fecha": fecha,
        "hora": _hora_local(),
        "timestamp": ts,
        "archivo": archivo,
        "accion": accion,
        "codigoRegistro": codigo_registro,
        "nombreModelo": nombre_modelo,
        "motivo": motivo,
        "usuario": usuario,
        **(metadata or {}),
    }
    row = HistoricoEvento(
        fecha_carpeta=fecha,
        archivo=archivo,
        accion=accion,
        codigo_registro=codigo_registro,
        nombre_modelo=nombre_modelo,
        motivo=motivo,
        usuario=usuario,
        timestamp=ts,
        metadata_json=json.dumps(ev_dict, ensure_ascii=False),
    )
    db.add(row)
    return ev_dict


def _resolve_ifc_path(filename: str) -> Path | None:
    p_storage = settings.ifc_dir / filename
    if p_storage.exists():
        return p_storage
    p_public = settings.public_dir / "ifc" / filename
    if p_public.exists():
        return p_public
    return None


def _archivar_fisico(
    db: Session,
    *,
    src_path: Path,
    filename: str,
    codigo_registro: str,
    nombre_modelo: str,
    accion: str,
    motivo: str,
    usuario: str,
    reemplazado_por: str | None = None,
) -> str:
    fecha = _fecha_local()
    dest_dir = settings.ifc_historico_dir / fecha
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / filename
    if dest.exists():
        stem = Path(filename).stem
        ext = Path(filename).suffix
        dest = dest_dir / f"{stem}-{datetime.now().strftime('%H%M%S')}{ext}"
    shutil.copy2(src_path, dest)
    _registrar_evento(
        db,
        fecha=fecha,
        archivo=dest.name,
        accion=accion,
        codigo_registro=codigo_registro,
        nombre_modelo=nombre_modelo,
        motivo=motivo,
        usuario=usuario,
        metadata={"reemplazadoPor": reemplazado_por} if reemplazado_por else None,
    )
    return dest.name


def listar_gestion(db: Session) -> dict:
    catalog_rows = db.query(CatalogoIFC).all()
    fichas_rows = db.query(FichaGeoJSON).all()

    by_id_modelo: dict[int, CatalogoIFC] = {}
    by_codigo: dict[str, CatalogoIFC] = {}
    by_file: dict[str, CatalogoIFC] = {}
    for c in catalog_rows:
        if c.id_modelo is not None and c.id_modelo not in by_id_modelo:
            by_id_modelo[c.id_modelo] = c
        if c.codigo_registro and c.codigo_registro not in by_codigo:
            by_codigo[c.codigo_registro] = c
        if c.file and c.file not in by_file:
            by_file[c.file] = c

    por_modelo: dict[str, list[dict]] = {}
    sin_modelo: list[dict] = []

    for f_row in fichas_rows:
        props = json.loads(f_row.properties_json)
        codigo = props.get("codigoRegistro") or f_row.codigo_registro
        resumen = {
            "codigoRegistro": codigo,
            "sector": props.get("sectorComunidad") or props.get("sector") or "",
            "entrevistado": props.get("entrevistado") or props.get("apellidosFamilia") or "",
            "estado": props.get("estadoConservacion") or "",
            "coordinates": [f_row.lng, f_row.lat],
        }
        matched_cat = (
            (by_id_modelo.get(f_row.id_modelo) if f_row.id_modelo is not None else None)
            or by_codigo.get(props.get("codigoRegistro") or "")
            or by_file.get(props.get("ifcFile") or "")
        )
        if matched_cat is not None:
            por_modelo.setdefault(matched_cat.codigo_registro, []).append(resumen)
        else:
            sin_modelo.append(resumen)

    modelos = []
    activos = 0
    archivados = 0
    for c in catalog_rows:
        d = catalog_row_to_dict(c)
        pts = por_modelo.get(c.codigo_registro, [])
        exists = _resolve_ifc_path(c.file) is not None
        if c.estado == "archivado":
            archivados += 1
        else:
            activos += 1
        modelos.append({
            **d,
            "puntos": pts,
            "numPuntos": len(pts),
            "archivoEnDisco": exists,
        })

    return {
        "ok": True,
        "modelos": modelos,
        "sinModelo": sin_modelo,
        "resumen": {
            "total": len(modelos),
            "activos": activos,
            "archivados": archivados,
            "puntosSinModelo": len(sin_modelo),
        },
    }


def listar_historico(
    db: Session,
    *,
    limit: int | None = None,
    offset: int = 0,
) -> dict:
    query = db.query(HistoricoEvento).order_by(HistoricoEvento.id.desc())
    total_eventos = query.count()
    if offset > 0:
        query = query.offset(offset)
    if limit is not None:
        query = query.limit(limit)
    rows = query.all()
    grouped: dict[str, list[dict]] = {}
    for r in rows:
        try:
            meta = json.loads(r.metadata_json or "{}")
        except Exception:
            meta = {}
        entry = {
            "archivo": r.archivo,
            "evento": {
                "fecha": r.fecha_carpeta,
                "hora": meta.get("hora", ""),
                "timestamp": r.timestamp,
                "archivo": r.archivo,
                "accion": r.accion,
                "codigoRegistro": r.codigo_registro,
                "nombreModelo": r.nombre_modelo,
                "motivo": r.motivo,
                "usuario": r.usuario,
            },
        }
        grouped.setdefault(r.fecha_carpeta, []).append(entry)

    fechas = [
        {"fecha": fecha, "total": len(archivos), "archivos": archivos}
        for fecha, archivos in sorted(grouped.items(), reverse=True)
    ]
    return {"ok": True, "fechas": fechas, "totalEventos": total_eventos}


def _persist_ifc_upload(
    db: Session,
    *,
    filename: str,
    size_bytes: int,
    write_dest,
    modo: str = "reemplazar",
    codigo_registro: str | None = None,
    nombre: str | None = None,
    categoria: str | None = None,
    grupo: str | None = None,
    motivo: str = "",
    usuario: str = "",
) -> dict:
    clean_name = sanitize_filename(filename, "modelo.ifc")
    ahora = _now_iso()
    anio = datetime.now().year
    size_mb = round(size_bytes / (1024 * 1024), 2)

    target: CatalogoIFC | None = None
    if modo == "reemplazar" and codigo_registro:
        target = db.get(CatalogoIFC, codigo_registro)
        if not target:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f'No existe el modelo "{codigo_registro}" para reemplazar',
            )
    elif modo == "reemplazar":
        target = (
            db.query(CatalogoIFC)
            .filter(CatalogoIFC.file == clean_name, CatalogoIFC.estado != "archivado")
            .first()
        )

    if target is not None:
        old_path = _resolve_ifc_path(target.file)
        if old_path:
            _archivar_fisico(
                db,
                src_path=old_path,
                filename=target.file,
                codigo_registro=target.codigo_registro,
                nombre_modelo=target.name,
                accion="reemplazado",
                motivo=motivo or "Reemplazo de versión IFC",
                usuario=usuario,
                reemplazado_por=clean_name,
            )
        dest_file = target.file
        write_dest(settings.ifc_dir / dest_file)
        target.size_mb = size_mb
        target.anio_registro = anio
        target.actualizado_en = ahora
        target.actualizado_por = usuario
        if nombre:
            target.name = nombre
        if categoria:
            target.category = categoria
        if grupo:
            target.group_name = grupo
        target.estado = "activo"
        target.src = f"/api/media/ifc/{dest_file}"
        db.commit()
        return {"accion": "reemplazado", "modelo": catalog_row_to_dict(target)}

    base_code = sanitize_codigo(codigo_registro or Path(clean_name).stem) or "MODELO"
    code = base_code
    idx = 1
    while db.get(CatalogoIFC, code) is not None:
        idx += 1
        code = f"{base_code}-{idx}"

    dest_file = clean_name
    if _resolve_ifc_path(dest_file) is not None:
        dest_file = f"{Path(clean_name).stem}_{_slug_camel(code)}.ifc"

    write_dest(settings.ifc_dir / dest_file)
    entry = CatalogoIFC(
        codigo_registro=code,
        file=dest_file,
        name=nombre or Path(clean_name).stem,
        category=categoria or "Manzanas",
        group_name=grupo or "manzanas",
        size_mb=size_mb,
        src=f"/api/media/ifc/{dest_file}",
        auto_load=False,
        anio_registro=anio,
        estado="activo",
        nombre_original=clean_name,
        actualizado_en=ahora,
        actualizado_por=usuario,
        historial_archivos_json="[]",
    )
    db.add(entry)
    db.commit()
    return {"accion": "nuevo", "modelo": catalog_row_to_dict(entry)}


def subir_ifc(
    db: Session,
    *,
    filename: str,
    buffer: bytes,
    modo: str = "reemplazar",
    codigo_registro: str | None = None,
    nombre: str | None = None,
    categoria: str | None = None,
    grupo: str | None = None,
    motivo: str = "",
    usuario: str = "",
) -> dict:
    validate_file_buffer(buffer, "ifc", filename)
    return _persist_ifc_upload(
        db,
        filename=filename,
        size_bytes=len(buffer),
        write_dest=lambda dest: atomic_write_bytes(dest, buffer),
        modo=modo,
        codigo_registro=codigo_registro,
        nombre=nombre,
        categoria=categoria,
        grupo=grupo,
        motivo=motivo,
        usuario=usuario,
    )


def subir_ifc_from_path(
    db: Session,
    *,
    filename: str,
    temp_path: Path,
    size_bytes: int,
    modo: str = "reemplazar",
    codigo_registro: str | None = None,
    nombre: str | None = None,
    categoria: str | None = None,
    grupo: str | None = None,
    motivo: str = "",
    usuario: str = "",
) -> dict:
    """Persiste un IFC ya validado y escrito en archivo temporal por streaming."""
    try:
        def _move_dest(dest: Path) -> None:
            dest.parent.mkdir(parents=True, exist_ok=True)
            os.replace(temp_path, dest)

        return _persist_ifc_upload(
            db,
            filename=filename,
            size_bytes=size_bytes,
            write_dest=_move_dest,
            modo=modo,
            codigo_registro=codigo_registro,
            nombre=nombre,
            categoria=categoria,
            grupo=grupo,
            motivo=motivo,
            usuario=usuario,
        )
    finally:
        if temp_path.exists():
            temp_path.unlink(missing_ok=True)


def archivar_modelo(
    db: Session,
    *,
    codigo_registro: str,
    modo_puntos: str,
    motivo: str = "",
    usuario: str = "",
) -> dict:
    entry = db.get(CatalogoIFC, codigo_registro)
    if not entry:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f'Modelo "{codigo_registro}" no encontrado',
        )
    if entry.estado == "archivado":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El modelo ya se encuentra archivado",
        )

    src_path = _resolve_ifc_path(entry.file)
    if src_path:
        _archivar_fisico(
            db,
            src_path=src_path,
            filename=entry.file,
            codigo_registro=entry.codigo_registro,
            nombre_modelo=entry.name,
            accion="archivado",
            motivo=motivo or "Modelo archivado",
            usuario=usuario,
        )
        if src_path.parent == settings.ifc_dir:
            src_path.unlink(missing_ok=True)

    entry.estado = "archivado"
    entry.anio_archivado = datetime.now().year
    entry.actualizado_en = _now_iso()
    entry.actualizado_por = usuario

    puntos_afectados = 0
    if modo_puntos == "eliminar":
        fichas = db.query(FichaGeoJSON).all()
        for f in fichas:
            props = json.loads(f.properties_json)
            if (
                (entry.id_modelo is not None and f.id_modelo == entry.id_modelo)
                or props.get("codigoRegistro") == entry.codigo_registro
                or props.get("ifcFile") == entry.file
            ):
                _registrar_evento(
                    db,
                    fecha=_fecha_local(),
                    archivo=f"punto-{f.codigo_registro}.geojson",
                    accion="punto-eliminado",
                    codigo_registro=f.codigo_registro,
                    nombre_modelo=entry.name,
                    motivo=motivo or f"Eliminado al archivar modelo {entry.codigo_registro}",
                    usuario=usuario,
                    metadata={
                        "feature": {
                            "type": "Feature",
                            "geometry": {"type": "Point", "coordinates": [f.lng, f.lat]},
                            "properties": props,
                        }
                    },
                )
                db.delete(f)
                puntos_afectados += 1

    db.commit()
    return {
        "ok": True,
        "codigoRegistro": codigo_registro,
        "modoPuntos": modo_puntos,
        "puntosAfectados": puntos_afectados,
    }


def restaurar_desde_historico(
    db: Session,
    *,
    carpeta: str,
    archivo: str,
    usuario: str = "",
) -> dict:
    clean_carpeta = sanitize_filename(carpeta)
    clean_archivo = sanitize_filename(archivo)

    ev_row = (
        db.query(HistoricoEvento)
        .filter(
            HistoricoEvento.fecha_carpeta == clean_carpeta,
            HistoricoEvento.archivo == clean_archivo,
        )
        .order_by(HistoricoEvento.id.desc())
        .first()
    )

    if clean_archivo.endswith(".geojson"):
        if not ev_row:
            raise HTTPException(status_code=404, detail="Registro histórico no encontrado")
        meta = json.loads(ev_row.metadata_json or "{}")
        feature = meta.get("feature")
        if not feature:
            raise HTTPException(status_code=400, detail="El evento no contiene datos de punto restaurables")
        props = feature.get("properties") or {}
        coords = (feature.get("geometry") or {}).get("coordinates") or [0.0, 0.0]
        codigo = props.get("codigoRegistro") or ev_row.codigo_registro
        existing = db.get(FichaGeoJSON, codigo)
        ahora = _now_iso()
        if existing:
            existing.properties_json = json.dumps(props, ensure_ascii=False)
            existing.lng = float(coords[0])
            existing.lat = float(coords[1])
            existing.actualizado_en = ahora
        else:
            db.add(
                FichaGeoJSON(
                    codigo_registro=codigo,
                    id_modelo=props.get("idModelo"),
                    lng=float(coords[0]),
                    lat=float(coords[1]),
                    anio_registro=props.get("anioRegistro"),
                    properties_json=json.dumps(props, ensure_ascii=False),
                    actualizado_en=ahora,
                )
            )
        _registrar_evento(
            db,
            fecha=_fecha_local(),
            archivo=clean_archivo,
            accion="punto-restaurado",
            codigo_registro=codigo,
            nombre_modelo=ev_row.nombre_modelo,
            motivo=f"Restaurado desde {clean_carpeta}",
            usuario=usuario,
        )
        db.commit()
        return {"ok": True, "tipo": "punto", "codigoRegistro": codigo}

    # Restaurar IFC
    hist_path = settings.ifc_historico_dir / clean_carpeta / clean_archivo
    if not hist_path.exists():
        raise HTTPException(status_code=404, detail=f"Archivo histórico no encontrado: {clean_carpeta}/{clean_archivo}")

    entry = None
    if ev_row and ev_row.codigo_registro:
        entry = db.get(CatalogoIFC, ev_row.codigo_registro)

    dest_name = entry.file if entry else clean_archivo
    shutil.copy2(hist_path, settings.ifc_dir / dest_name)
    ahora = _now_iso()
    size_mb = round(hist_path.stat().st_size / (1024 * 1024), 2)

    if entry:
        entry.estado = "activo"
        entry.anio_archivado = None
        entry.size_mb = size_mb
        entry.src = f"/api/media/ifc/{dest_name}"
        entry.actualizado_en = ahora
        entry.actualizado_por = usuario
    else:
        code = sanitize_codigo(Path(dest_name).stem) or "RESTAURADO"
        entry = CatalogoIFC(
            codigo_registro=code,
            file=dest_name,
            name=Path(dest_name).stem,
            category="Manzanas",
            group_name="manzanas",
            size_mb=size_mb,
            src=f"/api/media/ifc/{dest_name}",
            auto_load=False,
            anio_registro=datetime.now().year,
            estado="activo",
            nombre_original=dest_name,
            actualizado_en=ahora,
            actualizado_por=usuario,
        )
        db.add(entry)

    _registrar_evento(
        db,
        fecha=_fecha_local(),
        archivo=dest_name,
        accion="restaurado",
        codigo_registro=entry.codigo_registro,
        nombre_modelo=entry.name,
        motivo=f"Restaurado desde {clean_carpeta}/{clean_archivo}",
        usuario=usuario,
    )
    db.commit()
    return {"ok": True, "tipo": "ifc", "modelo": catalog_row_to_dict(entry)}


def vincular_puntos(
    db: Session,
    *,
    codigo_registro: str,
    puntos: list[str],
    usuario: str = "",
) -> dict:
    entry = db.get(CatalogoIFC, codigo_registro)
    if not entry:
        raise HTTPException(status_code=404, detail=f'Modelo "{codigo_registro}" no encontrado')

    vinculados = 0
    for p_code in puntos:
        f = db.get(FichaGeoJSON, p_code)
        if not f:
            continue
        props = json.loads(f.properties_json)
        if entry.id_modelo is not None:
            f.id_modelo = entry.id_modelo
            props["idModelo"] = entry.id_modelo
        props["ifcFile"] = entry.file
        props["actualizadoEn"] = _now_iso()
        props["actualizadoPor"] = usuario
        f.properties_json = json.dumps(props, ensure_ascii=False)
        f.actualizado_en = _now_iso()
        vinculados += 1

    db.commit()
    return {"ok": True, "vinculados": vinculados, "codigoRegistro": codigo_registro}
