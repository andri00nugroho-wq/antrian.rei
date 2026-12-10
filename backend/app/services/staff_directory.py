from __future__ import annotations

import asyncio
import logging
import os
import re
from dataclasses import dataclass
from datetime import timedelta

import httpx
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import get_settings
from ..models import Branch, StaffDirectoryRecord, User, UserRole
from ..security import hash_password
from ..state_machine import utcnow
from .gold_price_service import infer_region_and_province

logger = logging.getLogger("antrian.staff_directory")

DEFAULT_STAFF_SHEET_URL = (
    "https://docs.google.com/spreadsheets/d/17UmpSTcOhMStjnbcMdtDbyJwEVw8bilmT58sAVxVeSw/export?format=csv"
)
DEFAULT_EMPLOYEE_API_URL = "https://api-rei-a.vercel.app/api/v1/employees"
DEFAULT_EMPLOYEE_API_KEY = "rei_DuGC-XKFMMPwY41kaNEEDkO_2VL3O1A7F3KDWsdCX2Y"
DEFAULT_SYNCED_STAFF_PASSWORD = "ReiStaff2026!"
REQUEST_TIMEOUT = httpx.Timeout(15.0, connect=5.0)


class StaffDirectoryError(RuntimeError):
    def __init__(self, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.status_code = status_code


@dataclass(frozen=True)
class StaffSheetEntry:
    nip: str
    name: str
    branch_label: str
    company: str
    sub_division: str
    position: str
    employment_status: str
    phone: str
    email: str


def _normalize_text(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", value.lower()).strip()


def _normalize_phone(value: str) -> str:
    digits = re.sub(r"\D+", "", value)
    if not digits:
        return ""
    if digits.startswith("0"):
        return "62" + digits[1:]
    if digits.startswith("8"):
        return "62" + digits
    return digits


def _build_ionbit_cs_url(base_url: str) -> str:
    clean = base_url.strip().rstrip("/")
    if not clean:
        return ""
    if clean.endswith("/api/v1"):
        return f"{clean}/customer-services"
    if clean.endswith("/customer-services"):
        return clean
    return f"{clean}/api/v1/customer-services"


async def fetch_ionbit_customer_services() -> list[StaffSheetEntry]:
    settings = get_settings()
    api_key = settings.crm_api_key.get_secret_value().strip()
    endpoint = _build_ionbit_cs_url(settings.crm_api_base_url)
    if not endpoint or not api_key:
        raise StaffDirectoryError("Konfigurasi IONBIT CRM API (IONBIT_API_BASE_URL / IONBIT_API_KEY) belum lengkap", status_code=503)

    headers = {"X-API-Key": api_key, "Accept": "application/json"}
    entries: list[StaffSheetEntry] = []
    page = 1
    rate_limit_retries = 0

    try:
        async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT, follow_redirects=True) as client:
            while True:
                response = await client.get(
                    endpoint,
                    headers=headers,
                    params={"per_page": 200, "page": page},
                )
                if response.status_code == 429:
                    rate_limit_retries += 1
                    if rate_limit_retries <= 3:
                        retry_after = max(2, min(30, int(response.headers.get("Retry-After") or 5)))
                        await asyncio.sleep(retry_after)
                        continue
                    raise StaffDirectoryError("API IONBIT rate limit (429) saat mengambil data CS", status_code=429)
                rate_limit_retries = 0
                if response.status_code >= 400:
                    raise StaffDirectoryError(f"API IONBIT mengembalikan status {response.status_code}")

                payload = response.json()
                items = payload.get("data") or []
                meta = payload.get("meta") or {}
                last_page = max(1, int(meta.get("last_page") or 1))

                for item in items:
                    cs_id = item.get("id")
                    name = str(item.get("name") or "").strip()
                    if cs_id is None or not name:
                        continue
                    outlet = item.get("outlet") if isinstance(item.get("outlet"), dict) else None
                    outlet_name = str(outlet.get("name") or "").strip() if outlet else ""
                    raw_email = str(item.get("email") or "").strip().lower()
                    if "@" not in raw_email or " " in raw_email:
                        raw_email = ""
                    entries.append(
                        StaffSheetEntry(
                            nip=f"CS-{cs_id}"[:64],
                            name=name[:120],
                            branch_label=outlet_name[:120],
                            company="Raja Emas Indonesia",
                            sub_division="",
                            position="Customer Service",
                            employment_status="Aktif",
                            phone="",
                            email=raw_email[:255],
                        )
                    )

                if page >= last_page or not items:
                    break
                page += 1
                await asyncio.sleep(0.15)
    except StaffDirectoryError:
        raise
    except httpx.HTTPError as exc:
        raise StaffDirectoryError(f"Gagal mengambil data CS dari API IONBIT: {exc}") from exc

    return entries


async def fetch_rei_employees() -> list[StaffSheetEntry]:
    endpoint = os.getenv("EMPLOYEE_API_URL", "").strip() or DEFAULT_EMPLOYEE_API_URL
    api_key = os.getenv("EMPLOYEE_API_KEY", "").strip() or DEFAULT_EMPLOYEE_API_KEY
    headers = {"X-API-Key": api_key, "Accept": "application/json"}

    entries: list[StaffSheetEntry] = []
    limit = 5000
    offset = 0

    try:
        async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT, follow_redirects=True) as client:
            while True:
                response = await client.get(
                    endpoint,
                    headers=headers,
                    params={"limit": limit, "offset": offset},
                )
                if response.status_code >= 400:
                    raise StaffDirectoryError(
                        f"API Data Karyawan mengembalikan status {response.status_code}",
                        status_code=502,
                    )
                payload = response.json()
                items = payload.get("data") or []
                total = int(payload.get("total") or 0)
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    nip = str(item.get("nip") or "").strip()
                    name = str(item.get("nama") or "").strip()
                    if not nip or not name:
                        continue
                    position = str(item.get("kategori_jabatan") or item.get("posisi_jabatan") or "").strip()
                    entries.append(
                        StaffSheetEntry(
                            nip=nip[:64],
                            name=name[:120],
                            branch_label=str(item.get("cabang") or "").strip()[:120],
                            company=str(item.get("perusahaan") or "").strip()[:160],
                            sub_division=str(item.get("sub_divisi") or "").strip()[:160],
                            position=position[:160],
                            employment_status="Aktif",
                            phone="",
                            email="",
                        )
                    )
                offset += len(items)
                if not items or (total and offset >= total) or len(items) < limit:
                    break
    except StaffDirectoryError:
        raise
    except httpx.HTTPError as exc:
        raise StaffDirectoryError(f"Gagal mengambil data karyawan dari API: {exc}") from exc

    return entries


async def fetch_staff_sheet(sheet_url: str | None = None) -> list[StaffSheetEntry]:
    _ = sheet_url
    return await fetch_rei_employees()


def branch_label_matches(branch_name: str, sheet_label: str) -> bool:
    norm_branch = _normalize_text(branch_name)
    norm_label = _normalize_text(sheet_label)
    if not norm_branch or not norm_label:
        return False
    if norm_branch == norm_label:
        return True

    # Handle "Jakarta Pusat - Petojo" / "RAJA EMAS – JAKARTA PUSAT – PETOJO" -> "Petojo"
    parts = [part.strip() for part in re.split(r"[-–—]", branch_name) if part.strip()]
    suffix = _normalize_text(parts[-1]) if len(parts) > 1 else ""
    if suffix and suffix == norm_label:
        return True

    label_tokens = set(norm_label.split())
    branch_tokens = set(norm_branch.split())
    if label_tokens and label_tokens.issubset(branch_tokens):
        return True
    if branch_tokens and len(branch_tokens) >= 2 and branch_tokens.issubset(label_tokens):
        return True

    # Strip "REI" prefix/word (e.g. IONBIT "REI - Cibinong" vs "Cibinong" / "Bogor - Cibinong")
    clean_label_tokens = label_tokens - {"rei"}
    clean_branch_tokens = branch_tokens - {"rei"}
    if clean_label_tokens and clean_branch_tokens:
        if clean_label_tokens == clean_branch_tokens:
            return True
        if suffix and " ".join(sorted(clean_label_tokens)) == " ".join(sorted(set(suffix.split()) - {"rei"})):
            return True
        if len(clean_label_tokens) >= 1 and clean_label_tokens.issubset(clean_branch_tokens) and len(clean_label_tokens) == len(clean_branch_tokens):
            return True

    # Handle numbered sheet labels like "Cikini 1" / "Cikini 2" matching "Jakarta Pusat - Cikini"
    if not re.search(r"\d+$", norm_branch):
        label_base = re.sub(r"\s+\d+$", "", norm_label).strip()
        if label_base and label_base != norm_label:
            if suffix and suffix == label_base:
                return True
            base_tokens = set(label_base.split())
            if base_tokens and base_tokens.issubset(branch_tokens):
                return True
    return False


def match_branch_staff(branch_name: str, entries: list[StaffSheetEntry]) -> list[StaffSheetEntry]:
    return [entry for entry in entries if entry.branch_label and branch_label_matches(branch_name, entry.branch_label)]


async def sync_staff_directory_to_db(
    db: AsyncSession,
    *,
    sheet_url: str | None = None,
) -> dict[str, object]:
    entries = await fetch_staff_sheet(sheet_url)
    now = utcnow()

    deduped: dict[str, StaffSheetEntry] = {}
    for entry in entries:
        deduped[entry.nip] = entry

    existing_rows = (await db.execute(select(StaffDirectoryRecord))).scalars().all()
    existing_by_nip = {row.nip: row for row in existing_rows}

    created = 0
    updated = 0
    deleted = 0

    for nip, entry in deduped.items():
        row = existing_by_nip.get(nip)
        region, _ = infer_region_and_province(entry.branch_label)
        if row is None:
            db.add(
                StaffDirectoryRecord(
                    nip=nip[:64],
                    name=entry.name[:120],
                    region=region,
                    branch_label=entry.branch_label[:120],
                    company=entry.company[:160],
                    sub_division=entry.sub_division[:160],
                    position=entry.position[:160],
                    employment_status=entry.employment_status[:80],
                    phone=entry.phone[:32],
                    email=entry.email[:255],
                    synced_at=now,
                )
            )
            created += 1
        else:
            changed = (
                row.name != entry.name[:120]
                or row.region != region
                or row.branch_label != entry.branch_label[:120]
                or row.company != entry.company[:160]
                or row.sub_division != entry.sub_division[:160]
                or row.position != entry.position[:160]
                or row.employment_status != entry.employment_status[:80]
                or row.phone != entry.phone[:32]
                or row.email != entry.email[:255]
            )
            if changed:
                row.name = entry.name[:120]
                row.region = region
                row.branch_label = entry.branch_label[:120]
                row.company = entry.company[:160]
                row.sub_division = entry.sub_division[:160]
                row.position = entry.position[:160]
                row.employment_status = entry.employment_status[:80]
                row.phone = entry.phone[:32]
                row.email = entry.email[:255]
                updated += 1
            row.synced_at = now

    for nip, row in existing_by_nip.items():
        if nip not in deduped:
            await db.delete(row)
            deleted += 1

    await db.flush()
    return {
        "total": len(deduped),
        "created": created,
        "updated": updated,
        "deleted": deleted,
        "synced_at": now,
    }


async def ensure_staff_directory_synced(
    db: AsyncSession,
    *,
    sheet_url: str | None = None,
    max_age_minutes: int = 30,
) -> str:
    stats_row = (
        await db.execute(select(func.count(StaffDirectoryRecord.id), func.max(StaffDirectoryRecord.synced_at)))
    ).one()
    total_rows = int(stats_row[0] or 0)
    last_synced = stats_row[1]

    needs_sync = total_rows == 0 or last_synced is None or last_synced < utcnow() - timedelta(minutes=max_age_minutes)
    if not needs_sync:
        return "postgres"

    try:
        async with db.begin_nested():
            await sync_staff_directory_to_db(db, sheet_url=sheet_url)
        await db.commit()
        return "sheet_synced"
    except StaffDirectoryError as exc:
        logger.warning("Sheet tidak dapat diakses, memakai backup PostgreSQL (%s): %s", total_rows, exc)
        if total_rows > 0:
            return "postgres_fallback"
        raise


async def query_staff_directory_db(
    db: AsyncSession,
    *,
    branch: str | None = None,
    search: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> tuple[int, list[StaffDirectoryRecord]]:
    filters = []
    if branch and branch.strip():
        filters.append(StaffDirectoryRecord.branch_label.ilike(f"%{branch.strip()}%"))
    if search and search.strip():
        term = f"%{search.strip()}%"
        filters.append(
            or_(
                StaffDirectoryRecord.name.ilike(term),
                StaffDirectoryRecord.nip.ilike(term),
                StaffDirectoryRecord.email.ilike(term),
                StaffDirectoryRecord.phone.ilike(term),
                StaffDirectoryRecord.branch_label.ilike(term),
                StaffDirectoryRecord.position.ilike(term),
                StaffDirectoryRecord.company.ilike(term),
            )
        )

    total = int((await db.scalar(select(func.count(StaffDirectoryRecord.id)).where(*filters))) or 0)
    rows = (
        await db.execute(
            select(StaffDirectoryRecord)
            .where(*filters)
            .order_by(StaffDirectoryRecord.branch_label, StaffDirectoryRecord.name)
            .limit(limit)
            .offset(offset)
        )
    ).scalars().all()
    return total, list(rows)


async def sync_branch_staff_from_sheet(
    db: AsyncSession,
    *,
    branch: Branch,
    sheet_url: str | None = None,
    default_password: str = DEFAULT_SYNCED_STAFF_PASSWORD,
    refresh_sheet: bool = True,
) -> dict[str, object]:
    if refresh_sheet:
        try:
            async with db.begin_nested():
                await sync_staff_directory_to_db(db, sheet_url=sheet_url)
        except StaffDirectoryError as exc:
            logger.warning("Gagal refresh sheet saat sync cabang %s, fallback ke PostgreSQL: %s", branch.code, exc)

    db_rows = (await db.execute(select(StaffDirectoryRecord))).scalars().all()
    entries = [
        StaffSheetEntry(
            nip=row.nip,
            name=row.name,
            branch_label=row.branch_label,
            company=row.company,
            sub_division=row.sub_division,
            position=row.position,
            employment_status=row.employment_status,
            phone=row.phone,
            email=row.email,
        )
        for row in db_rows
    ]
    matched = [entry for entry in match_branch_staff(branch.name, entries) if entry.email and "@" in entry.email]
    if not matched:
        return {
            "created_count": 0,
            "skipped_count": 0,
            "matched_branch_labels": [],
            "default_password": default_password,
        }

    emails = [entry.email for entry in matched]
    existing_result = await db.execute(select(User.email).where(User.email.in_(emails)))
    existing_emails = {row[0].lower() for row in existing_result.all()}

    created_count = 0
    skipped_count = 0
    matched_labels: set[str] = set()
    password_hash = hash_password(default_password)

    for entry in matched:
        matched_labels.add(entry.branch_label)
        if entry.email in existing_emails:
            skipped_count += 1
            continue
        existing_emails.add(entry.email)
        user = User(
            name=entry.name,
            email=entry.email,
            password_hash=password_hash,
            role=UserRole.STAFF,
            branch_id=branch.id,
            counter_id=None,
            active=False,
        )
        db.add(user)
        created_count += 1

    if created_count:
        await db.flush()

    return {
        "created_count": created_count,
        "skipped_count": skipped_count,
        "matched_branch_labels": sorted(matched_labels),
        "default_password": default_password,
    }


async def sync_all_active_branches_staff(db: AsyncSession) -> int:
    branches = (await db.execute(select(Branch).where(Branch.active))).scalars().all()
    total_created = 0
    for branch in branches:
        res = await sync_branch_staff_from_sheet(db, branch=branch, refresh_sheet=False)
        total_created += int(res.get("created_count") or 0)
    return total_created
