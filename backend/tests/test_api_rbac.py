"""Pruebas de autenticación, RBAC (H-01), validación de archivos (H-08) y flujos BIM-GIS."""

from __future__ import annotations

import base64


def _login(client, username: str, password: str) -> str:
    res = client.post("/api/login", json={"username": username, "password": password})
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["ok"] is True
    return data["token"]


def test_health_and_public_endpoints(client):
    assert client.get("/api/health").json()["ok"] is True
    assert client.get("/api/catalogo").status_code == 200
    assert client.get("/api/fichas").json()["type"] == "FeatureCollection"
    assert isinstance(client.get("/api/anios").json(), list)
    assert client.get("/api/apariencia").json()["ok"] is True
    assert client.get("/api/popup-config").json()["ok"] is True


def test_login_logout_revokes_session(client):
    token = _login(client, "admin_test", "AdminPass123!")
    headers = {"Authorization": f"Bearer {token}"}

    me_res = client.get("/api/me", headers=headers)
    assert me_res.status_code == 200
    assert me_res.json()["role"] == "admin"

    out_res = client.post("/api/logout", headers=headers)
    assert out_res.status_code == 200

    # El token revocado ya no debe ser válido (H-09)
    assert client.get("/api/me", headers=headers).status_code == 401


def test_rbac_blocks_editor_from_admin_routes(client):
    token = _login(client, "editor_test", "EditorPass123!")
    headers = {"Authorization": f"Bearer {token}"}

    # Rutas administrativas bloqueadas para editor (403)
    assert client.post("/api/apariencia", json={"basemap": "topo"}, headers=headers).status_code == 403
    assert client.post("/api/popup-config", json={"sections": {"relato": False}}, headers=headers).status_code == 403
    assert client.post("/api/ifc/archivar", json={"codigoRegistro": "X", "modoPuntos": "mantener"}, headers=headers).status_code == 403
    assert client.post("/api/punto/eliminar", json={"codigoRegistro": "P1"}, headers=headers).status_code == 403
    assert client.post(
        "/api/ifc/subir-multipart",
        files={"file": ("modelo.ifc", b"ISO-10303-21;\nHEADER;\nENDSEC;\n", "application/octet-stream")},
        headers=headers,
    ).status_code == 403


def test_ifc_magic_bytes_validation_and_multipart_upload(client):
    token = _login(client, "admin_test", "AdminPass123!")
    headers = {"Authorization": f"Bearer {token}"}

    # Archivo falso con extensión .ifc pero contenido malicioso debe ser rechazado (H-08)
    bad = client.post(
        "/api/ifc/subir-multipart",
        files={"file": ("malicioso.ifc", b"<script>alert(1)</script>", "application/octet-stream")},
        data={"modo": "nuevo"},
        headers=headers,
    )
    assert bad.status_code == 400

    # Archivo IFC válido
    ifc_bytes = b"ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition'),'2;1');\nENDSEC;\nEND-ISO-10303-21;\n"
    good = client.post(
        "/api/ifc/subir-multipart",
        files={"file": ("manzana_test.ifc", ifc_bytes, "application/octet-stream")},
        data={"modo": "nuevo", "nombre": "Manzana Test"},
        headers=headers,
    )
    assert good.status_code == 200, good.text
    modelo = good.json()["modelo"]
    assert modelo["name"] == "Manzana Test"

    # Descarga desde /api/media/ifc/...
    dl = client.get(modelo["src"])
    assert dl.status_code == 200
    assert dl.content == ifc_bytes


def test_geojson_import_strips_html_and_supports_delete_restore(client):
    token = _login(client, "admin_test", "AdminPass123!")
    headers = {"Authorization": f"Bearer {token}"}

    fc = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [-71.679, -13.675]},
                "properties": {
                    "codigoRegistro": "PT-XSS-1",
                    "sectorComunidad": "Centro",
                    "html": "<img src=x onerror=alert(1)>",
                },
            }
        ],
    }
    imp = client.post("/api/geojson/importar-masivo", json={"geojson": {"data": fc}}, headers=headers)
    assert imp.status_code == 200, imp.text
    assert imp.json()["importados"] == 1

    fichas = client.get("/api/fichas").json()["features"]
    assert len(fichas) == 1
    assert "html" not in fichas[0]["properties"]  # XSS HTML eliminado (H-04)

    # Eliminar punto -> va al histórico
    dele = client.post("/api/punto/eliminar", json={"codigoRegistro": "PT-XSS-1", "motivo": "Prueba"}, headers=headers)
    assert dele.status_code == 200
    assert len(client.get("/api/fichas").json()["features"]) == 0

    hist = client.get("/api/puntos/historico", headers=headers).json()
    assert len(hist["fechas"]) == 1
    carpeta = hist["fechas"][0]["fecha"]
    archivo = hist["fechas"][0]["archivos"][0]["archivo"]

    # Restaurar punto
    rest = client.post("/api/punto/restaurar", json={"carpeta": carpeta, "archivo": archivo}, headers=headers)
    assert rest.status_code == 200
    assert len(client.get("/api/fichas").json()["features"]) == 1


def test_gzip_and_response_time_header(client):
    token = _login(client, "admin_test", "AdminPass123!")
    headers = {"Authorization": f"Bearer {token}"}

    # Subir un IFC suficientemente grande (>1024 bytes) para activar GZipMiddleware
    pad = "/* padding */ " * 120
    ifc_bytes = f"ISO-10303-21;\nHEADER;\n/* {pad} */\nENDSEC;\nEND-ISO-10303-21;\n".encode("ascii")
    res_up = client.post(
        "/api/ifc/subir-multipart",
        files={"file": ("gzip_test.ifc", ifc_bytes, "application/octet-stream")},
        data={"modo": "nuevo", "nombre": "GZip Test"},
        headers=headers,
    )
    assert res_up.status_code == 200
    src = res_up.json()["modelo"]["src"]

    dl = client.get(src, headers={"Accept-Encoding": "gzip"})
    assert dl.status_code == 200
    assert "x-response-time-ms" in dl.headers
    assert dl.headers.get("content-encoding") == "gzip"


def test_media_etag_304(client):
    token = _login(client, "admin_test", "AdminPass123!")
    headers = {"Authorization": f"Bearer {token}"}

    ifc_bytes = b"ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition'),'2;1');\nENDSEC;\nEND-ISO-10303-21;\n"
    res_up = client.post(
        "/api/ifc/subir-multipart",
        files={"file": ("etag_test.ifc", ifc_bytes, "application/octet-stream")},
        data={"modo": "nuevo", "nombre": "ETag Test"},
        headers=headers,
    )
    assert res_up.status_code == 200
    src = res_up.json()["modelo"]["src"]

    r1 = client.get(src)
    assert r1.status_code == 200
    etag = r1.headers.get("etag")
    assert etag

    r2 = client.get(src, headers={"If-None-Match": etag})
    assert r2.status_code == 304


def test_cache_invalidation_on_write(client):
    token = _login(client, "admin_test", "AdminPass123!")
    headers = {"Authorization": f"Bearer {token}"}

    r1 = client.get("/api/apariencia")
    assert r1.status_code == 200
    assert r1.json()["basemap"] == "streets"

    # Actualizar apariencia -> debe invalidar la caché de lectura inmediatamente
    upd = client.post("/api/apariencia", json={"basemap": "satellite"}, headers=headers)
    assert upd.status_code == 200

    r2 = client.get("/api/apariencia")
    assert r2.status_code == 200
    assert r2.json()["basemap"] == "satellite"


def test_catalog_version_hash_fichas_summary_and_historico_pagination(client):
    token = _login(client, "admin_test", "AdminPass123!")
    headers = {"Authorization": f"Bearer {token}"}

    ifc_bytes = b"ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition'),'2;1');\nENDSEC;\nEND-ISO-10303-21;\n"
    up = client.post(
        "/api/ifc/subir-multipart",
        files={"file": ("modelo_hash.ifc", ifc_bytes, "application/octet-stream")},
        data={"modo": "nuevo", "nombre": "Modelo Hash"},
        headers=headers,
    )
    assert up.status_code == 200
    up_data = up.json()
    assert up_data["storedName"] == up_data["modelo"]["file"]

    cat = client.get("/api/catalogo").json()
    assert len(cat) == 1
    assert cat[0].get("versionHash")

    # /geovisor/ifc/<file> sirve el activo; historico nunca debe exponerse
    assert client.get(f"/geovisor/ifc/{up_data['storedName']}").status_code == 200
    assert client.get("/geovisor/ifc/historico/cualquiera.ifc").status_code == 404

    # Fichas con resumen=true omite campos narrativos pesados
    fc = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [-71.679, -13.675]},
                "properties": {
                    "codigoRegistro": "PT-RES-1",
                    "sectorComunidad": "Centro",
                    "historiaTexto": "Relato extenso de prueba",
                },
            },
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [-71.680, -13.676]},
                "properties": {
                    "codigoRegistro": "PT-RES-2",
                    "sectorComunidad": "Norte",
                    "historiaTexto": "Segundo relato extenso",
                },
            },
        ],
    }
    assert client.post("/api/geojson/importar-masivo", json={"geojson": {"data": fc}}, headers=headers).status_code == 200

    resumen_fc = client.get("/api/fichas?resumen=true").json()
    assert len(resumen_fc["features"]) == 2
    assert "historiaTexto" not in resumen_fc["features"][0]["properties"]

    full_fc = client.get("/api/fichas").json()
    assert full_fc["features"][0]["properties"].get("historiaTexto")

    # Eliminar ambos puntos y probar paginación del histórico
    assert client.post("/api/punto/eliminar", json={"codigoRegistro": "PT-RES-1"}, headers=headers).status_code == 200
    assert client.post("/api/punto/eliminar", json={"codigoRegistro": "PT-RES-2"}, headers=headers).status_code == 200

    hist_page = client.get("/api/ifc/historico?limit=1&offset=0", headers=headers).json()
    assert hist_page["totalEventos"] == 2
    assert sum(len(f["archivos"]) for f in hist_page["fechas"]) == 1


def test_posit_connect_cloud_iframe_and_cors(monkeypatch):
    from fastapi.testclient import TestClient
    from backend.app import config, main as main_mod

    monkeypatch.setenv("POSIT_CONNECT_CLOUD", "true")
    monkeypatch.setenv("SESSION_SECRET", "posit-test-secret")
    posit_settings = config.Settings()
    monkeypatch.setattr(main_mod, "settings", posit_settings)

    posit_app = main_mod.create_app()
    with TestClient(posit_app) as tc:
        res = tc.get("/api/health")
        assert res.status_code == 200
        assert "x-frame-options" not in res.headers
        assert (
            "frame-ancestors 'self' https://connect.posit.cloud https://*.connect.posit.cloud"
            in res.headers.get("content-security-policy", "")
        )

        preflight = tc.options(
            "/api/catalogo",
            headers={
                "Origin": "https://demo-qoriorqo.connect.posit.cloud",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert preflight.status_code == 200
        assert preflight.headers.get("access-control-allow-origin") == "https://demo-qoriorqo.connect.posit.cloud"
