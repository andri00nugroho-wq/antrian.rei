from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from ...database import get_db
from ...schemas import GoldPriceRead
from ...services.branch_service import get_branch
from ...services.gold_price_service import get_gold_prices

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
        data = await get_gold_prices()
    else:
        branch_data = await get_branch(db, branch, active_only=True)
        data = await get_gold_prices(
            karat_region=branch_data.gold_karat_region,
            buyback_region=branch_data.gold_buyback_region,
        )
    if data is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Harga emas sementara tidak tersedia. Silakan coba beberapa saat lagi.",
        )
    return GoldPriceRead.model_validate(data)
