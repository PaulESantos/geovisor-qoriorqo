"""Script de migración única desde JSON/GeoJSON/archivos actuales hacia SQLite + storage/."""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.config import PROJECT_ROOT, settings  # noqa: E402
from app.database import SessionLocal, init_db  # noqa: E402
from app.models import AppSetting, CatalogoIFC, FichaGeoJSON, ModeloIFC, User  # noqa: E402

TEST_USERNAMES = {"testuser", "gestor-test", "prueba-puntos"}


def _read_json(path: Path, default):
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def migrate(include_test_users: bool = False) -> dict[str, int]:
    init_db()
    db = SessionLocal()
    counts = {"modelos": 0, "catalogo": 0, "fichas": 0, "users": 0, "ifc_files": 0}

    try:
        # 1. Modelos (server/data/modelos.json)
        modelos_data = _read_json(PROJECT_ROOT / "server" / "data" / "modelos.json", {"modelos": []})
        for m in modelos_data.get("modelos", []):
            mid = int(m["id"])
            if db.get(ModeloIFC, mid) is None:
                db.add(
                    ModeloIFC(
                        id=mid,
                        label=m.get("label") or f"Modelo {mid}",
                        src=m.get("src") or f"/api/media/ifc/{mid}.ifc",
                        version=int(m.get("version") or 1),
                        lat=m.get("lat"),
                        lng=m.get("lng"),
                        radio_m=float(m.get("radioM") or 30.0),
                        subido_por=m.get("subidoPor") or "",
                        creado_en=m.get("creadoEn") or "",
                        actualizado_en=m.get("actualizadoEn") or "",
                    )
                )
                counts["modelos"] += 1
        db.flush()

        # 2. Catálogo IFC (src/ifc-models-catalog.json)
        catalog_list = _read_json(PROJECT_ROOT / "src" / "ifc-models-catalog.json", [])
        for c in catalog_list:
            code = str(c.get("codigoRegistro") or c.get("file") or "").strip()
            if not code or db.get(CatalogoIFC, code) is not None:
                continue
            id_m = c.get("idModelo")
            if id_m is not None and db.get(ModeloIFC, int(id_m)) is None:
                id_m = None
            file_name = c.get("file") or ""
            db.add(
                CatalogoIFC(
                    codigo_registro=code,
                    id_modelo=int(id_m) if id_m is not None else None,
                    file=file_name,
                    name=c.get("name") or code,
                    category=c.get("category") or "Manzanas",
                    group_name=c.get("group") or "manzanas",
                    size_mb=float(c.get("sizeMB") or 0.0),
                    src=f"/api/media/ifc/{file_name}" if file_name else (c.get("src") or ""),
                    auto_load=bool(c.get("autoLoad", False)),
                    anio_registro=int(c.get("anioRegistro") or 2026),
                    estado=c.get("estado") or "activo",
                    anio_archivado=c.get("anioArchivado"),
                    nombre_original=c.get("nombreOriginal") or file_name,
                    actualizado_en=c.get("actualizadoEn") or "",
                    actualizado_por=c.get("actualizadoPor") or "",
                    historial_archivos_json=json.dumps(c.get("historialArchivos") or [], ensure_ascii=False),
                )
            )
            counts["catalogo"] += 1

        # 3. Fichas GeoJSON (public/data/fichas.geojson)
        fc = _read_json(PROJECT_ROOT / "public" / "data" / "fichas.geojson", {"features": []})
        for feat in fc.get("features", []):
            props = dict(feat.get("properties") or {})
            props.pop("html", None)  # Limpiar HTML libre heredado (H-04)
            coords = (feat.get("geometry") or {}).get("coordinates") or [0.0, 0.0]
            code = str(props.get("codigoRegistro") or "").strip()
            if not code or db.get(FichaGeoJSON, code) is not None:
                continue
            historial = props.pop("historial", [])
            db.add(
                FichaGeoJSON(
                    codigo_registro=code,
                    id_modelo=props.get("idModelo"),
                    lng=float(coords[0]),
                    lat=float(coords[1]),
                    anio_registro=props.get("anioRegistro"),
                    properties_json=json.dumps(props, ensure_ascii=False),
                    historial_json=json.dumps(historial, ensure_ascii=False),
                    actualizado_en=props.get("actualizadoEn") or "",
                )
            )
            counts["fichas"] += 1

        # 4. Configuración (apariencia.json y popup-config.json)
        for key, fname in (("apariencia", "apariencia.json"), ("popup-config", "popup-config.json")):
            data = _read_json(PROJECT_ROOT / "public" / "data" / fname, None)
            if data and db.get(AppSetting, key) is None:
                db.add(
                    AppSetting(
                        key=key,
                        value_json=json.dumps(data, ensure_ascii=False),
                        actualizado_en=data.get("actualizadoEn") or "",
                    )
                )

        # 5. Usuarios (server/users.json) - omite cuentas de prueba por defecto (H-03)
        users_list = _read_json(PROJECT_ROOT / "server" / "users.json", [])
        for u in users_list:
            uname = str(u.get("username") or "").strip()
            if not uname:
                continue
            if not include_test_users and uname in TEST_USERNAMES:
                continue
            if db.query(User).filter(User.username == uname).first() is None:
                db.add(
                    User(
                        username=uname,
                        salt=u["salt"],
                        password_hash=u["hash"],
                        role=u.get("role") or "editor",
                    )
                )
                counts["users"] += 1

        db.commit()
    finally:
        db.close()

    # 6. Copiar archivos IFC activos a storage/ifc/
    public_ifc = PROJECT_ROOT / "public" / "ifc"
    if public_ifc.exists():
        for ifc_file in public_ifc.glob("*.ifc"):
            dest = settings.ifc_dir / ifc_file.name
            if not dest.exists():
                shutil.copy2(ifc_file, dest)
                counts["ifc_files"] += 1

    # 7. Copiar histórico a storage/ifc_historico/
    public_hist = public_ifc / "historico"
    if public_hist.exists():
        for item in public_hist.rglob("*"):
            if item.is_file():
                rel = item.relative_to(public_hist)
                dest = settings.ifc_historico_dir / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                if not dest.exists():
                    shutil.copy2(item, dest)

    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Migrar datos JSON/GeoJSON a SQLite + storage/")
    parser.add_argument("--include-test-users", action="store_true", help="Incluir usuarios de prueba")
    args = parser.parse_args()
    res = migrate(include_test_users=args.include_test_users)
    print("Migración completada:", json.dumps(res, indent=2))
