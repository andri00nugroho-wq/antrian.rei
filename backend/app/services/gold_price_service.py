import asyncio
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import httpx

from ..schemas import GoldPriceRead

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


def _cached_data() -> dict | None:
    if _cache and datetime.now(UTC) - _cache.fetched_at < CACHE_TTL:
        return _cache.data
    return None


def _stale_data() -> dict | None:
    if _cache and datetime.now(UTC) - _cache.fetched_at < STALE_TTL:
        return _cache.data
    return None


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
                return select_regions(_stale_data())
            data = validated.model_dump(mode="json")
        except (httpx.HTTPError, httpx.InvalidURL, ValueError, TypeError):
            return select_regions(_stale_data())
        _cache = PriceCache(data=data, fetched_at=datetime.now(UTC))
        return select_regions(data)
