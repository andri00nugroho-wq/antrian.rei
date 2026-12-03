import uuid

import pytest
from conftest import use_user
from sqlalchemy import select

from app.config import get_settings
from app.database import SessionLocal
from app.models import Ticket, TicketStatus
from app.services import monitor_cs


@pytest.fixture(autouse=True)
def configure_monitor_cs(monkeypatch):
    monkeypatch.setenv("MONITOR_CS_ENABLED", "true")
    monkeypatch.setenv("MONITOR_CS_API_KEY", "test-monitor-cs-key-123456")
    get_settings.cache_clear()
    monitor_cs._local_last_event_by_ext_counter.clear()
    monitor_cs._local_counter_state.clear()
    monitor_cs._local_poll_last_id = None
    yield
    get_settings.cache_clear()
    monitor_cs._local_last_event_by_ext_counter.clear()
    monitor_cs._local_counter_state.clear()
    monitor_cs._local_poll_last_id = None


def _event_payload(
    *,
    event_id: int,
    event: str = "service.finished",
    test: bool = False,
    result: str | None = "completed",
    branch_code: str = "PST",
    counter_name: str = "Counter 1",
    ext_counter_id: str = "042d2f6c-2ba3-4e3c-9395-4fb39a75411d",
) -> dict:
    return {
        "id": event_id,
        "event": event,
        "occurred_at": "2026-12-03T04:21:09.512Z",
        "test": test,
        "branch": {"id": "d9026a01-9e16-4baa-aae6-2a81af75ec1c", "code": branch_code, "name": "RAJA EMAS - PUSAT"},
        "counter": {"id": ext_counter_id, "name": counter_name, "status": "available" if event == "service.finished" else "serving"},
        "service": {
            "id": "c91274e3-0ffc-4332-9b51-f86f55e1d8ac",
            "no": "RE/2026/00012",
            "type": "jual",
            "type_label": "Jual (buyback)",
            "started_at": "2026-12-03T04:02:40.100Z",
            "finished_at": "2026-12-03T04:21:09.512Z" if event == "service.finished" else None,
            "result": result,
        },
    }


@pytest.mark.asyncio
async def test_monitor_cs_webhook_auth_and_test_event(client, clean_db):
    # Missing / wrong API key -> 401
    res = await client.post("/api/webhooks/monitor-cs", json=_event_payload(event_id=100))
    assert res.status_code == 401

    res = await client.post(
        "/api/webhooks/monitor-cs",
        headers={"Authorization": "Bearer wrong-key"},
        json=_event_payload(event_id=100),
    )
    assert res.status_code == 401

    # Create a ticket and call it to Loket 1
    use_user(clean_db.staff)
    created = await client.post(
        "/api/tickets/backup",
        json={"service_id": str(clean_db.services["A"].id), "customer_name": "Budi", "phone": "628123450001"},
    )
    assert created.status_code == 201
    ticket_id = uuid.UUID(created.json()["id"])

    called = await client.post(f"/api/counters/{clean_db.counter_a.id}/call-next")
    assert called.status_code == 200

    # Test event (test: true) must be ignored and keep ticket active
    test_res = await client.post(
        "/api/webhooks/monitor-cs",
        headers={"Authorization": "Bearer test-monitor-cs-key-123456"},
        json=_event_payload(event_id=101, test=True),
    )
    assert test_res.status_code == 200
    assert test_res.json()["ignored"] == "test_event"

    async with SessionLocal() as db:
        ticket = await db.scalar(select(Ticket).where(Ticket.id == ticket_id))
        assert ticket.status == TicketStatus.CALLED


@pytest.mark.asyncio
async def test_monitor_cs_service_finished_completes_ticket_and_allows_call_next(client, clean_db):
    # Create two waiting tickets for service A
    use_user(clean_db.staff)
    t1 = await client.post(
        "/api/tickets/backup",
        json={"service_id": str(clean_db.services["A"].id), "customer_name": "Pelanggan 1", "phone": "628123450011"},
    )
    t2 = await client.post(
        "/api/tickets/backup",
        json={"service_id": str(clean_db.services["A"].id), "customer_name": "Pelanggan 2", "phone": "628123450012"},
    )
    assert t1.status_code == 201 and t2.status_code == 201
    t1_id = uuid.UUID(t1.json()["id"])
    t1_code = t1.json()["ticket_code"]
    t2_code = t2.json()["ticket_code"]

    called1 = await client.post(f"/api/counters/{clean_db.counter_a.id}/call-next")
    assert called1.status_code == 200

    # Cannot call next while t1 is still active
    blocked = await client.post(f"/api/counters/{clean_db.counter_a.id}/call-next")
    assert blocked.status_code == 409

    # service.started transitions CALLED -> SERVING
    started_res = await client.post(
        "/api/webhooks/monitor-cs",
        headers={"Authorization": "Bearer test-monitor-cs-key-123456"},
        json=_event_payload(event_id=200, event="service.started", result=None),
    )
    assert started_res.status_code == 200
    assert started_res.json()["processed"] == "service.started"

    async with SessionLocal() as db:
        ticket = await db.scalar(select(Ticket).where(Ticket.id == t1_id))
        assert ticket.status == TicketStatus.SERVING

    # service.finished automatically completes t1
    finished_res = await client.post(
        "/api/webhooks/monitor-cs",
        headers={"Authorization": "Bearer test-monitor-cs-key-123456"},
        json=_event_payload(event_id=201, event="service.finished", result="completed"),
    )
    assert finished_res.status_code == 200
    assert finished_res.json()["processed"] == "service.finished"
    assert finished_res.json()["completed_ticket"] == t1_code

    async with SessionLocal() as db:
        ticket = await db.scalar(select(Ticket).where(Ticket.id == t1_id))
        assert ticket.status == TicketStatus.COMPLETED
        assert ticket.transaction_outcome == "transacted"

    # Duplicate / older event id must be ignored
    dup_res = await client.post(
        "/api/webhooks/monitor-cs",
        headers={"Authorization": "Bearer test-monitor-cs-key-123456"},
        json=_event_payload(event_id=201, event="service.finished", result="completed"),
    )
    assert dup_res.status_code == 200
    assert dup_res.json()["ignored"] == "duplicate_or_stale"

    # Now Loket 1 can immediately call the next queue number!
    called2 = await client.post(f"/api/counters/{clean_db.counter_a.id}/call-next")
    assert called2.status_code == 200
    assert called2.json()["ticket"]["ticket_code"] == t2_code


@pytest.mark.asyncio
async def test_monitor_cs_service_finished_from_called_and_cancelled_outcome(client, clean_db):
    use_user(clean_db.staff)
    t1 = await client.post(
        "/api/tickets/backup",
        json={"service_id": str(clean_db.services["A"].id), "customer_name": "Pelanggan 1"},
    )
    assert t1.status_code == 201
    t1_id = uuid.UUID(t1.json()["id"])

    called1 = await client.post(f"/api/counters/{clean_db.counter_a.id}/call-next")
    assert called1.status_code == 200

    # service.finished directly while ticket is still CALLED and result=cancelled
    finished_res = await client.post(
        "/api/webhooks/monitor-cs",
        headers={"Authorization": "Bearer test-monitor-cs-key-123456"},
        json=_event_payload(event_id=300, event="service.finished", result="cancelled"),
    )
    assert finished_res.status_code == 200
    assert finished_res.json()["processed"] == "service.finished"

    async with SessionLocal() as db:
        ticket = await db.scalar(select(Ticket).where(Ticket.id == t1_id))
        assert ticket.status == TicketStatus.COMPLETED
        assert ticket.transaction_outcome == "no_transaction"
