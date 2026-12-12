"""Modelos ORM SQLAlchemy para persistencia transaccional (reemplaza JSON/TXT)."""

from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from .database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    username: Mapped[str] = mapped_column(String(80), unique=True, nullable=False, index=True)
    salt: Mapped[str] = mapped_column(String(128), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(256), nullable=False)
    role: Mapped[str] = mapped_column(String(20), nullable=False, default="editor")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class UserSession(Base):
    __tablename__ = "user_sessions"

    token_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    username: Mapped[str] = mapped_column(
        String(80), ForeignKey("users.username", ondelete="CASCADE"), nullable=False, index=True
    )
    role: Mapped[str] = mapped_column(String(20), nullable=False)
    expires_at: Mapped[int] = mapped_column(Integer, nullable=False)  # epoch ms
    revoked: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ModeloIFC(Base):
    __tablename__ = "modelos"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    label: Mapped[str] = mapped_column(String(200), nullable=False)
    src: Mapped[str] = mapped_column(String(255), nullable=False)
    version: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    lat: Mapped[float | None] = mapped_column(Float, nullable=True)
    lng: Mapped[float | None] = mapped_column(Float, nullable=True)
    radio_m: Mapped[float] = mapped_column(Float, default=30.0, nullable=False)
    subido_por: Mapped[str] = mapped_column(String(80), default="", nullable=False)
    creado_en: Mapped[str] = mapped_column(String(40), nullable=False)
    actualizado_en: Mapped[str] = mapped_column(String(40), nullable=False)


class CatalogoIFC(Base):
    __tablename__ = "catalogo_ifc"

    codigo_registro: Mapped[str] = mapped_column(String(120), primary_key=True)
    id_modelo: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("modelos.id", ondelete="SET NULL"), nullable=True, index=True
    )
    file: Mapped[str] = mapped_column(String(255), nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    category: Mapped[str] = mapped_column(String(100), default="Manzanas", nullable=False)
    group_name: Mapped[str] = mapped_column(String(100), default="manzanas", nullable=False)
    size_mb: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    src: Mapped[str] = mapped_column(String(255), nullable=False)
    auto_load: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    anio_registro: Mapped[int] = mapped_column(Integer, nullable=False)
    estado: Mapped[str] = mapped_column(String(30), default="activo", nullable=False, index=True)
    anio_archivado: Mapped[int | None] = mapped_column(Integer, nullable=True)
    nombre_original: Mapped[str] = mapped_column(String(255), default="", nullable=False)
    actualizado_en: Mapped[str] = mapped_column(String(40), nullable=False)
    actualizado_por: Mapped[str] = mapped_column(String(80), default="", nullable=False)
    historial_archivos_json: Mapped[str] = mapped_column(Text, default="[]", nullable=False)


class FichaGeoJSON(Base):
    __tablename__ = "fichas_geojson"

    codigo_registro: Mapped[str] = mapped_column(String(120), primary_key=True)
    id_modelo: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    lng: Mapped[float] = mapped_column(Float, nullable=False)
    lat: Mapped[float] = mapped_column(Float, nullable=False)
    anio_registro: Mapped[int | None] = mapped_column(Integer, nullable=True)
    properties_json: Mapped[str] = mapped_column(Text, nullable=False)
    historial_json: Mapped[str] = mapped_column(Text, default="[]", nullable=False)
    actualizado_en: Mapped[str] = mapped_column(String(40), nullable=False)


class AppSetting(Base):
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value_json: Mapped[str] = mapped_column(Text, nullable=False)
    actualizado_en: Mapped[str] = mapped_column(String(40), nullable=False)


class HistoricoEvento(Base):
    __tablename__ = "historico_eventos"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    fecha_carpeta: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    archivo: Mapped[str] = mapped_column(String(255), nullable=False)
    accion: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    codigo_registro: Mapped[str] = mapped_column(String(120), default="", nullable=False)
    nombre_modelo: Mapped[str] = mapped_column(String(255), default="", nullable=False)
    motivo: Mapped[str] = mapped_column(Text, default="", nullable=False)
    usuario: Mapped[str] = mapped_column(String(80), default="", nullable=False)
    timestamp: Mapped[str] = mapped_column(String(40), nullable=False)
    metadata_json: Mapped[str] = mapped_column(Text, default="{}", nullable=False)
