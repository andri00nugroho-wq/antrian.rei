from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from ...database import get_db
from ...schemas import GoldPriceHistoryPoint, GoldPriceRead, LmReiPriceListRead
from ...services.branch_service import get_branch
from ...services.gold_price_service import get_gold_prices
from ...services.lm_rei_prices import get_lm_rei_chart_history, get_lm_rei_prices

router = APIRouter(prefix="/prices", tags=["Harga Emas"])


@router.get("", response_model=GoldPriceRead)
async def gold_prices(
    response: Response,
    branch: str | None = Query(default=None, min_length=2, max_length=24),
    all_regions: bool = Query(default=False),
    db: AsyncSession = Depends(get_db),
):
    response.headers["Cache-Control"] = "public, max-age=30, s-maxage=300, stale-while-revalidate=60"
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
    return GoldPriceRead.model_validate(data)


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
