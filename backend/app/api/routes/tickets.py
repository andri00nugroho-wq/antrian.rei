
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ...database import get_db
from ...models import Ticket, TicketStatus, User
from ...schemas import (
    ActionResponse,
    BackupTicketCreate,
    SurveyCreate,
    TicketDetail,
    TicketRatingInfoRead,
    TicketRead,
)
from ...security import get_counter_user
from ...services.activity_service import record_ticket_activity
from ...services.jobs import enqueue_branch_counter_updates, enqueue_realtime_event
from ...services.queue_service import (
    create_ticket,
    expire_ticket_if_needed,
    get_ticket_by_token,
    is_ticket_expired,
    queue_metrics,
)
from ...state_machine import transition, utcnow
from .counters import cancel_service, finish, recall, skip, start

router = APIRouter(prefix="/tickets", tags=["Tickets"])
router.add_api_route("/{ticket_id}/recall", recall, methods=["POST"], response_model=ActionResponse)
router.add_api_route("/{ticket_id}/skip", skip, methods=["POST"], response_model=ActionResponse)
router.add_api_route("/{ticket_id}/start", start, methods=["POST"], response_model=ActionResponse)
router.add_api_route("/{ticket_id}/finish", finish, methods=["POST"], response_model=ActionResponse)
router.add_api_route("/{ticket_id}/cancel-service", cancel_service, methods=["POST"], response_model=ActionResponse)


@router.get("/{token}", response_model=TicketDetail)
async def ticket_status(token: str, db: AsyncSession = Depends(get_db)):
    ticket = await get_ticket_by_token(db, token)
    if await expire_ticket_if_needed(db, ticket):
        await db.commit()
    if is_ticket_expired(ticket):
        if ticket.status == TicketStatus.COMPLETED:
            detail = "Link tracking sudah hangus karena transaksi atau layanan Anda telah selesai."
        elif ticket.status == TicketStatus.SKIPPED:
            detail = "Link tracking sudah hangus karena nomor antrian Anda telah dilewati."
        elif ticket.status == TicketStatus.CANCELLED and ticket.transaction_outcome != "expired":
            detail = "Link tracking sudah hangus karena tiket antrian telah dibatalkan."
        else:
            detail = "Tiket Anda sudah kedaluwarsa (melebihi batas 15 menit setelah panggilan ke-3). Silakan ambil nomor antrian baru dari awal."
        raise HTTPException(
            status_code=status.HTTP_410_GONE,
            detail=detail,
        )
    position, estimate, waiting = await queue_metrics(db, ticket)
    current_serving_result = await db.execute(
        select(Ticket.ticket_code)
        .where(
            Ticket.branch_id == ticket.branch_id,
            Ticket.ticket_date == ticket.ticket_date,
            Ticket.service_id == ticket.service_id,
            Ticket.status.in_([TicketStatus.CALLED, TicketStatus.SERVING]),
        )
        .order_by(Ticket.called_at.desc().nullslast(), Ticket.started_at.desc().nullslast(), Ticket.id.desc())
        .limit(1)
    )
    current_serving_code = current_serving_result.scalar_one_or_none()
    detail = TicketDetail.model_validate(ticket)
    detail.position = position
    detail.estimate_minutes = estimate
    detail.waiting_count = waiting
    detail.branch_name = ticket.branch.name if ticket.branch else None
    detail.current_serving_code = current_serving_code
    return detail


@router.post("/backup", response_model=TicketRead, status_code=status.HTTP_201_CREATED)
async def backup_ticket(payload: BackupTicketCreate, user: User = Depends(get_counter_user), db: AsyncSession = Depends(get_db)):
    ticket = await create_ticket(
        db,
        payload.service_id,
        customer_name=payload.customer_name,
        phone=payload.phone,
        source="backup",
        branch_id=user.branch_id,
        actor=user,
    )
    await enqueue_realtime_event(
        db,
        f"queue.{ticket.branch.code}.{ticket.service.code}",
        "queue.updated",
        {"ticket_code": ticket.ticket_code},
        branch_id=ticket.branch_id,
    )
    await enqueue_realtime_event(
        db,
        f"display.{ticket.branch.code}",
        "display.updated",
        {"ticket_code": ticket.ticket_code, "status": ticket.status.value},
        branch_id=ticket.branch_id,
    )
    await enqueue_branch_counter_updates(
        db,
        ticket.branch_id,
        {"ticket_code": ticket.ticket_code, "status": ticket.status.value},
    )
    await db.commit()
    await db.refresh(ticket, ["branch", "service"])
    return ticket


@router.post("/{token}/cancel", response_model=ActionResponse)
async def cancel_ticket(token: str, db: AsyncSession = Depends(get_db)):
    ticket = await get_ticket_by_token(db, token, for_update=True)
    if ticket.status != TicketStatus.WAITING:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Hanya tiket yang masih menunggu dapat dibatalkan")
    transition(ticket, TicketStatus.CANCELLED, at=utcnow())
    await record_ticket_activity(
        db,
        ticket,
        actor=None,
        actor_name="Pelanggan",
        action="ticket.cancelled",
        summary=f"Tiket {ticket.ticket_code} dibatalkan pelanggan",
    )
    await enqueue_realtime_event(
        db,
        f"ticket.{ticket.token}",
        "ticket.status",
        {"status": TicketStatus.CANCELLED.value},
        branch_id=ticket.branch_id,
    )
    await enqueue_realtime_event(
        db,
        f"queue.{ticket.branch.code}.{ticket.service.code}",
        "queue.updated",
        {"cancelled": ticket.ticket_code},
        branch_id=ticket.branch_id,
    )
    await enqueue_realtime_event(
        db,
        f"display.{ticket.branch.code}",
        "display.updated",
        {"ticket_code": ticket.ticket_code, "status": ticket.status.value},
        branch_id=ticket.branch_id,
    )
    await enqueue_branch_counter_updates(
        db,
        ticket.branch_id,
        {"ticket_code": ticket.ticket_code, "status": ticket.status.value},
    )
    await db.commit()
    return ActionResponse(ticket=TicketRead.model_validate(ticket), message="Tiket berhasil dibatalkan")


@router.get("/{token}/rating", response_model=TicketRatingInfoRead)
async def ticket_rating_info(token: str, db: AsyncSession = Depends(get_db)):
    ticket = await get_ticket_by_token(db, token)
    if ticket.status != TicketStatus.COMPLETED:
        if ticket.status in {TicketStatus.SKIPPED, TicketStatus.CANCELLED} or is_ticket_expired(ticket):
            raise HTTPException(
                status_code=status.HTTP_410_GONE,
                detail="Tautan penilaian tidak tersedia karena nomor antrian telah dilewati atau dibatalkan.",
            )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Halaman penilaian hanya tersedia setelah pelayanan selesai.",
        )
    staff_name = None
    if ticket.served_by is not None:
        staff_name = await db.scalar(select(User.name).where(User.id == ticket.served_by))
    return TicketRatingInfoRead(
        ticket_code=ticket.ticket_code,
        status=ticket.status,
        branch_name=ticket.branch.name if ticket.branch else "-",
        service_name=ticket.service.name if ticket.service else "-",
        counter_name=ticket.counter.name if ticket.counter else None,
        staff_name=staff_name,
        completed_at=ticket.completed_at,
        satisfaction_rating=ticket.satisfaction_rating,
        satisfaction_comment=ticket.satisfaction_comment,
    )


@router.post("/{token}/survey", response_model=TicketRead)
async def submit_survey(token: str, payload: SurveyCreate, db: AsyncSession = Depends(get_db)):
    ticket = await get_ticket_by_token(db, token, for_update=True)
    if ticket.status != TicketStatus.COMPLETED:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Penilaian tersedia setelah layanan selesai")
    if ticket.satisfaction_rating is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Penilaian sudah pernah dikirim")
    ticket.satisfaction_rating = payload.rating
    ticket.satisfaction_comment = payload.comment
    await record_ticket_activity(
        db,
        ticket,
        actor=None,
        actor_name="Pelanggan",
        action="ticket.surveyed",
        summary=f"Penilaian untuk tiket {ticket.ticket_code} dikirim",
        metadata={"rating": payload.rating},
    )
    await db.commit()
    return TicketRead.model_validate(ticket)
