from .common import *
from .common import _delete_tickets_by_ids

async def _build_global_ticket_filters(
    db: AsyncSession,
    *,
    branch_id: uuid.UUID | None = None,
    ticket_date: date | None = None,
    ticket_status: TicketStatus | None = None,
    service_id: uuid.UUID | None = None,
    service_code: str | None = None,
    search: str | None = None,
) -> list[Any]:
    filters: list[Any] = []
    if branch_id:
        branch = await db.get(Branch, branch_id)
        if not branch:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
        filters.append(Ticket.branch_id == branch_id)
    if ticket_date:
        filters.append(Ticket.ticket_date == ticket_date)
    if ticket_status:
        filters.append(Ticket.status == ticket_status)
    if service_id:
        service_query = select(Service.id).where(Service.id == service_id)
        if branch_id:
            service_query = service_query.where(Service.branch_id == branch_id)
        if not await db.scalar(service_query):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Layanan tidak ditemukan")
        filters.append(Ticket.service_id == service_id)
    if service_code:
        filters.append(Ticket.service.has(Service.code == service_code.strip().upper()))
    if search and search.strip():
        term = f"%{search.strip()}%"
        filters.append(
            or_(
                Ticket.ticket_code.ilike(term),
                Ticket.customer_name.ilike(term),
                Ticket.phone.ilike(term),
            )
        )
    return filters


@router.get("/tickets", response_model=GlobalTicketListResponse)
async def list_global_tickets(
    branch_id: uuid.UUID | None = None,
    ticket_date: date | None = Query(default=None, alias="date"),
    ticket_status: TicketStatus | None = Query(default=None, alias="status"),
    service_id: uuid.UUID | None = None,
    service_code: str | None = Query(default=None, min_length=1, max_length=8),
    search: str | None = Query(default=None, max_length=120),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    query = select(Ticket).options(
        selectinload(Ticket.branch),
        selectinload(Ticket.service),
        selectinload(Ticket.counter).selectinload(Counter.service),
    )
    count_query = select(func.count()).select_from(Ticket)
    filters = await _build_global_ticket_filters(
        db,
        branch_id=branch_id,
        ticket_date=ticket_date,
        ticket_status=ticket_status,
        service_id=service_id,
        service_code=service_code,
        search=search,
    )
    if filters:
        query = query.where(*filters)
        count_query = count_query.where(*filters)
    total = int(await db.scalar(count_query) or 0)
    result = await db.execute(
        query.order_by(Ticket.created_at.desc(), Ticket.id.desc()).limit(limit).offset(offset)
    )
    items = [GlobalTicketRead.model_validate(ticket) for ticket in result.scalars().all()]
    return GlobalTicketListResponse(items=items, total=total)


@router.get("/tickets/{ticket_id}", response_model=GlobalTicketDetail)
async def get_global_ticket(
    ticket_id: uuid.UUID,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(Ticket)
        .options(
            selectinload(Ticket.branch),
            selectinload(Ticket.service),
            selectinload(Ticket.counter).selectinload(Counter.service),
        )
        .where(Ticket.id == ticket_id)
    )
    ticket = result.scalar_one_or_none()
    if not ticket:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tiket tidak ditemukan")
    activity_result = await db.execute(
        select(ActivityLog)
        .options(selectinload(ActivityLog.branch))
        .where(ActivityLog.entity_type == "ticket", ActivityLog.entity_id == str(ticket.id))
        .order_by(ActivityLog.created_at.desc(), ActivityLog.id.desc())
        .limit(100)
    )
    detail = GlobalTicketDetail.model_validate(ticket)
    detail.activities = [ActivityLogRead.model_validate(log) for log in activity_result.scalars().all()]
    return detail


@router.post("/tickets/bulk-delete", response_model=BulkDeleteTicketsResponse)
async def bulk_delete_global_tickets(
    payload: BulkDeleteTicketsRequest,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    if not payload.delete_all and not payload.ticket_ids:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Pilih minimal satu data antrian atau gunakan hapus semua.",
        )

    if payload.delete_all:
        filters = await _build_global_ticket_filters(
            db,
            branch_id=payload.branch_id,
            ticket_date=payload.ticket_date,
            ticket_status=payload.status,
            service_id=payload.service_id,
            service_code=payload.service_code,
            search=payload.search,
        )
        id_query = select(Ticket.id)
        if filters:
            id_query = id_query.where(*filters)
        ticket_ids = list((await db.scalars(id_query)).all())
    else:
        unique_ids = list(dict.fromkeys(payload.ticket_ids))
        ticket_ids = list((await db.scalars(select(Ticket.id).where(Ticket.id.in_(unique_ids)))).all())

    deleted_count = await _delete_tickets_by_ids(db, ticket_ids)
    if deleted_count > 0:
        await record_activity(
            db,
            actor=current_user,
            branch_id=payload.branch_id,
            action="superadmin.tickets.bulk_deleted",
            entity_type="ticket",
            entity_id=None,
            summary=f"Menghapus {deleted_count} data antrian pelanggan ({'semua sesuai filter' if payload.delete_all else 'terpilih'})",
            metadata={
                "deleted_count": deleted_count,
                "delete_all": payload.delete_all,
                "branch_id": str(payload.branch_id) if payload.branch_id else None,
            },
        )
    await db.commit()
    return BulkDeleteTicketsResponse(deleted_count=deleted_count)


@router.delete("/tickets/{ticket_id}", response_model=BulkDeleteTicketsResponse)
async def delete_global_ticket(
    ticket_id: uuid.UUID,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    ticket = await db.get(Ticket, ticket_id)
    if not ticket:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Tiket tidak ditemukan")

    ticket_code = ticket.ticket_code
    branch_id = ticket.branch_id
    customer_name = ticket.customer_name
    deleted_count = await _delete_tickets_by_ids(db, [ticket.id])
    await record_activity(
        db,
        actor=current_user,
        branch_id=branch_id,
        action="superadmin.ticket.deleted",
        entity_type="ticket",
        entity_id=str(ticket_id),
        summary=f"Menghapus data antrian {ticket_code}" + (f" ({customer_name})" if customer_name else ""),
        metadata={"ticket_code": ticket_code, "customer_name": customer_name},
    )
    await db.commit()
    return BulkDeleteTicketsResponse(deleted_count=deleted_count)


@router.get("/activity", response_model=ActivityLogListResponse)
async def list_global_activity(
    branch_id: uuid.UUID | None = None,
    actor_id: uuid.UUID | None = None,
    action: str | None = Query(default=None, max_length=80),
    entity_type: str | None = Query(default=None, max_length=60),
    entity_id: str | None = Query(default=None, max_length=160),
    activity_date: date | None = Query(default=None, alias="date"),
    search: str | None = Query(default=None, max_length=120),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    query = select(ActivityLog).options(selectinload(ActivityLog.branch))
    count_query = select(func.count()).select_from(ActivityLog)
    filters = []
    if branch_id:
        branch = await db.get(Branch, branch_id)
        if not branch:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
        filters.append(ActivityLog.branch_id == branch_id)
    if actor_id:
        filters.append(ActivityLog.actor_id == actor_id)
    if action:
        filters.append(ActivityLog.action == action)
    if entity_type:
        filters.append(ActivityLog.entity_type == entity_type)
    if entity_id:
        filters.append(ActivityLog.entity_id == entity_id)
    if activity_date:
        filters.append(func.date(ActivityLog.created_at) == activity_date)
    if search and search.strip():
        term = f"%{search.strip()}%"
        filters.append(
            or_(
                ActivityLog.summary.ilike(term),
                ActivityLog.actor_name.ilike(term),
                ActivityLog.actor_email.ilike(term),
                ActivityLog.entity_id.ilike(term),
                ActivityLog.action.ilike(term),
            )
        )
    if filters:
        query = query.where(*filters)
        count_query = count_query.where(*filters)
    total = int(await db.scalar(count_query) or 0)
    result = await db.execute(
        query.order_by(ActivityLog.created_at.desc(), ActivityLog.id.desc()).limit(limit).offset(offset)
    )
    return ActivityLogListResponse(items=result.scalars().all(), total=total)


@router.get("/webhooks/dial-id", response_model=DialIdWebhookEventListResponse)
async def list_dial_id_webhook_events(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    filters = (WebhookEvent.event_type.like("dial-id.%"),)
    total = int(await db.scalar(select(func.count()).select_from(WebhookEvent).where(*filters)) or 0)
    result = await db.execute(
        select(WebhookEvent)
        .where(*filters)
        .order_by(WebhookEvent.created_at.desc(), WebhookEvent.id.desc())
        .limit(limit)
        .offset(offset)
    )
    events = result.scalars().all()
    items = []
    for event in events:
        data = event.payload.get("data")
        data = data if isinstance(data, dict) else {}
        message_id = data.get("message_id")
        customer_phone = data.get("customer_phone")
        content = data.get("content")
        items.append(
            DialIdWebhookEventRead(
                id=event.id,
                event_type=event.event_type,
                provider_event_id=event.provider_event_id,
                created_at=event.created_at,
                message_id=str(message_id)[:160] if isinstance(message_id, (str, int)) else None,
                customer_phone=str(customer_phone)[:32] if isinstance(customer_phone, (str, int)) else None,
                content=content[:500] if isinstance(content, str) else None,
            )
        )
    return DialIdWebhookEventListResponse(items=items, total=total, limit=limit, offset=offset)

