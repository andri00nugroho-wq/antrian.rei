import json
from datetime import time, timedelta

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import TypeAdapter
from sqlalchemy import func, select
from sqlalchemy import text as sql_text
from sqlalchemy.ext.asyncio import AsyncSession

from ...database import get_db
from ...models import Booking, BookingStatus, Branch
from ...schemas import BookingCreate, BookingRead, PublicBranchRead
from ...services.activity_service import record_activity
from ...services.branch_service import get_branch
from ...services.queue_service import business_today, enqueue_message, get_active_service
from ...services.realtime import hub
from ...services.rei_branches import fetch_rei_branches_cached
from ...services.settings_service import get_setting, get_settings_map, render_template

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


@router.post("/bookings", response_model=BookingRead, status_code=status.HTTP_201_CREATED)
async def create_booking(payload: BookingCreate, db: AsyncSession = Depends(get_db)):
    branch = await get_branch(db, payload.branch_code, active_only=True)
    await get_active_service(db, payload.service_id, branch_id=branch.id)
    today = business_today()
    if payload.booking_date < today or payload.booking_date > today + timedelta(days=30):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Tanggal booking harus dalam 30 hari ke depan")
    settings = await get_settings_map(db, branch_id=branch.id)
    opening = time.fromisoformat(settings["opening_time"])
    closing = time.fromisoformat(settings["closing_time"])
    if not opening <= payload.booking_time < closing:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Jam booking di luar jam operasional")
    capacity = int(await get_setting(db, "booking_slot_capacity", 10, branch_id=branch.id))
    if db.bind.dialect.name == "postgresql":
        # Serialize submissions from the same number on the same day. This
        # makes the one-active-booking rule safe even when requests race.
        phone_lock_key = f"booking-phone:{branch.id}:{payload.booking_date}:{payload.phone}"
        await db.execute(sql_text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": phone_lock_key})
        lock_key = f"booking:{branch.id}:{payload.service_id}:{payload.booking_date}:{payload.booking_time}"
        await db.execute(sql_text("SELECT pg_advisory_xact_lock(hashtext(:key))"), {"key": lock_key})
    existing = await db.execute(
        select(Booking.id)
        .where(
            Booking.branch_id == branch.id,
            Booking.phone == payload.phone,
            Booking.booking_date == payload.booking_date,
            Booking.status.in_([BookingStatus.SCHEDULED, BookingStatus.CONFIRMED]),
        )
        .limit(1)
    )
    if existing.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Nomor ini sudah memiliki booking aktif pada tanggal tersebut. Hubungi cabang untuk mengubah jadwal.",
        )
    result = await db.execute(
        select(func.count())
        .select_from(Booking)
        .where(
            Booking.branch_id == branch.id,
            Booking.service_id == payload.service_id,
            Booking.booking_date == payload.booking_date,
            Booking.booking_time == payload.booking_time,
            Booking.status.in_([BookingStatus.SCHEDULED, BookingStatus.CONFIRMED]),
        )
    )
    if int(result.scalar_one()) >= capacity:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Slot booking sudah penuh")
    booking_values = payload.model_dump(exclude={"branch_code"})
    booking = Booking(**booking_values, branch_id=branch.id, status=BookingStatus.SCHEDULED)
    db.add(booking)
    await db.flush()
    await db.refresh(booking, ["service"])
    text = render_template(
        settings["wa_templates"]["booking"],
        {
            "layanan": booking.service.name,
            "tanggal": booking.booking_date.strftime("%d/%m/%Y"),
            "jam": booking.booking_time.strftime("%H:%M"),
            "kode": str(booking.id)[:8].upper(),
        },
    )
    await enqueue_message(
        db,
        branch_id=branch.id,
        phone=booking.phone,
        text=text,
        kind="booking",
        unique_key=f"booking:{booking.id}",
    )
    await record_activity(
        db,
        actor=None,
        actor_name="Pelanggan",
        branch_id=branch.id,
        action="booking.created",
        entity_type="booking",
        entity_id=booking.id,
        summary=f"Booking {str(booking.id)[:8].upper()} dibuat untuk {booking.service.code}",
        metadata={
            "service_code": booking.service.code,
            "booking_date": booking.booking_date.isoformat(),
            "booking_time": booking.booking_time.strftime("%H:%M"),
        },
    )
    await db.commit()
    return booking
