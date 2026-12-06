import time

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from ...database import get_db
from ...schemas import GoldPriceHistoryPoint, GoldPriceRead, LmReiPriceListRead
from ...services.branch_service import get_branch
from ...services.gold_price_service import get_gold_prices
from ...services.lm_rei_prices import get_lm_rei_chart_history, get_lm_rei_prices
from ...services.realtime import hub

router = APIRouter(prefix="/prices", tags=["Harga Emas"])

_PRICES_CACHE_TTL_SECONDS = 30
_PRICES_CACHE_CONTROL = "public, max-age=30, s-maxage=300, stale-while-revalidate=60"
_local_prices_json_cache: dict[str, tuple[float, str]] = {}


@router.get("", response_model=GoldPriceRead)
async def gold_prices(
    response: Response,
    branch: str | None = Query(default=None, min_length=2, max_length=24),
    all_regions: bool = Query(default=False),
    db: AsyncSession = Depends(get_db),
):
    cache_id = "all" if (all_regions and not branch) else (branch or "PUSAT").strip().upper()
    now_mono = time.monotonic()
    local_hit = _local_prices_json_cache.get(cache_id)
    if local_hit and local_hit[0] > now_mono:
        return Response(
            content=local_hit[1],
            media_type="application/json",
            headers={"Cache-Control": _PRICES_CACHE_CONTROL},
        )

    redis_key = f"antrian:cache:prices:{cache_id}"
    redis_client = hub.redis
    if redis_client is not None:
        try:
            cached_json = await redis_client.get(redis_key)
            if cached_json:
                if isinstance(cached_json, bytes):
                    cached_json = cached_json.decode("utf-8")
                _local_prices_json_cache[cache_id] = (now_mono + _PRICES_CACHE_TTL_SECONDS, cached_json)
                return Response(
                    content=cached_json,
                    media_type="application/json",
                    headers={"Cache-Control": _PRICES_CACHE_CONTROL},
                )
        except Exception:
            pass

    if all_regions and not branch:
        data = await get_gold_prices(db=db)
    else:
        branch_data = await get_branch(db, branch, active_only=True)
        data = await get_gold_prices(
            karat_region=branch_data.gold_karat_region,
            buyback_region=branch_data.gold_buyback_region,
            db=db,
        )
    if data is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Harga emas sementara tidak tersedia. Silakan coba beberapa saat lagi.",
        )
    payload_json = GoldPriceRead.model_validate(data).model_dump_json()
    _local_prices_json_cache[cache_id] = (now_mono + _PRICES_CACHE_TTL_SECONDS, payload_json)
    if redis_client is not None:
        try:
            await redis_client.setex(redis_key, _PRICES_CACHE_TTL_SECONDS, payload_json)
        except Exception:
            pass
    return Response(
        content=payload_json,
        media_type="application/json",
        headers={"Cache-Control": _PRICES_CACHE_CONTROL},
    )


@router.get("/history", response_model=list[GoldPriceHistoryPoint])
async def gold_price_history(
    response: Response,
    branch: str | None = Query(default=None, min_length=2, max_length=24),
    days: int = Query(default=7, ge=1, le=30),
    db: AsyncSession = Depends(get_db),
):
    response.headers["Cache-Control"] = "public, max-age=30, s-maxage=300, stale-while-revalidate=60"
    await get_branch(db, branch, active_only=True)
    return await get_lm_rei_chart_history(db, days=days)


@router.get("/lm-rei", response_model=LmReiPriceListRead)
async def lm_rei_prices(
    response: Response,
    refresh: bool = Query(default=False),
):
    response.headers["Cache-Control"] = "public, max-age=30, s-maxage=120, stale-while-revalidate=60"
    data = await get_lm_rei_prices(force_refresh=refresh)
    return LmReiPriceListRead.model_validate(data)
