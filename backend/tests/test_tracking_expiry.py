import uuid
from datetime import timedelta

import pytest
from conftest import use_user
from sqlalchemy import select

from app.database import SessionLocal
from app.models import Ticket, TicketStatus, WaMessage
from app.state_machine import utcnow


@pytest.mark.asyncio
async def test_kiosk_uses_shortlink_when_enabled(client, clean_db, monkeypatch):
    use_user(clean_db.staff)
    async def fake_shorten(url: str) -> str:
        return "https://s.rajaemas.cloud/abc123"

    monkeypatch.setattr("app.api.routes.kiosk.shorten_url", fake_shorten)
    monkeypatch.setenv("TIKET_WORKERS_ENABLED", "true")
    from app.config import get_settings
    get_settings.cache_clear()
    try:
        res = await client.post(
            "/api/kiosk/tickets",
            json={
                "branch_code": clean_db.branch.code,
                "service_id": str(clean_db.services["A"].id),
                "customer_name": "Siti",
                "phone": "085739164347",
            },
        )
        assert res.status_code == 201
        token = res.json()["token"]
        async with SessionLocal() as db:
            ticket = await db.scalar(select(Ticket).where(Ticket.token == token))
            msg = await db.scalar(select(WaMessage).where(WaMessage.ticket_id == ticket.id))
            assert msg is not None
            assert "https://s.rajaemas.cloud/abc123" in msg.payload["text"]
    finally:
        get_settings.cache_clear()


@pytest.mark.asyncio
async def test_tracking_expires_after_3_calls_and_15_minutes(client, clean_db):
    use_user(clean_db.staff)
    created = await client.post(
        "/api/tickets/backup",
        json={"service_id": str(clean_db.services["A"].id), "customer_name": "Budi"},
    )
    assert created.status_code == 201
    ticket_id = uuid.UUID(created.json()["id"])
    token = created.json()["token"]

    # Call 1
    assert (await client.post(f"/api/counters/{clean_db.counter_a.id}/call-next")).status_code == 200
    # Call 2
    assert (await client.post(f"/api/tickets/{ticket_id}/recall")).status_code == 200
    # Call 3
    assert (await client.post(f"/api/tickets/{ticket_id}/recall")).status_code == 200

    # Within 15 minutes of 3rd call -> tracking link still active (200)
    res_active = await client.get(f"/api/tickets/{token}")
    assert res_active.status_code == 200
    assert res_active.json()["call_count"] == 3

    # Simulate 15 minutes elapsed after 3rd call -> tracking link expires (410)
    async with SessionLocal() as db:
        ticket = await db.scalar(select(Ticket).where(Ticket.id == ticket_id))
        ticket.called_at = utcnow() - timedelta(minutes=15, seconds=1)
        await db.commit()

    res_expired = await client.get(f"/api/tickets/{token}")
    assert res_expired.status_code == 410
    assert "15 menit" in res_expired.json()["detail"]
    assert "ambil nomor antrian baru" in res_expired.json()["detail"].lower()

    async with SessionLocal() as db:
        ticket = await db.scalar(select(Ticket).where(Ticket.id == ticket_id))
        assert ticket.status == TicketStatus.CANCELLED
        assert ticket.transaction_outcome == "expired"


@pytest.mark.asyncio
async def test_tracking_expires_when_transaction_completed(client, clean_db):
    use_user(clean_db.staff)
    created = await client.post(
        "/api/tickets/backup",
        json={"service_id": str(clean_db.services["A"].id), "customer_name": "Andi"},
    )
    assert created.status_code == 201
    ticket_id = uuid.UUID(created.json()["id"])
    token = created.json()["token"]

    assert (await client.post(f"/api/counters/{clean_db.counter_a.id}/call-next")).status_code == 200
    assert (await client.post(f"/api/tickets/{ticket_id}/start")).status_code == 200

    # Still active while serving
    assert (await client.get(f"/api/tickets/{token}")).status_code == 200

    # Finish transaction -> still active during 5-minute grace window, then expires (410)
    assert (await client.post(f"/api/tickets/{ticket_id}/finish")).status_code == 200
    assert (await client.get(f"/api/tickets/{token}")).status_code == 200

    async with SessionLocal() as db:
        ticket = await db.scalar(select(Ticket).where(Ticket.id == ticket_id))
        ticket.completed_at = utcnow() - timedelta(minutes=5, seconds=1)
        await db.commit()

    res_done = await client.get(f"/api/tickets/{token}")
    assert res_done.status_code == 410
    assert "tidak aktif" in res_done.json()["detail"].lower()
