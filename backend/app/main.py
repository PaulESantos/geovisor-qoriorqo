"""Aplicación principal FastAPI para GeoVisor Qoriorqo."""

from __future__ import annotations

from contextlib import asynccontextmanager
import time

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from .config import PROJECT_ROOT, settings
from .database import init_db
from .routers import auth, catalog, fichas, ifc, media


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


def create_app() -> FastAPI:
    app = FastAPI(
        title="GeoVisor Qoriorqo API",
        version="2.0.0",
        description="Backend Python (FastAPI + SQLite WAL) para Visor BIM-GIS Digital Twin",
        lifespan=lifespan,
    )

    # CORS restringido a orígenes configurados (H-02)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_origin_regex=settings.cors_origin_regex,
        allow_credentials=True,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization"],
    )

    # Compresión GZip para payloads JSON/GeoJSON/IFC/JS/CSS/WASM
    app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=5)

    @app.middleware("http")
    async def security_headers_middleware(request: Request, call_next):
        t0 = time.perf_counter()
        response = await call_next(request)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        response.headers["X-Response-Time-Ms"] = f"{elapsed_ms:.2f}"
        response.headers["X-Content-Type-Options"] = "nosniff"
        if settings.allow_posit_iframe:
            response.headers["Content-Security-Policy"] = (
                "frame-ancestors 'self' https://connect.posit.cloud https://*.connect.posit.cloud"
            )
        else:
            response.headers["X-Frame-Options"] = "SAMEORIGIN"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"

        if (
            request.method == "GET"
            and response.status_code == 200
            and "cache-control" not in response.headers
        ):
            path = request.url.path
            if path.startswith("/geovisor/assets/"):
                response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
            elif path.endswith(".wasm"):
                response.headers["Cache-Control"] = "public, max-age=86400"
            elif path in ("/geovisor", "/geovisor/", "/geovisor/index.html"):
                response.headers["Cache-Control"] = "no-cache"
            elif path.endswith((
                "/api/catalogo",
                "/api/fichas",
                "/api/anios",
                "/api/apariencia",
                "/api/popup-config",
            )):
                response.headers["Cache-Control"] = "public, max-age=15, stale-while-revalidate=60"

        return response

    @app.exception_handler(Exception)
    async def fallback_exception_handler(_request: Request, exc: Exception):
        return JSONResponse(
            status_code=500,
            content={"ok": False, "error": "Error interno del servidor"},
        )

    for router in (auth.router, catalog.router, fichas.router, ifc.router, media.router):
        app.include_router(router)
        app.include_router(router, prefix="/geovisor")

    # Rutas legacy para IFC activos fuera de dist/ (nunca exponen public/ifc/historico)
    @app.get("/ifc/{filename}", include_in_schema=False)
    @app.get("/geovisor/ifc/{filename}", include_in_schema=False)
    def legacy_ifc_file(filename: str, request: Request):
        return media.get_ifc_file(filename, request)

    # Directorios persistentes servidos desde public/ sin duplicarlos dentro de dist/
    for folder in ("images", "audio", "media", "formularios", "data"):
        pub_sub = PROJECT_ROOT / "public" / folder
        if pub_sub.exists():
            app.mount(f"/geovisor/{folder}", StaticFiles(directory=str(pub_sub)), name=f"geovisor-{folder}")
            app.mount(f"/{folder}", StaticFiles(directory=str(pub_sub)), name=f"root-{folder}")

    @app.get("/", include_in_schema=False)
    def root_redirect():
        return RedirectResponse(url="/geovisor/")

    dist_dir = PROJECT_ROOT / "dist"
    if dist_dir.exists():
        app.mount("/geovisor", StaticFiles(directory=str(dist_dir), html=True), name="geovisor-static")

    return app


app = create_app()
