import csv
import io
import json
import logging
import os
import re
import time
from datetime import UTC, date, datetime
from typing import Any
from zoneinfo import ZoneInfo

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import get_settings
from ..database import SessionLocal
from ..models import Branch, GoldPriceSnapshot
from .realtime import hub

logger = logging.getLogger("antrian.lm_rei_prices")

DEFAULT_LM_REI_SHEET_URL = (
    "https://docs.google.com/spreadsheets/d/1WjX2xhlD7WjdtNHKHoDzGivDxYa4x6chJ5XF_GnTywc/export?format=csv&gid=0"
)

TARGET_LM_REI_ORDER: tuple[str, ...] = (
    "LMK-20",
    "LMB-01",
    "LMB-05",
    "LMB-1",
    "LMB-2",
    "LMB-5",
    "LMB-10",
    "LMB-25",
    "LMB-50",
    "LMB-100",
    "LMB-250",
    "LMB-500",
    "LMB-1000",
)
TARGET_LM_REI_SET = set(TARGET_LM_REI_ORDER)

_FALLBACK_ROWS: tuple[tuple[str, str, float, int], ...] = (
    ("LMK-20", "Kitkat Gold", 20.0, 46926300),
    ("LMB-01", "LM Raja Emas", 0.1, 290000),
    ("LMB-05", "LM Raja Emas", 0.5, 1235000),
    ("LMB-1", "LM Raja Emas", 1.0, 2358000),
    ("LMB-2", "LM Raja Emas", 2.0, 4715000),
    ("LMB-5", "LM Raja Emas", 5.0, 11760000),
    ("LMB-10", "LM Raja Emas", 10.0, 23463000),
    ("LMB-25", "LM Raja Emas", 25.0, 58380000),
    ("LMB-50", "LM Raja Emas", 50.0, 116482000),
    ("LMB-100", "LM Raja Emas", 100.0, 232408000),
    ("LMB-250", "LM Raja Emas", 250.0, 578240000),
    ("LMB-500", "LM Raja Emas", 500.0, 1153700000),
    ("LMB-1000", "LM Raja Emas", 1000.0, 2301840000),
)

_CACHE_TTL_SECONDS = 120
_REDIS_CACHE_KEY = "antrian:lm_rei_prices:v1"
_MEM_CACHE: dict[str, Any] = {"expires_at": 0.0, "data": None}


def _today_business_date() -> date:
    tz = ZoneInfo(get_settings().business_timezone)
    return datetime.now(tz).date()


def _format_rupiah(amount: int) -> str:
    return f"Rp {amount:,}".replace(",", ".")


def _parse_price_int(raw: str) -> int | None:
    cleaned = re.sub(r"[^\d]", "", str(raw or ""))
    if not cleaned:
        return None
    try:
        value = int(cleaned)
        return value if value > 0 else None
    except ValueError:
        return None


def _parse_weight(raw: str, default_weight: float) -> float:
    cleaned = str(raw or "").strip().replace(",", ".")
    cleaned = re.sub(r"[^\d.]", "", cleaned)
    if not cleaned:
        return default_weight
    try:
        val = float(cleaned)
        return val if val > 0 else default_weight
    except ValueError:
        return default_weight


def _fallback_payload() -> dict[str, Any]:
    return {
        "source": "fallback",
        "updated_at": datetime.now(UTC).isoformat(),
        "items": [
            {
                "code": code,
                "name": name,
                "weight_grams": weight,
                "price": price,
                "price_format": _format_rupiah(price),
            }
            for code, name, weight, price in _FALLBACK_ROWS
        ],
    }


def parse_lm_rei_csv(csv_text: str) -> list[dict[str, Any]]:
    stripped = (csv_text or "").lstrip()
    if not stripped or stripped.lower().startswith(("<!doctype", "<html")):
        return []

    defaults_by_code = {code: (name, weight) for code, name, weight, _ in _FALLBACK_ROWS}
    found: dict[str, dict[str, Any]] = {}
    reader = csv.reader(io.StringIO(stripped))
    for row in reader:
        if not row:
            continue
        cells = [str(cell).strip() for cell in row]
        code_idx = next((idx for idx, val in enumerate(cells) if val.upper() in TARGET_LM_REI_SET), None)
        if code_idx is None:
            continue
        code = cells[code_idx].upper()
        default_name, default_weight = defaults_by_code[code]
        name = cells[code_idx + 1] if len(cells) > code_idx + 1 and cells[code_idx + 1] else default_name
        weight = _parse_weight(cells[code_idx + 2], default_weight) if len(cells) > code_idx + 2 else default_weight
        price = _parse_price_int(cells[code_idx + 3]) if len(cells) > code_idx + 3 else None
        buyback_price = _parse_price_int(cells[code_idx + 4]) if len(cells) > code_idx + 4 else None
        if price is None:
            for extra in cells[code_idx + 2 :]:
                candidate = _parse_price_int(extra)
                if candidate is not None and candidate >= 50000:
                    price = candidate
                    break
        if price is None:
            continue
        item_data: dict[str, Any] = {
            "code": code,
            "name": name,
            "weight_grams": weight,
            "price": price,
            "price_format": _format_rupiah(price),
        }
        if buyback_price is not None and buyback_price > 0:
            item_data["buyback_price"] = buyback_price
            item_data["buyback_price_format"] = _format_rupiah(buyback_price)
        found[code] = item_data

    return [found[code] for code in TARGET_LM_REI_ORDER if code in found]


async def _upsert_lm_rei_snapshot(db: AsyncSession | None, payload: dict[str, Any]) -> bool:
    """Persist LM REI prices in today's GoldPriceSnapshot; returns True if prices changed."""
    today = _today_business_date()
    now_dt = datetime.now(UTC)

    async def _save(session: AsyncSession) -> bool:
        existing = await session.scalar(
            select(GoldPriceSnapshot).where(GoldPriceSnapshot.price_date == today)
        )
        if existing:
            prev_payload = existing.payload if isinstance(existing.payload, dict) else {}
            prev_lm = prev_payload.get("lm_rei") if isinstance(prev_payload.get("lm_rei"), dict) else {}
            changed = prev_lm.get("items") != payload.get("items")
            if not changed and prev_lm.get("items"):
                return False
            existing.payload = {**prev_payload, "lm_rei": payload}
            existing.source_updated_at = now_dt
            await session.flush()
            return changed

        session.add(
            GoldPriceSnapshot(
                price_date=today,
                source_updated_at=now_dt,
                payload={"lm_rei": payload},
            )
        )
        await session.flush()
        return True

    try:
        if db is not None:
            changed = await _save(db)
            await db.commit()
            return changed
        async with SessionLocal() as own_db:
            changed = await _save(own_db)
            await own_db.commit()
            return changed
    except Exception as exc:
        logger.warning("Gagal menyimpan snapshot harga LM REI ke DB: %s", exc)
        return False


async def _read_latest_lm_rei_from_db(db: AsyncSession | None = None) -> dict[str, Any] | None:
    async def _fetch(session: AsyncSession) -> dict[str, Any] | None:
        rows = (
            await session.execute(
                select(GoldPriceSnapshot).order_by(GoldPriceSnapshot.price_date.desc()).limit(14)
            )
        ).scalars().all()
        for row in rows:
            if isinstance(row.payload, dict) and isinstance(row.payload.get("lm_rei"), dict):
                return row.payload["lm_rei"]
        return None

    try:
        if db is not None:
            return await _fetch(db)
        async with SessionLocal() as own_db:
            return await _fetch(own_db)
    except Exception as exc:
        logger.warning("Gagal membaca snapshot harga LM REI dari DB: %s", exc)
        return None


async def get_lm_rei_prices(
    *,
    db: AsyncSession | None = None,
    force_refresh: bool = False,
) -> dict[str, Any]:
    now = time.monotonic()
    if not force_refresh and _MEM_CACHE["data"] is not None and now < _MEM_CACHE["expires_at"]:
        return _MEM_CACHE["data"]

    redis_client = hub.redis
    if not force_refresh and redis_client is not None:
        try:
            cached_raw = await redis_client.get(_REDIS_CACHE_KEY)
            if cached_raw:
                cached_data = json.loads(cached_raw)
                _MEM_CACHE["data"] = cached_data
                _MEM_CACHE["expires_at"] = now + 5.0
                return cached_data
        except Exception:
            pass

    sheet_url = os.getenv("LM_REI_SHEET_URL", "").strip() or DEFAULT_LM_REI_SHEET_URL
    try:
        async with httpx.AsyncClient(timeout=6.0, follow_redirects=True) as client:
            resp = await client.get(sheet_url)
        if resp.status_code == 200:
            items = parse_lm_rei_csv(resp.text)
            if items:
                payload = {
                    "source": "sheet",
                    "updated_at": datetime.now(UTC).isoformat(),
                    "items": items,
                }
                _MEM_CACHE["data"] = payload
                _MEM_CACHE["expires_at"] = now + 5.0
                if redis_client is not None:
                    try:
                        await redis_client.setex(_REDIS_CACHE_KEY, _CACHE_TTL_SECONDS, json.dumps(payload))
                    except Exception:
                        pass
                changed = await _upsert_lm_rei_snapshot(db, payload)
                if changed:
                    if redis_client is not None:
                        try:
                            keys = [k async for k in redis_client.scan_iter("antrian:cache:display:*")]
                            if keys:
                                await redis_client.delete(*keys)
                        except Exception:
                            pass
                    try:
                        if db is not None:
                            codes = list((await db.execute(select(Branch.code).where(Branch.active.is_(True)))).scalars())
                        else:
                            async with SessionLocal() as own_db:
                                codes = list((await own_db.execute(select(Branch.code).where(Branch.active.is_(True)))).scalars())
                        for code in codes:
                            await hub.publish(f"display.{code}", "display_updated", {"reason": "lm_rei_prices_updated"})
                    except Exception:
                        pass
                return payload
        logger.warning("LM REI Google Sheet belum publik atau format tidak sesuai (HTTP %s)", resp.status_code)
    except Exception as exc:
        logger.warning("Gagal mengambil harga LM REI dari Google Sheet: %s", exc)

    db_snapshot = await _read_latest_lm_rei_from_db(db)
    if db_snapshot is not None:
        result = {**db_snapshot, "source": "db_cache"}
        await _upsert_lm_rei_snapshot(db, result)
        _MEM_CACHE["data"] = result
        _MEM_CACHE["expires_at"] = now + 30.0
        return result

    fallback = _fallback_payload()
    _MEM_CACHE["data"] = fallback
    _MEM_CACHE["expires_at"] = now + 30.0
    return fallback


def _extract_lm_rei_chart_points(payload: dict[str, Any]) -> tuple[int, int] | None:
    lm_rei = payload.get("lm_rei") if isinstance(payload, dict) else None
    if not isinstance(lm_rei, dict):
        return None
    items = lm_rei.get("items")
    if not isinstance(items, list):
        return None
    by_code = {
        str(item.get("code") or "").upper(): item
        for item in items
        if isinstance(item, dict)
    }
    lmb1 = by_code.get("LMB-1")
    lmk20 = by_code.get("LMK-20")
    if not lmb1:
        return None
    jual = int(lmb1.get("price") or 0)
    if jual <= 0:
        return None
    buyback_raw = lmb1.get("buyback_price")
    if isinstance(buyback_raw, (int, float)) and int(buyback_raw) > 0:
        beli = int(buyback_raw)
    elif lmk20 and int(lmk20.get("price") or 0) > 0:
        beli = round(int(lmk20["price"]) / 20)
    else:
        beli = jual
    return jual, beli


async def get_lm_rei_chart_history(
    db: AsyncSession,
    *,
    days: int = 7,
    today_prices: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    today = _today_business_date()
    today_iso = today.isoformat()
    if today_prices is None:
        today_prices = await get_lm_rei_prices(db=db)

    rows = (
        await db.execute(
            select(GoldPriceSnapshot)
            .order_by(GoldPriceSnapshot.price_date.desc())
            .limit(max(1, min(days, 30)))
        )
    ).scalars().all()

    history: list[dict[str, Any]] = []
    for row in reversed(rows):
        pair = _extract_lm_rei_chart_points(row.payload or {})
        if pair is None:
            continue
        jual, beli = pair
        history.append(
            {
                "date": row.price_date.isoformat(),
                "jual": jual,
                "beli": beli,
            }
        )

    # Always align "Hari ini" in the chart with the exact live national LM REI prices
    # shown in the TV table below the video so chart and table never diverge.
    live_pair = _extract_lm_rei_chart_points({"lm_rei": today_prices}) if isinstance(today_prices, dict) else None
    if live_pair is not None:
        jual_live, beli_live = live_pair
        existing_today = next((item for item in history if item["date"] == today_iso), None)
        if existing_today is not None:
            existing_today["jual"] = jual_live
            existing_today["beli"] = beli_live
        else:
            history.append({"date": today_iso, "jual": jual_live, "beli": beli_live})
            max_days = max(1, min(days, 30))
            if len(history) > max_days:
                history = history[-max_days:]

    return history
