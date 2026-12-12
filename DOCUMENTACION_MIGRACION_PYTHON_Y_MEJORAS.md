# Documentación Técnica: Migración a Backend Python y Propuesta de Mejoras Estéticas

**Proyecto:** Visor BIM-GIS Digital Twin / GeoVisor Qoriorqo  
**Fecha inicial:** 4 de diciembre de 2026  
**Última actualización:** 8 de diciembre de 2026  
**Referencia de auditoría:** `INFORME_AUDITORIA_PROYECTO.docx`

---

## 1. Resumen Ejecutivo y Justificación (Python vs. R)

A partir de los 12 hallazgos de la auditoría (`H-01` a `H-12`), se evaluó migrar el backend desde Node.js nativo (`server/upload-server.js`) hacia **Python** o **R**:

- **El visor 3D/GIS permanece en el navegador (JavaScript + Vite):** `MapLibre GL`, `Three.js` y `web-ifc` (WebAssembly) deben seguir ejecutándose en el cliente para renderizar modelos IFC y mapas interactivos.
- **Elección de Python (FastAPI) sobre R:**
  - **FastAPI + Uvicorn (ASGI)** ofrece manejo asíncrono de APIs, validación estricta con Pydantic, documentación OpenAPI (`/docs`) y *streaming* multipart nativo (`UploadFile`) para archivos grandes (IFC hasta 300 MB / video hasta 200 MB).
  - **Ecosistema BIM/GIS:** Python cuenta con soporte nativo para BIM (`ifcopenshell`) y GIS (`geopandas`, `shapely`), mientras que R carece de librerías maduras para parsear o validar archivos `.ifc`.
  - **R** queda únicamente como opción complementaria futura para analítica estadística o reportes sobre encuestas, consumiendo la base de datos o la API de Python.

---

## 2. Cambios Implementados

### 2.1. Nuevo Backend en Python (`backend/`)

Se implementó una arquitectura modular por capas sin modificar el backend Node.js original (`server/`), el cual permanece únicamente como respaldo (`npm run server:node`):

```text
03_APLICATIVO_LOCAL/
├── backend/
│   ├── pyproject.toml
│   ├── requirements.txt
│   ├── requirements.lock.txt
│   ├── .env.example
│   ├── app/
│   │   ├── main.py                  # App FastAPI, CORS restringido, GZip, cabeceras de seguridad, montaje de dist/ en /geovisor
│   │   ├── cache.py                 # Caché en memoria thread-safe con TTL e invalidación en escritura
│   │   ├── config.py                # Configuración por entorno y resolución de secreto fuera de server/
│   │   ├── database.py              # Motor SQLAlchemy con SQLite en modo WAL + foreign_keys + busy_timeout
│   │   ├── models.py                # Tablas ORM: users, user_sessions, modelos, catalogo_ifc, fichas_geojson, app_settings, historico_eventos
│   │   ├── security.py              # scrypt, cookies HttpOnly, tokens HMAC revocables y dependencia require_role()
│   │   ├── file_validation.py       # Validación por extensión, límite de tamaño y firma binaria (magic bytes)
│   │   ├── services/
│   │   │   ├── modelos_service.py   # Asignación atómica de IDs y búsqueda espacial Haversine
│   │   │   ├── ifc_service.py       # Gestor de catálogo, versionado, archivado, restauración y vinculación
│   │   │   ├── fichas_service.py    # CRUD GeoJSON, importación Survey123, multimedia y limpieza de HTML libre
│   │   │   └── storage_service.py   # Escritura atómica en disco (archivo temporal + fsync + os.replace)
│   │   └── routers/
│   │       ├── auth.py              # /api/health, /api/login, /api/logout, /api/me
│   │       ├── catalog.py           # /api/catalogo, /api/fichas, /api/anios, /api/apariencia, /api/popup-config
│   │       ├── fichas.py            # /api/subir-ficha, /api/geojson/importar-masivo, /api/punto/*
│   │       ├── ifc.py               # /api/modelos*, /api/ifc/* (incluye /api/ifc/subir-multipart)
│   │       └── media.py             # /api/media/ifc/{filename} y /api/media/punto/{codigo}/{filename}
│   ├── scripts/
│   │   ├── migrate_from_json.py     # Migración desde JSON/GeoJSON/public hacia SQLite + storage/
│   │   └── create_admin.py          # CLI segura para crear usuarios admin o editor
│   └── tests/
│       ├── conftest.py              # Fixtures aisladas con BD y storage temporales
│       └── test_api_rbac.py         # Suite pytest (auth, RBAC 403, magic bytes, XSS, histórico)
└── storage/                         # Almacenamiento privado fuera de public/
    ├── geovisor.db
    ├── .session-secret
    ├── ifc/
    ├── ifc_historico/
    └── subidas/
```

### 2.2. Cobertura de Hallazgos de Auditoría

| Hallazgo | Estado | Implementación realizada |
| :--- | :--- | :--- |
| **H-01** (RBAC ausente en backend) | Resuelto en backend | `require_role("admin")` y `require_role("admin", "editor")` en `app/security.py`; el rol se valida desde la tabla `users` en BD. |
| **H-02** (CORS `*` y cabeceras) | Resuelto en backend | `CORSMiddleware` restringido a `CORS_ORIGINS` (`localhost:3001`, `127.0.0.1:3001`, `localhost:8000`, `127.0.0.1:8000`) y cabeceras `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`. |
| **H-03** (Cuentas/secreto en proyecto) | Resuelto en backend | `migrate_from_json.py` omite por defecto cuentas de prueba (`testuser`, `gestor-test`, `prueba-puntos`) y el secreto se genera en `storage/.session-secret` o `SESSION_SECRET`. |
| **H-04** (HTML libre / XSS almacenado) | Parcial (backend listo) | `fichas_service.py` y `migrate_from_json.py` eliminan la propiedad `html`. Pendiente en frontend: reemplazar `innerHTML` en `src/puntos.js`. |
| **H-05** (Histórico y media en `public/`) | Resuelto en backend | Los archivos IFC e histórico se almacenan en `storage/` y se sirven vía `/api/media/...` con resolución segura de rutas. |
| **H-06** (JSON síncrono sin transacciones) | Resuelto | Migrado a SQLite WAL con SQLAlchemy y escrituras binarias atómicas (`atomic_write_bytes`). |
| **H-07** (Base64 en memoria) | Mejorado | Se mantiene compatibilidad con `/api/ifc/subir` y se añade `/api/ifc/subir-multipart` en *streaming* (`UploadFile`). |
| **H-08** (Validación solo por extensión) | Resuelto | `file_validation.py` valida *magic bytes* para IFC (`ISO-10303-21` / `<?xml`), PDF, JPG/PNG/GIF/WEBP, MP3/WAV/OGG/OPUS/M4A/AAC y MP4/MOV/WEBM. |
| **H-09** (Sesión sin revocación) | Resuelto en backend | Tabla `user_sessions` con revocación en `/api/logout` y emisión de cookie `HttpOnly` (`geovisor_session`). |
| **H-10** (Bundles pesados en frontend) | Pendiente en frontend | Requiere aplicar `import()` dinámico a `web-ifc` y recompilar con Vite. |
| **H-11** (Backend monolítico) | Resuelto | Separación en `config`, `database`, `models`, `security`, `services` y `routers`. |
| **H-12** (Pruebas automatizadas) | Resuelto en backend | Suite `pytest` en `backend/tests/test_api_rbac.py`. |

### 2.3. Integración con Frontend y Lanzadores

- **`vite.config.js`:** Proxy de `/geovisor/api`, `/bim/api` y `/api` redirigido del puerto `5177` (Node.js) a `http://127.0.0.1:8000` (FastAPI).
- **`package.json`:** `npm run server` ejecuta Uvicorn/FastAPI; `npm run server:node` conserva el arranque legado de Node.js.
- **`backend/app/main.py`:** Monta los routers bajo `/api` y `/geovisor/api`, sirve el frontend compilado (`dist/`) en `/geovisor/` y redirige `/` hacia `/geovisor/`.
- **`iniciar-visor.bat`:** Detecta si Node.js está disponible:
  - Con Node.js: inicia Backend Python (`:8000`) + Vite (`:3001`).
  - Sin Node.js: inicia Backend Python (`:8000`) sirviendo `dist/` y abre automáticamente `http://127.0.0.1:8000/geovisor/` en el navegador.
- **`iniciar-backend-python.bat`:** Inicia FastAPI en `http://127.0.0.1:8000` y abre automáticamente `http://127.0.0.1:8000/geovisor/`.

### 2.4. Verificación Ejecutada

1. **Migración de datos (`backend/scripts/migrate_from_json.py`):**
   - `modelos`: **5** registros migrados
   - `catalogo`: **85** entradas migradas
   - `fichas`: **3** puntos GeoJSON migrados
   - `users`: **1** usuario migrado (cuentas de prueba omitidas)
   - `ifc_files`: **62** archivos `.ifc` copiados a `storage/ifc/`
2. **Suite `pytest` (`backend/tests/test_api_rbac.py`):** **5/5 pruebas aprobadas**.
3. **Verificación de endpoints en `/geovisor/` (`TestClient`):** `/geovisor/` respondió `200` y `/geovisor/api/health` respondió `200` (`{"ok": true, "engine": "python-fastapi"}`).

---

## 3. Guía Rápida de Ejecución y Administración

- **Iniciar el visor (modo local directo con Python):**
  ```powershell
  .\iniciar-visor.bat
  ```
  Abre `http://127.0.0.1:8000/geovisor/` (documentación Swagger en `http://127.0.0.1:8000/docs`).
- **Crear un usuario administrador o editor:**
  ```powershell
  backend\.venv\Scripts\python.exe backend\scripts\create_admin.py <usuario> --role admin
  ```
- **Ejecutar pruebas del backend:**
  ```powershell
  backend\.venv\Scripts\python.exe -m pytest backend\tests -v
  ```

---

## 4. Propuesta de Revisión y Mejora Estética (Frontend)

### 4.1. Diagnóstico Visual Actual
El diseño base en `src/style.css` (~6,931 líneas, 181 KB) define una identidad visual coherente (`--clr-brand: #C0392B`, tipografías `Inter` y `Merriweather`, soporte móvil con `safe-area-inset`), pero presenta oportunidades claras de mejora:

1. **Sobrecarga en el panel lateral (`320px`):** Múltiples bloques apilados (zona de carga `.IFC`, carga masiva, conjunto 3D, filtros y catálogo) compiten por el espacio visual incluso para usuarios visitantes.
2. **Controles flotantes heterogéneos:** Brújula, herramientas de navegación y barra de estado carecen de un tratamiento uniforme que preserve la visibilidad del modelo 3D.
3. **Estilos inline y CSS monolítico:** `index.html` contiene atributos `style="..."` y `src/style.css` concentra todas las reglas en un único archivo extenso.
4. **Popups de encuestas Survey123:** Requieren mejor jerarquía visual (badges de estado, espaciado en fichas y galería multimedia) junto con la eliminación del renderizado `innerHTML` sin sanitizar en `src/puntos.js`.

### 4.2. Mejoras Propuestas (Siguiente Fase)

1. **Simplificación del Sidebar:**
   - Convertir secciones secundarias en acordeones colapsables por defecto.
   - Ocultar controles de subida y gestión IFC cuando no haya sesión autenticada, priorizando la exploración del modelo 3D.
2. **Controles Flotantes con *Glassmorphism*:**
   - Aplicar paneles translúcidos uniformes (`backdrop-filter: blur(10px)`, bordes sutiles y sombras suaves) a la brújula, barra de herramientas del mapa y barra de estado.
3. **Tarjetas y Popups Refinados:**
   - Estandarizar chips de estado de conservación, tipografía de metadatos y previsualización multimedia responsiva.
4. **Modularización CSS y Recompilación:**
   - Dividir `src/style.css` en `styles/tokens.css`, `styles/sidebar.css`, `styles/map-tools.css`, `styles/popups.css` y `styles/modals.css`.
   - Para aplicar cambios sobre `src/` y generar un nuevo `dist/`, instalar Node.js LTS (`winget install OpenJS.NodeJS.LTS`) y ejecutar `npm run build` (o aplicar temporalmente una hoja CSS adicional sobre `dist/`).

---

## 5. Mejoras Estéticas y Optimización de Tiempos de Respuesta (8 de diciembre de 2026)

### 5.1. Optimizaciones de Velocidad en Backend (`backend/app/`)
- **Caché en memoria con invalidación automática ([backend/app/cache.py](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/app/cache.py)):** `ResponseCache` (thread-safe, TTL 60 s) aplicada en `GET /api/catalogo`, `/api/fichas`, `/api/anios`, `/api/apariencia` y `/api/popup-config`, con invalidación automática tras cualquier operación de escritura en `catalog.py`, `fichas.py` e `ifc.py`.
- **Compresión GZip y políticas HTTP ([backend/app/main.py](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/app/main.py)):** `GZipMiddleware(minimum_size=1024, compresslevel=5)` para JSON/GeoJSON/IFC/JS/CSS/WASM, cabecera de latencia `X-Response-Time-Ms` y `Cache-Control` diferenciado (`immutable` para `/geovisor/assets/`, `86400s` para `.wasm`, `no-cache` para HTML y `stale-while-revalidate` para API pública).
- **ETag y `304 Not Modified` en media ([backend/app/routers/media.py](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/app/routers/media.py)):** Los modelos `.ifc` y adjuntos multimedia responden con `ETag` débil y `304 Not Modified` cuando coinciden con `If-None-Match`.
- **Ajuste de SQLite WAL ([backend/app/database.py](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/app/database.py)):** Se añadieron `PRAGMA synchronous=NORMAL`, `cache_size=-32000`, `temp_store=MEMORY` y `mmap_size=268435456`.

### 5.2. Optimizaciones en Frontend (`src/` e `index.html`)
- **CSS local y preconnect:** Se eliminó el CSS externo de `unpkg` en `index.html`, se añadió `preconnect` a `https://mt1.google.com` y se empaquetó `maplibre-gl/dist/maplibre-gl.css` directamente en `src/main.js`.
- **Arranque IFC más rápido y paralelo ([src/ifc-loader.js](file:///E:/visor_maes/03_APLICATIVO_LOCAL/src/ifc-loader.js)):**
  - Conexión singleton a `IndexedDB` (`openCacheDb`) reutilizada entre modelos.
  - Pool de hasta 2 Workers (`WORKER_POOL_SIZE`) y cola concurrente (`CONCURRENCY = 2`) con pre-descarga de los siguientes 4 modelos.
  - Inicialización perezosa de `WebIFC.IfcAPI` en el hilo principal (solo como respaldo si falla el Worker) y espera máxima reducida de `3000 ms` a `1500 ms` para sincronización de catálogo.
- **Renderizado eficiente de UI ([src/ui.js](file:///E:/visor_maes/03_APLICATIVO_LOCAL/src/ui.js), [src/main.js](file:///E:/visor_maes/03_APLICATIVO_LOCAL/src/main.js)):** Índice `Map` $O(N)$ en `syncCatalogStates()`, `DocumentFragment` en `renderCatalogList()`, debounce de `120 ms` en la búsqueda del catálogo y throttling por `requestAnimationFrame` para `mousemove`.

### 5.3. Mejoras Estéticas de UI (`index.html`, [src/styles/ui-enhancements.css](file:///E:/visor_maes/03_APLICATIVO_LOCAL/src/styles/ui-enhancements.css), [src/auth-ui.js](file:///E:/visor_maes/03_APLICATIVO_LOCAL/src/auth-ui.js))
- **Acordeones colapsables en el sidebar:** Las secciones secundarias (`Buscar Encuestas`, `Visualización 3D` y `Mapa Base`) usan `<details class="section-block ui-accordion">` colapsadas inicialmente para reducir la saturación vertical.
- **Unificación de marca (`#C0392B`):** Consistencia cromática en botones, hover, tarjetas de catálogo, progreso del conjunto 3D y modal de acceso (`src/auth-ui.js`).
- **Grid 2×2 simétrico para Mapa Base** (`Calles`, `Satélite`, `Topografía`, `Blanco`).
- **Topbar *glassmorphism* y barra de estado flotante tipo *pill*:** `.statusbar` flotante centrada con `backdrop-filter: blur(16px)` y limpieza de estilos `inline` en `index.html`.

### 5.4. Verificación Medida
- **`npm run build`:** Compilado sin errores en `17.52s` (`dist/index.html` `49.16 kB`, `vendor-maplibre` CSS `69.94 kB` / `10.05 kB` gzip, `index` CSS `131.97 kB` / `23.89 kB` gzip).
- **Suite `pytest` ([backend/tests/test_api_rbac.py](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/tests/test_api_rbac.py)):** **8/8 pruebas aprobadas** (incluyendo compresión GZip + `X-Response-Time-Ms`, `ETag`/`304` en media e invalidación de caché tras escritura).
- **Medición `TestClient`:**
  - `/geovisor/` → `200` (`Cache-Control: no-cache`).
  - `/geovisor/api/catalogo` (62 modelos) → **27.64 ms** en frío vs **1.77 ms** desde caché en memoria.
  - `/api/media/ifc/A1.ifc` (`1,929,981` bytes) → entregado con `Content-Encoding: gzip`, `ETag` y `304 Not Modified` en revalidación.

---

## 6. Optimización Avanzada de Carga IFC, Memoria y Paquete de Despliegue (8 de diciembre de 2026)

A partir de la revisión técnica sobre memoria, caché IndexedDB, peso de `dist/` y flujo multipart/consultas, se evaluaron y aplicaron las siguientes mejoras:

### 6.1. Carga Selectiva y Caché IndexedDB v2 ([src/ifc-loader.js](file:///E:/visor_maes/03_APLICATIVO_LOCAL/src/ifc-loader.js), [src/ui.js](file:///E:/visor_maes/03_APLICATIVO_LOCAL/src/ui.js))
- **Carga inicial selectiva:** Se sustituyó la descarga automática de todos los modelos al inicio por `selectInitialAutoloadEntries` (prioriza modelos `autoLoad: true` o los primeros 6 modelos ligeros de `manzanas`), dejando el conjunto completo a un clic en *"Cargar Todos"*.
- **Consulta de caché previa a la descarga HTTP:** El catálogo publica `versionHash` (`size-mtime_ns`) desde [backend/app/services/ifc_service.py](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/app/services/ifc_service.py). Antes de descargar un `.ifc`, `runQueue()` consulta IndexedDB por `versionHash` y monta la geometría sin realizar petición HTTP cuando existe coincidencia.
- **Separación `models` / `meta` en IndexedDB v2:** La evicción LRU llama `getAll()` únicamente sobre el store ligero `meta` (`key`, `name`, `ts`, `bytes`) en lugar de leer todo el almacén de geometrías.
- **Transferencia *zero-copy* al Worker:** `parseInWorker()` transfiere `[bytes.buffer]` sin duplicación previa (`buffer.slice(0)`), recuperando bytes vía `retryFetch()` / `sourceFile.arrayBuffer()` solo en caso de fallo del Worker.

### 6.2. Reducción del Bundle y Separación de Datos del Despliegue ([vite.config.js](file:///E:/visor_maes/03_APLICATIVO_LOCAL/vite.config.js), [src/main.js](file:///E:/visor_maes/03_APLICATIVO_LOCAL/src/main.js), [backend/app/main.py](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/app/main.py))
- **`dist/` sin binarios IFC ni históricos:** `copyPublicDir: false` junto al plugin `copyRuntimePublicAssets` copia solo los recursos esenciales (`favicon.*`, `plantilla_encuesta_survey123.geojson`, `web-ifc*.wasm`, `web-ifc-mt.worker.js`), reduciendo `dist/` de **383.3 MiB** a **11.18 MiB**.
- **Servicio seguro desde FastAPI:** `/geovisor/ifc/{filename}` e `/ifc/{filename}` delegan al router seguro (sin exponer `historico/`) y los recursos persistentes (`images`, `audio`, `media`, `formularios`, `data`) se sirven desde `public/` sin duplicarse en `dist/`.
- **Importación dinámica de `web-ifc` y paneles administrativos:** El respaldo de `web-ifc` en hilo principal y los módulos `upload-panel.js`, `geojson-modal.js` e `ifc-manager.js` se cargan con `import()` dinámico (eliminando la precarga de `vendor-web-ifc` en `dist/index.html` y reduciendo el chunk principal `index-*.js` de `267.35 kB` a `182.57 kB`).

### 6.3. Subida Multipart en Streaming, Índices y Lockfile ([src/ifc-manager.js](file:///E:/visor_maes/03_APLICATIVO_LOCAL/src/ifc-manager.js), [backend/app/routers/ifc.py](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/app/routers/ifc.py))
- **Subida por bloques sin carga completa en RAM:** El gestor IFC (`ejecutarSubida`) envía `FormData` hacia `/api/ifc/subir-multipart`, que lee en bloques de 1 MiB hacia archivo temporal en `storage/ifc/`, valida *magic bytes* en el primer bloque, aplica el límite de tamaño durante la lectura y ejecuta la persistencia en `run_in_threadpool`.
- **Índices $O(1)$, resumen cartográfico y paginación:** `listar_gestion()` reemplaza el cruce anidado por diccionarios indexados; `GET /api/fichas?resumen=true` omite campos narrativos pesados e `historico` acepta `limit` y `offset`.
- **Dependencias fijadas:** Se generó [backend/requirements.lock.txt](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/requirements.lock.txt) para despliegues reproducibles.

### 6.4. Verificación Medida (post-mejoras)
- **Tamaño de `dist/`:** **11.18 MiB** (`HAS_WEB_IFC_PRELOAD=False`, build Vite en `16.19s`).
- **Suite `pytest` ([backend/tests/test_api_rbac.py](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/tests/test_api_rbac.py)):** **9/9 pruebas aprobadas** en `3.39s`.
- **Verificación `TestClient`:** `/geovisor/` → `200`, `/geovisor/api/catalogo` → `62` modelos con `versionHash: true`, `/geovisor/ifc/A1.ifc` → `200`, `/geovisor/web-ifc.wasm` → `200`, `/geovisor/ifc/historico/...` → `404`.

### 6.5. Tabla Comparativa (Antes vs. Después)

| Métrica | Estado previo | Estado actual |
| :--- | :--- | :--- |
| Tamaño del paquete `dist/` | ~383.3 MiB | **11.18 MiB** |
| Chunk JS inicial (`index-*.js`) | 267.35 kB (71.69 kB gzip) | **182.57 kB (50.59 kB gzip)** |
| Precarga de `vendor-web-ifc` en HTML | Sí (`modulepreload`) | **No (`False`)** |
| `GET /geovisor/api/catalogo` (62 modelos) | 27.64 ms (frío) | **1.77 ms (caché)** |
| Descarga de `.ifc` (`A1.ifc`, 1.93 MB) | Sin GZip ni `ETag` | **`Content-Encoding: gzip`, `ETag` + `304`** |
| Pruebas automatizadas (`pytest`) | 5/5 | **9/9 aprobadas (`3.39s`)** |

### 6.6. Pendientes para Fase Posterior
- **Reemplazo rápido en Catálogo (`src/ifc-manager.js`):** Migrar también la acción puntual de reemplazo individual en catálogo de `fileToBase64` hacia `/api/ifc/subir-multipart`.
- **Caché distribuida multi-proceso:** Reemplazar `ResponseCache` en memoria por Redis si se escala Uvicorn a múltiples *workers*.
- **Pipeline CI/CD:** Automatizar ejecución de `pytest`, `npm run build` y despliegue en repositorio remoto.

> Para el registro detallado y específico de las optimizaciones del 8 de diciembre, ver también [REGISTRO_CAMBIOS_OPTIMIZACION_UI.md](file:///E:/visor_maes/03_APLICATIVO_LOCAL/REGISTRO_CAMBIOS_OPTIMIZACION_UI.md).
