"""Idempotent database seeder for initial server setup.

Usage:
    python -m app.seed --superadmin-email admin@domain.com --superadmin-password <password>
    python -m app.seed --superadmin-email admin@domain.com --superadmin-password <password> --sync-external
"""

from __future__ import annotations

import argparse
import asyncio
import getpass
import logging

from pydantic import EmailStr, TypeAdapter
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .config import get_settings
from .database import SessionLocal
from .models import Branch, User, UserRole
from .security import hash_password
from .services.branch_service import (
    ensure_default_branch,
    ensure_standard_counters,
    ensure_standard_services,
)
from .services.gold_price_service import infer_branch_gold_regions, infer_region_and_province
from .services.settings_service import ensure_defaults

logger = logging.getLogger("antrian.seed")


def _validate_email(value: str) -> str:
    cleaned = value.strip().lower()
    TypeAdapter(EmailStr).validate_python(cleaned)
    return cleaned


async def _upsert_user(
    db: AsyncSession,
    *,
    email: str,
    password: str,
    name: str,
    role: UserRole,
    branch_id=None,
    reset_password: bool = False,
) -> tuple[User, str]:
    normalized_email = _validate_email(email)
    if len(password) < 8:
        raise ValueError("Password minimal 8 karakter")

    user = await db.scalar(select(User).where(User.email == normalized_email))
    if user is None:
        user = User(
            name=name.strip()[:120],
            email=normalized_email,
            password_hash=hash_password(password),
            role=role,
            branch_id=branch_id,
            counter_id=None,
            active=True,
        )
        db.add(user)
        return user, "created"

    user.role = role
    user.branch_id = branch_id
    if role != UserRole.STAFF:
        user.counter_id = None
    user.active = True
    user.login_blocked = False
    user.login_failed_attempts = 0
    user.login_locked_until = None
    if reset_password:
        user.password_hash = hash_password(password)
    return user, "updated"


async def run_seed(
    *,
    superadmin_email: str | None = None,
    superadmin_password: str | None = None,
    superadmin_name: str = "Superadmin",
    admin_email: str | None = None,
    admin_password: str | None = None,
    admin_name: str = "Admin Cabang",
    reset_password: bool = False,
    sync_external: bool = False,
) -> None:
    """Seed default branch, services, counters, settings, and optional admin/superadmin users."""
    async with SessionLocal() as db:
        default_branch = await ensure_default_branch(db)
        await ensure_defaults(db)

        branches = (await db.execute(select(Branch))).scalars().all()
        for branch in branches:
            if branch.gold_karat_region == "jawa" and branch.gold_buyback_region == "jawa":
                karat_region, buyback_region = infer_branch_gold_regions(branch.code, branch.name)
                if (karat_region, buyback_region) != ("jawa", "jawa"):
                    branch.gold_karat_region = karat_region
                    branch.gold_buyback_region = buyback_region
            if not branch.province:
                region, province = infer_region_and_province(branch.code, branch.name)
                branch.region = region
                branch.province = province
            await ensure_standard_services(db, branch.id)
            await ensure_standard_counters(db, branch.id)

        if superadmin_email:
            if not superadmin_password:
                raise ValueError("--superadmin-password wajib diisi saat --superadmin-email diberikan")
            user, status_label = await _upsert_user(
                db,
                email=superadmin_email,
                password=superadmin_password,
                name=superadmin_name,
                role=UserRole.SUPERADMIN,
                branch_id=None,
                reset_password=reset_password,
            )
            print(f"Superadmin {status_label}: {user.email}")

        if admin_email:
            if not admin_password:
                raise ValueError("--admin-password wajib diisi saat --admin-email diberikan")
            user, status_label = await _upsert_user(
                db,
                email=admin_email,
                password=admin_password,
                name=admin_name,
                role=UserRole.ADMIN,
                branch_id=default_branch.id,
                reset_password=reset_password,
            )
            print(f"Admin cabang {status_label} ({default_branch.code}): {user.email}")

        await db.commit()

        if sync_external:
            settings = get_settings()
            if settings.monitor_cs_enabled:
                from .services.monitor_cs import sync_monitor_cs_counters

                synced_counters = await sync_monitor_cs_counters(db)
                await db.commit()
                print(f"Monitor-CS counters synced: {synced_counters}")

            from .services.staff_directory import StaffDirectoryError, ensure_staff_directory_synced

            try:
                staff_status = await ensure_staff_directory_synced(db, max_age_minutes=0)
                print(f"Staff directory sync: {staff_status}")
            except StaffDirectoryError as exc:
                logger.warning("Staff directory sync dilewati: %s", exc)

        admin_exists = await db.scalar(
            select(User.id).where(User.role.in_((UserRole.ADMIN, UserRole.SUPERADMIN)), User.active).limit(1)
        )
        if not admin_exists:
            print(
                "PERINGATAN: Belum ada akun ADMIN/SUPERADMIN aktif. "
                "Jalankan dengan --superadmin-email dan --superadmin-password."
            )

    print("Seed database selesai.")


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Seeder database sistem antrian REI")
    parser.add_argument("--superadmin-email", help="Email akun SUPERADMIN yang akan dibuat/diperbarui")
    parser.add_argument("--superadmin-password", help="Password akun SUPERADMIN (kosongkan untuk prompt interaktif)")
    parser.add_argument("--superadmin-name", default="Superadmin", help="Nama tampilan akun SUPERADMIN")
    parser.add_argument("--admin-email", help="Opsional: email akun ADMIN cabang default")
    parser.add_argument("--admin-password", help="Password akun ADMIN cabang (kosongkan untuk prompt interaktif)")
    parser.add_argument("--admin-name", default="Admin Cabang", help="Nama tampilan akun ADMIN cabang")
    parser.add_argument(
        "--reset-password",
        action="store_true",
        help="Perbarui password jika akun sudah ada di database",
    )
    parser.add_argument(
        "--sync-external",
        action="store_true",
        help="Sekaligus sinkronkan counter Monitor-CS dan direktori staf bila konfigurasi aktif",
    )
    return parser


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    args = _build_parser().parse_args()

    superadmin_pw = args.superadmin_password
    if args.superadmin_email and not superadmin_pw:
        superadmin_pw = getpass.getpass(f"Password untuk {args.superadmin_email}: ")

    admin_pw = args.admin_password
    if args.admin_email and not admin_pw:
        admin_pw = getpass.getpass(f"Password untuk {args.admin_email}: ")

    try:
        asyncio.run(
            run_seed(
                superadmin_email=args.superadmin_email,
                superadmin_password=superadmin_pw,
                superadmin_name=args.superadmin_name,
                admin_email=args.admin_email,
                admin_password=admin_pw,
                admin_name=args.admin_name,
                reset_password=args.reset_password,
                sync_external=args.sync_external,
            )
        )
    except ValueError as exc:
        raise SystemExit(f"Error seed: {exc}") from exc


if __name__ == "__main__":
    main()
