import asyncio
import logging
import re
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import get_settings
from ..database import SessionLocal
from ..models import GoldPriceSnapshot
from ..schemas import GoldPriceRead

logger = logging.getLogger("antrian.gold_price")

API_URL = "https://api-harga.rajaemasindonesia.co.id/harga"
KARAT_REGIONS = frozenset(
    {"jawa", "bali-sumatera-lombok-bangka", "kalimantan-sulawesi-indonesia-timur", "batam"}
)
BUYBACK_REGIONS = frozenset({"jawa", "sumatera-bali", "kalimantan-sulawesi-lombok", "batam"})
CACHE_TTL = timedelta(minutes=5)
STALE_TTL = timedelta(days=7)
REQUEST_TIMEOUT = httpx.Timeout(8.0, connect=3.0)


@dataclass
class PriceCache:
    data: dict
    fetched_at: datetime


_cache: PriceCache | None = None
_lock = asyncio.Lock()


def _today_business_date() -> date:
    return datetime.now(ZoneInfo(get_settings().business_timezone)).date()


def _parse_source_updated_at(raw: object) -> datetime | None:
    if isinstance(raw, datetime):
        return raw if raw.tzinfo else raw.replace(tzinfo=UTC)
    if isinstance(raw, str) and raw.strip():
        try:
            dt = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
            return dt if dt.tzinfo else dt.replace(tzinfo=UTC)
        except ValueError:
            return None
    return None


def _cached_data() -> dict | None:
    if _cache and datetime.now(UTC) - _cache.fetched_at < CACHE_TTL:
        return _cache.data
    return None


def _stale_data() -> dict | None:
    if _cache and datetime.now(UTC) - _cache.fetched_at < STALE_TTL:
        return _cache.data
    return None


async def _save_snapshot(data: dict, *, db: AsyncSession | None = None) -> None:
    price_date = _today_business_date()
    source_updated = _parse_source_updated_at(data.get("diperbarui"))

    async def _upsert(session: AsyncSession) -> None:
        existing = await session.scalar(
            select(GoldPriceSnapshot).where(GoldPriceSnapshot.price_date == price_date)
        )
        if existing:
            prev_payload = existing.payload if isinstance(existing.payload, dict) else {}
            merged = dict(data)
            if isinstance(prev_payload.get("lm_rei"), dict):
                merged["lm_rei"] = prev_payload["lm_rei"]
            existing.payload = merged
            existing.source_updated_at = source_updated
        else:
            session.add(
                GoldPriceSnapshot(
                    price_date=price_date,
                    source_updated_at=source_updated,
                    payload=data,
                )
            )
        await session.flush()

    try:
        if db is not None:
            await _upsert(db)
        else:
            async with SessionLocal() as own_db:
                await _upsert(own_db)
                await own_db.commit()
    except Exception as exc:
        logger.warning("Gagal menyimpan snapshot harga emas ke DB: %s", exc)


async def _load_latest_snapshot_from_db(db: AsyncSession | None = None) -> dict | None:
    async def _fetch(session: AsyncSession) -> dict | None:
        row = await session.scalar(
            select(GoldPriceSnapshot)
            .order_by(GoldPriceSnapshot.price_date.desc())
            .limit(1)
        )
        return row.payload if row and isinstance(row.payload, dict) else None

    try:
        if db is not None:
            return await _fetch(db)
        async with SessionLocal() as own_db:
            return await _fetch(own_db)
    except Exception as exc:
        logger.warning("Gagal membaca snapshot harga emas dari DB: %s", exc)
        return None


def infer_branch_gold_regions(code: str | None, name: str | None) -> tuple[str, str]:
    """Infer (gold_karat_region, gold_buyback_region) from branch code and name."""
    haystack = f" {(code or '').upper()} {(name or '').upper()} "

    def _has_word(*words: str) -> bool:
        return any(re.search(rf"(?<![A-Z0-9]){re.escape(w)}(?![A-Z0-9])", haystack) for w in words)

    if _has_word("BATAM"):
        return "batam", "batam"
    if _has_word("LOMBOK", "MATARAM"):
        return "bali-sumatera-lombok-bangka", "kalimantan-sulawesi-lombok"
    if not _has_word("BANDUNG") and "BUAH BATU" not in haystack and _has_word(
        "BALI",
        "DENPASAR",
        "SUMATERA",
        "SUMATRA",
        "ACEH",
        "MEDAN",
        "BINJAI",
        "PADANG",
        "PEKANBARU",
        "RIAU",
        "JAMBI",
        "PALEMBANG",
        "LUBUK",
        "BENGKULU",
        "LAMPUNG",
        "BANGKA",
        "BELITUNG",
    ):
        return "bali-sumatera-lombok-bangka", "sumatera-bali"
    if _has_word(
        "KALIMANTAN",
        "BANJARMASIN",
        "BALIKPAPAN",
        "SAMARINDA",
        "PALANGKA",
        "PONTIANAK",
        "TARAKAN",
        "SULAWESI",
        "MAKASSAR",
        "PALU",
        "SULTENG",
        "GORONTALO",
        "KENDARI",
        "MANADO",
        "AMBON",
        "MALUKU",
        "PAPUA",
        "JAYAPURA",
        "SORONG",
        "KUPANG",
        "TERNATE",
    ):
        return "kalimantan-sulawesi-indonesia-timur", "kalimantan-sulawesi-lombok"
    return "jawa", "jawa"


def filter_gold_prices(
    data: dict,
    *,
    karat_region: str | None = None,
    buyback_region: str | None = None,
) -> dict:
    selected = {"karat": karat_region, "kami-beli": buyback_region}
    tables = {}
    for table_id, table in data["tabel"].items():
        region_id = selected.get(table_id)
        wilayah = table["wilayah"] if region_id is None else [item for item in table["wilayah"] if item["id"] == region_id]
        tables[table_id] = {**table, "wilayah": wilayah}
    return {**data, "tabel": tables}


async def get_gold_prices(
    *,
    karat_region: str | None = None,
    buyback_region: str | None = None,
    db: AsyncSession | None = None,
) -> dict | None:
    global _cache

    def select_regions(data: dict | None) -> dict | None:
        if data is None or (karat_region is None and buyback_region is None):
            return data
        return filter_gold_prices(data, karat_region=karat_region, buyback_region=buyback_region)

    cached = select_regions(_cached_data())
    if cached is not None:
        return cached
    async with _lock:
        cached = select_regions(_cached_data())
        if cached is not None:
            return cached
        try:
            async with httpx.AsyncClient(
                timeout=REQUEST_TIMEOUT,
                follow_redirects=True,
                trust_env=False,
                headers={
                    "Accept": "application/json",
                    "User-Agent": "AntrianREI/1.0 (+https://rajaemasindonesia.co.id)",
                },
            ) as client:
                response = await client.get(API_URL)
                response.raise_for_status()
                validated = GoldPriceRead.model_validate(response.json())
            if not any(table.wilayah for table in validated.tabel.values()):
                fallback = _stale_data() or await _load_latest_snapshot_from_db(db)
                return select_regions(fallback)
            data = validated.model_dump(mode="json")
        except (httpx.HTTPError, httpx.InvalidURL, ValueError, TypeError):
            fallback = _stale_data() or await _load_latest_snapshot_from_db(db)
            return select_regions(fallback)
        _cache = PriceCache(data=data, fetched_at=datetime.now(UTC))
        await _save_snapshot(data, db=db)
        return select_regions(data)


def _find_region_price(rows: list[dict], keywords: tuple[str, ...]) -> int | None:
    for kw in keywords:
        for row in rows:
            produk = str(row.get("produk") or "").upper()
            if kw in produk and isinstance(row.get("harga"), (int, float)):
                return int(row["harga"])
    return None


def _extract_chart_points(
    payload: dict,
    *,
    buyback_region: str | None = None,
    karat_region: str | None = None,
) -> tuple[int, int] | None:
    tables = payload.get("tabel") if isinstance(payload, dict) else None
    if not isinstance(tables, dict):
        return None

    buyback_tbl = tables.get("kami-beli") or {}
    buyback_regions = buyback_tbl.get("wilayah") or []
    selected_buyback = next(
        (w for w in buyback_regions if not buyback_region or w.get("id") == buyback_region),
        buyback_regions[0] if buyback_regions else None,
    )
    buyback_rows = selected_buyback.get("harga") or [] if isinstance(selected_buyback, dict) else []

    karat_tbl = tables.get("karat") or {}
    karat_regions = karat_tbl.get("wilayah") or []
    selected_karat = next(
        (w for w in karat_regions if not karat_region or w.get("id") == karat_region),
        karat_regions[0] if karat_regions else None,
    )
    karat_rows = selected_karat.get("harga") or [] if isinstance(selected_karat, dict) else []

    jual = _find_region_price(buyback_rows, ("LM ANTAM BARU",)) or _find_region_price(karat_rows, ("K24*",))
    beli = _find_region_price(buyback_rows, ("LM ANTAM LAMA",)) or _find_region_price(karat_rows, ("K24 (99.5%)",))
    if jual is None or beli is None:
        return None
    return jual, beli


async def get_gold_price_history(
    db: AsyncSession,
    *,
    buyback_region: str | None = None,
    karat_region: str | None = None,
    days: int = 7,
) -> list[dict]:
    today = _today_business_date()
    today_exists = await db.scalar(
        select(GoldPriceSnapshot.id).where(GoldPriceSnapshot.price_date == today)
    )
    if not today_exists:
        await get_gold_prices(db=db)

    rows = (
        await db.execute(
            select(GoldPriceSnapshot)
            .order_by(GoldPriceSnapshot.price_date.desc())
            .limit(max(1, min(days, 30)))
        )
    ).scalars().all()

    history: list[dict] = []
    for row in reversed(rows):
        pair = _extract_chart_points(
            row.payload,
            buyback_region=buyback_region,
            karat_region=karat_region,
        )
        if pair is None:
            continue
        jual, beli = pair
        history.append({"date": row.price_date.isoformat(), "jual": jual, "beli": beli})
    return history
