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
    service_id: str = "c91274e3-0ffc-4332-9b51-f86f55e1d8ac",
    call_next: bool | None = None,
) -> dict:
    payload = {
        "id": event_id,
        "event": event,
        "occurred_at": "2026-12-03T04:21:09.512Z",
        "test": test,
        "branch": {"id": "d9026a01-9e16-4baa-aae6-2a81af75ec1c", "code": branch_code, "name": "RAJA EMAS - PUSAT"},
        "counter": {"id": ext_counter_id, "name": counter_name, "status": "available" if event == "service.finished" else "serving"},
        "service": {
            "id": service_id,
            "no": "RE/2026/00012",
            "type": "jual",
            "type_label": "Jual (buyback)",
            "started_at": "2026-12-03T04:02:40.100Z",
            "finished_at": "2026-12-03T04:21:09.512Z" if event == "service.finished" else None,
            "result": result,
        },
    }
    if call_next is not None:
        payload["call_next"] = call_next
    return payload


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


@pytest.mark.asyncio
async def test_monitor_cs_call_next_and_pause_jeda(client, clean_db):
    use_user(clean_db.staff)
    t1 = await client.post(
        "/api/tickets/backup",
        json={"service_id": str(clean_db.services["A"].id), "customer_name": "Pelanggan 1"},
    )
    t2 = await client.post(
        "/api/tickets/backup",
        json={"service_id": str(clean_db.services["A"].id), "customer_name": "Pelanggan 2"},
    )
    t3 = await client.post(
        "/api/tickets/backup",
        json={"service_id": str(clean_db.services["A"].id), "customer_name": "Pelanggan 3"},
    )
    assert t1.status_code == 201 and t2.status_code == 201 and t3.status_code == 201
    t1_id = uuid.UUID(t1.json()["id"])
    t2_id = uuid.UUID(t2.json()["id"])
    t3_id = uuid.UUID(t3.json()["id"])
    t2_code = t2.json()["ticket_code"]

    called1 = await client.post(f"/api/counters/{clean_db.counter_a.id}/call-next")
    assert called1.status_code == 200

    # service.finished with call_next=True auto-calls t2
    fin1 = await client.post(
        "/api/webhooks/monitor-cs",
        headers={"Authorization": "Bearer test-monitor-cs-key-123456"},
        json=_event_payload(event_id=401, event="service.finished", result="completed", call_next=True),
    )
    assert fin1.status_code == 200
    assert fin1.json()["auto_called_ticket"] == t2_code

    async with SessionLocal() as db:
        db_t1 = await db.scalar(select(Ticket).where(Ticket.id == t1_id))
        db_t2 = await db.scalar(select(Ticket).where(Ticket.id == t2_id))
        assert db_t1.status == TicketStatus.COMPLETED
        assert db_t2.status == TicketStatus.CALLED

    # Pause (Jeda) the counter
    pause_res = await client.post(
        f"/api/counters/{clean_db.counter_a.id}/pause",
        json={"paused": True},
    )
    assert pause_res.status_code == 200
    assert pause_res.json()["paused"] is True

    mine = await client.get("/api/counters/mine")
    assert mine.status_code == 200
    assert mine.json()["paused"] is True

    # service.finished with call_next=True while paused must NOT auto-call t3
    fin2 = await client.post(
        "/api/webhooks/monitor-cs",
        headers={"Authorization": "Bearer test-monitor-cs-key-123456"},
        json=_event_payload(event_id=402, event="service.finished", result="completed", call_next=True),
    )
    assert fin2.status_code == 200
    assert fin2.json().get("auto_called_ticket") is None

    async with SessionLocal() as db:
        db_t2 = await db.scalar(select(Ticket).where(Ticket.id == t2_id))
        db_t3 = await db.scalar(select(Ticket).where(Ticket.id == t3_id))
        assert db_t2.status == TicketStatus.COMPLETED
        assert db_t3.status == TicketStatus.WAITING


@pytest.mark.asyncio
async def test_monitor_cs_service_started_different_service_closes_previous_serving(client, clean_db):
    use_user(clean_db.staff)
    t1 = await client.post(
        "/api/tickets/backup",
        json={"service_id": str(clean_db.services["A"].id), "customer_name": "Pelanggan 1"},
    )
    assert t1.status_code == 201
    t1_id = uuid.UUID(t1.json()["id"])

    called1 = await client.post(f"/api/counters/{clean_db.counter_a.id}/call-next")
    assert called1.status_code == 200

    # First service.started (service_id A) -> CALLED -> SERVING
    s1 = await client.post(
        "/api/webhooks/monitor-cs",
        headers={"Authorization": "Bearer test-monitor-cs-key-123456"},
        json=_event_payload(
            event_id=501,
            event="service.started",
            result=None,
            service_id="11111111-1111-1111-1111-111111111111",
        ),
    )
    assert s1.status_code == 200

    async with SessionLocal() as db:
        db_t1 = await db.scalar(select(Ticket).where(Ticket.id == t1_id))
        assert db_t1.status == TicketStatus.SERVING

    # Second service.started with a DIFFERENT service.id while t1 is SERVING -> closes t1
    s2 = await client.post(
        "/api/webhooks/monitor-cs",
        headers={"Authorization": "Bearer test-monitor-cs-key-123456"},
        json=_event_payload(
            event_id=502,
            event="service.started",
            result=None,
            service_id="22222222-2222-2222-2222-222222222222",
        ),
    )
    assert s2.status_code == 200
    assert s2.json()["processed"] == "service.started"
    async with SessionLocal() as db:
        db_t1_after = await db.scalar(select(Ticket).where(Ticket.id == t1_id))
        assert db_t1_after.status == TicketStatus.COMPLETED

    async with SessionLocal() as db:
        db_t1 = await db.scalar(select(Ticket).where(Ticket.id == t1_id))
        assert db_t1.status == TicketStatus.COMPLETED


@pytest.mark.asyncio
async def test_monitor_cs_sync_counters_maps_id_and_staff_name(client, clean_db, monkeypatch):
    ext_id = "99999999-8888-7777-6666-555555555555"

    class FakeResponse:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {
                "data": [
                    {
                        "id": ext_id,
                        "name": "Counter 1",
                        "status": "serving",
                        "branch": {"code": "PST"},
                        "staff": {"id": "staff-1", "name": "Siti Rahma"},
                    }
                ]
            }

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, url, headers=None):
            assert url.endswith("/counters")
            return FakeResponse()

    monkeypatch.setattr(monitor_cs.httpx, "AsyncClient", FakeClient)

    async with SessionLocal() as db:
        result = await monitor_cs.sync_monitor_cs_counters(db)
        assert result == 1

    use_user(clean_db.staff)
    mine = await client.get("/api/counters/mine")
    assert mine.status_code == 200
    assert mine.json()["monitor_cs_staff_name"] == "Siti Rahma"
