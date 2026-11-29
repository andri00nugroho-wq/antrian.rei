import argparse
import asyncio

from sqlalchemy import select

from .database import SessionLocal
from .models import User, UserRole


async def promote_superadmin(email: str) -> None:
    normalized_email = email.strip().lower()
    async with SessionLocal() as db:
        user = await db.scalar(select(User).where(User.email == normalized_email))
        if not user:
            raise ValueError("Akun dengan email tersebut tidak ditemukan")
        user.role = UserRole.SUPERADMIN
        user.branch_id = None
        user.counter_id = None
        user.active = True
        await db.commit()
    print(f"Akun {normalized_email} sekarang memiliki role SUPERADMIN")


async def _run(email: str) -> None:
    try:
        await promote_superadmin(email)
    except ValueError as exc:
        raise SystemExit(str(exc)) from exc


def main() -> None:
    parser = argparse.ArgumentParser(description="Kelola role administrator sistem antrian")
    subcommands = parser.add_subparsers(dest="command", required=True)
    promote = subcommands.add_parser("promote-superadmin", help="Naikkan akun yang sudah ada menjadi SUPERADMIN")
    promote.add_argument("email")
    args = parser.parse_args()
    if args.command == "promote-superadmin":
        asyncio.run(_run(args.email))


if __name__ == "__main__":
    main()
