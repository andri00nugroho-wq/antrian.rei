from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime
from typing import Any

import httpx
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import get_settings
from ..models import CrmCustomer, Setting
from ..state_machine import utcnow

logger = logging.getLogger("antrian.crm_customers")

CRM_CUSTOMER_SYNC_STATE_KEY = "crm_customers_sync_state"
DEFAULT_BACKFILL_COMMIT_EVERY_PAGES = 10
DEFAULT_MAX_INCREMENTAL_PAGES_PER_RUN = 10


def normalize_crm_phone(value: str | None) -> str | None:
    if not value:
        return None
    digits = "".join(ch for ch in str(value) if ch.isdigit())
    if not digits:
        return None
    return digits[:24]


def _parse_date(value: Any) -> date | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        return date.fromisoformat(value.strip()[:10])
    except ValueError:
        return None


def _parse_datetime(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        return datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None


def _build_api_url(base_url: str) -> str:
    clean = base_url.strip().rstrip("/")
    if not clean:
        return ""
    if clean.endswith("/api/v1"):
        return f"{clean}/customers"
    if clean.endswith("/customers"):
        return clean
    return f"{clean}/api/v1/customers"


async def _load_sync_state(db: AsyncSession) -> tuple[Setting | None, dict[str, Any]]:
    row = await db.get(Setting, CRM_CUSTOMER_SYNC_STATE_KEY)
    if row and isinstance(row.value, dict):
        return row, dict(row.value)
    return row, {
        "backfill_done": False,
        "backfill_next_page": 1,
        "last_synced_crm_id": 0,
        "last_synced_at": None,
        "total_remote": None,
        "last_error": None,
    }


async def _save_sync_state(db: AsyncSession, row: Setting | None, state: dict[str, Any]) -> None:
    if row is None:
        row = Setting(key=CRM_CUSTOMER_SYNC_STATE_KEY, value=state)
        db.add(row)
    else:
        row.value = state


async def _upsert_crm_customers(db: AsyncSession, items: list[dict[str, Any]]) -> int:
    if not items:
        return 0
    now = utcnow()
    rows: list[dict[str, Any]] = []
    seen_ids: set[int] = set()
    for item in items:
        raw_id = item.get("id")
        try:
            crm_id = int(raw_id)
        except (TypeError, ValueError):
            continue
        if crm_id <= 0 or crm_id in seen_ids:
            continue
        seen_ids.add(crm_id)
        name = str(item.get("name") or "").strip()[:180]
        if not name:
            name = f"Customer #{crm_id}"
        phone_raw = str(item.get("phone") or "").strip()[:32] or None
        email_raw = str(item.get("email") or "").strip()[:255] or None
        rows.append(
            {
                "crm_id": crm_id,
                "name": name,
                "phone": phone_raw,
                "phone_normalized": normalize_crm_phone(phone_raw),
                "email": email_raw,
                "gender": (str(item.get("gender") or "").strip()[:32] or None),
                "religion": (str(item.get("religion") or "").strip()[:64] or None),
                "birth_date": _parse_date(item.get("birth_date")),
                "is_google_maps_reviewed": bool(item.get("is_google_maps_reviewed", False)),
                "crm_created_at": _parse_datetime(item.get("created_at")),
                "synced_at": now,
            }
        )
    if not rows:
        return 0

    dialect = db.bind.dialect.name if db.bind is not None else "postgresql"
    insert_fn = sqlite_insert if dialect == "sqlite" else pg_insert
    stmt = insert_fn(CrmCustomer).values(rows)
    stmt = stmt.on_conflict_do_update(
        index_elements=["crm_id"],
        set_={
            "name": stmt.excluded.name,
            "phone": stmt.excluded.phone,
            "phone_normalized": stmt.excluded.phone_normalized,
            "email": stmt.excluded.email,
            "gender": stmt.excluded.gender,
            "religion": stmt.excluded.religion,
            "birth_date": stmt.excluded.birth_date,
            "is_google_maps_reviewed": stmt.excluded.is_google_maps_reviewed,
            "crm_created_at": stmt.excluded.crm_created_at,
            "synced_at": stmt.excluded.synced_at,
            "updated_at": now,
        },
    )
    await db.execute(stmt)
    return len(rows)


async def sync_crm_customers(db: AsyncSession) -> dict[str, Any]:
    settings = get_settings()
    api_key = settings.crm_api_key.get_secret_value().strip()
    endpoint = _build_api_url(settings.crm_api_base_url)
    if not settings.crm_api_enabled or not endpoint or not api_key:
        return {"skipped": True, "reason": "crm_api_disabled_or_unconfigured", "synced": 0}

    row, state = await _load_sync_state(db)
    backfill_done = bool(state.get("backfill_done", False))
    last_synced_crm_id = int(state.get("last_synced_crm_id") or 0)
    total_synced = 0
    headers = {"X-API-Key": api_key, "Accept": "application/json"}

    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            if not backfill_done:
                # 1. Always grab any brand-new customers from page 1 first (newest IDs)
                if last_synced_crm_id > 0:
                    head_resp = await client.get(
                        endpoint,
                        headers=headers,
                        params={"order_by": "id", "order_dir": "desc", "per_page": 100, "page": 1},
                    )
                    if head_resp.status_code == 200:
                        head_items = head_resp.json().get("data") or []
                        new_head = [
                            item for item in head_items
                            if str(item.get("id") or "").isdigit() and int(item["id"]) > last_synced_crm_id
                        ]
                        if new_head:
                            total_synced += await _upsert_crm_customers(db, new_head)
                            last_synced_crm_id = max(last_synced_crm_id, max(int(i["id"]) for i in new_head))

                # 2. Full initial backfill newest -> oldest until all pages are stored
                page = max(1, int(state.get("backfill_next_page") or 1))
                pages_since_commit = 0
                rate_limited = False
                rate_limit_retries = 0
                while True:
                    resp = await client.get(
                        endpoint,
                        headers=headers,
                        params={
                            "order_by": "id",
                            "order_dir": "desc",
                            "per_page": 100,
                            "page": page,
                        },
                    )
                    if resp.status_code == 429:
                        rate_limit_retries += 1
                        if rate_limit_retries <= 3:
                            retry_after = max(2, min(30, int(resp.headers.get("Retry-After") or 5)))
                            await asyncio.sleep(retry_after)
                            continue
                        rate_limited = True
                        state["last_error"] = "CRM API rate limit (429), dilanjutkan siklus berikutnya"
                        break
                    rate_limit_retries = 0
                    resp.raise_for_status()
                    payload = resp.json()
                    items = payload.get("data") or []
                    meta = payload.get("meta") or {}
                    total_remote = meta.get("total")
                    last_page = max(1, int(meta.get("last_page") or 1))
                    if total_remote is not None:
                        state["total_remote"] = int(total_remote)

                    if items:
                        total_synced += await _upsert_crm_customers(db, items)
                        max_id = max(int(item.get("id") or 0) for item in items)
                        if max_id > last_synced_crm_id:
                            last_synced_crm_id = max_id

                    pages_since_commit += 1
                    if page >= last_page or not items:
                        state["backfill_done"] = True
                        state["backfill_next_page"] = last_page
                        break
                    page += 1
                    state["backfill_next_page"] = page
                    if pages_since_commit >= DEFAULT_BACKFILL_COMMIT_EVERY_PAGES:
                        state["last_synced_crm_id"] = last_synced_crm_id
                        state["last_synced_at"] = utcnow().isoformat()
                        state["last_error"] = None
                        await _save_sync_state(db, row, state)
                        await db.commit()
                        row, state = await _load_sync_state(db)
                        pages_since_commit = 0
                    await asyncio.sleep(0.15)
                if not rate_limited:
                    state["last_error"] = None
            else:
                page = 1
                highest_seen = last_synced_crm_id
                while page <= DEFAULT_MAX_INCREMENTAL_PAGES_PER_RUN:
                    resp = await client.get(
                        endpoint,
                        headers=headers,
                        params={
                            "order_by": "id",
                            "order_dir": "desc",
                            "per_page": 100,
                            "page": page,
                        },
                    )
                    if resp.status_code == 429:
                        state["last_error"] = "CRM API rate limit (429), dilanjutkan siklus berikutnya"
                        break
                    resp.raise_for_status()
                    payload = resp.json()
                    items = payload.get("data") or []
                    meta = payload.get("meta") or {}
                    if meta.get("total") is not None:
                        state["total_remote"] = int(meta["total"])
                    if not items:
                        break

                    new_items: list[dict[str, Any]] = []
                    reached_existing = False
                    for item in items:
                        try:
                            cid = int(item.get("id") or 0)
                        except (TypeError, ValueError):
                            continue
                        if cid <= last_synced_crm_id:
                            reached_existing = True
                            break
                        new_items.append(item)
                        if cid > highest_seen:
                            highest_seen = cid

                    if new_items:
                        total_synced += await _upsert_crm_customers(db, new_items)

                    last_page = max(1, int(meta.get("last_page") or 1))
                    if reached_existing or page >= last_page:
                        break
                    page += 1
                    await asyncio.sleep(0.25)

                last_synced_crm_id = highest_seen
                state["last_error"] = None

        state["last_synced_crm_id"] = last_synced_crm_id
        state["last_synced_at"] = utcnow().isoformat()
        await _save_sync_state(db, row, state)
        await db.commit()
        if total_synced:
            logger.info("Sinkronisasi CRM customers berhasil: %s data diperbarui", total_synced)
        return {"skipped": False, "synced": total_synced, "last_synced_crm_id": last_synced_crm_id}
    except Exception as exc:
        await db.rollback()
        try:
            row, state = await _load_sync_state(db)
            state["last_error"] = str(exc)[:300]
            await _save_sync_state(db, row, state)
            await db.commit()
        except Exception:
            await db.rollback()
        raise


async def lookup_and_cache_crm_customer_by_phone(db: AsyncSession, clean_phone: str) -> str | None:
    settings = get_settings()
    api_key = settings.crm_api_key.get_secret_value().strip()
    endpoint = _build_api_url(settings.crm_api_base_url)
    if not settings.crm_api_enabled or not endpoint or not api_key or len(clean_phone) < 6:
        return None
    suffix = clean_phone[-8:]
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.get(
                endpoint,
                headers={"X-API-Key": api_key, "Accept": "application/json"},
                params={"search": suffix, "per_page": 5},
            )
            if resp.status_code != 200:
                return None
            items = resp.json().get("data") or []
            if not items:
                return None
            await _upsert_crm_customers(db, items)
            await db.commit()
            for item in items:
                norm = normalize_crm_phone(item.get("phone"))
                if norm and norm.endswith(suffix):
                    return str(item.get("name") or "").strip() or None
            return str(items[0].get("name") or "").strip() or None
    except Exception:
        await db.rollback()
        return None
