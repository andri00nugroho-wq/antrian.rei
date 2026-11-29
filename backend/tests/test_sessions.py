import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select

from app.database import SessionLocal
from app.models import SessionStatus, WaMessage, WaSession
from app.state_machine import utcnow
from app.worker import handle_inbound, process_session_expire, process_session_reminder


async def start_session(client, phone: str, branch_id: uuid.UUID) -> uuid.UUID:
    qr = (await client.get("/api/kiosk/qr", params={"kiosk_id": phone})).json()
    async with SessionLocal() as db:
        await handle_inbound(
            db,
            {"phone": phone, "text": qr["token"], "provider_message_id": f"inbound:{phone}"},
            branch_id,
        )
        result = await db.execute(select(WaSession).where(WaSession.phone == phone))
        session = result.scalar_one()
        session_id = session.id
    return session_id


@pytest.mark.asyncio
async def test_session_expiry_is_conditional(client, clean_db) -> None:
    session_id = await start_session(client, "6281111111101", clean_db.branch.id)
    async with SessionLocal() as db:
        session = await db.get(WaSession, session_id)
        session.expires_at = utcnow() - timedelta(seconds=1)
        await db.commit()

    async with SessionLocal() as db:
        await process_session_expire(db, {"session_id": str(session_id)}, clean_db.branch.id)
        assert (await db.get(WaSession, session_id)).status == SessionStatus.EXPIRED


@pytest.mark.asyncio
async def test_session_expiry_cannot_overwrite_completed_selection(client, clean_db) -> None:
    session_id = await start_session(client, "6281111111102", clean_db.branch.id)
    async with SessionLocal() as db:
        await handle_inbound(
            db,
            {"phone": "6281111111102", "text": "A", "provider_message_id": "selection:1102"},
            clean_db.branch.id,
        )
        session = await db.get(WaSession, session_id)
        assert session.status == SessionStatus.COMPLETED
        assert session.ticket_id
        session.expires_at = utcnow() - timedelta(seconds=1)
        await db.commit()

    async with SessionLocal() as db:
        await process_session_expire(db, {"session_id": str(session_id)}, clean_db.branch.id)
        assert (await db.get(WaSession, session_id)).status == SessionStatus.COMPLETED


@pytest.mark.asyncio
async def test_session_reminder_uses_remaining_time(client, clean_db) -> None:
    session_id = await start_session(client, "6281111111103", clean_db.branch.id)
    async with SessionLocal() as db:
        session = await db.get(WaSession, session_id)
        session.expires_at = utcnow() + timedelta(minutes=2)
        await db.commit()

    async with SessionLocal() as db:
        await process_session_reminder(db, {"session_id": str(session_id)}, clean_db.branch.id)
        message = await db.scalar(select(WaMessage).where(WaMessage.session_id == session_id, WaMessage.kind == "session_reminder"))
        assert "2 menit" in message.payload["text"]
        assert (await db.get(WaSession, session_id)).reminded_at is not None
