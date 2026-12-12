# Registro de Cambios: Optimización de Tiempos de Respuesta, Memoria y Mejoras Estéticas de UI

**Proyecto:** Visor BIM-GIS Digital Twin / GeoVisor Qoriorqo  
**Fecha de implementación:** 8 de diciembre de 2026  
**Estado:** Compilado (`dist/`), probado (`pytest` 9/9) y verificado (`TestClient`).

---

## 1. Resumen Ejecutivo

Se implementó un conjunto integral de mejoras en dos frentes sobre la base Python (FastAPI + SQLite WAL) y el frontend Vite:
1. **Mejoras estéticas y de experiencia de usuario (UI/UX):** limpieza visual del panel lateral con acordeones colapsables, unificación de la paleta de marca (`#C0392B`), *glassmorphism* uniforme en barra superior, controles del mapa y barra de estado flotante.
2. **Optimización de tiempos de respuesta, memoria y despliegue:** reducción del paquete `dist/` de **383.3 MiB** a **11.18 MiB**, carga inicial selectiva de modelos IFC, caché IndexedDB v2 consultada antes de descargar por red, transferencia *zero-copy* a Web Workers, subida *multipart* por bloques de 1 MiB y caché en memoria + GZip + `ETag`/`304` en FastAPI.

---

## 2. Mejoras Estéticas de la UI (`index.html`, `src/styles/ui-enhancements.css`, `src/auth-ui.js`)

- **Acordeones colapsables en el panel lateral (`index.html`):** Las secciones secundarias (`Buscar Encuestas`, `Visualización 3D` y `Mapa Base`) se convirtieron a `<details class="section-block ui-accordion">` colapsadas inicialmente, dejando visible el explorador y carga de modelos 3D sin saturación vertical.
- **Eliminación de estilos inline:** Se limpiaron los atributos `style="..."` en `#tab-models`, `#btn-quick-ifc`, `#btn-quick-geojson` y `#btn-simbologia` en `index.html`.
- **Hoja de refinamiento visual (`src/styles/ui-enhancements.css`):**
  - Unificación cromática con `var(--clr-brand)` (`#C0392B`), reemplazo de tonos `#E11D48` discordantes (incluyendo el logo SVG del modal de acceso en `src/auth-ui.js`).
  - Grid **2×2 simétrico** para las tarjetas de `Mapa Base` (`Calles`, `Satélite`, `Topografía`, `Blanco`).
  - **Barra de estado flotante tipo *pill*:** `.statusbar` centrada en la parte inferior con `backdrop-filter: blur(16px)` y adaptación móvil con `safe-area-inset`.
  - Mejora de elevación, bordes y transiciones en `.catalog-card`, `.conjunto-control`, `#map-tools .map-tool-btn`, `#north-compass` y `.maplibregl-popup-content`.

---

## 3. Optimizaciones en Backend (`backend/`)

| Módulo | Cambio aplicado | Impacto |
| :--- | :--- | :--- |
| `backend/app/cache.py` | Nuevo `ResponseCache` (thread-safe, TTL 60 s) e invalidación automática en escritura en `catalog.py`, `fichas.py` e `ifc.py`. | `GET /api/catalogo` bajó de **27.64 ms** (frío) a **1.77 ms** (caché). |
| `backend/app/database.py` | Ajuste de SQLite WAL con `synchronous=NORMAL`, `cache_size=-32000`, `temp_store=MEMORY` y `mmap_size=268435456`. | Consultas e inserciones SQLite más rápidas. |
| `backend/app/main.py` | `GZipMiddleware(minimum_size=1024, compresslevel=5)`, cabecera `X-Response-Time-Ms`, `Cache-Control` por tipo de ruta y montaje seguro de `public/` y `/geovisor/ifc/{filename}`. | Compresión automática de JSON/GeoJSON/IFC/WASM/JS/CSS sin incluir IFCs ni históricos dentro de `dist/`. |
| `backend/app/routers/media.py` | Respuestas con `ETag` débil (`W/"<mtime>-<size>"`), `Cache-Control` y `304 Not Modified` si coincide `If-None-Match`. | Evita retransferir `.ifc` y multimedia sin cambios. |
| `backend/app/services/ifc_service.py` | Publicación de `versionHash` (`size-mtime_ns`) en catálogo; índices $O(1)$ en `listar_gestion()`; paginación `limit`/`offset` en `listar_historico()`; persistencia atómica `subir_ifc_from_path()`. | Elimina bucles anidados $O(N \times M)$ y habilita verificación previa de caché en cliente. |
| `backend/app/file_validation.py` | Nuevo `validate_file_header()` para validar extensión y *magic bytes* en los primeros 64 bytes del stream. | Rechaza archivos inválidos en el primer bloque. |
| `backend/app/routers/ifc.py` | `/api/ifc/subir-multipart` lee en bloques de 1 MiB hacia archivo temporal, controla límite durante lectura y ejecuta BD/disco en `run_in_threadpool`. | Evita cargar 300 MB en RAM y libera el event loop. |
| `backend/app/services/fichas_service.py` y `routers/catalog.py` | Parámetro opcional `GET /api/fichas?resumen=true` que omite campos narrativos pesados (`historiaTexto`, `historial`, `cambiosDetalle`, etc.) + paginación en `/api/puntos/historico`. | Respuestas más livianas para el mapa cuando crecen las encuestas. |
| `backend/requirements.lock.txt` | Generado con `pip freeze` desde `backend/.venv`. | Entorno Python 100% reproducible. |

---

## 4. Optimizaciones en Frontend y Despliegue (`src/`, `vite.config.js`)

- **Paquete `dist/` ligero (`vite.config.js`):** `build.copyPublicDir: false` con el plugin `copyRuntimePublicAssets`, copiando solo `favicon.*`, `plantilla_encuesta_survey123.geojson`, `web-ifc*.wasm` y `web-ifc-mt.worker.js`. El directorio `dist/` pasó de **383.3 MiB** a **11.18 MiB**.
- **Code-splitting y carga diferida (`src/main.js`, `src/ifc-loader.js`):**
  - `web-ifc` en hilo principal se importa dinámicamente (`await import('web-ifc')`) solo como respaldo si falla el Worker; se eliminó su `<link rel="modulepreload">` del HTML inicial.
  - Los paneles administrativos (`upload-panel.js`, `geojson-modal.js`, `ifc-manager.js`) se importan dinámicamente al detectar sesión iniciada.
  - CSS de MapLibre empaquetado localmente (`import 'maplibre-gl/dist/maplibre-gl.css'`) y `preconnect` a `https://mt1.google.com`.
- **Pipeline IFC (`src/ifc-loader.js`, `src/ui.js`):**
  - **Carga inicial selectiva:** `selectInitialAutoloadEntries` encola hasta `INITIAL_AUTOLOAD_LIMIT = 6` modelos prioritarios al abrir (o los marcados `autoLoad: true`), dejando el resto disponible bajo demanda.
  - **Caché antes de red:** `runQueue()` comprueba `IndexedDB` por `versionHash` antes de descargar el `.ifc`.
  - **IndexedDB v2 (`models` + `meta`):** la evicción LRU consulta `getAll()` únicamente sobre el store ligero `meta`.
  - **Transferencia *zero-copy*:** `parseInWorker()` transfiere `[bytes.buffer]` al pool de hasta 2 Workers, con recuperación vía `retryFetch()` / `sourceFile.arrayBuffer()` si falla.
  - **UI reactiva:** conexión *singleton* a IndexedDB, índice `Map` $O(N)$ en `syncCatalogStates()`, `DocumentFragment` en `renderCatalogList()`, debounce de `120 ms` en búsqueda de catálogo y throttling `requestAnimationFrame` en `mousemove`.
- **Subida multipart en el gestor (`src/ifc-manager.js`):** `ejecutarSubida()` usa `FormData` hacia `/api/ifc/subir-multipart` en lugar de codificar en base64.

---

## 5. Resultados Medidos

| Indicador | Antes | Después |
| :--- | :--- | :--- |
| Tamaño total de `dist/` | ~383.3 MiB | **11.18 MiB** |
| Chunk JS principal (`index-*.js`) | 267.35 kB (71.69 kB gzip) | **182.57 kB (50.59 kB gzip)** |
| Precarga `vendor-web-ifc` en `dist/index.html` | Sí (`modulepreload`) | **No (`False`)** |
| `GET /geovisor/api/catalogo` (62 modelos) | 27.64 ms (frío) | **1.77 ms (caché)** |
| Descarga `A1.ifc` (`1,929,981` bytes) | Sin GZip ni `ETag` | **`Content-Encoding: gzip`, `ETag` + `304`** |
| Pruebas automatizadas (`pytest`) | 5/5 | **9/9 aprobadas (`3.39s`)** |
| Build de producción (`npm run build`) | 17.52s | **16.19s** |

---

## 6. Pendientes Identificados para Siguiente Iteración

1. **Unificar reemplazo rápido en `src/ifc-manager.js` (línea ~583):** Migrar también el reemplazo individual desde la pestaña Catálogo de `fileToBase64` hacia `/api/ifc/subir-multipart`.
2. **Caché compartida multi-proceso:** Si se ejecuta Uvicorn con `--workers > 1`, reemplazar `ResponseCache` en memoria por Redis o invalidación compartida.
3. **Pipeline CI/CD:** Automatizar `pytest`, `npm run build` y despliegue en repositorio remoto.
