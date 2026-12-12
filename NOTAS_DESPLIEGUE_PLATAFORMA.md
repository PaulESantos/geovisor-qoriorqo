# Notas de Implementación y Despliegue en Plataforma en Línea

**Proyecto:** Visor BIM-GIS Digital Twin / GeoVisor Qoriorqo  
**Fecha:** 10 de diciembre de 2026  
**Referencias:** [DOCUMENTACION_MIGRACION_PYTHON_Y_MEJORAS.md](file:///E:/visor_maes/03_APLICATIVO_LOCAL/DOCUMENTACION_MIGRACION_PYTHON_Y_MEJORAS.md), [REGISTRO_CAMBIOS_OPTIMIZACION_UI.md](file:///E:/visor_maes/03_APLICATIVO_LOCAL/REGISTRO_CAMBIOS_OPTIMIZACION_UI.md)

---

## 1. Perfil Técnico Actual de la Plataforma

Para elegir el proveedor adecuado, la aplicación presenta los siguientes requerimientos medidos:

| Componente | Especificación actual | Consideración de despliegue |
| :--- | :--- | :--- |
| **Backend** | Python 3.12 · FastAPI + Uvicorn (`backend/app/main.py`) | Requiere proceso ASGI persistente (no compatible con hosting PHP compartido). |
| **Dependencias** | Fijadas en [backend/requirements.lock.txt](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/requirements.lock.txt) | Instalar con `pip install -r backend/requirements.lock.txt`. |
| **Frontend compilado** | `dist/` (**11.18 MiB**) servido por FastAPI en `/geovisor/` | No requiere Node.js en el servidor de producción si se sube `dist/` ya compilado. |
| **Base de datos** | SQLite en modo WAL (`storage/geovisor.db`) | Requiere disco persistente y ejecutar un único worker Uvicorn mientras se use SQLite local + caché en memoria (`ResponseCache`). |
| **Modelos IFC activos** | 62 archivos `.ifc` en `storage/ifc/` (**224.22 MB**, mayor: `E1.ifc` de **88.77 MB**) | Subidas multipart de hasta **300 MB** (`FILE_SIZE_LIMITS["ifc"]`); el proxy inverso debe permitir cuerpos ≥ 350 MB. |
| **Multimedia y datos** | `public/{images,audio,media,formularios,data}` | Servidos por FastAPI fuera de `dist/`. No exponer `public/ifc/historico/`. |

---

## 2. Opciones de Despliegue para Producción

### Opción 1: VPS Económico (Hetzner, DigitalOcean, Vultr, Hostinger VPS, AWS Lightsail) — *Recomendada*
- **Por qué encaja sin reescribir código:**
  - Disco SSD persistente real (20–80 GB) para `storage/geovisor.db`, `storage/ifc/` y `public/`.
  - Permite subidas de IFC pesados (hasta 300 MB) ajustando Nginx (`client_max_body_size 350M;`) o Caddy sin límites de funciones serverless.
  - HTTPS automático con **Caddy** o **Nginx + Certbot**.
- **Costo estimado:** \$4 – \$8 USD/mes.
- **Arquitectura sugerida:** `Caddy/Nginx (443 HTTPS)` → `Uvicorn (127.0.0.1:8000, 1 worker)` gestionado por `systemd` o Docker con volumen local en `/app/storage`.

### Opción 2: PaaS con Volumen Persistente (Render, Railway, Fly.io)
- **Ventajas:** Despliegue automático desde Git, SSL gestionado y cero administración de sistema operativo.
- **Requisito crítico:** Montar obligatoriamente un **Persistent Disk / Volume** en la ruta de `STORAGE_DIR` (`/app/storage`). Sin volumen, la base SQLite y los IFC nuevos se pierden en cada reinicio.
- **Costo estimado:** \$7 – \$15 USD/mes (servicio siempre activo + disco de 5–10 GB).

### Opción 3: Nube Escalable (Google Cloud Run + Cloud SQL PostgreSQL + Cloud Storage / Cloudflare R2)
- **Cuándo usarla:** Si la plataforma crece a múltiples usuarios concurrentes, alta disponibilidad o múltiples réplicas del backend.
- **Cambios previos requeridos en el código:**
  1. Migrar `DATABASE_URL` a PostgreSQL (en lugar de SQLite local).
  2. Adaptar [storage_service.py](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/app/services/storage_service.py) y [media.py](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/app/routers/media.py) para leer/escribir binarios en S3/R2/GCS mediante URLs firmadas.
  3. Reemplazar `ResponseCache` en memoria ([cache.py](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/app/cache.py)) por Redis o invalidación compartida si hay >1 instancia.

### Integración con dominio institucional (`grupoqoriorqo.org`)
- Mantener el sitio institucional en el hosting actual y crear un **subdominio DNS** (ej. `visor.grupoqoriorqo.org`) con registro `A` o `CNAME` apuntando al VPS o PaaS donde corre FastAPI.

---

## 3. Opciones Gratuitas para Entorno de Prueba / Demo

### A. Posit Connect Cloud (Plan Free — \$0/mes)
- **Compatibilidad:** Soporta **FastAPI** de forma nativa (1 CPU, 4 GB RAM, hasta 5 apps, 20 créditos mensuales de uso, badge *"Powered by Connect Cloud"*).
- **Limitaciones para este proyecto:**
  1. **Sistema de archivos efímero:** Cualquier escritura en `storage/geovisor.db` o subida de nuevos `.ifc` se pierde cuando la app se suspende, reinicia o redespliega. Sirve para **demostración de lectura/exploración**, no como servidor de producción con edición persistente (salvo conectar una BD externa como Neon/Supabase + S3/R2).
  2. **Repositorio GitHub público obligatorio en plan Free:** Prohibido incluir secretos, usuarios de prueba o datos personales sensibles en el repo.
  3. **Tamaño de archivos en GitHub:** El límite duro de GitHub es **100 MB por archivo** (`E1.ifc` pesa **88.77 MB**, entra justo, aunque >50 MB genera advertencia). Total de `storage/ifc/` activos: **224.22 MB** (excluir `public/ifc/` e `historico/` para no duplicar).
- **Configuración ya implementada en el proyecto para Posit Connect Cloud:**
  - Entrypoint ASGI raíz: [app.py](file:///E:/visor_maes/03_APLICATIVO_LOCAL/app.py) (expone `app` desde `backend.app.main` y detecta variables de entorno de Connect).
  - Dependencias raíz: [requirements.txt](file:///E:/visor_maes/03_APLICATIVO_LOCAL/requirements.txt) y versión Python fijada en [.python-version](file:///E:/visor_maes/03_APLICATIVO_LOCAL/.python-version) (`3.12`).
  - Exclusiones seguras para repo público: [.gitignore](file:///E:/visor_maes/03_APLICATIVO_LOCAL/.gitignore) (omite `.env`, `.session-secret`, `users.json`, `public/ifc/`, `storage/ifc_historico/`, `node_modules/`, `backend/.venv/`).
  - Soporte de iframe y CORS en [backend/app/config.py](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/app/config.py) y [backend/app/main.py](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/app/main.py) cuando `POSIT_CONNECT_CLOUD=true`.
- **Pasos para publicar en `https://connect.posit.cloud`:**
  1. Subir el proyecto a un repositorio público de GitHub (verificando con `git status` que no se incluyan secretos ni `public/ifc/`).
  2. En Posit Connect Cloud → **Publish** → seleccionar el repositorio, **Framework:** `FastAPI`, **Primary file:** `app.py` (entrypoint `app:app`).
  3. En **Variables / Secrets** del proyecto configurar:
     - `POSIT_CONNECT_CLOUD=true`
     - `COOKIE_SECURE=true`
     - `SESSION_SECRET=<valor_aleatorio_largo>`
  4. Hacer clic en **Deploy** y compartir la URL generada (`https://<app>.connect.posit.cloud/geovisor/`).

### B. Cloudflare Quick Tunnel (Demo en vivo sin subir código)
- **Uso:** Exponer la instancia local corriendo en tu PC mediante una URL temporal HTTPS gratuita:
  ```powershell
  cloudflared tunnel --url http://127.0.0.1:8000
  ```
- **Ventajas:** Cero cambios de código, conserva tu `storage/geovisor.db` y tus 224 MB de IFC locales sin subirlos a GitHub.
- **Limitación:** La URL cambia en cada ejecución y depende de que tu equipo esté encendido.

### C. Hugging Face Spaces (Docker gratuito)
- **Recursos:** 2 vCPU y 16 GB de RAM gratuitos; soporta **Git LFS** para archivos `.ifc` grandes y contenedores Docker personalizados (también con almacenamiento efímero en el tier gratuito).

---

## 4. Checklist de Seguridad y Operación Previo a Publicar

1. **Variables de entorno obligatorias en servidor (`backend/.env` o panel de secretos):**
   ```env
   BACKEND_HOST=0.0.0.0
   BACKEND_PORT=8000
   CORS_ORIGINS=https://visor.grupoqoriorqo.org
   SESSION_SECRET=<generar_64_bytes_aleatorios>
   COOKIE_SECURE=true
   ```
2. **Archivos que NUNCA deben subirse a un repositorio público (`.gitignore`):**
   - `backend/.env` y `storage/.session-secret`
   - `server/users.json` y `server/.session-secret`
   - `public/ifc/historico/` y `storage/ifc_historico/` (si contienen datos sensibles o versiones retiradas)
   - `node_modules/` y `backend/.venv/`
   - Evaluar anonimización/consentimiento de encuestas en `fichas.geojson` / `geovisor.db` antes de exposición pública (hallazgo `H-05` de la auditoría).
3. **Usuario administrador definitivo:**
   - Generar cuenta real con [backend/scripts/create_admin.py](file:///E:/visor_maes/03_APLICATIVO_LOCAL/backend/scripts/create_admin.py) (mínimo 8 caracteres, sin cuentas de prueba).
4. **Respaldos (en VPS / PaaS con disco persistente):**
   - Programar copia automática diaria de `storage/geovisor.db` (usando `.backup` de SQLite o copia en frío), `storage/ifc/` y `public/{images,audio,media,data}`.
5. **Verificación previa al despliegue:**
   - Ejecutar `npm run build` y `backend\.venv\Scripts\python.exe -m pytest backend\tests -v` (deben pasar **9/9** pruebas).
