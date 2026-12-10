from fastapi import APIRouter, Depends, Response
from pydantic import TypeAdapter
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ...database import get_db
from ...models import Branch
from ...schemas import PublicBranchRead
from ...services.realtime import hub
from ...services.rei_branches import fetch_rei_branches_cached

router = APIRouter(prefix="/public", tags=["Public"])
_PUBLIC_BRANCH_LIST_ADAPTER = TypeAdapter(list[PublicBranchRead])


@router.get("/branches", response_model=list[PublicBranchRead])
async def list_public_branches(response: Response, db: AsyncSession = Depends(get_db)):
    response.headers["Cache-Control"] = "public, max-age=30, stale-while-revalidate=60"
    cache_key = "antrian:cache:public:branches"
    redis_client = hub.redis
    if redis_client is not None:
        try:
            cached = await redis_client.get(cache_key)
            if cached:
                return _PUBLIC_BRANCH_LIST_ADAPTER.validate_json(cached)
        except Exception:
            pass
    result = await db.execute(select(Branch).where(Branch.active).order_by(Branch.name))
    branches = result.scalars().all()
    rei_branches = await fetch_rei_branches_cached()
    by_code = {item.code.upper(): item for item in rei_branches}
    by_name = {item.name.casefold(): item for item in rei_branches}
    items: list[PublicBranchRead] = []
    for branch in branches:
        meta = by_code.get(branch.code.upper()) or by_name.get(branch.name.casefold())
        items.append(
            PublicBranchRead(
                id=branch.id,
                code=branch.code,
                name=branch.name,
                active=branch.active,
                address=meta.address if meta else None,
                city=meta.city if meta else None,
                province=meta.province if meta else None,
                hours=meta.hours if meta else None,
                map_link=meta.map_link if meta else None,
                latitude=meta.latitude if meta else None,
                longitude=meta.longitude if meta else None,
            )
        )
    if redis_client is not None:
        try:
            await redis_client.setex(cache_key, 60, _PUBLIC_BRANCH_LIST_ADAPTER.dump_json(items))
        except Exception:
            pass
    return items
