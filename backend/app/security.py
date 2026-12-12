"""Seguridad: hashing scrypt, tokens HMAC revocables, cookies HttpOnly y RBAC real."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from collections import defaultdict
from dataclasses import dataclass

from fastapi import Cookie, Depends, Header, HTTPException, Request, status
from sqlalchemy.orm import Session

from .config import settings
from .database import get_db
from .models import User, UserSession

SESSION_COOKIE_NAME = "geovisor_session"

# Rate limiting simple en memoria para /api/login (10 intentos / 15 min por IP)
_login_attempts: dict[str, list[float]] = defaultdict(list)
_RATE_WINDOW_SEC = 15 * 60
_RATE_MAX_ATTEMPTS = 10


def check_login_rate_limit(client_ip: str) -> bool:
    now = time.time()
    recent = [t for t in _login_attempts[client_ip] if now - t < _RATE_WINDOW_SEC]
    if len(recent) >= _RATE_MAX_ATTEMPTS:
        _login_attempts[client_ip] = recent
        return False
    recent.append(now)
    _login_attempts[client_ip] = recent
    return True


def hash_password(password: str, salt: str | None = None) -> tuple[str, str]:
    salt = salt or secrets.token_hex(16)
    digest = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt.encode("utf-8"),
        n=16384,
        r=8,
        p=1,
        dklen=64,
    ).hex()
    return salt, digest


def verify_password(password: str, salt: str, expected_hash: str) -> bool:
    _, candidate = hash_password(password, salt)
    return hmac.compare_digest(bytes.fromhex(candidate), bytes.fromhex(expected_hash))


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def create_session_token(db: Session, user: User) -> tuple[str, int]:
    jti = secrets.token_hex(16)
    expires_at_ms = int((time.time() + settings.token_ttl_seconds) * 1000)

    db_session = UserSession(
        token_id=jti,
        username=user.username,
        role=user.role,
        expires_at=expires_at_ms,
        revoked=False,
    )
    db.add(db_session)
    db.commit()

    payload = json.dumps(
        {"jti": jti, "u": user.username, "r": user.role, "exp": expires_at_ms},
        separators=(",", ":"),
    ).encode("utf-8")
    payload_b64 = _b64url_encode(payload)
    sig = hmac.new(
        settings.session_secret.encode("utf-8"),
        payload_b64.encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{payload_b64}.{_b64url_encode(sig)}", expires_at_ms


def verify_session_token(db: Session, token: str | None) -> AuthenticatedUser | None:
    if not token or "." not in token:
        return None
    try:
        payload_b64, sig_b64 = token.split(".", 1)
    except ValueError:
        return None

    expected_sig = hmac.new(
        settings.session_secret.encode("utf-8"),
        payload_b64.encode("ascii"),
        hashlib.sha256,
    ).digest()
    try:
        actual_sig = _b64url_decode(sig_b64)
    except Exception:
        return None

    if not hmac.compare_digest(actual_sig, expected_sig):
        return None

    try:
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
    except Exception:
        return None

    exp = payload.get("exp")
    jti = payload.get("jti")
    if not exp or not jti or int(time.time() * 1000) > int(exp):
        return None

    db_session = db.get(UserSession, jti)
    if not db_session or db_session.revoked:
        return None

    user = db.query(User).filter(User.username == db_session.username).first()
    if not user:
        return None

    # El rol se resuelve SIEMPRE desde el usuario almacenado en BD (H-01)
    return AuthenticatedUser(username=user.username, role=user.role, token_id=jti)


def revoke_session_token(db: Session, token_id: str) -> None:
    db_session = db.get(UserSession, token_id)
    if db_session:
        db_session.revoked = True
        db.commit()


@dataclass(frozen=True)
class AuthenticatedUser:
    username: str
    role: str
    token_id: str


def _extract_token(
    authorization: str | None = Header(default=None),
    session_cookie: str | None = Cookie(default=None, alias=SESSION_COOKIE_NAME),
) -> str | None:
    if authorization and authorization.lower().startswith("bearer "):
        return authorization.split(" ", 1)[1].strip()
    if session_cookie:
        return session_cookie.strip()
    return None


def get_current_user(
    request: Request,
    token: str | None = Depends(_extract_token),
    db: Session = Depends(get_db),
) -> AuthenticatedUser:
    user = verify_session_token(db, token)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="No autorizado. Debes iniciar sesión.",
        )
    return user


def require_role(*allowed_roles: str):
    """Dependencia RBAC estricta (resuelve H-01)."""

    def _checker(user: AuthenticatedUser = Depends(get_current_user)) -> AuthenticatedUser:
        if user.role not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Acceso denegado: se requiere rol {', '.join(allowed_roles)}.",
            )
        return user

    return _checker
