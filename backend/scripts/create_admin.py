"""CLI para crear usuarios (admin o editor) de forma segura en SQLite."""

from __future__ import annotations

import argparse
import getpass
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.database import SessionLocal, init_db  # noqa: E402
from app.models import User  # noqa: E402
from app.security import hash_password  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Crear usuario en GeoVisor")
    parser.add_argument("username", help="Nombre de usuario")
    parser.add_argument("--role", choices=["admin", "editor"], default="editor", help="Rol del usuario")
    parser.add_argument("--password", help="Contraseña (si se omite se pedirá de forma interactiva)")
    args = parser.parse_args()

    password = args.password or getpass.getpass(f"Contraseña para {args.username}: ")
    if len(password) < 8:
        print("Error: la contraseña debe tener al menos 8 caracteres.", file=sys.stderr)
        sys.exit(1)

    init_db()
    db = SessionLocal()
    try:
        if db.query(User).filter(User.username == args.username).first():
            print(f'Error: el usuario "{args.username}" ya existe.', file=sys.stderr)
            sys.exit(1)
        salt, pw_hash = hash_password(password)
        db.add(User(username=args.username, salt=salt, password_hash=pw_hash, role=args.role))
        db.commit()
        print(f'Usuario "{args.username}" ({args.role}) creado correctamente.')
    finally:
        db.close()


if __name__ == "__main__":
    main()
