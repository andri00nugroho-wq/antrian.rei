from __future__ import annotations

import csv
import io
import logging
import re
from dataclasses import dataclass

from datetime import timedelta

import httpx
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import Branch, StaffDirectoryRecord, User, UserRole
from ..security import hash_password
from ..state_machine import utcnow

logger = logging.getLogger("antrian.staff_directory")

DEFAULT_STAFF_SHEET_URL = (
    "https://docs.google.com/spreadsheets/d/17UmpSTcOhMStjnbcMdtDbyJwEVw8bilmT58sAVxVeSw/export?format=csv"
)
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


def normalize_sheet_csv_url(url: str | None) -> str:
    candidate = (url or "").strip() or DEFAULT_STAFF_SHEET_URL
    match = re.search(r"docs\.google\.com/spreadsheets/d/([a-zA-Z0-9_-]+)", candidate)
    if match and "/export" not in candidate:
        sheet_id = match.group(1)
        gid_match = re.search(r"gid=([0-9]+)", candidate)
        gid = f"&gid={gid_match.group(1)}" if gid_match else ""
        return f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv{gid}"
    return candidate


async def fetch_staff_sheet(sheet_url: str | None = None) -> list[StaffSheetEntry]:
    url = normalize_sheet_csv_url(sheet_url)
    try:
        async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT, follow_redirects=True) as client:
            response = await client.get(url)
    except httpx.HTTPError as exc:
        raise StaffDirectoryError(f"Gagal mengambil data staff dari Google Sheets: {exc}") from exc

    if response.status_code >= 400:
        raise StaffDirectoryError(f"Google Sheets mengembalikan status {response.status_code}")

    text = response.content.decode("utf-8-sig", errors="replace")
    rows = list(csv.reader(io.StringIO(text)))
    if not rows:
        return []

    header_index = -1
    for idx, row in enumerate(rows[:10]):
        normalized = [cell.strip().lower() for cell in row]
        if "nip" in normalized and "nama" in normalized:
            header_index = idx
            break
    if header_index == -1:
        raise StaffDirectoryError("Format header Google Sheets data staff tidak dikenali")

    header = [cell.strip().lower() for cell in rows[header_index]]

    def col_idx(name: str, fallback: int) -> int:
        for i, h in enumerate(header):
            if h == name:
                return i
        return fallback

    idx_nip = col_idx("nip", 1)
    idx_name = col_idx("nama", 2)
    idx_branch = 3
    idx_company = col_idx("perusahaan", 4)
    idx_sub_div = col_idx("sub divisi", 5)
    idx_position = col_idx("posisi/jabatan", 6)
    idx_status = col_idx("status kerja", 9)
    idx_phone = col_idx("no hp", 24)
    idx_email = col_idx("email", 25)

    def cell(row: list[str], index: int) -> str:
        return row[index].strip() if index < len(row) else ""

    entries: list[StaffSheetEntry] = []
    for row in rows[header_index + 1 :]:
        name = cell(row, idx_name)
        nip = cell(row, idx_nip)
        if not name or not nip:
            continue
        raw_email = cell(row, idx_email).lower()
        if "@" not in raw_email or " " in raw_email:
            slug = re.sub(r"[^a-z0-9]+", ".", nip.lower()).strip(".") or "staff"
            raw_email = f"{slug}@staff.rajaemasindonesia.local"
        entries.append(
            StaffSheetEntry(
                nip=nip,
                name=name[:120],
                branch_label=cell(row, idx_branch),
                company=cell(row, idx_company),
                sub_division=cell(row, idx_sub_div),
                position=cell(row, idx_position),
                employment_status=cell(row, idx_status),
                phone=_normalize_phone(cell(row, idx_phone)),
                email=raw_email[:255],
            )
        )
    return entries


def branch_label_matches(branch_name: str, sheet_label: str) -> bool:
    norm_branch = _normalize_text(branch_name)
    norm_label = _normalize_text(sheet_label)
    if not norm_branch or not norm_label:
        return False
    if norm_branch == norm_label:
        return True

    # Handle "Jakarta Pusat - Petojo" -> "Petojo" or "Bandung - Buah Batu" -> "Bandung Buah Batu"
    suffix = _normalize_text(branch_name.split("-")[-1]) if "-" in branch_name else ""
    if suffix and suffix == norm_label:
        return True

    label_tokens = set(norm_label.split())
    branch_tokens = set(norm_branch.split())
    if label_tokens and label_tokens.issubset(branch_tokens):
        return True
    if branch_tokens and len(branch_tokens) >= 2 and branch_tokens.issubset(label_tokens):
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
        if row is None:
            db.add(
                StaffDirectoryRecord(
                    nip=nip[:64],
                    name=entry.name[:120],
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
    matched = match_branch_staff(branch.name, entries)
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
