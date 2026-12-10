import json
import logging
import re
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ..config import get_settings
from ..models import Branch, Counter, Setting, Ticket, TicketStatus
from ..state_machine import ensure_aware, transition, utcnow
from .activity_service import record_ticket_activity
from .branch_service import ensure_standard_services
from .gold_price_service import infer_branch_gold_regions, infer_region_and_province
from .jobs import enqueue_branch_counter_updates
from .queue_service import call_next_ticket_for_counter, complete_ticket, enqueue_ticket_realtime_updates
from .realtime import hub

logger = logging.getLogger("antrian.monitor_cs")

_STATE_TTL_SECONDS = 86_400
_MONITOR_COUNTERS_KEY = "monitor_cs_counters"
_MONITOR_PAUSED_KEY = "monitor_cs_paused_counters"
_MONITOR_READY_COUNTERS_KEY = "monitor_cs_ready_counters"
_local_last_event_by_ext_counter: dict[str, int] = {}
_local_counter_state: dict[str, dict[str, Any]] = {}
_local_call_ids: dict[str, str] = {}

_BRANCH_CODE_ALIASES: dict[str, tuple[str, ...]] = {
    "PST": ("PUSAT",),
    "PETOJO": ("14",),
    "CIKINI": ("15",),
    "BANJARMASIN": ("127",),
    "MELAWAI-BLOK-M": ("BR-6",),
    "CENGKARENG": ("17",),
}

_LOCAL_TO_MONITOR_BRANCH: dict[str, str] = {
    local_code: monitor_code
    for monitor_code, aliases in _BRANCH_CODE_ALIASES.items()
    for local_code in aliases
}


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


def _call_key(ticket_id: uuid.UUID) -> str:
    return f"antrian:monitor_cs:call:{ticket_id}"


async def _get_call_id(ticket_id: uuid.UUID) -> str | None:
    redis_client = hub.redis
    if redis_client is not None:
        try:
            raw = await redis_client.get(_call_key(ticket_id))
            if raw:
                return raw.decode() if isinstance(raw, bytes) else str(raw)
        except Exception:
            pass
    return _local_call_ids.get(str(ticket_id))


async def _set_call_id(ticket_id: uuid.UUID, call_id: str) -> None:
    _local_call_ids[str(ticket_id)] = call_id
    redis_client = hub.redis
    if redis_client is not None:
        try:
            await redis_client.set(_call_key(ticket_id), call_id, ex=_STATE_TTL_SECONDS)
        except Exception:
            pass


async def _clear_call_id(ticket_id: uuid.UUID) -> None:
    _local_call_ids.pop(str(ticket_id), None)
    redis_client = hub.redis
    if redis_client is not None:
        try:
            await redis_client.delete(_call_key(ticket_id))
        except Exception:
            pass


def _resolve_service_type(ticket: Ticket) -> str | None:
    if not ticket.service:
        return None
    code = (ticket.service.code or "").strip().upper()
    if code == "A":
        return "jual"
    if code == "B":
        return "cek"
    if code == "C":
        return "beli"
    name = (ticket.service.name or "").strip().lower()
    if "jual" in name or "buyback" in name:
        return "jual"
    if "beli" in name:
        return "beli"
    if "cek" in name:
        return "cek"
    return None


async def push_call_to_monitor_cs(db: AsyncSession, ticket: Ticket, *, started: bool = False) -> str | None:
    """Send POST /calls to Monitor-CS so the called ticket appears on the CS console."""
    settings = get_settings()
    api_key = settings.monitor_cs_api_key.get_secret_value().strip()
    base_url = settings.monitor_cs_api_base_url.rstrip("/")
    if not settings.monitor_cs_enabled or not api_key or not base_url or not ticket.counter_id:
        return None

    map_row = await db.get(Setting, _MONITOR_COUNTERS_KEY)
    by_local = map_row.value.get("by_local_id") if map_row and isinstance(map_row.value, dict) else None
    mapped = by_local.get(str(ticket.counter_id)) if isinstance(by_local, dict) else None
    ext_counter_id = str(mapped.get("ext_counter_id") or "").strip() if isinstance(mapped, dict) else ""

    payload: dict[str, Any] = {"ticket": ticket.ticket_code}
    if ext_counter_id:
        payload["counter_id"] = ext_counter_id
    elif ticket.branch and ticket.counter:
        branch_code = ticket.branch.code.strip().upper()
        payload["branch"] = _LOCAL_TO_MONITOR_BRANCH.get(branch_code, branch_code)
        payload["counter"] = ticket.counter.name
    else:
        return None

    if ticket.service and ticket.service.name:
        payload["service"] = ticket.service.name[:60]
    service_type = _resolve_service_type(ticket)
    if service_type:
        payload["service_type"] = service_type
    if started:
        payload["started"] = True
    if ticket.called_at:
        payload["called_at"] = ensure_aware(ticket.called_at).isoformat()

    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            resp = await client.post(
                f"{base_url}/calls",
                headers={"Authorization": f"Bearer {api_key}"},
                json=payload,
            )
            resp.raise_for_status()
            body = resp.json()
        call_obj = body.get("call") if isinstance(body, dict) else None
        call_id = str(call_obj.get("id") or "").strip() if isinstance(call_obj, dict) else ""
        if call_id:
            await _set_call_id(ticket.id, call_id)
            return call_id
    except Exception as exc:
        logger.warning("Gagal mengirim POST /calls ke Monitor-CS untuk tiket %s: %s", ticket.ticket_code, exc)
    return None


async def start_call_in_monitor_cs(db: AsyncSession, ticket: Ticket) -> bool:
    """Send POST /calls/{id}/start to Monitor-CS when counter clicks Mulai layanan (v1.3)."""
    settings = get_settings()
    api_key = settings.monitor_cs_api_key.get_secret_value().strip()
    base_url = settings.monitor_cs_api_base_url.rstrip("/")
    if not settings.monitor_cs_enabled or not api_key or not base_url:
        return False

    call_id = await _get_call_id(ticket.id)
    if not call_id:
        created = await push_call_to_monitor_cs(db, ticket, started=True)
        return bool(created)

    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            resp = await client.post(
                f"{base_url}/calls/{call_id}/start",
                headers={"Authorization": f"Bearer {api_key}"},
            )
        if resp.status_code in {200, 204}:
            return True
        if resp.status_code == 409:
            return False
        logger.warning("POST /calls/%s/start di Monitor-CS mengembalikan HTTP %s", call_id, resp.status_code)
    except Exception as exc:
        logger.warning("Gagal mengirim POST /calls/%s/start ke Monitor-CS: %s", call_id, exc)
    return False


async def cancel_call_in_monitor_cs(ticket_id: uuid.UUID) -> bool:
    """Send DELETE /calls/{id} to Monitor-CS when a called ticket is skipped or cancelled."""
    call_id = await _get_call_id(ticket_id)
    if not call_id:
        return False
    settings = get_settings()
    api_key = settings.monitor_cs_api_key.get_secret_value().strip()
    base_url = settings.monitor_cs_api_base_url.rstrip("/")
    if not settings.monitor_cs_enabled or not api_key or not base_url:
        await _clear_call_id(ticket_id)
        return False

    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            resp = await client.delete(
                f"{base_url}/calls/{call_id}",
                headers={"Authorization": f"Bearer {api_key}"},
            )
        if resp.status_code in {200, 204, 404, 409}:
            await _clear_call_id(ticket_id)
            return resp.status_code in {200, 204}
        logger.warning("DELETE /calls/%s di Monitor-CS mengembalikan HTTP %s", call_id, resp.status_code)
    except Exception as exc:
        logger.warning("Gagal membatalkan panggilan %s di Monitor-CS: %s", call_id, exc)
    return False


def _normalize_counter_name(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


async def is_counter_paused(db: AsyncSession, counter_id: uuid.UUID) -> bool:
    row = await db.get(Setting, _MONITOR_PAUSED_KEY)
    if not row or not isinstance(row.value, dict):
        return False
    return bool(row.value.get(str(counter_id), False))


async def set_counter_paused(db: AsyncSession, counter_id: uuid.UUID, paused: bool) -> bool:
    row = await db.get(Setting, _MONITOR_PAUSED_KEY)
    data = dict(row.value) if row and isinstance(row.value, dict) else {}
    data[str(counter_id)] = bool(paused)
    if row is None:
        db.add(Setting(key=_MONITOR_PAUSED_KEY, value=data))
    else:
        row.value = data
    if paused:
        await set_counter_ready_for_next(db, counter_id, False)
    await db.flush()
    return bool(paused)


async def set_counter_ready_for_next(db: AsyncSession, counter_id: uuid.UUID, ready: bool) -> None:
    row = await db.get(Setting, _MONITOR_READY_COUNTERS_KEY)
    data = dict(row.value) if row and isinstance(row.value, dict) else {}
    key = str(counter_id)
    if ready:
        data[key] = True
    else:
        data.pop(key, None)
    if row is None:
        if data:
            db.add(Setting(key=_MONITOR_READY_COUNTERS_KEY, value=data))
    else:
        row.value = data
    await db.flush()


async def dispatch_ready_monitor_cs_counters(db: AsyncSession, branch_id: uuid.UUID) -> int:
    """Call next waiting ticket automatically for counters marked ready when queue was previously empty."""
    row = await db.get(Setting, _MONITOR_READY_COUNTERS_KEY)
    if not row or not isinstance(row.value, dict) or not row.value:
        return 0
    ready_ids = [key for key, is_ready in row.value.items() if is_ready]
    if not ready_ids:
        return 0

    called = 0
    for raw_id in ready_ids:
        try:
            cid = uuid.UUID(raw_id)
        except ValueError:
            continue
        counter = await db.get(Counter, cid)
        if not counter or counter.branch_id != branch_id or not counter.active:
            continue
        if await is_counter_paused(db, counter.id):
            await set_counter_ready_for_next(db, counter.id, False)
            continue
        active_ticket = await _load_active_counter_ticket(db, branch_id=branch_id, counter_id=counter.id)
        if active_ticket is not None:
            await set_counter_ready_for_next(db, counter.id, False)
            continue
        next_ticket = await call_next_ticket_for_counter(
            db,
            branch_id=branch_id,
            counter=counter,
            all_services=True,
            actor=None,
        )
        if next_ticket is not None:
            await set_counter_ready_for_next(db, counter.id, False)
            called += 1
    return called


async def get_counter_monitor_staff_name(db: AsyncSession, counter_id: uuid.UUID) -> str | None:
    row = await db.get(Setting, _MONITOR_COUNTERS_KEY)
    if not row or not isinstance(row.value, dict):
        return None
    by_local = row.value.get("by_local_id")
    if isinstance(by_local, dict):
        entry = by_local.get(str(counter_id))
        if isinstance(entry, dict):
            name = entry.get("staff_name")
            return str(name).strip() or None if name else None
    return None


async def _find_local_counter(
    db: AsyncSession,
    *,
    branch_code: str,
    ext_counter_name: str,
    ext_counter_id: str | None = None,
) -> tuple[Branch | None, Counter | None]:
    if ext_counter_id:
        map_row = await db.get(Setting, _MONITOR_COUNTERS_KEY)
        by_ext = map_row.value.get("by_ext_id") if map_row and isinstance(map_row.value, dict) else None
        if isinstance(by_ext, dict) and isinstance(by_ext.get(ext_counter_id), dict):
            local_id_raw = by_ext[ext_counter_id].get("local_counter_id")
            if local_id_raw:
                try:
                    local_counter = await db.get(Counter, uuid.UUID(str(local_id_raw)))
                    if local_counter and local_counter.active:
                        local_branch = await db.get(Branch, local_counter.branch_id)
                        if local_branch:
                            return local_branch, local_counter
                except ValueError:
                    pass

    normalized_code = branch_code.strip().upper()
    branch = await db.scalar(select(Branch).where(Branch.code == normalized_code))
    if not branch:
        for alias in _BRANCH_CODE_ALIASES.get(normalized_code, ()):
            branch = await db.scalar(select(Branch).where(Branch.code == alias))
            if branch:
                break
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


_POLL_CURSOR_KEY = "antrian:monitor_cs:poll_last_id"
_local_poll_last_id: int | None = None


def _parse_occurred_at(raw: Any) -> datetime | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        return ensure_aware(datetime.fromisoformat(raw.strip().replace("Z", "+00:00")))
    except ValueError:
        return None


async def _load_active_counter_ticket(
    db: AsyncSession,
    *,
    branch_id: uuid.UUID,
    counter_id: uuid.UUID,
    ticket_code: str | None = None,
) -> Ticket | None:
    await db.scalar(
        select(Counter.id)
        .where(Counter.id == counter_id, Counter.branch_id == branch_id)
        .with_for_update()
    )
    load_opts = (
        selectinload(Ticket.service),
        selectinload(Ticket.branch),
        selectinload(Ticket.counter).selectinload(Counter.service),
    )
    if ticket_code:
        by_ticket = (
            await db.execute(
                select(Ticket)
                .options(*load_opts)
                .where(
                    Ticket.branch_id == branch_id,
                    Ticket.ticket_code == ticket_code,
                    Ticket.status.in_([TicketStatus.CALLED, TicketStatus.SERVING]),
                )
                .order_by(Ticket.called_at.desc())
                .with_for_update()
                .limit(1)
            )
        ).scalar_one_or_none()
        if by_ticket is not None:
            return by_ticket
        by_waiting = (
            await db.execute(
                select(Ticket)
                .options(*load_opts)
                .where(
                    Ticket.branch_id == branch_id,
                    Ticket.ticket_code == ticket_code,
                    Ticket.status == TicketStatus.WAITING,
                )
                .order_by(Ticket.queued_at.desc())
                .with_for_update()
                .limit(1)
            )
        ).scalar_one_or_none()
        if by_waiting is not None:
            return by_waiting

    result = await db.execute(
        select(Ticket)
        .options(*load_opts)
        .where(
            Ticket.branch_id == branch_id,
            Ticket.counter_id == counter_id,
            Ticket.status.in_([TicketStatus.CALLED, TicketStatus.SERVING]),
        )
        .order_by(Ticket.called_at.desc())
        .with_for_update()
        .limit(1)
    )
    return result.scalar_one_or_none()


async def process_monitor_cs_event(
    db: AsyncSession,
    payload: dict[str, Any],
    *,
    max_age_seconds: int | None = None,
) -> dict[str, Any]:
    """Process an event from monitor-cs /api/antrian/v1 webhook or polling."""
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

    if max_age_seconds is not None:
        occurred_at = _parse_occurred_at(payload.get("occurred_at"))
        if occurred_at is not None and (utcnow() - occurred_at).total_seconds() > max_age_seconds:
            await _set_last_event_id(ext_counter_id, event_id)
            return {"received": True, "ignored": "expired_event"}

    branch, counter = await _find_local_counter(
        db,
        branch_code=branch_code,
        ext_counter_name=ext_counter_name,
        ext_counter_id=ext_counter_id,
    )
    if not branch or not counter:
        logger.warning("Monitor-CS counter not mapped: branch=%s counter=%s (%s)", branch_code, ext_counter_name, ext_counter_id)
        await _set_last_event_id(ext_counter_id, event_id)
        return {"received": True, "ignored": "counter_not_mapped"}

    event_ticket_code = str(service_obj.get("ticket") or "").strip().upper() or None

    if event_name == "service.finished":
        result = str(service_obj.get("result") or "completed").strip().lower()
        outcome = "no_transaction" if result == "cancelled" else "transacted"
        active_ticket = await _load_active_counter_ticket(
            db,
            branch_id=branch.id,
            counter_id=counter.id,
            ticket_code=event_ticket_code,
        )
        completed_code: str | None = None
        if active_ticket is not None:
            await complete_ticket(
                db,
                active_ticket,
                outcome=outcome,
                actor=None,
                summary=f"Pelayanan tiket {active_ticket.ticket_code} selesai otomatis dari Monitor-CS ({result})",
                metadata={
                    "transaction_outcome": outcome,
                    "source": "monitor_cs",
                    "monitor_cs_event_id": event_id,
                    "monitor_cs_result": result,
                    "service_no": service_obj.get("no"),
                },
            )
            completed_code = active_ticket.ticket_code

        auto_called_code: str | None = None
        if payload.get("call_next") is True and not await is_counter_paused(db, counter.id):
            next_ticket = await call_next_ticket_for_counter(
                db,
                branch_id=branch.id,
                counter=counter,
                all_services=True,
                actor=None,
            )
            if next_ticket is not None:
                auto_called_code = next_ticket.ticket_code
                await set_counter_ready_for_next(db, counter.id, False)
            else:
                await set_counter_ready_for_next(db, counter.id, True)
        else:
            await set_counter_ready_for_next(db, counter.id, False)

        await enqueue_branch_counter_updates(
            db,
            branch.id,
            {
                "event": "monitor_cs.finished",
                "counter_id": str(counter.id),
                "ticket_code": completed_code,
                "auto_called_ticket": auto_called_code,
                "result": result,
            },
        )
        await db.commit()
        await clear_counter_monitor_state(counter.id)
        await _set_last_event_id(ext_counter_id, event_id)
        return {
            "received": True,
            "processed": "service.finished",
            "counter_id": str(counter.id),
            "completed_ticket": completed_code,
            "auto_called_ticket": auto_called_code,
        }

    if event_name == "service.started":
        new_service_id = str(service_obj.get("id") or "").strip() or None
        prev_state = await _get_counter_state(counter.id)
        prev_service_id = str(prev_state.get("service_id") or "").strip() or None if prev_state else None

        active_ticket = await _load_active_counter_ticket(
            db,
            branch_id=branch.id,
            counter_id=counter.id,
            ticket_code=event_ticket_code,
        )
        if (
            active_ticket is not None
            and active_ticket.status == TicketStatus.SERVING
            and prev_service_id
            and new_service_id
            and prev_service_id != new_service_id
        ):
            await complete_ticket(
                db,
                active_ticket,
                outcome="transacted",
                actor=None,
                summary=f"Pelayanan tiket {active_ticket.ticket_code} ditutup otomatis karena transaksi baru dibuka di Monitor-CS",
                metadata={
                    "source": "monitor_cs",
                    "monitor_cs_event_id": event_id,
                    "superseded_by_service_id": new_service_id,
                },
            )
        elif active_ticket is not None and active_ticket.status in {TicketStatus.WAITING, TicketStatus.CALLED}:
            if active_ticket.status == TicketStatus.WAITING:
                transition(active_ticket, TicketStatus.CALLED, counter_id=counter.id)
            transition(active_ticket, TicketStatus.SERVING)
            await record_ticket_activity(
                db,
                active_ticket,
                actor=None,
                action="ticket.started",
                summary=f"Pelayanan tiket {active_ticket.ticket_code} dimulai otomatis dari Monitor-CS",
                metadata={
                    "source": "monitor_cs",
                    "monitor_cs_event_id": event_id,
                    "service_id": new_service_id,
                    "service_no": service_obj.get("no"),
                },
            )
            await enqueue_ticket_realtime_updates(db, active_ticket)
        await set_counter_ready_for_next(db, counter.id, False)
        await _set_counter_state(
            counter.id,
            {
                "event_id": event_id,
                "event": event_name,
                "can_finish": False,
                "result": None,
                "service_id": new_service_id,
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
        await _set_last_event_id(ext_counter_id, event_id)
        return {"received": True, "processed": "service.started", "counter_id": str(counter.id)}

    await _set_last_event_id(ext_counter_id, event_id)
    return {"received": True, "ignored": f"unknown_event:{event_name}"}


async def _get_poll_cursor() -> int | None:
    redis_client = hub.redis
    if redis_client is not None:
        try:
            raw = await redis_client.get(_POLL_CURSOR_KEY)
            if raw is not None:
                return int(raw)
        except Exception:
            pass
    return _local_poll_last_id


async def _set_poll_cursor(last_id: int) -> None:
    global _local_poll_last_id
    _local_poll_last_id = last_id
    redis_client = hub.redis
    if redis_client is not None:
        try:
            await redis_client.set(_POLL_CURSOR_KEY, str(last_id), ex=30 * 86_400)
        except Exception:
            pass


async def poll_monitor_cs_events(db: AsyncSession, *, force: bool = False) -> int:
    """Poll GET /events from Monitor-CS (Cara B) and process new events."""
    settings = get_settings()
    api_key = settings.monitor_cs_api_key.get_secret_value().strip()
    base_url = settings.monitor_cs_api_base_url.rstrip("/")
    if not settings.monitor_cs_enabled or (not force and not settings.monitor_cs_poll_enabled) or not api_key or not base_url:
        return 0

    headers = {"Authorization": f"Bearer {api_key}"}
    cursor = await _get_poll_cursor()
    processed_count = 0

    async with httpx.AsyncClient(timeout=8.0) as client:
        if cursor is None:
            resp = await client.get(f"{base_url}/events", headers=headers)
            resp.raise_for_status()
            body = resp.json()
            initial_id = int(body.get("last_id") or 0)
            await _set_poll_cursor(initial_id)
            return 0

        while True:
            resp = await client.get(
                f"{base_url}/events",
                params={"after": cursor, "limit": 50},
                headers=headers,
            )
            resp.raise_for_status()
            body = resp.json()
            events = body.get("data") or []
            for ev in events:
                if isinstance(ev, dict):
                    await process_monitor_cs_event(db, ev, max_age_seconds=900)
                    processed_count += 1
            new_last_id = body.get("last_id")
            if new_last_id is not None:
                cursor = max(cursor, int(new_last_id))
                await _set_poll_cursor(cursor)
            if not body.get("has_more"):
                break
    return processed_count


async def sync_monitor_cs_counters(db: AsyncSession) -> int:
    """Pull GET /counters from Monitor-CS every 1 minute to sync counter.id mapping, names, and active CS staff."""
    settings = get_settings()
    api_key = settings.monitor_cs_api_key.get_secret_value().strip()
    base_url = settings.monitor_cs_api_base_url.rstrip("/")
    if not settings.monitor_cs_enabled or not api_key or not base_url:
        return 0

    headers = {"Authorization": f"Bearer {api_key}"}
    async with httpx.AsyncClient(timeout=8.0) as client:
        resp = await client.get(f"{base_url}/counters", headers=headers)
        resp.raise_for_status()
        body = resp.json()

    items = body.get("data") if isinstance(body, dict) else None
    if not isinstance(items, list):
        return 0

    by_ext_id: dict[str, dict[str, Any]] = {}
    by_local_id: dict[str, dict[str, Any]] = {}
    seen_local_counter_ids: set[uuid.UUID] = set()
    synced_branch_ids: set[uuid.UUID] = set()
    synced = 0

    for item in items:
        if not isinstance(item, dict):
            continue
        ext_id = str(item.get("id") or "").strip()
        ext_name = str(item.get("name") or "").strip()
        branch_obj = item.get("branch") if isinstance(item.get("branch"), dict) else {}
        staff_obj = item.get("staff") if isinstance(item.get("staff"), dict) else {}
        branch_code = str(branch_obj.get("code") or "").strip()
        ext_branch_name = str(branch_obj.get("name") or "").strip()
        if not ext_id or not branch_code:
            continue

        branch, counter = await _find_local_counter(
            db,
            branch_code=branch_code,
            ext_counter_name=ext_name,
            ext_counter_id=ext_id,
        )
        if not branch:
            karat_region, buyback_region = infer_branch_gold_regions(branch_code, ext_branch_name)
            region, province = infer_region_and_province(branch_code, ext_branch_name)
            branch = Branch(
                code=branch_code.upper()[:24],
                name=(ext_branch_name or branch_code.upper())[:120],
                gold_karat_region=karat_region,
                gold_buyback_region=buyback_region,
                region=region,
                province=province,
                active=True,
            )
            db.add(branch)
            await db.flush()
            await ensure_standard_services(db, branch.id)
        elif ext_branch_name and branch.name != ext_branch_name[:120]:
            branch.name = ext_branch_name[:120]

        synced_branch_ids.add(branch.id)

        if not counter:
            candidate_name = (ext_name or f"Counter {ext_id[:6]}")[:80]
            existing_same_name = await db.scalar(
                select(Counter).where(Counter.branch_id == branch.id, Counter.name == candidate_name)
            )
            if existing_same_name:
                counter = existing_same_name
            else:
                counter = Counter(branch_id=branch.id, name=candidate_name, active=True)
                db.add(counter)
                await db.flush()
        else:
            counter.active = True
            if ext_name and counter.name != ext_name[:80]:
                collision = await db.scalar(
                    select(Counter).where(
                        Counter.branch_id == branch.id,
                        Counter.name == ext_name[:80],
                        Counter.id != counter.id,
                    )
                )
                if not collision:
                    counter.name = ext_name[:80]

        seen_local_counter_ids.add(counter.id)
        staff_name = str(staff_obj.get("name") or "").strip() or None if staff_obj else None
        entry = {
            "ext_counter_id": ext_id,
            "local_counter_id": str(counter.id),
            "branch_id": str(branch.id),
            "ext_branch_id": str(branch_obj.get("id") or "") or None,
            "crm_outlet_id": branch_obj.get("crm_outlet_id"),
            "name": counter.name,
            "staff_id": str(staff_obj.get("id") or "") or None if staff_obj else None,
            "crm_cs_id": staff_obj.get("crm_cs_id") if staff_obj else None,
            "staff_name": staff_name,
            "status": str(item.get("status") or "available"),
        }
        by_ext_id[ext_id] = entry
        by_local_id[str(counter.id)] = entry
        synced += 1

    row = await db.get(Setting, _MONITOR_COUNTERS_KEY)
    prev_by_local = (
        set((row.value.get("by_local_id") or {}).keys())
        if row and isinstance(row.value, dict) and isinstance(row.value.get("by_local_id"), dict)
        else set()
    )

    if synced_branch_ids and prev_by_local:
        all_branch_counters = (
            await db.execute(select(Counter).where(Counter.branch_id.in_(list(synced_branch_ids))))
        ).scalars().all()
        for local_counter in all_branch_counters:
            if (
                str(local_counter.id) in prev_by_local
                and local_counter.id not in seen_local_counter_ids
                and local_counter.active
            ):
                local_counter.active = False

    if synced:
        payload = {"by_ext_id": by_ext_id, "by_local_id": by_local_id}
        if row is None:
            db.add(Setting(key=_MONITOR_COUNTERS_KEY, value=payload))
        else:
            row.value = payload
        await db.commit()
    return synced


async def get_ticket_monitor_status(ticket: Ticket) -> MonitorCsStatus:
    settings = get_settings()
    if not settings.monitor_cs_enabled or not settings.monitor_cs_api_key.get_secret_value().strip():
        return MonitorCsStatus(enabled=False, can_finish=True, status="disabled", message="")

    if not ticket.counter_id:
        return MonitorCsStatus(
            enabled=True,
            can_finish=False,
            status="no_counter",
            message="Counter belum terhubung.",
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


class MonitorCsVerifyError(Exception):
    def __init__(self, status_code: int, detail: str, headers: dict[str, str] | None = None):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail
        self.headers = headers or {}


async def verify_monitor_cs_staff(
    *,
    username: str,
    pin: str,
    branch_code: str | None = None,
) -> dict[str, Any]:
    """Verify staff username + PIN against Monitor-CS POST /staff/verify (v1.4). Never stores or logs PIN."""
    settings = get_settings()
    api_key = settings.monitor_cs_api_key.get_secret_value().strip()
    base_url = settings.monitor_cs_api_base_url.rstrip("/")
    if not settings.monitor_cs_enabled or not api_key or not base_url:
        raise MonitorCsVerifyError(503, "Integrasi Monitoring CS belum aktif atau belum dikonfigurasi.")

    payload: dict[str, Any] = {"username": username.strip(), "pin": pin}
    if branch_code and branch_code.strip():
        normalized = branch_code.strip().upper()
        payload["branch"] = _LOCAL_TO_MONITOR_BRANCH.get(normalized, normalized)

    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.post(
                f"{base_url}/staff/verify",
                headers={"Authorization": f"Bearer {api_key}"},
                json=payload,
            )
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("Gagal menghubungi Monitor-CS POST /staff/verify: %s", exc)
        raise MonitorCsVerifyError(503, "Layanan verifikasi Monitoring CS sedang tidak tersedia.") from exc

    body: dict[str, Any] = {}
    try:
        parsed = resp.json()
        if isinstance(parsed, dict):
            body = parsed
    except ValueError:
        body = {}

    if resp.status_code == 200 and body.get("valid") is True and isinstance(body.get("staff"), dict):
        return body

    err_obj = body.get("error") if isinstance(body.get("error"), dict) else {}
    err_code = str(err_obj.get("code") or "").strip().lower()
    err_msg = str(err_obj.get("message") or "").strip()

    if resp.status_code == 401 or err_code == "invalid_credentials":
        raise MonitorCsVerifyError(401, err_msg or "Username atau PIN Monitoring CS salah.")
    if err_code == "wrong_branch":
        raise MonitorCsVerifyError(403, err_msg or "Akun Anda bukan petugas cabang tersebut.")
    if resp.status_code == 403 or err_code == "account_inactive":
        raise MonitorCsVerifyError(403, err_msg or "Akun Monitoring CS Anda tidak aktif.")
    if resp.status_code == 429 or err_code == "too_many_attempts":
        headers = {"Retry-After": resp.headers["Retry-After"]} if resp.headers.get("Retry-After") else {}
        raise MonitorCsVerifyError(
            429,
            err_msg or "Terlalu banyak percobaan PIN salah. Akun terkunci sementara 5 menit.",
            headers=headers,
        )

    logger.warning("Monitor-CS /staff/verify mengembalikan HTTP %s (%s)", resp.status_code, err_code or "unknown")
    raise MonitorCsVerifyError(503, err_msg or "Verifikasi Monitoring CS gagal. Silakan coba beberapa saat lagi.")


async def find_monitor_cs_counter_for_staff(
    db: AsyncSession,
    *,
    staff_id: str,
    branch_id: uuid.UUID | None,
) -> uuid.UUID | None:
    """Resolve local Counter.id assigned to a Monitor-CS staff_id, falling back to first active branch counter."""
    map_row = await db.get(Setting, _MONITOR_COUNTERS_KEY)
    by_local = map_row.value.get("by_local_id") if map_row and isinstance(map_row.value, dict) else None
    if isinstance(by_local, dict):
        for local_id, entry in by_local.items():
            if not isinstance(entry, dict):
                continue
            if str(entry.get("staff_id") or "") == staff_id:
                try:
                    cid = uuid.UUID(str(local_id))
                except ValueError:
                    continue
                counter = await db.get(Counter, cid)
                if counter and counter.active and (branch_id is None or counter.branch_id == branch_id):
                    return counter.id

    if branch_id is not None:
        first_counter = await db.scalar(
            select(Counter)
            .where(Counter.branch_id == branch_id, Counter.active.is_(True))
            .order_by(Counter.name.asc())
            .limit(1)
        )
        if first_counter:
            return first_counter.id
    return None
