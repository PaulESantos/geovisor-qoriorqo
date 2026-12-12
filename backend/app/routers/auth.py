"""Router de autenticación y sesión (login, logout, me)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..config import settings
from ..database import get_db
from ..models import User
from ..security import (
    SESSION_COOKIE_NAME,
    AuthenticatedUser,
    check_login_rate_limit,
    create_session_token,
    get_current_user,
    revoke_session_token,
    verify_password,
)

router = APIRouter(prefix="/api", tags=["auth"])


class LoginRequest(BaseModel):
    username: str
    password: str


@router.get("/health")
def health():
    return {"ok": True, "engine": "python-fastapi"}


@router.post("/login")
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    client_ip = request.client.host if request.client else "unknown"
    if not check_login_rate_limit(client_ip):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Demasiados intentos. Espera 15 minutos.",
        )

    user = db.query(User).filter(User.username == payload.username).first()
    if not user or not verify_password(payload.password, user.salt, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Usuario o contraseña incorrectos",
        )

    token, expires_at = create_session_token(db, user)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        max_age=settings.token_ttl_seconds,
        path="/",
    )
    return {
        "ok": True,
        "token": token,
        "expiresAt": expires_at,
        "username": user.username,
        "role": user.role,
    }


@router.post("/logout")
def logout(
    response: Response,
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    revoke_session_token(db, user.token_id)
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return {"ok": True}


@router.get("/me")
def me(user: AuthenticatedUser = Depends(get_current_user)):
    return {"ok": True, "username": user.username, "role": user.role}
