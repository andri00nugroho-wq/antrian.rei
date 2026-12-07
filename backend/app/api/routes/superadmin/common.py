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

from ....config import get_settings
from ....database import get_db
from ....models import (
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
from ....schemas import (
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
from ....security import hash_password, require_superadmin
from ....services.activity_service import record_activity
from ....services.whatsapp import WaGatewayError, normalize_phone
from ....services.branch_service import ensure_standard_counters, ensure_standard_services
from ....services.gold_price_service import BUYBACK_REGIONS, KARAT_REGIONS
from ....services.jobs import enqueue_realtime_event
from ....services.queue_service import business_today
from ....services.rate_limit import client_ip, enforce_rate_limit
from ....services.realtime import hub
from ....services.rei_branches import ReiBranchError, fetch_rei_branches
from ....services.secrets import decrypt_secret, encrypt_secret
from ....services.settings_service import DEFAULT_SETTINGS, get_settings_map, set_settings
from ....services.staff_directory import (
    DEFAULT_STAFF_SHEET_URL,
    StaffDirectoryError,
    ensure_staff_directory_synced,
    query_staff_directory_db,
    sync_branch_staff_from_sheet,
    sync_staff_directory_to_db,
)
from ....state_machine import utcnow

logger = logging.getLogger("antrian.superadmin")

logger = logging.getLogger("antrian.superadmin")
CUSTOMER_API_SETTING_KEY = "superadmin_customer_api"
router = APIRouter(prefix="/superadmin", tags=["SUPERADMIN"])
external_router = APIRouter(prefix="/external", tags=["external"])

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
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Counter bukan milik cabang ini")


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
    from ....state_machine import ensure_aware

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


async def _delete_tickets_by_ids(db: AsyncSession, ticket_ids: list[uuid.UUID]) -> int:
    if not ticket_ids:
        return 0
    for model in (QrToken, WaSession, WaMessage, Booking):
        await db.execute(update(model).where(model.ticket_id.in_(ticket_ids)).values(ticket_id=None))
    result = await db.execute(delete(Ticket).where(Ticket.id.in_(ticket_ids)))
    return int(result.rowcount or len(ticket_ids))


async def _load_customer_api_state(db: AsyncSession) -> tuple[Setting | None, dict[str, Any]]:
    row = await db.get(Setting, CUSTOMER_API_SETTING_KEY)
    raw = dict(row.value) if row and isinstance(row.value, dict) else {}
    return row, raw

