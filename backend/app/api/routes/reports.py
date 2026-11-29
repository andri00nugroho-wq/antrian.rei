import uuid
from datetime import date
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ...config import get_settings
from ...database import get_db
from ...models import Job, JobStatus, Service, Ticket, TicketStatus
from ...schemas import BusyHourItem, BusyHoursReport, DailyReport, DailyReportItem, DashboardRead
from ...security import BranchScope, get_branch_scope, require_admin
from ...services.queue_service import business_today

router = APIRouter(tags=["Reports"], dependencies=[Depends(require_admin)])


async def daily_report(db: AsyncSession, report_date: date, branch_id: uuid.UUID) -> DailyReport:
    services_result = await db.execute(
        select(Service).where(Service.branch_id == branch_id).order_by(Service.sort_order, Service.code)
    )
    services = services_result.scalars().all()
    tickets_result = await db.execute(select(Ticket).where(Ticket.branch_id == branch_id, Ticket.ticket_date == report_date))
    tickets = tickets_result.scalars().all()
    items: list[DailyReportItem] = []
    total_completed = 0
    total_cancelled = 0
    all_durations: list[float] = []
    for service in services:
        service_tickets = [ticket for ticket in tickets if ticket.service_id == service.id]
        counts = {status_value: 0 for status_value in TicketStatus}
        for ticket in service_tickets:
            counts[ticket.status] += 1
        durations = [
            (ticket.completed_at - ticket.started_at).total_seconds() / 60
            for ticket in service_tickets
            if ticket.status == TicketStatus.COMPLETED and ticket.started_at and ticket.completed_at and ticket.completed_at >= ticket.started_at
        ]
        all_durations.extend(durations)
        total_completed += counts[TicketStatus.COMPLETED]
        total_cancelled += counts[TicketStatus.CANCELLED]
        items.append(
            DailyReportItem(
                service_id=service.id,
                service_code=service.code,
                service_name=service.name,
                total=len(service_tickets),
                waiting=counts[TicketStatus.WAITING],
                called=counts[TicketStatus.CALLED],
                serving=counts[TicketStatus.SERVING],
                completed=counts[TicketStatus.COMPLETED],
                skipped=counts[TicketStatus.SKIPPED],
                cancelled=counts[TicketStatus.CANCELLED],
                average_duration_minutes=round(sum(durations) / len(durations), 1) if durations else 0,
            )
        )
    return DailyReport(
        date=report_date,
        items=items,
        totals={
            "total": len(tickets),
            "completed": total_completed,
            "cancelled": total_cancelled,
            "average_duration_minutes": round(sum(all_durations) / len(all_durations), 1) if all_durations else 0,
        },
    )


async def busy_hours_report(db: AsyncSession, report_date: date, branch_id: uuid.UUID) -> BusyHoursReport:
    result = await db.execute(select(Ticket.queued_at).where(Ticket.branch_id == branch_id, Ticket.ticket_date == report_date))
    timezone = ZoneInfo(get_settings().business_timezone)
    counts = [0] * 24
    for (queued_at,) in result.all():
        if queued_at.tzinfo is None:
            hour = queued_at.hour
        else:
            hour = queued_at.astimezone(timezone).hour
        counts[hour] += 1
    return BusyHoursReport(date=report_date, items=[BusyHourItem(hour=hour, count=count) for hour, count in enumerate(counts)])


@router.get("/reports/daily", response_model=DailyReport)
async def get_daily_report(
    report_date: date | None = Query(default=None, alias="date"),
    scope: BranchScope = Depends(get_branch_scope),
    db: AsyncSession = Depends(get_db),
):
    return await daily_report(db, report_date or business_today(), scope.branch.id)


@router.get("/reports/busy-hours", response_model=BusyHoursReport)
async def get_busy_hours(
    report_date: date | None = Query(default=None, alias="date"),
    scope: BranchScope = Depends(get_branch_scope),
    db: AsyncSession = Depends(get_db),
):
    return await busy_hours_report(db, report_date or business_today(), scope.branch.id)


@router.get("/admin/dashboard", response_model=DashboardRead)
async def dashboard(
    report_date: date | None = Query(default=None, alias="date"),
    scope: BranchScope = Depends(get_branch_scope),
    db: AsyncSession = Depends(get_db),
):
    selected_date = report_date or business_today()
    waiting = int(
        await db.scalar(
            select(func.count())
            .select_from(Ticket)
            .where(Ticket.branch_id == scope.branch.id, Ticket.ticket_date == selected_date, Ticket.status == TicketStatus.WAITING)
        )
        or 0
    )
    serving = int(
        await db.scalar(
            select(func.count())
            .select_from(Ticket)
            .where(Ticket.branch_id == scope.branch.id, Ticket.ticket_date == selected_date, Ticket.status == TicketStatus.SERVING)
        )
        or 0
    )
    pending = int(
        await db.scalar(
            select(func.count())
            .select_from(Job)
            .where(Job.branch_id == scope.branch.id, Job.status.in_([JobStatus.PENDING, JobStatus.QUEUED]))
        )
        or 0
    )
    return DashboardRead(
        branch={"id": scope.branch.id, "code": scope.branch.code, "name": scope.branch.name, "active": scope.branch.active},
        daily=await daily_report(db, selected_date, scope.branch.id),
        busy_hours=await busy_hours_report(db, selected_date, scope.branch.id),
        active_waiting=waiting,
        active_serving=serving,
        pending_jobs=pending,
        apico_id_enabled=scope.branch.apico_id_enabled and bool(scope.branch.apico_id_api_base_url),
    )
