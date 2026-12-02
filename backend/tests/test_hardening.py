import asyncio
import hashlib
import hmac
import json
import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import httpx
import jwt
import pytest
from conftest import use_user
from pydantic import SecretStr
from sqlalchemy import func, select

from app.api.routes.counters import load_ticket
from app.api.routes.realtime import authorize_channel, counter_user_is_authorized
from app.config import get_settings
from app.database import SessionLocal
from app.main import app as fastapi_app
from app.models import (
    BookingStatus,
    DeliveryStatus,
    Job,
    JobStatus,
    MessageDirection,
    Ticket,
    TicketStatus,
    User,
    UserRole,
    WaMessage,
    WebhookEvent,
)
from app.security import create_access_token, hash_password
from app.services.apico_id import ApiCoIdClient, ApiCoIdError
from app.services.jobs import claim_next_job, complete_job, enqueue_realtime_event
from app.services.queue_service import business_today, create_ticket, enqueue_message
from app.services.realtime import RealtimeHub, hub
from app.worker import handle_status, process_job


@pytest.mark.asyncio
async def test_enqueue_message_deduplicates_message_and_job(clean_db) -> None:
    async with SessionLocal() as db:
        first = await enqueue_message(
            db,
            branch_id=clean_db.branch.id,
            phone="6281234567890",
            text="Pesan uji",
            kind="test",
            unique_key="test:dedupe-message",
        )
        await db.commit()
        first_id = first.id

    async with SessionLocal() as db:
        second = await enqueue_message(
            db,
            branch_id=clean_db.branch.id,
            phone="6281234567890",
            text="Pesan uji",
            kind="test",
            unique_key="test:dedupe-message",
        )
        assert second.id == first_id
        await db.commit()
        messages = await db.scalar(select(func.count()).select_from(WaMessage).where(WaMessage.dedupe_key == "test:dedupe-message"))
        jobs = await db.scalar(select(func.count()).select_from(Job).where(Job.unique_key == "test:dedupe-message"))
        assert messages == 1
        assert jobs == 1


@pytest.mark.asyncio
async def test_message_deduplication_uses_postgresql_lock_without_name_shadowing(clean_db) -> None:
    class PostgresBind:
        dialect = SimpleNamespace(name="postgresql")

    class PostgresSession:
        def __init__(self, session) -> None:
            self.session = session
            self.bind = PostgresBind()

        def __getattr__(self, name):
            return getattr(self.session, name)

        async def execute(self, statement, *args, **kwargs):
            if str(statement).startswith("SELECT pg_advisory_xact_lock"):
                return SimpleNamespace()
            return await self.session.execute(statement, *args, **kwargs)

    async with SessionLocal() as session:
        message = await enqueue_message(
            PostgresSession(session),
            branch_id=clean_db.branch.id,
            phone="6281234567890",
            text="Pesan PostgreSQL",
            kind="test",
            unique_key="test:postgresql-message-lock",
        )
        await session.commit()
        assert message.dedupe_key == "test:postgresql-message-lock"


@pytest.mark.asyncio
async def test_load_ticket_refreshes_state_after_lock(clean_db) -> None:
    async with SessionLocal() as db:
        ticket = Ticket(
            branch_id=clean_db.branch.id,
            ticket_date=business_today(),
            service_id=clean_db.services["A"].id,
            queue_number=900,
            ticket_code="A-900",
            token=uuid.uuid4().hex,
            status=TicketStatus.CALLED,
            counter_id=clean_db.counters["A"].id,
        )
        db.add(ticket)
        await db.commit()
        ticket_id = ticket.id

    async with SessionLocal() as stale_db:
        assert (await load_ticket(stale_db, ticket_id, branch_id=clean_db.branch.id)).status == TicketStatus.CALLED
        async with SessionLocal() as update_db:
            current = await update_db.get(Ticket, ticket_id)
            current.status = TicketStatus.SKIPPED
            await update_db.commit()
        assert (await load_ticket(stale_db, ticket_id, branch_id=clean_db.branch.id)).status == TicketStatus.SKIPPED


@pytest.mark.asyncio
async def test_chunked_request_body_is_limited() -> None:
    chunks = iter((b"x" * 524_288, b"x" * 524_289))
    messages = []

    async def receive():
        try:
            body = next(chunks)
        except StopIteration:
            return {"type": "http.disconnect"}
        return {"type": "http.request", "body": body, "more_body": True}

    async def send(message):
        messages.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/api/auth/login",
        "raw_path": b"/api/auth/login",
        "query_string": b"",
        "root_path": "",
        "headers": [],
        "client": ("127.0.0.1", 12345),
        "server": ("test", 80),
    }
    await fastapi_app(scope, receive, send)
    assert messages[0]["status"] == 413


@pytest.mark.asyncio
async def test_realtime_subscriber_reconnects_after_failure(monkeypatch) -> None:
    attempts = 0
    connected = asyncio.Event()

    class FakePubsub:
        def __init__(self, fail: bool) -> None:
            self.fail = fail

        async def subscribe(self, _channel: str) -> None:
            return None

        async def listen(self):
            if self.fail:
                raise ConnectionError("redis disconnected")
            connected.set()
            await asyncio.Event().wait()
            if False:
                yield None

        async def aclose(self) -> None:
            return None

    class FakeClient:
        def __init__(self, fail: bool) -> None:
            self.fail = fail

        async def ping(self) -> bool:
            return True

        def pubsub(self) -> FakePubsub:
            return FakePubsub(self.fail)

        async def aclose(self) -> None:
            return None

    def factory(*_args, **_kwargs) -> FakeClient:
        nonlocal attempts
        attempts += 1
        return FakeClient(fail=attempts == 1)

    monkeypatch.setattr("app.services.realtime.redis.from_url", factory)
    realtime_hub = RealtimeHub()
    task = asyncio.create_task(realtime_hub._subscribe_forever())
    try:
        await asyncio.wait_for(connected.wait(), timeout=3)
        assert attempts >= 2
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task


@pytest.mark.asyncio
async def test_apico_id_ambiguous_timeout_is_not_retryable(monkeypatch) -> None:
    class FakeAsyncClient:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args) -> None:
            return None

        async def post(self, *_args, **_kwargs):
            raise httpx.ReadTimeout("response timeout")

    client = ApiCoIdClient()
    client.settings = SimpleNamespace(
        apico_id_enabled=True,
        apico_id_api_base_url="https://chat.api.co.id/api/v1/public",
        apico_id_auth_token=SecretStr("test-token"),
        apico_id_phone_number_id="",
    )
    monkeypatch.setattr("app.services.apico_id.httpx.AsyncClient", FakeAsyncClient)
    with pytest.raises(ApiCoIdError) as captured:
        await client.send_text("6281234567890", "Pesan")
    assert captured.value.retryable is False


@pytest.mark.asyncio
async def test_realtime_outbox_is_transactional(client, clean_db, monkeypatch) -> None:
    events: list[tuple[str, str]] = []

    async def capture(channel, event, _data):
        events.append((channel, event))

    monkeypatch.setattr(hub, "publish", capture)
    use_user(clean_db.staff)
    response = await client.post("/api/tickets/backup", json={"service_id": str(clean_db.services["A"].id)})
    assert response.status_code == 201
    assert events == []
    async with SessionLocal() as db:
        queued = await db.scalar(
            select(func.count()).select_from(Job).where(Job.job_type == "realtime.publish", Job.status == JobStatus.PENDING)
        )
        assert queued == 6
        ticket = await create_ticket(db, clean_db.services["A"].id, source="verification", branch_id=clean_db.branch.id)
        await enqueue_realtime_event(
            db,
            "display.PUSAT",
            "display.updated",
            {"ticket_code": ticket.ticket_code},
            branch_id=clean_db.branch.id,
        )
        await db.rollback()
        assert await db.scalar(select(func.count()).select_from(Ticket)) == 1
        assert await db.scalar(select(func.count()).select_from(Job).where(Job.job_type == "realtime.publish")) == 6

    while True:
        async with SessionLocal() as db:
            job = await claim_next_job(db)
            if job is None:
                break
            assert job.job_type == "realtime.publish"
            await process_job(db, job)
            await complete_job(db, job)
    assert ("queue.PUSAT.A", "queue.updated") in events
    assert ("display.PUSAT", "display.updated") in events


@pytest.mark.asyncio
async def test_failed_job_can_be_listed_and_retried(client, clean_db) -> None:
    use_user(clean_db.admin)
    async with SessionLocal() as db:
        job = Job(
            branch_id=clean_db.branch.id,
            job_type="wa.send",
            payload={"message_id": str(uuid.uuid4())},
            status=JobStatus.FAILED,
            attempts=5,
            max_attempts=5,
            unique_key="test:failed-job",
            last_error="verification failure",
        )
        db.add(job)
        await db.commit()
        job_id = job.id

    listed = await client.get("/api/admin/jobs", params={"status": "failed"})
    assert listed.status_code == 200
    assert listed.json()["total"] == 1
    retried = await client.post(f"/api/admin/jobs/{job_id}/retry")
    assert retried.status_code == 200
    assert retried.json()["status"] == JobStatus.PENDING.value
    assert retried.json()["attempts"] == 0
    assert retried.json()["last_error"] is None
    duplicate = await client.post(f"/api/admin/jobs/{job_id}/retry")
    assert duplicate.status_code == 409


@pytest.mark.asyncio
async def test_delivery_status_only_moves_forward(clean_db) -> None:
    async with SessionLocal() as db:
        message = WaMessage(
            branch_id=clean_db.branch.id,
            direction=MessageDirection.OUTBOUND,
            kind="test",
            delivery_status=DeliveryStatus.SENT,
            provider_message_id="provider-status-transition",
            payload={},
        )
        db.add(message)
        await db.commit()

    async with SessionLocal() as db:
        await handle_status(
            db,
            {"provider_message_id": "provider-status-transition", "status": "delivered"},
            clean_db.branch.id,
        )
    async with SessionLocal() as db:
        await handle_status(
            db,
            {"provider_message_id": "provider-status-transition", "status": "read"},
            clean_db.branch.id,
        )
    async with SessionLocal() as db:
        await handle_status(
            db,
            {"provider_message_id": "provider-status-transition", "status": "sent"},
            clean_db.branch.id,
        )
        stored = await db.scalar(select(WaMessage).where(WaMessage.provider_message_id == "provider-status-transition"))
        assert stored.delivery_status == DeliveryStatus.READ


@pytest.mark.asyncio
async def test_webhook_status_transitions_are_not_deduplicated_as_one_event(client) -> None:
    for status_value in ("sent", "delivered", "read"):
        payload = {
            "event_type": f"message.{status_value}",
            "data": {"message_id": "provider-webhook-status", "status": status_value},
        }
        body = json.dumps(payload, separators=(",", ":")).encode()
        signature = hmac.new(b"test-only-webhook-secret", body, hashlib.sha256).hexdigest()
        response = await client.post(
            "/api/webhooks/apico-id",
            content=body,
            headers={"Content-Type": "application/json", "X-Webhook-Signature": signature},
        )
        assert response.status_code == 200
        assert response.json()["accepted"] == 1
    async with SessionLocal() as db:
        events = await db.scalar(select(func.count()).select_from(WebhookEvent))
        jobs = await db.scalar(select(func.count()).select_from(Job).where(Job.job_type == "wa.status"))
        assert events == 3
        assert jobs == 3


@pytest.mark.asyncio
async def test_service_update_rejects_null_code(client, clean_db) -> None:
    use_user(clean_db.admin)
    response = await client.patch(f"/api/admin/services/{clean_db.services['A'].id}", json={"code": None})
    assert response.status_code == 422
    services = await client.get("/api/admin/services")
    assert next(item for item in services.json() if item["id"] == str(clean_db.services["A"].id))["code"] == "A"


@pytest.mark.asyncio
async def test_booking_status_uses_json_body_and_final_state(client, clean_db) -> None:
    created = await client.post(
        "/api/public/bookings",
        json={
            "service_id": str(clean_db.services["B"].id),
            "customer_name": "Status Customer",
            "phone": "081234567899",
            "booking_date": business_today().isoformat(),
            "booking_time": "10:00",
        },
    )
    assert created.status_code == 201
    booking_id = created.json()["id"]
    use_user(clean_db.admin)
    confirmed = await client.patch(f"/api/admin/bookings/{booking_id}/status", json={"status": "confirmed"})
    assert confirmed.status_code == 200
    assert confirmed.json()["status"] == BookingStatus.CONFIRMED.value
    cancelled = await client.patch(f"/api/admin/bookings/{booking_id}/status", json={"status": "cancelled"})
    assert cancelled.status_code == 200
    invalid = await client.patch(f"/api/admin/bookings/{booking_id}/status", json={"status": "confirmed"})
    assert invalid.status_code == 409
    raw_enum = await client.patch(f"/api/admin/bookings/{booking_id}/status", json="scheduled")
    assert raw_enum.status_code == 422


@pytest.mark.asyncio
async def test_partial_settings_are_validated_against_stored_values(client, clean_db) -> None:
    use_user(clean_db.admin)
    stored = await client.put("/api/admin/settings", json={"settings": {"closing_time": "12:00"}})
    assert stored.status_code == 200
    invalid = await client.put("/api/admin/settings", json={"settings": {"opening_time": "13:00"}})
    assert invalid.status_code == 422
    template = await client.put(
        "/api/admin/settings",
        json={"settings": {"wa_templates": {"called": "Panggilan {kode} di {loket}"}}},
    )
    assert template.status_code == 200
    values = {item["key"]: item["value"] for item in template.json()}
    assert values["wa_templates"]["called"] == "Panggilan {kode} di {loket}"
    assert "ticket" in values["wa_templates"]


@pytest.mark.asyncio
async def test_websocket_ticket_is_short_lived_and_channel_bound(client, clean_db) -> None:
    use_user(clean_db.staff)
    own_channel = f"counter.{clean_db.counters['A'].id}"
    response = await client.post("/api/realtime/ticket", json={"channel": own_channel})
    assert response.status_code == 200
    ticket = response.json()["ticket"]
    payload = jwt.decode(ticket, get_settings().jwt_secret, algorithms=["HS256"])
    assert payload["purpose"] == "websocket"
    assert payload["channel"] == own_channel
    assert payload["exp"] - payload["iat"] == 30
    assert await authorize_channel(own_channel, ticket)
    assert not await authorize_channel(f"counter.{clean_db.counters['B'].id}", ticket)
    assert not await authorize_channel(own_channel, create_access_token(clean_db.staff))
    denied = await client.post(
        "/api/realtime/ticket",
        json={"channel": f"counter.{clean_db.counters['B'].id}"},
    )
    assert denied.status_code == 403


@pytest.mark.asyncio
async def test_login_lockout_requires_superadmin_unblock(client, clean_db, monkeypatch) -> None:
    now = [datetime(2026, 12, 2, tzinfo=UTC)]

    async def allow_login_attempts(*_args, **_kwargs):
        return {}

    monkeypatch.setattr("app.api.routes.auth.utcnow", lambda: now[0])
    monkeypatch.setattr("app.api.routes.auth.enforce_rate_limit", allow_login_attempts)
    async with SessionLocal() as db:
        user = await db.get(User, clean_db.admin.id)
        assert user is not None
        user.password_hash = hash_password("correct-password")
        await db.commit()

    for _ in range(4):
        response = await client.post(
            "/api/auth/login",
            json={"email": "admin@example.com", "password": "wrong-password"},
        )
        assert response.status_code == 401, response.text
    first_cooldown = await client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "wrong-password"},
    )
    assert first_cooldown.status_code == 429
    assert first_cooldown.headers["retry-after"] == "300"

    still_waiting = await client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "correct-password"},
    )
    assert still_waiting.status_code == 429
    assert still_waiting.headers["retry-after"] == "300"

    now[0] += timedelta(minutes=5)
    for _ in range(2):
        response = await client.post(
            "/api/auth/login",
            json={"email": "admin@example.com", "password": "wrong-password"},
        )
        assert response.status_code == 401, response.text
    second_cooldown = await client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "wrong-password"},
    )
    assert second_cooldown.status_code == 429
    assert second_cooldown.headers["retry-after"] == "600"

    now[0] += timedelta(minutes=10)
    permanently_blocked = await client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "wrong-password"},
    )
    assert permanently_blocked.status_code == 403
    assert "Super Admin" in permanently_blocked.json()["detail"]

    locked_login = await client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "correct-password"},
    )
    assert locked_login.status_code == 403
    existing_session = await client.get(
        "/api/auth/me",
        headers={"Authorization": f"Bearer {create_access_token(clean_db.admin)}"},
    )
    assert existing_session.status_code == 401
    assert not await counter_user_is_authorized(clean_db.admin.id, f"counter.{clean_db.counters['A'].id}")

    use_user(clean_db.admin)
    denied_unblock = await client.post(f"/api/superadmin/users/{clean_db.admin.id}/unblock-login")
    assert denied_unblock.status_code == 403

    async with SessionLocal() as db:
        superadmin = User(
            name="Super Admin",
            email="superadmin@example.com",
            password_hash=hash_password("superadmin-password"),
            role=UserRole.SUPERADMIN,
            active=True,
        )
        db.add(superadmin)
        await db.commit()
        await db.refresh(superadmin)

    use_user(superadmin)
    unblocked = await client.post(f"/api/superadmin/users/{clean_db.admin.id}/unblock-login")
    assert unblocked.status_code == 200
    assert unblocked.json()["login_blocked"] is False
    async with SessionLocal() as db:
        unlocked_user = await db.get(User, clean_db.admin.id)
        assert unlocked_user is not None
        assert unlocked_user.login_failed_attempts == 0

    successful_login = await client.post(
        "/api/auth/login",
        json={"email": "admin@example.com", "password": "correct-password"},
    )
    assert successful_login.status_code == 200


def test_apico_id_uses_bearer_auth_and_selected_phone_number() -> None:
    client = ApiCoIdClient()
    client.settings = SimpleNamespace(
        apico_id_auth_token=SecretStr("test-token"),
        apico_id_phone_number_id="phone-record-id",
    )
    headers = client._headers()
    payload = client._payload("6281234567890", "Pesan")
    assert headers["Authorization"] == "Bearer test-token"
    assert payload["whatsapp_phone_number_id"] == "phone-record-id"
    assert payload["message_type"] == "text"


@pytest.mark.asyncio
async def test_websocket_ticket_rejects_expired_token(clean_db) -> None:
    use_user(clean_db.staff)
    channel = f"counter.{clean_db.counters['A'].id}"
    expired = jwt.encode(
        {
            "sub": str(clean_db.staff.id),
            "purpose": "websocket",
            "channel": channel,
            "iat": datetime.now(UTC),
            "exp": datetime.now(UTC),
        },
        get_settings().jwt_secret,
        algorithm="HS256",
    )
    assert not await authorize_channel(channel, expired)


def test_rate_limit_policies_cover_all_api_groups() -> None:
    from app.services.rate_limit import policy_for

    expected = [
        ("GET", "/api/auth/me", "auth-me"),
        ("POST", "/api/auth/change-password", "auth-password"),
        ("GET", "/api/prices", "prices"),
        ("GET", "/api/display", "display"),
        ("GET", "/api/superadmin/branches", "superadmin"),
        ("GET", "/api/admin/dashboard", "admin"),
        ("GET", "/api/counters/mine", "counters"),
        ("GET", "/api/tickets/abc", "tickets"),
        ("GET", "/api/kiosk/customer-lookup", "kiosk-lookup"),
        ("GET", "/api/public/branches", "public"),
    ]
    for method, path, category in expected:
        policy = policy_for(method, path)
        assert policy is not None, f"Missing rate-limit policy for {method} {path}"
        assert policy.category == category
