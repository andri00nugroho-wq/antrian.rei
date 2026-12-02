from __future__ import annotations

import uuid
from dataclasses import dataclass

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import get_settings
from ..models import Branch, Counter, Service
from .secrets import decrypt_secret


@dataclass(frozen=True)
class ResolvedWaConfig:
    enabled: bool
    api_base_url: str
    auth_token: str
    wa_number: str
    phone_number_id: str
    webhook_secret: str

DEFAULT_BRANCH_CODE = "PUSAT"
DEFAULT_BRANCH_ID = uuid.UUID("00000000-0000-0000-0000-000000000001")
STANDARD_SERVICES = (
    ("C", "BELI", 12, 1),
    ("A", "JUAL", 10, 2),
    ("B", "CEK BARANG", 8, 3),
    ("D", "TANYA HARGA", 6, 4),
)
STANDARD_SERVICE_NAMES = {code: name for code, name, _duration, _order in STANDARD_SERVICES}


async def ensure_default_branch(db: AsyncSession) -> Branch:
    branch = await db.get(Branch, DEFAULT_BRANCH_ID)
    if branch:
        return branch
    branch = await db.scalar(select(Branch).where(Branch.code == DEFAULT_BRANCH_CODE))
    if branch:
        return branch
    branch = Branch(id=DEFAULT_BRANCH_ID, code=DEFAULT_BRANCH_CODE, name="Cabang Pusat")
    db.add(branch)
    await db.flush()
    return branch


async def get_branch(db: AsyncSession, code: str | None = None, *, active_only: bool = False) -> Branch:
    query = select(Branch)
    if code:
        query = query.where(Branch.code == code.strip().upper())
    else:
        query = query.where(Branch.code == DEFAULT_BRANCH_CODE)
    if active_only:
        query = query.where(Branch.active)
    branch = await db.scalar(query)
    if not branch and not code:
        branch = await db.scalar(select(Branch).where(Branch.active).order_by(Branch.created_at, Branch.code).limit(1))
    if not branch:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
    return branch


async def get_branch_by_id(db: AsyncSession, branch_id: uuid.UUID) -> Branch:
    branch = await db.get(Branch, branch_id)
    if not branch:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
    return branch


async def ensure_standard_services(db: AsyncSession, branch_id: uuid.UUID) -> None:
    for code, name, duration, order in STANDARD_SERVICES:
        service = await db.scalar(select(Service).where(Service.branch_id == branch_id, Service.code == code))
        if not service:
            db.add(
                Service(
                    branch_id=branch_id,
                    code=code,
                    name=name,
                    avg_duration_minutes=duration,
                    sort_order=order,
                )
            )
        else:
            service.name = name
            service.sort_order = order
    standard_codes = set(STANDARD_SERVICE_NAMES)
    legacy_result = await db.execute(
        select(Service).where(Service.branch_id == branch_id, Service.code.not_in(standard_codes))
    )
    for service in legacy_result.scalars():
        service.active = False


async def ensure_standard_counters(db: AsyncSession, branch_id: uuid.UUID) -> None:
    await db.flush()
    for index, code in enumerate(("A", "B", "C", "D"), 1):
        service = await db.scalar(select(Service).where(Service.branch_id == branch_id, Service.code == code))
        if not service:
            continue
        existing = await db.scalar(select(Counter).where(Counter.branch_id == branch_id, Counter.name == f"Loket {index}"))
        if not existing:
            db.add(Counter(branch_id=branch_id, name=f"Loket {index}", service_id=service.id, active=True))


def _extract_branch_wa_config(branch: Branch) -> ResolvedWaConfig | None:
    if not branch.active or not branch.apico_id_enabled:
        return None
    token = decrypt_secret(branch.apico_id_auth_token)
    secret = decrypt_secret(branch.apico_id_webhook_secret)
    if not branch.apico_id_wa_number or not token or not branch.apico_id_phone_number_id:
        return None
    return ResolvedWaConfig(
        enabled=True,
        api_base_url=branch.apico_id_api_base_url,
        auth_token=token,
        wa_number=branch.apico_id_wa_number,
        phone_number_id=branch.apico_id_phone_number_id,
        webhook_secret=secret,
    )


async def resolve_branch_wa_config(db: AsyncSession, branch: Branch) -> ResolvedWaConfig | None:
    if not branch.active:
        return None
    direct = _extract_branch_wa_config(branch)
    if direct:
        return direct
    if not branch.apico_id_enabled:
        return None
    central = await db.scalar(
        select(Branch)
        .where(Branch.active.is_(True), Branch.apico_id_enabled.is_(True))
        .order_by((Branch.code == "PUSAT").desc(), Branch.created_at)
        .limit(1)
    )
    if central and central.id != branch.id:
        extracted = _extract_branch_wa_config(central)
        if extracted:
            return extracted
    settings = get_settings()
    if settings.apico_id_enabled and settings.apico_id_wa_number and settings.apico_id_auth_token:
        return ResolvedWaConfig(
            enabled=True,
            api_base_url=settings.apico_id_api_base_url,
            auth_token=settings.apico_id_auth_token,
            wa_number=settings.apico_id_wa_number,
            phone_number_id=settings.apico_id_phone_number_id,
            webhook_secret=settings.apico_id_webhook_secret,
        )
    return None
