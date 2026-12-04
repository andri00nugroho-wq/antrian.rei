from datetime import UTC, datetime

from fastapi import HTTPException, status

from .models import Ticket, TicketStatus

ALLOWED_TRANSITIONS: dict[TicketStatus, set[TicketStatus]] = {
    TicketStatus.WAITING: {TicketStatus.CALLED, TicketStatus.CANCELLED},
    TicketStatus.CALLED: {TicketStatus.SERVING, TicketStatus.SKIPPED, TicketStatus.CANCELLED},
    TicketStatus.SERVING: {TicketStatus.COMPLETED, TicketStatus.CANCELLED},
    TicketStatus.SKIPPED: {TicketStatus.CALLED, TicketStatus.SERVING, TicketStatus.CANCELLED},
    TicketStatus.COMPLETED: set(),
    TicketStatus.CANCELLED: set(),
}

STATUS_LABELS = {
    TicketStatus.WAITING: "Menunggu",
    TicketStatus.CALLED: "Dipanggil",
    TicketStatus.SERVING: "Dilayani",
    TicketStatus.COMPLETED: "Selesai",
    TicketStatus.SKIPPED: "Dilewati",
    TicketStatus.CANCELLED: "Batal",
}


def utcnow() -> datetime:
    return datetime.now(UTC)


def ensure_aware(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def assert_transition(ticket: Ticket, target: TicketStatus) -> None:
    if target not in ALLOWED_TRANSITIONS[ticket.status]:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Perubahan status {STATUS_LABELS[ticket.status]} ke {STATUS_LABELS[target]} tidak diizinkan",
        )


def transition(
    ticket: Ticket,
    target: TicketStatus,
    *,
    at: datetime | None = None,
    counter_id=None,
    user_id=None,
) -> None:
    assert_transition(ticket, target)
    now = at or utcnow()
    ticket.status = target
    if target == TicketStatus.CALLED:
        ticket.called_at = now
        ticket.call_count += 1
        if counter_id is not None:
            ticket.counter_id = counter_id
    elif target == TicketStatus.SERVING:
        ticket.started_at = now
        if user_id is not None:
            ticket.served_by = user_id
    elif target == TicketStatus.COMPLETED:
        ticket.completed_at = now
    elif target == TicketStatus.SKIPPED:
        ticket.cancelled_at = None
    elif target == TicketStatus.CANCELLED:
        ticket.cancelled_at = now
