import pytest
from conftest import use_user
from sqlalchemy import select

from app.database import SessionLocal
from app.models import ActivityLog, Ticket, TicketStatus
from app.services.queue_service import create_ticket


@pytest.mark.asyncio
async def test_loket_cancel_service_for_price_inquiry_from_serving(client, clean_db) -> None:
    async with SessionLocal() as db:
        t1 = await create_ticket(
            db,
            clean_db.services["A"].id,
            branch_id=clean_db.branch.id,
            customer_name="Tanya Harga",
            phone="6281234567890",
            source="kiosk",
        )
        t2 = await create_ticket(
            db,
            clean_db.services["A"].id,
            branch_id=clean_db.branch.id,
            customer_name="Pelanggan Kedua",
            phone="6281234567891",
            source="kiosk",
        )
        await db.commit()
        t1_id, t2_id = t1.id, t2.id

    use_user(clean_db.staff)

    # Call and start t1
    counter_id = clean_db.counters["A"].id
    call_res = await client.post(f"/api/counters/{counter_id}/call-next")
    assert call_res.status_code == 200
    assert call_res.json()["ticket"]["id"] == str(t1_id)

    start_res = await client.post(f"/api/tickets/{t1_id}/start")
    assert start_res.status_code == 200
    assert start_res.json()["ticket"]["status"] == "serving"

    # Cancel service for price inquiry
    cancel_res = await client.post(
        f"/api/tickets/{t1_id}/cancel-service",
        json={"reason": "Hanya tanya harga"},
    )
    assert cancel_res.status_code == 200, cancel_res.text
    body = cancel_res.json()
    assert body["ticket"]["status"] == "cancelled"

    async with SessionLocal() as db:
        t1_db = await db.get(Ticket, t1_id)
        assert t1_db is not None
        assert t1_db.status == TicketStatus.CANCELLED
        assert t1_db.transaction_outcome == "no_transaction"
        logs = (
            await db.scalars(
                select(ActivityLog).where(
                    ActivityLog.entity_id == str(t1_id),
                    ActivityLog.action == "ticket.cancelled",
                )
            )
        ).all()
        assert len(logs) == 1

    # Counter is now free to call next customer t2
    next_res = await client.post(f"/api/counters/{counter_id}/call-next")
    assert next_res.status_code == 200, next_res.text
    assert next_res.json()["ticket"]["id"] == str(t2_id)
