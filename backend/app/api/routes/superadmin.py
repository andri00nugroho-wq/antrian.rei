import hmac
import logging
import re
import secrets
import uuid
from datetime import date, datetime
from typing import Any
from urllib.parse import urlparse, urlsplit

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response, status
from sqlalchemy import and_, delete, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ...config import get_settings
from ...database import get_db
from ...models import (
    ActivityLog,
    Booking,
    Branch,
    BranchSetting,
    Counter,
    DeliveryStatus,
    Job,
    JobStatus,
    MediaAsset,
    MessageDirection,
    QrToken,
    Service,
    Setting,
    Ticket,
    TicketStatus,
    User,
    UserRole,
    WaMessage,
    WaSession,
    WebhookEvent,
)
from ...schemas import (
    ActivityLogListResponse,
    ActivityLogRead,
    BranchCreate,
    BranchListResponse,
    BranchOnboardingCreate,
    BranchOnboardingRead,
    BranchRead,
    BranchStaffSyncResponse,
    BranchTrafficDetailRead,
    BranchTrafficServiceRead,
    BranchTrafficSummaryRead,
    BranchTrafficTicketRead,
    BranchUpdate,
    BranchWhatsAppUpdate,
    BulkDeleteCustomersRequest,
    BulkDeleteTicketsRequest,
    BulkDeleteTicketsResponse,
    CustomerApiConfigRead,
    CustomerApiConfigUpdate,
    CustomerListResponse,
    CustomerRecordRead,
    DialIdWebhookEventListResponse,
    DialIdWebhookEventRead,
    GlobalTicketDetail,
    GlobalTicketListResponse,
    GlobalTicketRead,
    ReiBranchListResponse,
    ReiBranchRead,
    ServiceCreate,
    ServiceRead,
    ServiceUpdate,
    StaffDirectoryEntryRead,
    StaffDirectoryListResponse,
    StaffDirectorySyncResponse,
    SuperadminDashboardRead,
    SuperadminQueueAutomationRead,
    SuperadminQueueAutomationUpdate,
    SuperadminServiceBatchCreate,
    SuperadminServiceBatchResult,
    SuperadminTvVideoRead,
    SuperadminTvVideoUpdate,
    SuperadminWaBranchUsage,
    SuperadminWaKindCount,
    SuperadminWaOverviewResponse,
    SuperadminWaTemplatesRead,
    SuperadminWaTemplatesUpdate,
    UserCreate,
    UserRead,
    UserUpdate,
)
from ...security import hash_password, require_superadmin
from ...services.activity_service import record_activity
from ...services.whatsapp import WaGatewayError, normalize_phone
from ...services.branch_service import ensure_standard_counters, ensure_standard_services
from ...services.gold_price_service import BUYBACK_REGIONS, KARAT_REGIONS
from ...services.jobs import enqueue_realtime_event
from ...services.queue_service import business_today
from ...services.rate_limit import client_ip, enforce_rate_limit
from ...services.realtime import hub
from ...services.rei_branches import ReiBranchError, fetch_rei_branches
from ...services.secrets import decrypt_secret, encrypt_secret
from ...services.settings_service import DEFAULT_SETTINGS, get_settings_map, set_settings
from ...services.staff_directory import (
    DEFAULT_STAFF_SHEET_URL,
    StaffDirectoryError,
    ensure_staff_directory_synced,
    query_staff_directory_db,
    sync_branch_staff_from_sheet,
    sync_staff_directory_to_db,
)
from ...state_machine import utcnow

logger = logging.getLogger("antrian.superadmin")

router = APIRouter(prefix="/superadmin", tags=["SUPERADMIN"])


def branch_read(branch: Branch) -> BranchRead:
    result = BranchRead.model_validate(branch)
    result.apico_id_configured = bool(
        branch.apico_id_auth_token and branch.apico_id_wa_number and branch.apico_id_webhook_secret
    )
    return result


def validate_regions(karat_region: str, buyback_region: str) -> None:
    if karat_region not in KARAT_REGIONS or buyback_region not in BUYBACK_REGIONS:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Wilayah harga emas tidak valid")


async def validate_counter(db: AsyncSession, branch_id: uuid.UUID, counter_id: uuid.UUID | None) -> None:
    if counter_id is None:
        return
    counter = await db.scalar(select(Counter.id).where(Counter.id == counter_id, Counter.branch_id == branch_id))
    if not counter:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Loket bukan milik cabang ini")


async def ensure_superadmin_remains(db: AsyncSession, user: User, values: dict) -> None:
    if user.role == UserRole.SUPERADMIN and (
        values.get("role", user.role) != UserRole.SUPERADMIN or not values.get("active", user.active)
    ):
        remaining = await db.scalar(
            select(func.count())
            .select_from(User)
            .where(User.role == UserRole.SUPERADMIN, User.active, User.id != user.id)
        )
        if not remaining:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Minimal satu SUPERADMIN aktif harus tersisa")


async def ensure_branch_admin_remains(db: AsyncSession, user: User, values: dict) -> None:
    if user.role != UserRole.ADMIN:
        return
    resulting_role = values.get("role", user.role)
    resulting_branch = values.get("branch_id", user.branch_id)
    resulting_active = values.get("active", user.active)
    if resulting_role == UserRole.ADMIN and resulting_branch == user.branch_id and resulting_active:
        return
    remaining = await db.scalar(
        select(func.count())
        .select_from(User)
        .where(
            User.branch_id == user.branch_id,
            User.role == UserRole.ADMIN,
            User.active,
            User.id != user.id,
        )
    )
    if not remaining:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Minimal satu admin aktif harus tersisa di cabang")


def _build_branch_traffic_summary(branch: Branch, tickets: list[Ticket]) -> BranchTrafficSummaryRead:
    from ...state_machine import ensure_aware

    waiting_count = 0
    called_count = 0
    serving_count = 0
    completed_count = 0
    skipped_count = 0
    cancelled_count = 0
    wait_minutes: list[float] = []

    for ticket in tickets:
        if ticket.status == TicketStatus.WAITING:
            waiting_count += 1
        elif ticket.status == TicketStatus.CALLED:
            called_count += 1
        elif ticket.status == TicketStatus.SERVING:
            serving_count += 1
        elif ticket.status == TicketStatus.COMPLETED:
            completed_count += 1
        elif ticket.status == TicketStatus.SKIPPED:
            skipped_count += 1
        elif ticket.status == TicketStatus.CANCELLED:
            cancelled_count += 1
        ref_time = ticket.started_at or ticket.called_at
        if ref_time and ticket.queued_at:
            diff = (ensure_aware(ref_time) - ensure_aware(ticket.queued_at)).total_seconds() / 60.0
            if diff >= 0:
                wait_minutes.append(diff)

    active_queue_count = waiting_count + called_count + serving_count
    avg_wait = round(sum(wait_minutes) / len(wait_minutes), 1) if wait_minutes else None
    return BranchTrafficSummaryRead(
        branch_id=branch.id,
        branch_code=branch.code,
        branch_name=branch.name,
        active=branch.active,
        waiting_count=waiting_count,
        called_count=called_count,
        serving_count=serving_count,
        completed_count=completed_count,
        skipped_count=skipped_count,
        cancelled_count=cancelled_count,
        total_today=len(tickets),
        active_queue_count=active_queue_count,
        avg_wait_minutes=avg_wait,
    )


@router.get("/dashboard", response_model=SuperadminDashboardRead)
async def dashboard(
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    today = business_today()
    branch_rows = (await db.execute(select(Branch).order_by(Branch.name))).scalars().all()
    branches = len(branch_rows)
    active_branches = sum(1 for b in branch_rows if b.active)
    branch_admins = int(
        await db.scalar(
            select(func.count()).select_from(User).where(User.role == UserRole.ADMIN, User.active, User.branch_id.is_not(None))
        )
        or 0
    )
    staff = int(await db.scalar(select(func.count()).select_from(User).where(User.role == UserRole.STAFF, User.active)) or 0)
    today_tickets = (
        await db.execute(select(Ticket).where(Ticket.ticket_date == today))
    ).scalars().all()
    tickets_today = len(today_tickets)
    pending_jobs = int(
        await db.scalar(
            select(func.count()).select_from(Job).where(Job.status.in_([JobStatus.PENDING, JobStatus.QUEUED]))
        )
        or 0
    )
    tickets_by_branch: dict[uuid.UUID, list[Ticket]] = {}
    for ticket in today_tickets:
        tickets_by_branch.setdefault(ticket.branch_id, []).append(ticket)
    busiest = [
        _build_branch_traffic_summary(branch, tickets_by_branch.get(branch.id, []))
        for branch in branch_rows
    ]
    busiest.sort(key=lambda item: (-item.active_queue_count, -item.total_today, item.branch_name.lower()))
    return SuperadminDashboardRead(
        branches=branches,
        active_branches=active_branches,
        branch_admins=branch_admins,
        staff=staff,
        tickets_today=tickets_today,
        pending_jobs=pending_jobs,
        busiest_branches=busiest,
    )


@router.get("/branches/{branch_id}/traffic", response_model=BranchTrafficDetailRead)
async def get_branch_traffic_detail(
    branch_id: uuid.UUID,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    branch = await db.get(Branch, branch_id)
    if not branch:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
    today = business_today()
    services = (
        await db.execute(select(Service).where(Service.branch_id == branch_id).order_by(Service.code))
    ).scalars().all()
    tickets = (
        await db.execute(
            select(Ticket)
            .options(selectinload(Ticket.service), selectinload(Ticket.counter))
            .where(Ticket.branch_id == branch_id, Ticket.ticket_date == today)
            .order_by(Ticket.queued_at.asc())
        )
    ).scalars().all()

    summary = _build_branch_traffic_summary(branch, list(tickets))
    tickets_by_service: dict[uuid.UUID, list[Ticket]] = {}
    for ticket in tickets:
        tickets_by_service.setdefault(ticket.service_id, []).append(ticket)

    service_items: list[BranchTrafficServiceRead] = []
    for svc in services:
        svc_tickets = tickets_by_service.get(svc.id, [])
        service_items.append(
            BranchTrafficServiceRead(
                service_id=svc.id,
                service_code=svc.code,
                service_name=svc.name,
                waiting_count=sum(1 for t in svc_tickets if t.status == TicketStatus.WAITING),
                called_count=sum(1 for t in svc_tickets if t.status == TicketStatus.CALLED),
                serving_count=sum(1 for t in svc_tickets if t.status == TicketStatus.SERVING),
                completed_count=sum(1 for t in svc_tickets if t.status == TicketStatus.COMPLETED),
                total_today=len(svc_tickets),
            )
        )

    status_rank = {TicketStatus.SERVING: 0, TicketStatus.CALLED: 1, TicketStatus.WAITING: 2}
    active_tickets = [
        BranchTrafficTicketRead(
            id=t.id,
            ticket_code=t.ticket_code,
            customer_name=t.customer_name,
            phone=t.phone,
            status=t.status,
            service_code=t.service.code if t.service else "-",
            service_name=t.service.name if t.service else "-",
            counter_name=t.counter.name if t.counter else None,
            call_count=t.call_count,
            queued_at=t.queued_at,
            called_at=t.called_at,
            started_at=t.started_at,
        )
        for t in sorted(
            [t for t in tickets if t.status in {TicketStatus.WAITING, TicketStatus.CALLED, TicketStatus.SERVING}],
            key=lambda item: (status_rank.get(item.status, 9), item.queued_at),
        )
    ]
    return BranchTrafficDetailRead(summary=summary, services=service_items, active_tickets=active_tickets)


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


async def _delete_tickets_by_ids(db: AsyncSession, ticket_ids: list[uuid.UUID]) -> int:
    if not ticket_ids:
        return 0
    for model in (QrToken, WaSession, WaMessage, Booking):
        await db.execute(update(model).where(model.ticket_id.in_(ticket_ids)).values(ticket_id=None))
    result = await db.execute(delete(Ticket).where(Ticket.id.in_(ticket_ids)))
    return int(result.rowcount or len(ticket_ids))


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


@router.get("/branches", response_model=BranchListResponse)
async def list_branches(
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(select(Branch).order_by(Branch.name, Branch.code))
    return BranchListResponse(items=[branch_read(branch) for branch in result.scalars()])


@router.get("/rei-branches", response_model=ReiBranchListResponse)
async def list_rei_branches(
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    try:
        remote_branches = await fetch_rei_branches()
    except ReiBranchError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    result = await db.execute(select(Branch.id, Branch.code))
    local_branches = {code: branch_id for branch_id, code in result.all()}
    return ReiBranchListResponse(
        items=[
            ReiBranchRead(
                source_id=branch.source_id,
                code=branch.code,
                name=branch.name,
                local_branch_id=local_branches.get(branch.code),
                linked=branch.code in local_branches,
            )
            for branch in remote_branches
        ]
    )


async def _auto_sync_branch_staff(db: AsyncSession, *, branch: Branch, actor: User) -> None:
    try:
        _, raw_cfg = await _load_customer_api_state(db)
        sheet_url = raw_cfg.get("staff_sheet_url") or DEFAULT_STAFF_SHEET_URL
        async with db.begin_nested():
            sync_res = await sync_branch_staff_from_sheet(db, branch=branch, sheet_url=sheet_url)
        if sync_res["created_count"]:
            await record_activity(
                db,
                actor=actor,
                branch_id=branch.id,
                action="branch.staff_synced",
                entity_type="branch",
                entity_id=branch.id,
                summary=f"{sync_res['created_count']} staf ditambahkan (Nonaktif) ke cabang {branch.code}",
                metadata=sync_res,
            )
    except Exception as exc:
        logger.warning("Auto-sync staff gagal untuk cabang %s: %s", branch.code, exc)


@router.post("/branches", response_model=BranchRead, status_code=status.HTTP_201_CREATED)
async def create_branch(
    payload: BranchCreate,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    validate_regions(payload.gold_karat_region, payload.gold_buyback_region)
    branch = Branch(
        code=payload.code.upper(),
        name=payload.name.strip(),
        active=payload.active,
        gold_karat_region=payload.gold_karat_region,
        gold_buyback_region=payload.gold_buyback_region,
    )
    db.add(branch)
    try:
        await db.flush()
        await ensure_standard_services(db, branch.id)
        await ensure_standard_counters(db, branch.id)
        await _auto_sync_branch_staff(db, branch=branch, actor=_user)
        await record_activity(
            db,
            actor=_user,
            branch_id=branch.id,
            action="branch.created",
            entity_type="branch",
            entity_id=branch.id,
            summary=f"Cabang {branch.code} - {branch.name} dibuat",
            metadata={
                "code": branch.code,
                "name": branch.name,
                "gold_karat_region": branch.gold_karat_region,
                "gold_buyback_region": branch.gold_buyback_region,
            },
        )
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Kode cabang sudah digunakan") from None
    return branch_read(branch)


@router.post("/branch-onboarding", response_model=BranchOnboardingRead, status_code=status.HTTP_201_CREATED)
async def onboard_branch_admin(
    payload: BranchOnboardingCreate,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    validate_regions(payload.branch.gold_karat_region, payload.branch.gold_buyback_region)
    code = payload.branch.code.upper()
    email = payload.admin.email.lower()
    branch = await db.scalar(select(Branch).where(Branch.code == code))
    branch_created = branch is None
    if branch_created:
        branch = Branch(
            code=code,
            name=payload.branch.name.strip(),
            active=payload.branch.active,
            gold_karat_region=payload.branch.gold_karat_region,
            gold_buyback_region=payload.branch.gold_buyback_region,
        )
        db.add(branch)
        await db.flush()
        await ensure_standard_services(db, branch.id)
        await ensure_standard_counters(db, branch.id)
    if await db.scalar(select(User.id).where(User.email == email)):
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email sudah digunakan")
    user = User(
        name=payload.admin.name.strip(),
        email=email,
        password_hash=hash_password(payload.admin.password),
        role=UserRole.ADMIN,
        branch_id=branch.id,
        active=payload.admin.active,
    )
    db.add(user)
    try:
        await db.flush()
        if branch_created:
            await _auto_sync_branch_staff(db, branch=branch, actor=_user)
        await record_activity(
            db,
            actor=_user,
            branch_id=branch.id,
            action="branch.onboarded",
            entity_type="branch",
            entity_id=branch.id,
            summary=f"Admin {user.name} ditambahkan ke cabang {branch.code}",
            metadata={"branch_created": branch_created, "user_id": str(user.id)},
        )
        await record_activity(
            db,
            actor=_user,
            branch_id=branch.id,
            action="user.created",
            entity_type="user",
            entity_id=user.id,
            summary=f"Akun admin {user.name} dibuat untuk cabang {branch.code}",
            metadata={"name": user.name, "email": user.email, "role": user.role.value},
        )
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email sudah digunakan atau kode cabang bentrok",
        ) from None
    await db.refresh(user, ["branch"])
    return BranchOnboardingRead(branch=branch_read(branch), user=UserRead.model_validate(user), branch_created=branch_created)


@router.patch("/branches/{branch_id}", response_model=BranchRead)
async def update_branch(
    branch_id: uuid.UUID,
    payload: BranchUpdate,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    branch = await db.get(Branch, branch_id)
    if not branch:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
    values = payload.model_dump(exclude_unset=True)
    validate_regions(
        values.get("gold_karat_region", branch.gold_karat_region),
        values.get("gold_buyback_region", branch.gold_buyback_region),
    )
    for key, value in values.items():
        setattr(branch, key, value.strip() if isinstance(value, str) else value)
    await record_activity(
        db,
        actor=_user,
        branch_id=branch.id,
        action="branch.updated",
        entity_type="branch",
        entity_id=branch.id,
        summary=f"Cabang {branch.code} - {branch.name} diperbarui",
        metadata={"changed_fields": sorted(values)},
    )
    await db.commit()
    return branch_read(branch)


@router.put("/branches/{branch_id}/whatsapp", response_model=BranchRead)
async def update_branch_whatsapp(
    branch_id: uuid.UUID,
    payload: BranchWhatsAppUpdate,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    branch = await db.get(Branch, branch_id)
    if not branch:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
    parsed = urlparse(payload.api_base_url)
    settings = get_settings()
    if parsed.scheme not in {"http", "https"} or not parsed.netloc or parsed.username or parsed.password:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="URL API.co.id tidak valid")
    if parsed.scheme == "http" and parsed.hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="API non-lokal harus menggunakan HTTPS")
    if settings.environment == "production" and parsed.scheme != "https":
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="API production harus menggunakan HTTPS")
    token = payload.auth_token if payload.auth_token is not None else decrypt_secret(branch.apico_id_auth_token)
    webhook_secret = (
        payload.webhook_secret
        if payload.webhook_secret is not None
        else decrypt_secret(branch.apico_id_webhook_secret)
    )
    try:
        wa_number = normalize_phone(payload.wa_number) if payload.wa_number else ""
    except WaGatewayError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
    if payload.enabled and (not token or not wa_number or not webhook_secret):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Token, nomor WhatsApp, dan webhook secret wajib diisi",
        )
    if webhook_secret and len(webhook_secret) < 16:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Webhook secret minimal 16 karakter")
    branch.apico_id_enabled = payload.enabled
    branch.apico_id_api_base_url = payload.api_base_url.rstrip("/")
    branch.apico_id_auth_token = encrypt_secret(token)
    branch.apico_id_wa_number = wa_number
    branch.apico_id_phone_number_id = payload.phone_number_id.strip()
    branch.apico_id_webhook_secret = encrypt_secret(webhook_secret)
    await record_activity(
        db,
        actor=_user,
        branch_id=branch.id,
        action="branch.whatsapp_updated",
        entity_type="branch",
        entity_id=branch.id,
        summary=f"Konfigurasi WhatsApp cabang {branch.code} diperbarui",
        metadata={
            "enabled": branch.apico_id_enabled,
            "wa_number": branch.apico_id_wa_number,
            "phone_number_id": branch.apico_id_phone_number_id,
            "auth_token_changed": payload.auth_token is not None,
            "webhook_secret_changed": payload.webhook_secret is not None,
        },
    )
    await db.commit()
    return branch_read(branch)


@router.get("/users", response_model=list[UserRead])
async def list_users(
    branch_id: uuid.UUID | None = None,
    role: UserRole | None = None,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    query = select(User).order_by(User.name, User.email)
    if branch_id:
        query = query.where(User.branch_id == branch_id)
    if role:
        query = query.where(User.role == role)
    result = await db.execute(query)
    return result.scalars().all()


@router.post("/users", response_model=UserRead, status_code=status.HTTP_201_CREATED)
async def create_user(
    payload: UserCreate,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    if payload.role == UserRole.SUPERADMIN:
        if payload.branch_id or payload.counter_id:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="SUPERADMIN tidak terikat cabang atau loket")
        branch_id = None
    else:
        if not payload.branch_id:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Cabang wajib dipilih")
        branch = await db.get(Branch, payload.branch_id)
        if not branch:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
        branch_id = branch.id
    if payload.role != UserRole.STAFF and payload.counter_id:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Hanya staff yang dapat ditugaskan ke loket")
    if branch_id and payload.counter_id:
        await validate_counter(db, branch_id, payload.counter_id)
    user = User(
        name=payload.name.strip(),
        email=payload.email.lower(),
        password_hash=hash_password(payload.password),
        role=payload.role,
        branch_id=branch_id,
        counter_id=payload.counter_id,
        active=payload.active,
    )
    db.add(user)
    try:
        await db.flush()
        await record_activity(
            db,
            actor=_user,
            branch_id=branch_id,
            action="user.created",
            entity_type="user",
            entity_id=user.id,
            summary=f"Akun {user.role.value} {user.name} dibuat",
            metadata={
                "name": user.name,
                "email": user.email,
                "role": user.role.value,
                "active": user.active,
            },
        )
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email sudah digunakan") from None
    await db.refresh(user, ["branch"])
    return user


@router.patch("/users/{user_id}", response_model=UserRead)
async def update_user(
    user_id: uuid.UUID,
    payload: UserUpdate,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pengguna tidak ditemukan")
    values = payload.model_dump(exclude_unset=True)
    role = values.get("role", user.role)
    branch_id = values.get("branch_id", user.branch_id)
    counter_id = values.get("counter_id", user.counter_id)
    active = values.get("active", user.active)
    if role == UserRole.SUPERADMIN:
        if branch_id or counter_id:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="SUPERADMIN tidak terikat cabang atau loket")
        values["branch_id"] = None
        values["counter_id"] = None
        branch_id = None
        counter_id = None
    else:
        if not branch_id:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Cabang wajib dipilih")
        branch = await db.get(Branch, branch_id)
        if not branch:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
        if role != UserRole.STAFF:
            if counter_id:
                raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Hanya staff yang dapat ditugaskan ke loket")
            values["counter_id"] = None
            counter_id = None
        elif counter_id and branch_id != user.branch_id and "counter_id" not in values:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Pilih loket untuk cabang baru")
    if branch_id and counter_id:
        await validate_counter(db, branch_id, counter_id)
    await ensure_superadmin_remains(db, user, {**values, "active": active})
    await ensure_branch_admin_remains(db, user, {**values, "active": active})
    changed_fields = sorted(values)
    password_changed = "password" in values
    if password_changed:
        values["password_hash"] = hash_password(values.pop("password"))
        values["password_change_count"] = 0
    for key, value in values.items():
        setattr(user, key, value.strip() if isinstance(value, str) else value)
    await record_activity(
        db,
        actor=current_user,
        branch_id=user.branch_id,
        action="user.updated",
        entity_type="user",
        entity_id=user.id,
        summary=f"Akun {user.name} diperbarui",
        metadata={
            "changed_fields": changed_fields,
            "password_changed": password_changed,
            "name": user.name,
            "email": user.email,
            "role": user.role.value,
            "active": user.active,
            "branch_id": str(user.branch_id) if user.branch_id else None,
        },
    )
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email sudah digunakan") from None
    await db.refresh(user, ["branch"])
    return user


@router.post("/users/{user_id}/unblock-login", response_model=UserRead)
async def unblock_user_login(
    user_id: uuid.UUID,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pengguna tidak ditemukan")
    if not user.login_blocked:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Akun tidak sedang diblokir akibat percobaan login")
    user.login_blocked = False
    user.login_failed_attempts = 0
    user.login_locked_until = None
    await record_activity(
        db,
        actor=current_user,
        branch_id=user.branch_id,
        action="auth.account_unblocked",
        entity_type="user",
        entity_id=user.id,
        summary=f"Blokir login akun {user.email} dibuka oleh SUPERADMIN",
    )
    await db.commit()
    await db.refresh(user, ["branch"])
    return user


@router.delete("/users/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_user(
    user_id: uuid.UUID,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pengguna tidak ditemukan")
    if user.id == current_user.id:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Tidak dapat menghapus akun sendiri")
    await ensure_superadmin_remains(db, user, {"active": False})
    await ensure_branch_admin_remains(db, user, {"active": False})
    await record_activity(
        db,
        actor=current_user,
        branch_id=user.branch_id,
        action="user.deleted",
        entity_type="user",
        entity_id=user.id,
        summary=f"Akun {user.name} dihapus",
        metadata={"name": user.name, "email": user.email, "role": user.role.value},
    )
    await db.delete(user)
    await db.commit()


@router.get("/branches/{branch_id}/services", response_model=list[ServiceRead])
async def list_branch_services(
    branch_id: uuid.UUID,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    branch = await db.get(Branch, branch_id)
    if not branch:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
    result = await db.execute(
        select(Service).where(Service.branch_id == branch.id).order_by(Service.sort_order, Service.code)
    )
    return result.scalars().all()


@router.post("/branches/{branch_id}/services", response_model=ServiceRead, status_code=status.HTTP_201_CREATED)
async def create_branch_service(
    branch_id: uuid.UUID,
    payload: ServiceCreate,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    branch = await db.get(Branch, branch_id)
    if not branch:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
    service = Service(
        branch_id=branch.id,
        code=payload.code.strip().upper(),
        name=payload.name.strip(),
        avg_duration_minutes=payload.avg_duration_minutes,
        active=payload.active,
        sort_order=payload.sort_order,
    )
    db.add(service)
    try:
        await db.flush()
        await record_activity(
            db,
            actor=current_user,
            branch_id=branch.id,
            action="service.created",
            entity_type="service",
            entity_id=service.id,
            summary=f"Layanan {service.code} - {service.name} dibuat di cabang {branch.code}",
            metadata={"code": service.code, "name": service.name, "branch_code": branch.code},
        )
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Kode layanan sudah tersedia di cabang ini") from None
    await db.refresh(service)
    return service


@router.post("/services/batch", response_model=SuperadminServiceBatchResult, status_code=status.HTTP_201_CREATED)
async def create_services_for_branches(
    payload: SuperadminServiceBatchCreate,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    if payload.apply_all:
        branch_result = await db.execute(select(Branch).order_by(Branch.name))
        branches = branch_result.scalars().all()
    else:
        if not payload.branch_ids:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Pilih minimal satu cabang")
        branch_result = await db.execute(select(Branch).where(Branch.id.in_(payload.branch_ids)).order_by(Branch.name))
        branches = branch_result.scalars().all()
    if not branches:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")

    clean_code = payload.code.strip().upper()
    clean_name = payload.name.strip()
    existing_result = await db.execute(
        select(Service.branch_id).where(Service.branch_id.in_([b.id for b in branches]), Service.code == clean_code)
    )
    existing_branch_ids = set(existing_result.scalars().all())

    created: list[Service] = []
    skipped_branches: list[str] = []
    for branch in branches:
        if branch.id in existing_branch_ids:
            skipped_branches.append(branch.name)
            continue
        service = Service(
            branch_id=branch.id,
            code=clean_code,
            name=clean_name,
            avg_duration_minutes=payload.avg_duration_minutes,
            active=payload.active,
            sort_order=payload.sort_order,
        )
        db.add(service)
        await db.flush()
        await record_activity(
            db,
            actor=current_user,
            branch_id=branch.id,
            action="service.created",
            entity_type="service",
            entity_id=service.id,
            summary=f"Layanan {service.code} - {service.name} dibuat di cabang {branch.code}",
            metadata={"code": service.code, "name": service.name, "branch_code": branch.code},
        )
        created.append(service)

    await db.commit()
    for service in created:
        await db.refresh(service)
    return SuperadminServiceBatchResult(created=created, skipped_branches=skipped_branches)


@router.patch("/services/{service_id}", response_model=ServiceRead)
async def update_branch_service(
    service_id: uuid.UUID,
    payload: ServiceUpdate,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    service = await db.get(Service, service_id)
    if not service:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Layanan tidak ditemukan")
    values = payload.model_dump(exclude_unset=True)
    if any(value is None for value in values.values()):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Field layanan tidak boleh null")
    if "code" in values:
        values["code"] = values["code"].strip().upper()
    if "name" in values:
        values["name"] = values["name"].strip()
    for key, value in values.items():
        setattr(service, key, value)
    await record_activity(
        db,
        actor=current_user,
        branch_id=service.branch_id,
        action="service.updated",
        entity_type="service",
        entity_id=service.id,
        summary=f"Layanan {service.code} - {service.name} diperbarui",
        metadata={"changed_fields": sorted(values)},
    )
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Kode layanan sudah digunakan di cabang ini") from None
    await db.refresh(service)
    return service


@router.delete("/services/{service_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_branch_service(
    service_id: uuid.UUID,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    service = await db.get(Service, service_id)
    if not service:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Layanan tidak ditemukan")
    used = await db.scalar(select(func.count()).select_from(Ticket).where(Ticket.service_id == service_id))
    if used:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Layanan sudah memiliki riwayat tiket; nonaktifkan saja",
        )
    assigned = await db.scalar(select(func.count()).select_from(Counter).where(Counter.service_id == service_id))
    if assigned:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Layanan masih digunakan loket; nonaktifkan saja",
        )
    await record_activity(
        db,
        actor=current_user,
        branch_id=service.branch_id,
        action="service.deleted",
        entity_type="service",
        entity_id=service.id,
        summary=f"Layanan {service.code} - {service.name} dihapus",
        metadata={"code": service.code, "name": service.name},
    )
    await db.delete(service)
    await db.commit()


CUSTOMER_API_SETTING_KEY = "superadmin_customer_api"
external_router = APIRouter(prefix="/external", tags=["external"])


def _mask_api_key(value: str | None) -> str | None:
    if not value:
        return None
    if len(value) <= 10:
        return f"••••{value[-4:]}"
    return f"{value[:9]}••••{value[-4:]}"


def _parse_iso_dt(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


async def _load_customer_api_state(db: AsyncSession) -> tuple[Setting | None, dict[str, Any]]:
    row = await db.get(Setting, CUSTOMER_API_SETTING_KEY)
    raw = dict(row.value) if row and isinstance(row.value, dict) else {}
    return row, raw


async def _query_customers(
    db: AsyncSession,
    *,
    branch_id: uuid.UUID | None = None,
    search: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    transaction_outcome: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> CustomerListResponse:
    filters = [
        or_(
            func.length(func.trim(func.coalesce(Ticket.phone, ""))) > 0,
            func.length(func.trim(func.coalesce(Ticket.customer_name, ""))) > 0,
        )
    ]
    if branch_id is not None:
        filters.append(Ticket.branch_id == branch_id)
    if date_from is not None:
        filters.append(Ticket.ticket_date >= date_from)
    if date_to is not None:
        filters.append(Ticket.ticket_date <= date_to)
    if transaction_outcome in {"transacted", "no_transaction"}:
        filters.append(Ticket.transaction_outcome == transaction_outcome)
    if search and search.strip():
        term = f"%{search.strip()}%"
        filters.append(or_(Ticket.customer_name.ilike(term), Ticket.phone.ilike(term)))

    result = await db.execute(
        select(Ticket)
        .options(selectinload(Ticket.branch), selectinload(Ticket.service))
        .where(*filters)
        .order_by(Ticket.queued_at.desc())
        .limit(5000)
    )
    tickets = result.scalars().all()

    grouped: dict[tuple[uuid.UUID, str], dict[str, Any]] = {}
    for ticket in tickets:
        phone = (ticket.phone or "").strip() or None
        name = (ticket.customer_name or "").strip() or None
        if not phone and not name:
            continue
        identity = f"phone:{phone}" if phone else f"name:{name.lower()}"
        key = (ticket.branch_id, identity)
        entry = grouped.get(key)
        if entry is None:
            grouped[key] = {
                "branch_id": ticket.branch_id,
                "branch_code": ticket.branch.code if ticket.branch else "-",
                "branch_name": ticket.branch.name if ticket.branch else "-",
                "customer_name": name,
                "phone": phone,
                "total_visits": 1,
                "completed_visits": 1 if ticket.status == TicketStatus.COMPLETED else 0,
                "transacted_count": 1 if ticket.transaction_outcome == "transacted" else 0,
                "no_transaction_count": 1 if ticket.transaction_outcome == "no_transaction" else 0,
                "last_visit_at": ticket.queued_at,
                "last_ticket_code": ticket.ticket_code,
                "last_service_name": ticket.service.name if ticket.service else None,
                "last_status": ticket.status,
                "last_transaction_outcome": ticket.transaction_outcome,
                "last_xrf_result": ticket.xrf_result,
                "last_rating": ticket.satisfaction_rating,
            }
        else:
            entry["total_visits"] += 1
            if ticket.status == TicketStatus.COMPLETED:
                entry["completed_visits"] += 1
            if ticket.transaction_outcome == "transacted":
                entry["transacted_count"] += 1
            elif ticket.transaction_outcome == "no_transaction":
                entry["no_transaction_count"] += 1
            if not entry["customer_name"] and name:
                entry["customer_name"] = name
            if not entry["phone"] and phone:
                entry["phone"] = phone

    records = [CustomerRecordRead(**item) for item in grouped.values()]
    total = len(records)
    page = records[offset : offset + limit]
    return CustomerListResponse(total=total, limit=limit, offset=offset, items=page)


async def _get_external_usage() -> tuple[int, int]:
    today_key = business_today().isoformat()
    redis_client = hub.redis
    if redis_client is None:
        return 0, 0
    try:
        req_raw, bytes_raw = await redis_client.mget(
            f"antrian:external:req:{today_key}",
            f"antrian:external:bytes:{today_key}",
        )
        return int(req_raw or 0), int(bytes_raw or 0)
    except Exception:
        return 0, 0


async def _authorize_external_api(
    request: Request,
    db: AsyncSession,
    *,
    x_api_key: str | None,
    authorization: str | None,
    requested_limit: int,
) -> tuple[dict[str, Any], int]:
    provided = (x_api_key or "").strip()
    if not provided and authorization and authorization.lower().startswith("bearer "):
        provided = authorization[7:].strip()
    if not provided:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Header X-API-Key wajib diisi")

    row, raw = await _load_customer_api_state(db)
    saved_key = decrypt_secret(raw.get("api_key_encrypted"))
    if not row or not raw.get("enabled") or not saved_key:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="API Eksternal sedang nonaktif atau belum dikonfigurasi oleh Superadmin",
        )
    if not hmac.compare_digest(provided, saved_key):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="API Key tidak valid")

    allowed_ips_raw = str(raw.get("allowed_ips") or "").strip()
    if allowed_ips_raw:
        allowed_set = {ip.strip() for ip in allowed_ips_raw.split(",") if ip.strip()}
        caller_ip = client_ip(request)
        if allowed_set and caller_ip not in allowed_set:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"IP {caller_ip} tidak terdaftar dalam whitelist API",
            )

    rate_limit_rpm = max(1, int(raw.get("rate_limit_per_minute") or 60))
    await enforce_rate_limit("external-api", client_ip(request), rate_limit_rpm, 60)

    daily_quota = max(0, int(raw.get("daily_quota") if raw.get("daily_quota") is not None else 5000))
    today_key = business_today().isoformat()
    redis_client = hub.redis
    if daily_quota > 0 and redis_client is not None:
        try:
            req_key = f"antrian:external:req:{today_key}"
            count = int(await redis_client.incr(req_key))
            if count == 1:
                await redis_client.expire(req_key, 90000)
            if count > daily_quota:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail=f"Kuota harian API ({daily_quota} request/hari) telah tercapai",
                )
        except HTTPException:
            raise
        except Exception:
            pass
    elif redis_client is not None:
        try:
            req_key = f"antrian:external:req:{today_key}"
            count = int(await redis_client.incr(req_key))
            if count == 1:
                await redis_client.expire(req_key, 90000)
        except Exception:
            pass

    updated = dict(raw)
    updated["last_used_at"] = utcnow().isoformat()
    row.value = updated
    await db.commit()

    max_rows = max(1, min(500, int(raw.get("max_limit_per_request") or 100)))
    effective_limit = min(requested_limit, max_rows)
    return raw, effective_limit


async def _finalize_external_response(
    response: Response,
    raw: dict[str, Any],
    payload_model: Any,
) -> Any:
    encoded = payload_model.model_dump_json().encode("utf-8")
    max_kb = max(32, int(raw.get("max_response_kb") or 512))
    if len(encoded) > max_kb * 1024:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"Ukuran response ({len(encoded) // 1024} KB) melebihi batas {max_kb} KB. Kurangi parameter limit.",
        )

    today_key = business_today().isoformat()
    redis_client = hub.redis
    if redis_client is not None:
        try:
            bytes_key = f"antrian:external:bytes:{today_key}"
            total_bytes = int(await redis_client.incrby(bytes_key, len(encoded)))
            if total_bytes == len(encoded):
                await redis_client.expire(bytes_key, 90000)
        except Exception:
            pass

    response.headers["X-RateLimit-Limit"] = str(max(1, int(raw.get("rate_limit_per_minute") or 60)))
    response.headers["X-Daily-Quota-Limit"] = str(max(0, int(raw.get("daily_quota") if raw.get("daily_quota") is not None else 5000)))
    response.headers["X-Max-Response-KB"] = str(max_kb)
    return payload_model


@router.get("/customer-api-config", response_model=CustomerApiConfigRead)
async def get_customer_api_config(
    _current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    row, raw = await _load_customer_api_state(db)
    plain_key = decrypt_secret(raw.get("api_key_encrypted"))
    req_used, bytes_used = await _get_external_usage()
    return CustomerApiConfigRead(
        enabled=bool(raw.get("enabled", False)),
        has_api_key=bool(plain_key),
        api_key_masked=_mask_api_key(plain_key),
        api_key_label=str(raw.get("api_key_label") or "Integrasi Eksternal"),
        notes=str(raw.get("notes") or ""),
        endpoint_path="/api/external/customers",
        staff_endpoint_path="/api/external/staff",
        staff_sheet_url=str(raw.get("staff_sheet_url") or DEFAULT_STAFF_SHEET_URL),
        rate_limit_per_minute=int(raw.get("rate_limit_per_minute") or 60),
        daily_quota=int(raw.get("daily_quota") if raw.get("daily_quota") is not None else 5000),
        max_limit_per_request=int(raw.get("max_limit_per_request") or 100),
        max_response_kb=int(raw.get("max_response_kb") or 512),
        allowed_ips=str(raw.get("allowed_ips") or ""),
        daily_requests_used=req_used,
        daily_bytes_used=bytes_used,
        updated_at=row.updated_at if row else None,
        last_used_at=_parse_iso_dt(raw.get("last_used_at")),
        plain_api_key=None,
    )


@router.put("/customer-api-config", response_model=CustomerApiConfigRead)
async def update_customer_api_config(
    payload: CustomerApiConfigUpdate,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    row, raw = await _load_customer_api_state(db)
    current_plain = decrypt_secret(raw.get("api_key_encrypted"))
    revealed_key: str | None = None

    if payload.clear_key:
        current_plain = None
    elif payload.generate_new_key:
        current_plain = f"ant_cust_{secrets.token_urlsafe(24)}"
        revealed_key = current_plain
    elif payload.api_key is not None and payload.api_key.strip():
        candidate = payload.api_key.strip()
        if len(candidate) < 16:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="API Key minimal 16 karakter demi keamanan",
            )
        current_plain = candidate
        revealed_key = current_plain

    if payload.enabled and not current_plain:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Simpan atau generate API Key terlebih dahulu sebelum mengaktifkan akses API",
        )

    new_value = {
        "enabled": bool(payload.enabled),
        "api_key_encrypted": encrypt_secret(current_plain) if current_plain else None,
        "api_key_label": (payload.api_key_label or "Integrasi Eksternal").strip() or "Integrasi Eksternal",
        "notes": (payload.notes or "").strip(),
        "staff_sheet_url": (payload.staff_sheet_url or raw.get("staff_sheet_url") or DEFAULT_STAFF_SHEET_URL).strip(),
        "rate_limit_per_minute": int(payload.rate_limit_per_minute),
        "daily_quota": int(payload.daily_quota),
        "max_limit_per_request": int(payload.max_limit_per_request),
        "max_response_kb": int(payload.max_response_kb),
        "allowed_ips": (payload.allowed_ips or "").strip(),
        "last_used_at": raw.get("last_used_at"),
    }
    if row is None:
        row = Setting(key=CUSTOMER_API_SETTING_KEY, value=new_value)
        db.add(row)
    else:
        row.value = new_value

    await record_activity(
        db,
        actor=current_user,
        branch_id=None,
        action="superadmin.customer_api.updated",
        entity_type="setting",
        entity_id=CUSTOMER_API_SETTING_KEY,
        summary=f"Pengaturan API diperbarui ({'Aktif' if new_value['enabled'] else 'Nonaktif'}, {new_value['rate_limit_per_minute']} req/mnt)",
        metadata={
            "enabled": new_value["enabled"],
            "has_api_key": bool(current_plain),
            "label": new_value["api_key_label"],
            "rate_limit_per_minute": new_value["rate_limit_per_minute"],
            "daily_quota": new_value["daily_quota"],
            "max_response_kb": new_value["max_response_kb"],
        },
    )
    await db.commit()
    await db.refresh(row)
    req_used, bytes_used = await _get_external_usage()

    return CustomerApiConfigRead(
        enabled=new_value["enabled"],
        has_api_key=bool(current_plain),
        api_key_masked=_mask_api_key(current_plain),
        api_key_label=new_value["api_key_label"],
        notes=new_value["notes"],
        endpoint_path="/api/external/customers",
        staff_endpoint_path="/api/external/staff",
        staff_sheet_url=new_value["staff_sheet_url"],
        rate_limit_per_minute=new_value["rate_limit_per_minute"],
        daily_quota=new_value["daily_quota"],
        max_limit_per_request=new_value["max_limit_per_request"],
        max_response_kb=new_value["max_response_kb"],
        allowed_ips=new_value["allowed_ips"],
        daily_requests_used=req_used,
        daily_bytes_used=bytes_used,
        updated_at=row.updated_at,
        last_used_at=_parse_iso_dt(new_value.get("last_used_at")),
        plain_api_key=revealed_key,
    )


@router.get("/customers", response_model=CustomerListResponse)
async def list_superadmin_customers(
    branch_id: uuid.UUID | None = None,
    search: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    transaction_outcome: str | None = None,
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    _current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    return await _query_customers(
        db,
        branch_id=branch_id,
        search=search,
        date_from=date_from,
        date_to=date_to,
        transaction_outcome=transaction_outcome,
        limit=limit,
        offset=offset,
    )


@router.post("/customers/bulk-delete", response_model=BulkDeleteTicketsResponse)
async def bulk_delete_superadmin_customers(
    payload: BulkDeleteCustomersRequest,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    if not payload.delete_all and not payload.customers:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Pilih minimal satu data pelanggan atau gunakan hapus semua.",
        )

    if payload.delete_all:
        filters: list[Any] = [
            or_(
                func.length(func.trim(func.coalesce(Ticket.phone, ""))) > 0,
                func.length(func.trim(func.coalesce(Ticket.customer_name, ""))) > 0,
            )
        ]
        if payload.branch_id is not None:
            filters.append(Ticket.branch_id == payload.branch_id)
        if payload.transaction_outcome in {"transacted", "no_transaction"}:
            filters.append(Ticket.transaction_outcome == payload.transaction_outcome)
        if payload.search and payload.search.strip():
            term = f"%{payload.search.strip()}%"
            filters.append(or_(Ticket.customer_name.ilike(term), Ticket.phone.ilike(term)))
        ticket_ids = list((await db.scalars(select(Ticket.id).where(*filters))).all())
    else:
        match_clauses: list[Any] = []
        for item in payload.customers:
            phone = (item.phone or "").strip()
            name = (item.customer_name or "").strip()
            if phone:
                match_clauses.append(
                    and_(
                        Ticket.branch_id == item.branch_id,
                        func.trim(func.coalesce(Ticket.phone, "")) == phone,
                    )
                )
            elif name:
                match_clauses.append(
                    and_(
                        Ticket.branch_id == item.branch_id,
                        func.length(func.trim(func.coalesce(Ticket.phone, ""))) == 0,
                        func.lower(func.trim(func.coalesce(Ticket.customer_name, ""))) == name.lower(),
                    )
                )
        if not match_clauses:
            return BulkDeleteTicketsResponse(deleted_count=0)
        ticket_ids = list((await db.scalars(select(Ticket.id).where(or_(*match_clauses)))).all())

    deleted_count = await _delete_tickets_by_ids(db, ticket_ids)
    if deleted_count > 0:
        await record_activity(
            db,
            actor=current_user,
            branch_id=payload.branch_id,
            action="superadmin.customers.bulk_deleted",
            entity_type="ticket",
            entity_id=None,
            summary=f"Menghapus {deleted_count} riwayat data customer ({'semua sesuai filter' if payload.delete_all else 'terpilih'})",
            metadata={
                "deleted_count": deleted_count,
                "delete_all": payload.delete_all,
                "branch_id": str(payload.branch_id) if payload.branch_id else None,
            },
        )
    await db.commit()
    return BulkDeleteTicketsResponse(deleted_count=deleted_count)


@external_router.get("/customers", response_model=CustomerListResponse)
async def external_list_customers(
    request: Request,
    response: Response,
    branch_id: uuid.UUID | None = None,
    search: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    transaction_outcome: str | None = None,
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    raw, effective_limit = await _authorize_external_api(
        request, db, x_api_key=x_api_key, authorization=authorization, requested_limit=limit
    )
    data = await _query_customers(
        db,
        branch_id=branch_id,
        search=search,
        date_from=date_from,
        date_to=date_to,
        transaction_outcome=transaction_outcome,
        limit=effective_limit,
        offset=offset,
    )
    return await _finalize_external_response(response, raw, data)


async def _query_staff_directory(
    db: AsyncSession,
    *,
    branch: str | None = None,
    search: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> StaffDirectoryListResponse:
    _, raw_cfg = await _load_customer_api_state(db)
    sheet_url = raw_cfg.get("staff_sheet_url") or DEFAULT_STAFF_SHEET_URL
    try:
        source = await ensure_staff_directory_synced(db, sheet_url=sheet_url, max_age_minutes=30)
    except StaffDirectoryError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    total, rows = await query_staff_directory_db(db, branch=branch, search=search, limit=limit, offset=offset)
    synced_at = max((row.synced_at for row in rows), default=None)
    page = [
        StaffDirectoryEntryRead(
            nip=item.nip,
            name=item.name,
            branch_label=item.branch_label,
            company=item.company,
            sub_division=item.sub_division,
            position=item.position,
            employment_status=item.employment_status,
            phone=item.phone,
            email=item.email,
        )
        for item in rows
    ]
    return StaffDirectoryListResponse(
        total=total,
        limit=limit,
        offset=offset,
        source=source,
        synced_at=synced_at,
        items=page,
    )


@router.post("/staff-directory/sync", response_model=StaffDirectorySyncResponse)
async def sync_staff_directory_endpoint(
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    _, raw_cfg = await _load_customer_api_state(db)
    sheet_url = raw_cfg.get("staff_sheet_url") or DEFAULT_STAFF_SHEET_URL
    try:
        res = await sync_staff_directory_to_db(db, sheet_url=sheet_url)
    except StaffDirectoryError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    await record_activity(
        db,
        actor=current_user,
        branch_id=None,
        action="superadmin.staff_directory.synced",
        entity_type="staff_directory",
        entity_id="sheet",
        summary=f"Sinkronisasi data staff ke PostgreSQL ({res['total']} total, {res['created']} baru, {res['updated']} diperbarui)",
        metadata={
            "total": res["total"],
            "created": res["created"],
            "updated": res["updated"],
            "deleted": res["deleted"],
        },
    )
    await db.commit()
    return StaffDirectorySyncResponse(**res)


@router.get("/staff-directory", response_model=StaffDirectoryListResponse)
async def list_staff_directory(
    branch: str | None = None,
    search: str | None = None,
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    _current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    return await _query_staff_directory(db, branch=branch, search=search, limit=limit, offset=offset)


@router.post("/branches/{branch_id}/sync-staff", response_model=BranchStaffSyncResponse)
async def sync_branch_staff(
    branch_id: uuid.UUID,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    branch = await db.get(Branch, branch_id)
    if not branch:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
    _, raw_cfg = await _load_customer_api_state(db)
    sheet_url = raw_cfg.get("staff_sheet_url") or DEFAULT_STAFF_SHEET_URL
    try:
        res = await sync_branch_staff_from_sheet(db, branch=branch, sheet_url=sheet_url)
    except StaffDirectoryError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    if res["created_count"]:
        await record_activity(
            db,
            actor=current_user,
            branch_id=branch.id,
            action="branch.staff_synced",
            entity_type="branch",
            entity_id=branch.id,
            summary=f"{res['created_count']} staf dari Google Sheets ditambahkan (Nonaktif) ke cabang {branch.code}",
            metadata=res,
        )
    await db.commit()
    return BranchStaffSyncResponse(
        branch_id=branch.id,
        branch_code=branch.code,
        branch_name=branch.name,
        created_count=int(res["created_count"]),
        skipped_count=int(res["skipped_count"]),
        matched_branch_labels=list(res["matched_branch_labels"]),
        default_password=str(res["default_password"]),
    )


@router.get("/whatsapp-overview", response_model=SuperadminWaOverviewResponse)
async def get_whatsapp_overview(
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    from ...services.branch_service import resolve_branch_wa_config

    settings = get_settings()
    branches = (await db.execute(select(Branch).order_by(Branch.name))).scalars().all()

    wa_tickets_rows = (
        await db.execute(
            select(Ticket.branch_id, func.count())
            .where(Ticket.phone.is_not(None), Ticket.phone != "")
            .group_by(Ticket.branch_id)
        )
    ).all()
    wa_tickets_map = {row[0]: int(row[1]) for row in wa_tickets_rows}

    wa_sessions_rows = (
        await db.execute(select(WaSession.branch_id, func.count()).group_by(WaSession.branch_id))
    ).all()
    wa_sessions_map = {row[0]: int(row[1]) for row in wa_sessions_rows}

    msg_rows = (
        await db.execute(
            select(
                WaMessage.branch_id,
                WaMessage.direction,
                WaMessage.delivery_status,
                WaMessage.kind,
                func.count(),
            ).group_by(WaMessage.branch_id, WaMessage.direction, WaMessage.delivery_status, WaMessage.kind)
        )
    ).all()

    sent_statuses = {DeliveryStatus.SENT, DeliveryStatus.DELIVERED, DeliveryStatus.READ}
    pending_statuses = {DeliveryStatus.PENDING, DeliveryStatus.QUEUED}

    total_outbound = 0
    total_inbound = 0
    outbound_sent = 0
    outbound_pending = 0
    outbound_failed = 0
    kind_stats: dict[str, dict[str, int]] = {}
    branch_msg_stats: dict[uuid.UUID, dict[str, int]] = {}

    for branch_id, direction, delivery_status, kind, count_val in msg_rows:
        cnt = int(count_val)
        b_stat = branch_msg_stats.setdefault(
            branch_id,
            {"outbound_total": 0, "outbound_sent": 0, "outbound_failed": 0, "inbound_total": 0},
        )
        if direction == MessageDirection.INBOUND:
            total_inbound += cnt
            b_stat["inbound_total"] += cnt
        else:
            total_outbound += cnt
            b_stat["outbound_total"] += cnt
            k_stat = kind_stats.setdefault(kind or "lainnya", {"total": 0, "sent": 0, "failed": 0})
            k_stat["total"] += cnt
            if delivery_status in sent_statuses:
                outbound_sent += cnt
                b_stat["outbound_sent"] += cnt
                k_stat["sent"] += cnt
            elif delivery_status in pending_statuses:
                outbound_pending += cnt
            elif delivery_status == DeliveryStatus.FAILED:
                outbound_failed += cnt
                b_stat["outbound_failed"] += cnt
                k_stat["failed"] += cnt

    branch_items: list[SuperadminWaBranchUsage] = []
    for branch in branches:
        direct = bool(branch.apico_id_enabled and branch.apico_id_auth_token and branch.apico_id_wa_number)
        resolved = await resolve_branch_wa_config(db, branch)
        b_stat = branch_msg_stats.get(
            branch.id,
            {"outbound_total": 0, "outbound_sent": 0, "outbound_failed": 0, "inbound_total": 0},
        )
        branch_items.append(
            SuperadminWaBranchUsage(
                branch_id=branch.id,
                branch_code=branch.code,
                branch_name=branch.name,
                active=branch.active,
                direct_configured=direct,
                effective_wa_number=resolved.wa_number if resolved else "",
                effective_phone_number_id=resolved.phone_number_id if resolved else "",
                using_central_fallback=bool(resolved and not direct),
                wa_tickets=wa_tickets_map.get(branch.id, 0),
                wa_sessions=wa_sessions_map.get(branch.id, 0),
                outbound_total=b_stat["outbound_total"],
                outbound_sent=b_stat["outbound_sent"],
                outbound_failed=b_stat["outbound_failed"],
                inbound_total=b_stat["inbound_total"],
            )
        )

    by_kind = [
        SuperadminWaKindCount(kind=k, total=v["total"], sent=v["sent"], failed=v["failed"])
        for k, v in sorted(kind_stats.items(), key=lambda item: -item[1]["total"])
    ]

    return SuperadminWaOverviewResponse(
        server_enabled=False,
        server_api_base_url="",
        server_wa_number="",
        server_phone_number_id="",
        total_wa_tickets=sum(wa_tickets_map.values()),
        total_wa_sessions=sum(wa_sessions_map.values()),
        total_outbound=total_outbound,
        total_inbound=total_inbound,
        outbound_sent=outbound_sent,
        outbound_pending=outbound_pending,
        outbound_failed=outbound_failed,
        by_kind=by_kind,
        branches=branch_items,
    )


async def _build_wa_templates_response(
    db: AsyncSession, branch_id: uuid.UUID | None
) -> SuperadminWaTemplatesRead:
    is_override = False
    if branch_id is not None:
        branch = await db.get(Branch, branch_id)
        if not branch:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
        is_override = bool(
            await db.get(BranchSetting, (branch_id, "wa_templates"))
            or await db.get(BranchSetting, (branch_id, "wa_meta_templates"))
        )
    settings_map = await get_settings_map(db, branch_id=branch_id)
    defaults = dict(DEFAULT_SETTINGS["wa_templates"])
    raw_templates = settings_map.get("wa_templates")
    templates = {**defaults, **(raw_templates if isinstance(raw_templates, dict) else {})}
    meta_defaults = dict(DEFAULT_SETTINGS["wa_meta_templates"])
    raw_meta = settings_map.get("wa_meta_templates")
    meta_templates = {**meta_defaults, **(raw_meta if isinstance(raw_meta, dict) else {})}
    return SuperadminWaTemplatesRead(
        branch_id=branch_id,
        is_branch_override=is_override,
        templates=templates,
        defaults=defaults,
        meta_templates=meta_templates,
    )


@router.get("/wa-templates", response_model=SuperadminWaTemplatesRead)
async def get_superadmin_wa_templates(
    branch_id: uuid.UUID | None = Query(default=None),
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    return await _build_wa_templates_response(db, branch_id)


@router.put("/wa-templates", response_model=SuperadminWaTemplatesRead)
async def update_superadmin_wa_templates(
    payload: SuperadminWaTemplatesUpdate,
    actor: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    branch_id = payload.branch_id
    branch_code: str | None = None
    if branch_id is not None:
        branch = await db.get(Branch, branch_id)
        if not branch:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
        branch_code = branch.code

    defaults = dict(DEFAULT_SETTINGS["wa_templates"])
    meta_defaults = dict(DEFAULT_SETTINGS["wa_meta_templates"])
    if payload.reset_to_default:
        if branch_id is not None:
            for key in ("wa_templates", "wa_meta_templates"):
                existing_override = await db.get(BranchSetting, (branch_id, key))
                if existing_override:
                    await db.delete(existing_override)
        else:
            await set_settings(db, {"wa_templates": defaults, "wa_meta_templates": meta_defaults})
    else:
        incoming = payload.templates
        if not isinstance(incoming, dict) or any(
            not isinstance(incoming.get(key), str) or not incoming[key].strip()
            for key in defaults
        ):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Semua template WhatsApp wajib diisi",
            )
        merged = {key: incoming[key].strip() for key in defaults}
        updates: dict[str, Any] = {"wa_templates": merged}
        if isinstance(payload.meta_templates, dict):
            updates["wa_meta_templates"] = {
                key: str(payload.meta_templates.get(key) or "").strip()
                for key in meta_defaults
            }
        await set_settings(db, updates, branch_id=branch_id)

    await record_activity(
        db,
        actor=actor,
        branch_id=branch_id,
        action="wa_templates.updated",
        entity_type="settings",
        entity_id=branch_id,
        summary=(
            f"Template WhatsApp cabang {branch_code} diperbarui"
            if branch_code
            else "Template WhatsApp global diperbarui"
        ),
        metadata={"branch_id": str(branch_id) if branch_id else None, "reset": payload.reset_to_default},
    )
    await db.commit()
    return await _build_wa_templates_response(db, branch_id)


async def _validate_superadmin_video_url(value: str, db: AsyncSession) -> str:
    url = value.strip()
    if len(url) > 2048:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="URL video terlalu panjang")
    if not url:
        return ""
    local_match = re.fullmatch(r"/api/media/([a-f0-9]{32}\.(?:mp4|webm))", url)
    if local_match:
        filename = local_match.group(1)
        asset = await db.scalar(select(MediaAsset).where(MediaAsset.filename == filename))
        if not asset:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Video upload tidak ditemukan")
        return url
    try:
        parsed = urlsplit(url)
        hostname = parsed.hostname
        _ = parsed.port
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="URL video tidak valid") from exc
    local_host = hostname in {"localhost", "127.0.0.1", "::1"}
    if not hostname or parsed.username or parsed.password:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="URL video tidak valid")
    if parsed.scheme != "https" and not (parsed.scheme == "http" and local_host):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="URL video harus menggunakan HTTPS, atau HTTP hanya untuk localhost",
        )
    return url


async def _build_tv_video_response(
    db: AsyncSession, branch_id: uuid.UUID | None
) -> SuperadminTvVideoRead:
    is_override = False
    if branch_id is not None:
        branch = await db.get(Branch, branch_id)
        if not branch:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
        for key in ("tv_video_enabled", "tv_video_url", "tv_video_title"):
            if await db.get(BranchSetting, (branch_id, key)):
                is_override = True
                break
    settings_map = await get_settings_map(db, branch_id=branch_id)
    return SuperadminTvVideoRead(
        branch_id=branch_id,
        is_branch_override=is_override,
        enabled=bool(settings_map.get("tv_video_enabled", False)),
        url=str(settings_map.get("tv_video_url") or ""),
        title=str(settings_map.get("tv_video_title") or DEFAULT_SETTINGS["tv_video_title"]),
    )


@router.get("/tv-video", response_model=SuperadminTvVideoRead)
async def get_superadmin_tv_video(
    branch_id: uuid.UUID | None = Query(default=None),
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    return await _build_tv_video_response(db, branch_id)


@router.put("/tv-video", response_model=SuperadminTvVideoRead)
async def update_superadmin_tv_video(
    payload: SuperadminTvVideoUpdate,
    actor: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    branch_id = payload.branch_id
    target_branches: list[Branch] = []
    branch_code: str | None = None
    if branch_id is not None:
        branch = await db.get(Branch, branch_id)
        if not branch:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
        branch_code = branch.code
        target_branches = [branch]
    else:
        target_branches = list((await db.execute(select(Branch).where(Branch.active.is_(True)))).scalars())

    if payload.reset_to_default:
        if branch_id is not None:
            for key in ("tv_video_enabled", "tv_video_url", "tv_video_title"):
                existing = await db.get(BranchSetting, (branch_id, key))
                if existing:
                    await db.delete(existing)
        else:
            await set_settings(
                db,
                {
                    "tv_video_enabled": False,
                    "tv_video_url": "",
                    "tv_video_title": str(DEFAULT_SETTINGS["tv_video_title"]),
                },
            )
    else:
        clean_url = await _validate_superadmin_video_url(payload.url, db)
        clean_title = payload.title.strip()
        if len(clean_title) > 120:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Judul video maksimal 120 karakter",
            )
        if payload.enabled and not clean_url:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="URL video wajib diisi jika video aktif",
            )
        await set_settings(
            db,
            {
                "tv_video_enabled": bool(payload.enabled),
                "tv_video_url": clean_url,
                "tv_video_title": clean_title or str(DEFAULT_SETTINGS["tv_video_title"]),
            },
            branch_id=branch_id,
        )

    await record_activity(
        db,
        actor=actor,
        branch_id=branch_id,
        action="tv_video.updated",
        entity_type="settings",
        entity_id=branch_id,
        summary=(
            f"Video TV cabang {branch_code} diperbarui"
            if branch_code
            else "Video TV global diperbarui"
        ),
        metadata={"branch_id": str(branch_id) if branch_id else None, "reset": payload.reset_to_default},
    )
    for target in target_branches:
        await enqueue_realtime_event(
            db,
            f"display.{target.code}",
            "display.updated",
            {},
            branch_id=target.id,
        )
    await db.commit()
    return await _build_tv_video_response(db, branch_id)


async def _build_queue_automation_response(
    db: AsyncSession, branch_id: uuid.UUID | None
) -> SuperadminQueueAutomationRead:
    is_override = False
    if branch_id is not None:
        branch = await db.get(Branch, branch_id)
        if not branch:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
        for key in ("reminder_enabled", "reminder_threshold", "qr_ttl_seconds", "session_ttl_seconds"):
            if await db.get(BranchSetting, (branch_id, key)):
                is_override = True
                break
    settings_map = await get_settings_map(db, branch_id=branch_id)
    return SuperadminQueueAutomationRead(
        branch_id=branch_id,
        is_branch_override=is_override,
        reminder_enabled=bool(settings_map.get("reminder_enabled", DEFAULT_SETTINGS["reminder_enabled"])),
        reminder_threshold=int(settings_map.get("reminder_threshold", DEFAULT_SETTINGS["reminder_threshold"])),
        qr_ttl_seconds=int(settings_map.get("qr_ttl_seconds", DEFAULT_SETTINGS["qr_ttl_seconds"])),
        session_ttl_seconds=int(settings_map.get("session_ttl_seconds", DEFAULT_SETTINGS["session_ttl_seconds"])),
    )


@router.get("/queue-automation", response_model=SuperadminQueueAutomationRead)
async def get_superadmin_queue_automation(
    branch_id: uuid.UUID | None = Query(default=None),
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    return await _build_queue_automation_response(db, branch_id)


@router.put("/queue-automation", response_model=SuperadminQueueAutomationRead)
async def update_superadmin_queue_automation(
    payload: SuperadminQueueAutomationUpdate,
    actor: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    branch_id = payload.branch_id
    branch_code: str | None = None
    if branch_id is not None:
        branch = await db.get(Branch, branch_id)
        if not branch:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
        branch_code = branch.code

    if payload.reset_to_default:
        if branch_id is not None:
            for key in ("reminder_enabled", "reminder_threshold", "qr_ttl_seconds", "session_ttl_seconds"):
                existing = await db.get(BranchSetting, (branch_id, key))
                if existing:
                    await db.delete(existing)
        else:
            await set_settings(
                db,
                {
                    "reminder_enabled": bool(DEFAULT_SETTINGS["reminder_enabled"]),
                    "reminder_threshold": int(DEFAULT_SETTINGS["reminder_threshold"]),
                    "qr_ttl_seconds": int(DEFAULT_SETTINGS["qr_ttl_seconds"]),
                    "session_ttl_seconds": int(DEFAULT_SETTINGS["session_ttl_seconds"]),
                },
            )
    else:
        for label, value, minimum, maximum in (
            ("Ambang pengingat", payload.reminder_threshold, 1, 20),
            ("Masa berlaku QR", payload.qr_ttl_seconds, 30, 3600),
            ("Masa berlaku sesi", payload.session_ttl_seconds, 60, 3600),
        ):
            if not minimum <= value <= maximum:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"{label} harus antara {minimum} dan {maximum}",
                )
        await set_settings(
            db,
            {
                "reminder_enabled": bool(payload.reminder_enabled),
                "reminder_threshold": payload.reminder_threshold,
                "qr_ttl_seconds": payload.qr_ttl_seconds,
                "session_ttl_seconds": payload.session_ttl_seconds,
            },
            branch_id=branch_id,
        )

    await record_activity(
        db,
        actor=actor,
        branch_id=branch_id,
        action="queue_automation.updated",
        entity_type="settings",
        entity_id=branch_id,
        summary=(
            f"Otomasi QR & pengingat cabang {branch_code} diperbarui"
            if branch_code
            else "Otomasi QR & pengingat global diperbarui"
        ),
        metadata={"branch_id": str(branch_id) if branch_id else None, "reset": payload.reset_to_default},
    )
    await db.commit()
    return await _build_queue_automation_response(db, branch_id)


@external_router.get("/staff", response_model=StaffDirectoryListResponse)
async def external_list_staff(
    request: Request,
    response: Response,
    branch: str | None = None,
    search: str | None = None,
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    raw, effective_limit = await _authorize_external_api(
        request, db, x_api_key=x_api_key, authorization=authorization, requested_limit=limit
    )
    data = await _query_staff_directory(db, branch=branch, search=search, limit=effective_limit, offset=offset)
    return await _finalize_external_response(response, raw, data)
