"""Fixtures aisladas de pytest para el backend FastAPI."""

from __future__ import annotations

import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker


@pytest.fixture()
def client(tmp_path: Path, monkeypatch):
    storage_dir = tmp_path / "storage"
    public_dir = tmp_path / "public"
    storage_dir.mkdir(parents=True, exist_ok=True)
    public_dir.mkdir(parents=True, exist_ok=True)

    db_path = storage_dir / "test_geovisor.db"
    monkeypatch.setenv("STORAGE_DIR", str(storage_dir))
    monkeypatch.setenv("PUBLIC_DIR", str(public_dir))
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{db_path.as_posix()}")
    monkeypatch.setenv("SESSION_SECRET", "test-secret-for-pytest-only-do-not-use-in-prod")

    # Reconfigurar settings y engine para usar el entorno temporal
    from backend.app import cache, config, database, security
    from backend.app.main import create_app

    cache.api_cache.invalidate()

    new_settings = config.Settings()
    config.settings = new_settings
    security.settings = new_settings

    # Limpiar rate limit entre tests
    security._login_attempts.clear()

    test_engine = database.create_app_engine(new_settings.database_url)
    TestSessionLocal = sessionmaker(bind=test_engine, autoflush=False, autocommit=False, expire_on_commit=False)

    monkeypatch.setattr(database, "engine", test_engine)
    monkeypatch.setattr(database, "SessionLocal", TestSessionLocal)

    from backend.app.routers import auth as r_auth, catalog as r_cat, fichas as r_fic, ifc as r_ifc, media as r_media
    from backend.app.services import ifc_service, fichas_service
    ifc_service.settings = new_settings
    fichas_service.settings = new_settings
    r_media.settings = new_settings

    def override_get_db():
        db = TestSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app = create_app()
    app.dependency_overrides[database.get_db] = override_get_db
    database.init_db(test_engine)

    # Sembrar usuarios admin y editor de prueba en BD temporal
    from backend.app.models import User
    db = TestSessionLocal()
    try:
        s_adm, h_adm = security.hash_password("AdminPass123!")
        s_ed, h_ed = security.hash_password("EditorPass123!")
        db.add(User(username="admin_test", salt=s_adm, password_hash=h_adm, role="admin"))
        db.add(User(username="editor_test", salt=s_ed, password_hash=h_ed, role="editor"))
        db.commit()
    finally:
        db.close()

    with TestClient(app) as tc:
        yield tc

    test_engine.dispose()
