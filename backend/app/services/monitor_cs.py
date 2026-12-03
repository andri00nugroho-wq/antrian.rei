import json
import logging
import re
import uuid
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import get_settings
from ..models import Branch, Counter, Ticket
from .jobs import enqueue_branch_counter_updates
from .realtime import hub

logger = logging.getLogger("antrian.monitor_cs")

_STATE_TTL_SECONDS = 86_400
_local_last_event_by_ext_counter: dict[str, int] = {}
_local_counter_state: dict[str, dict[str, Any]] = {}


@dataclass(frozen=True)
class MonitorCsStatus:
    enabled: bool
    can_finish: bool
    status: str
    visit_status: str | None = None
    visit_outcome: str | None = None
    suggested_outcome: str | None = None
    message: str = ""


def _state_key(counter_id: uuid.UUID) -> str:
    return f"antrian:monitor_cs:counter:{counter_id}"


def _event_seq_key(ext_counter_id: str) -> str:
    return f"antrian:monitor_cs:last_event:{ext_counter_id}"


def _normalize_counter_name(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


async def _find_local_counter(
    db: AsyncSession,
    *,
    branch_code: str,
    ext_counter_name: str,
) -> tuple[Branch | None, Counter | None]:
    branch = await db.scalar(select(Branch).where(Branch.code == branch_code.strip().upper()))
    if not branch and branch_code.strip().upper() == "PST":
        branch = await db.scalar(select(Branch).where(Branch.code == "PUSAT"))
    if not branch:
        return None, None

    counters = (await db.execute(select(Counter).where(Counter.branch_id == branch.id))).scalars().all()
    target_norm = _normalize_counter_name(ext_counter_name)
    for counter in counters:
        if _normalize_counter_name(counter.name) == target_norm:
            return branch, counter
    digits = re.findall(r"\d+", ext_counter_name)
    if digits:
        num = digits[-1]
        for counter in counters:
            c_digits = re.findall(r"\d+", counter.name)
            if c_digits and c_digits[-1] == num:
                return branch, counter
    return branch, None


async def _get_last_event_id(ext_counter_id: str) -> int:
    redis_client = hub.redis
    if redis_client is not None:
        try:
            raw = await redis_client.get(_event_seq_key(ext_counter_id))
            if raw is not None:
                return int(raw)
        except Exception:
            pass
    return _local_last_event_by_ext_counter.get(ext_counter_id, 0)


async def _set_last_event_id(ext_counter_id: str, event_id: int) -> None:
    _local_last_event_by_ext_counter[ext_counter_id] = event_id
    redis_client = hub.redis
    if redis_client is not None:
        try:
            await redis_client.set(_event_seq_key(ext_counter_id), str(event_id), ex=30 * 86_400)
        except Exception:
            pass


async def _set_counter_state(counter_id: uuid.UUID, state: dict[str, Any]) -> None:
    key = str(counter_id)
    _local_counter_state[key] = state
    redis_client = hub.redis
    if redis_client is not None:
        try:
            await redis_client.set(_state_key(counter_id), json.dumps(state), ex=_STATE_TTL_SECONDS)
        except Exception:
            pass


async def clear_counter_monitor_state(counter_id: uuid.UUID | None) -> None:
    if not counter_id:
        return
    _local_counter_state.pop(str(counter_id), None)
    redis_client = hub.redis
    if redis_client is not None:
        try:
            await redis_client.delete(_state_key(counter_id))
        except Exception:
            pass


async def _get_counter_state(counter_id: uuid.UUID) -> dict[str, Any] | None:
    redis_client = hub.redis
    if redis_client is not None:
        try:
            raw = await redis_client.get(_state_key(counter_id))
            if raw:
                return json.loads(raw)
        except Exception:
            pass
    return _local_counter_state.get(str(counter_id))


async def process_monitor_cs_event(db: AsyncSession, payload: dict[str, Any]) -> dict[str, Any]:
    """Process an event from monitor-cs /api/antrian/v1 webhook."""
    if payload.get("test") is True:
        return {"received": True, "ignored": "test_event"}

    event_id = int(payload.get("id") or 0)
    event_name = str(payload.get("event") or "").strip()
    counter_obj = payload.get("counter") if isinstance(payload.get("counter"), dict) else {}
    branch_obj = payload.get("branch") if isinstance(payload.get("branch"), dict) else {}
    service_obj = payload.get("service") if isinstance(payload.get("service"), dict) else {}

    ext_counter_id = str(counter_obj.get("id") or "").strip()
    ext_counter_name = str(counter_obj.get("name") or "").strip()
    branch_code = str(branch_obj.get("code") or "").strip()

    if not ext_counter_id or event_id <= 0:
        return {"received": True, "ignored": "invalid_event"}

    last_id = await _get_last_event_id(ext_counter_id)
    if event_id <= last_id:
        return {"received": True, "ignored": "duplicate_or_stale"}
    await _set_last_event_id(ext_counter_id, event_id)

    branch, counter = await _find_local_counter(
        db,
        branch_code=branch_code,
        ext_counter_name=ext_counter_name,
    )
    if not branch or not counter:
        logger.warning("Monitor-CS counter not mapped: branch=%s counter=%s (%s)", branch_code, ext_counter_name, ext_counter_id)
        return {"received": True, "ignored": "counter_not_mapped"}

    if event_name == "service.finished":
        result = str(service_obj.get("result") or "completed").strip().lower()
        suggested = "no_transaction" if result == "cancelled" else "transacted"
        await _set_counter_state(
            counter.id,
            {
                "event_id": event_id,
                "event": event_name,
                "can_finish": True,
                "result": result,
                "service_no": service_obj.get("no"),
                "suggested_outcome": suggested,
                "occurred_at": payload.get("occurred_at"),
            },
        )
        await enqueue_branch_counter_updates(
            db,
            branch.id,
            {"event": "monitor_cs.finished", "counter_id": str(counter.id), "result": result},
        )
        await db.commit()
        return {"received": True, "processed": "service.finished", "counter_id": str(counter.id)}

    if event_name == "service.started":
        await _set_counter_state(
            counter.id,
            {
                "event_id": event_id,
                "event": event_name,
                "can_finish": False,
                "result": None,
                "service_no": service_obj.get("no"),
                "suggested_outcome": None,
                "occurred_at": payload.get("occurred_at"),
            },
        )
        await enqueue_branch_counter_updates(
            db,
            branch.id,
            {"event": "monitor_cs.started", "counter_id": str(counter.id)},
        )
        await db.commit()
        return {"received": True, "processed": "service.started", "counter_id": str(counter.id)}

    return {"received": True, "ignored": f"unknown_event:{event_name}"}


async def get_ticket_monitor_status(ticket: Ticket) -> MonitorCsStatus:
    settings = get_settings()
    if not settings.monitor_cs_enabled or not settings.monitor_cs_api_key.get_secret_value().strip():
        return MonitorCsStatus(enabled=False, can_finish=True, status="disabled", message="")

    if not ticket.counter_id:
        return MonitorCsStatus(
            enabled=True,
            can_finish=False,
            status="no_counter",
            message="Loket belum terhubung.",
        )

    state = await _get_counter_state(ticket.counter_id)
    if state and state.get("can_finish") is True:
        result = str(state.get("result") or "completed")
        return MonitorCsStatus(
            enabled=True,
            can_finish=True,
            status="completed",
            visit_status=result,
            visit_outcome=result,
            suggested_outcome=state.get("suggested_outcome"),
            message=f"Layanan di counter CS/XRF selesai ({result}).",
        )

    if state and state.get("event") == "service.started":
        return MonitorCsStatus(
            enabled=True,
            can_finish=False,
            status="in_progress",
            visit_status="serving",
            message="CS/XRF sedang melayani pelanggan di counter.",
        )

    return MonitorCsStatus(
        enabled=True,
        can_finish=False,
        status="waiting_finish",
        visit_status="available",
        message="Menunggu CS menekan 'Tutup & pelanggan berikutnya' di monitor-cs.",
    )
