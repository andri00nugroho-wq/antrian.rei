from __future__ import annotations

import json
import logging
import uuid
from datetime import date, datetime
from typing import Any

import httpx

from ..config import get_settings
from ..state_machine import utcnow
from .realtime import hub

logger = logging.getLogger("antrian.crm_customers")

_PHONE_CACHE_TTL_SECONDS = 1800
_MISS_CACHE_TTL_SECONDS = 60
_LIST_CACHE_TTL_SECONDS = 60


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


def _map_remote_customer(item: dict[str, Any], synced_at: datetime) -> dict[str, Any] | None:
    raw_id = item.get("id")
    try:
        crm_id = int(raw_id)
    except (TypeError, ValueError):
        return None
    if crm_id <= 0:
        return None
    name = str(item.get("name") or "").strip()[:180] or f"Customer #{crm_id}"
    phone_raw = str(item.get("phone") or "").strip()[:32] or None
    email_raw = str(item.get("email") or "").strip()[:255] or None
    return {
        "id": uuid.uuid5(uuid.NAMESPACE_DNS, f"crm-customer:{crm_id}"),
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
        "synced_at": synced_at,
    }


async def lookup_and_cache_crm_customer_by_phone(clean_phone: str) -> str | None:
    settings = get_settings()
    api_key = settings.crm_api_key.get_secret_value().strip()
    endpoint = _build_api_url(settings.crm_api_base_url)
    if not settings.crm_api_enabled or not endpoint or not api_key or len(clean_phone) < 6:
        return None

    suffix = clean_phone[-8:]
    cache_key = f"antrian:crm_customer:phone:{suffix}"
    redis_client = hub.redis
    if redis_client is not None:
        try:
            cached = await redis_client.get(cache_key)
            if cached is not None:
                val = cached.decode("utf-8") if isinstance(cached, bytes) else str(cached)
                return val or None
        except Exception:
            pass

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
            name: str | None = None
            if items:
                for item in items:
                    norm = normalize_crm_phone(item.get("phone"))
                    if norm and norm.endswith(suffix):
                        name = str(item.get("name") or "").strip() or None
                        break
                if not name:
                    name = str(items[0].get("name") or "").strip() or None
            if redis_client is not None:
                try:
                    await redis_client.setex(
                        cache_key,
                        _PHONE_CACHE_TTL_SECONDS if name else _MISS_CACHE_TTL_SECONDS,
                        name or "",
                    )
                except Exception:
                    pass
            return name
    except Exception:
        return None


async def fetch_crm_customers_from_api(
    *,
    search: str | None = None,
    reviewed: bool | None = None,
    limit: int = 50,
    offset: int = 0,
) -> tuple[int, list[dict[str, Any]], datetime | None, str | None]:
    settings = get_settings()
    api_key = settings.crm_api_key.get_secret_value().strip()
    endpoint = _build_api_url(settings.crm_api_base_url)
    if not settings.crm_api_enabled or not endpoint or not api_key:
        return 0, [], None, None

    page = (offset // max(1, limit)) + 1
    clean_search = (search or "").strip()
    cache_key = f"antrian:crm_customers:list:{page}:{limit}:{reviewed}:{clean_search.lower()}"
    redis_client = hub.redis
    if redis_client is not None:
        try:
            cached = await redis_client.get(cache_key)
            if cached:
                payload = json.loads(cached.decode("utf-8") if isinstance(cached, bytes) else cached)
                synced_at = _parse_datetime(payload.get("synced_at"))
                items = [
                    {
                        **row,
                        "id": uuid.UUID(row["id"]),
                        "birth_date": _parse_date(row.get("birth_date")),
                        "crm_created_at": _parse_datetime(row.get("crm_created_at")),
                        "synced_at": synced_at or utcnow(),
                    }
                    for row in payload.get("items") or []
                ]
                return int(payload.get("total") or 0), items, synced_at, None
        except Exception:
            pass

    params: dict[str, Any] = {"page": page, "per_page": limit}
    if clean_search:
        params["search"] = clean_search

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                endpoint,
                headers={"X-API-Key": api_key, "Accept": "application/json"},
                params=params,
            )
            if resp.status_code >= 400:
                return 0, [], None, f"API CRM mengembalikan status {resp.status_code}"
            body = resp.json()
            raw_items = body.get("data") or []
            meta = body.get("meta") or {}
            total = int(meta.get("total") or len(raw_items))
            now = utcnow()
            mapped = [row for item in raw_items if isinstance(item, dict) and (row := _map_remote_customer(item, now))]
            if reviewed is not None:
                mapped = [row for row in mapped if row["is_google_maps_reviewed"] is reviewed]
                total = len(mapped) if total <= len(raw_items) else total

            if redis_client is not None:
                try:
                    serializable = [
                        {
                            **row,
                            "id": str(row["id"]),
                            "birth_date": row["birth_date"].isoformat() if row["birth_date"] else None,
                            "crm_created_at": row["crm_created_at"].isoformat() if row["crm_created_at"] else None,
                            "synced_at": row["synced_at"].isoformat(),
                        }
                        for row in mapped
                    ]
                    await redis_client.setex(
                        cache_key,
                        _LIST_CACHE_TTL_SECONDS,
                        json.dumps({"total": total, "synced_at": now.isoformat(), "items": serializable}),
                    )
                except Exception:
                    pass
            return total, mapped, now, None
    except Exception as exc:
        logger.warning("Gagal mengambil daftar CRM customers dari API: %s", exc)
        return 0, [], None, str(exc)[:300]
