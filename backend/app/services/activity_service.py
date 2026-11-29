import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from ..models import ActivityLog, Ticket, User


async def record_activity(
    db: AsyncSession,
    *,
    actor: User | None,
    branch_id: uuid.UUID | None,
    action: str,
    entity_type: str,
    entity_id: uuid.UUID | str | None = None,
    summary: str,
    metadata: dict[str, Any] | None = None,
    actor_name: str | None = None,
) -> ActivityLog:
    log = ActivityLog(
        branch_id=branch_id,
        actor_id=actor.id if actor else None,
        actor_name=actor_name or (actor.name if actor else "Sistem"),
        actor_email=actor.email if actor else None,
        actor_role=actor.role if actor else None,
        action=action,
        entity_type=entity_type,
        entity_id=str(entity_id) if entity_id is not None else None,
        summary=summary,
        metadata_=metadata or {},
    )
    db.add(log)
    await db.flush()
    return log


async def record_ticket_activity(
    db: AsyncSession,
    ticket: Ticket,
    *,
    actor: User | None,
    action: str,
    summary: str,
    metadata: dict[str, Any] | None = None,
    actor_name: str | None = None,
) -> ActivityLog:
    details = {
        "ticket_code": ticket.ticket_code,
        "service_code": ticket.service.code,
        "status": ticket.status.value,
        "call_count": ticket.call_count,
        "counter_name": ticket.counter.name if ticket.counter else None,
        **(metadata or {}),
    }
    return await record_activity(
        db,
        actor=actor,
        branch_id=ticket.branch_id,
        action=action,
        entity_type="ticket",
        entity_id=ticket.id,
        summary=summary,
        metadata=details,
        actor_name=actor_name,
    )
