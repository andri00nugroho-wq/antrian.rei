import uuid
from datetime import time, timedelta

import pytest
from conftest import use_user
from sqlalchemy import select
from test_branch_superadmin import create_superadmin

from app.database import SessionLocal
from app.models import (
    ActivityLog,
    Booking,
    BookingStatus,
    Branch,
    DeliveryStatus,
    MessageDirection,
    QrToken,
    Service,
    SessionStatus,
    Ticket,
    WaMessage,
    WaSession,
)
from app.services.queue_service import business_today, create_ticket
from app.state_machine import utcnow


@pytest.mark.asyncio
async def test_superadmin_ticket_single_and_bulk_delete_with_fk_cleanup(client, clean_db) -> None:
    svc_a = clean_db.services["A"]
    async with SessionLocal() as db:
        t1 = await create_ticket(
            db,
            svc_a.id,
            branch_id=clean_db.branch.id,
            customer_name="Budi Satu",
            phone="628111111111",
            source="kiosk",
        )
        t2 = await create_ticket(
            db,
            svc_a.id,
            branch_id=clean_db.branch.id,
            customer_name="Sari Dua",
            phone="628222222222",
            source="kiosk",
        )
        t3 = await create_ticket(
            db,
            svc_a.id,
            branch_id=clean_db.branch.id,
            customer_name="Andi Tiga",
            phone="628333333333",
            source="kiosk",
        )
        now = utcnow()
        qr = QrToken(
            branch_id=clean_db.branch.id,
            ticket_id=t1.id,
            token=f"tok-{uuid.uuid4().hex[:8]}",
            expires_at=now + timedelta(minutes=10),
            used_at=now,
        )
        db.add(qr)
        await db.flush()
        sess = WaSession(
            branch_id=clean_db.branch.id,
            phone="628111111111",
            qr_token_id=qr.id,
            status=SessionStatus.COMPLETED,
            ticket_id=t1.id,
            expires_at=now + timedelta(minutes=10),
        )
        db.add(sess)
        await db.flush()
        msg = WaMessage(
            branch_id=clean_db.branch.id,
            session_id=sess.id,
            ticket_id=t1.id,
            direction=MessageDirection.OUTBOUND,
            kind="ticket_created",
            delivery_status=DeliveryStatus.SENT,
        )
        booking = Booking(
            branch_id=clean_db.branch.id,
            service_id=svc_a.id,
            ticket_id=t1.id,
            booking_date=business_today(),
            booking_time=time(10, 0),
            customer_name="Budi Satu",
            phone="628111111111",
            status=BookingStatus.CONFIRMED,
        )
        db.add_all([msg, booking])
        await db.commit()
        qr_id, sess_id, msg_id, booking_id = qr.id, sess.id, msg.id, booking.id

    # Non-superadmin forbidden
    use_user(clean_db.admin)
    assert (await client.delete(f"/api/superadmin/tickets/{t1.id}")).status_code == 403
    assert (
        await client.post("/api/superadmin/tickets/bulk-delete", json={"ticket_ids": [str(t1.id)]})
    ).status_code == 403
    assert (
        await client.post("/api/superadmin/customers/bulk-delete", json={"delete_all": True})
    ).status_code == 403

    superadmin = await create_superadmin()
    use_user(superadmin)

    # Single delete nullifies FKs cleanly
    single_res = await client.delete(f"/api/superadmin/tickets/{t1.id}")
    assert single_res.status_code == 200
    assert single_res.json()["deleted_count"] == 1

    async with SessionLocal() as db:
        assert await db.get(Ticket, t1.id) is None
        assert (await db.get(QrToken, qr_id)).ticket_id is None
        assert (await db.get(WaSession, sess_id)).ticket_id is None
        assert (await db.get(WaMessage, msg_id)).ticket_id is None
        assert (await db.get(Booking, booking_id)).ticket_id is None
        logs = (
            await db.scalars(
                select(ActivityLog).where(ActivityLog.action == "superadmin.ticket.deleted")
            )
        ).all()
        assert len(logs) == 1

    # Bulk delete selected IDs
    bulk_sel_res = await client.post(
        "/api/superadmin/tickets/bulk-delete",
        json={"ticket_ids": [str(t2.id)]},
    )
    assert bulk_sel_res.status_code == 200
    assert bulk_sel_res.json()["deleted_count"] == 1

    async with SessionLocal() as db:
        assert await db.get(Ticket, t2.id) is None
        assert await db.get(Ticket, t3.id) is not None

    # Bulk delete all with filter (non-matching leaves t3 intact, matching deletes t3)
    no_match = await client.post(
        "/api/superadmin/tickets/bulk-delete",
        json={"delete_all": True, "search": "TIDAK-ADA"},
    )
    assert no_match.status_code == 200
    assert no_match.json()["deleted_count"] == 0

    delete_all_res = await client.post(
        "/api/superadmin/tickets/bulk-delete",
        json={"delete_all": True},
    )
    assert delete_all_res.status_code == 200
    assert delete_all_res.json()["deleted_count"] == 1


@pytest.mark.asyncio
async def test_superadmin_customers_bulk_delete(client, clean_db) -> None:
    svc_a = clean_db.services["A"]
    async with SessionLocal() as db:
        b2 = Branch(code="CBG2", name="Cabang Dua", active=True)
        db.add(b2)
        await db.flush()
        s2 = Service(branch_id=b2.id, code="A", name="Layanan A", avg_duration_minutes=10, active=True, sort_order=1)
        db.add(s2)
        await db.flush()

        await create_ticket(
            db,
            svc_a.id,
            branch_id=clean_db.branch.id,
            customer_name="Pelanggan A",
            phone="628555000111",
            source="kiosk",
        )
        await create_ticket(
            db,
            svc_a.id,
            branch_id=clean_db.branch.id,
            customer_name="Pelanggan A",
            phone="628555000111",
            source="kiosk",
        )
        await create_ticket(
            db,
            s2.id,
            branch_id=b2.id,
            customer_name="Pelanggan B",
            phone="628555000222",
            source="kiosk",
        )
        await db.commit()

    superadmin = await create_superadmin()
    use_user(superadmin)

    # Delete selected customer (2 tickets for Pelanggan A)
    res_sel = await client.post(
        "/api/superadmin/customers/bulk-delete",
        json={
            "customers": [
                {
                    "branch_id": str(clean_db.branch.id),
                    "phone": "628555000111",
                    "customer_name": "Pelanggan A",
                }
            ]
        },
    )
    assert res_sel.status_code == 200
    assert res_sel.json()["deleted_count"] == 2

    # Remaining customer in second branch
    res_all = await client.post(
        "/api/superadmin/customers/bulk-delete",
        json={"delete_all": True},
    )
    assert res_all.status_code == 200
    assert res_all.json()["deleted_count"] == 1
