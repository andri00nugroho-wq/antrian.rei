import json
import uuid
from datetime import timedelta

import pytest
from conftest import use_user
from sqlalchemy import select
from test_branch_superadmin import create_second_branch, create_superadmin

from app.database import SessionLocal
from app.models import ActivityLog, Service, User, UserRole, WaSession, WebhookEvent
from app.services.queue_service import business_today, create_ticket
from app.state_machine import utcnow
from app.worker import handle_inbound, process_day_close, process_session_expire, process_session_reminder


@pytest.mark.asyncio
async def test_dial_id_webhook_log_is_superadmin_only_and_paged(client, clean_db) -> None:
    async with SessionLocal() as db:
        db.add_all(
            [
                WebhookEvent(
                    branch_id=clean_db.branch.id,
                    provider_event_id="dial-id:message.received:test-001",
                    event_type="dial-id.message.received",
                    payload={
                        "event_type": "message.received",
                        "data": {
                            "message_id": "msg-test-001",
                            "customer_phone": "6281234567890",
                            "content": "Halo",
                            "private_marker": "must not be exposed",
                        },
                    },
                ),
                WebhookEvent(
                    branch_id=clean_db.branch.id,
                    provider_event_id="dial-id:customer.updated:test-002",
                    event_type="dial-id.customer.updated",
                    payload={"event_type": "customer.updated", "data": {"customer_id": "customer-002"}},
                ),
            ]
        )
        await db.commit()

    use_user(clean_db.admin)
    assert (await client.get("/api/superadmin/webhooks/dial-id")).status_code == 403

    superadmin = await create_superadmin()
    use_user(superadmin)
    response = await client.get("/api/superadmin/webhooks/dial-id", params={"limit": 1})
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["total"] == 2
    assert result["limit"] == 1
    assert len(result["items"]) == 1
    assert result["items"][0]["event_type"].startswith("dial-id.")
    assert "payload" not in result["items"][0]
    assert "private_marker" not in response.text


@pytest.mark.asyncio
async def test_superadmin_sees_all_tickets_with_filters_while_branch_users_are_denied(client, clean_db) -> None:
    superadmin = await create_superadmin()
    use_user(superadmin)
    second_branch = await create_second_branch(client)

    async with SessionLocal() as db:
        second_service = await db.scalar(
            select(Service).where(Service.branch_id == uuid.UUID(second_branch["id"]), Service.code == "A")
        )
        first_ticket = await create_ticket(
            db,
            clean_db.services["A"].id,
            customer_name="Pelanggan Pusat",
            phone="628111100001",
            branch_id=clean_db.branch.id,
        )
        second_ticket = await create_ticket(
            db,
            second_service.id,
            customer_name="Pelanggan Cabang Dua",
            phone="628111100002",
            branch_id=second_service.branch_id,
        )
        await db.commit()
        first_ticket_id = first_ticket.id
        second_ticket_id = second_ticket.id

    use_user(clean_db.admin)
    assert (await client.get("/api/superadmin/tickets")).status_code == 403
    assert (await client.get("/api/superadmin/activity")).status_code == 403
    assert (await client.get(f"/api/superadmin/tickets/{second_ticket_id}")).status_code == 403
    use_user(clean_db.staff)
    assert (await client.get("/api/superadmin/tickets")).status_code == 403
    assert (await client.get("/api/superadmin/activity")).status_code == 403

    use_user(superadmin)
    all_tickets = await client.get("/api/superadmin/tickets")
    assert all_tickets.status_code == 200, all_tickets.text
    assert all_tickets.json()["total"] == 2
    assert {item["branch"]["code"] for item in all_tickets.json()["items"]} == {"PUSAT", "CAB2"}

    by_code = await client.get("/api/superadmin/tickets", params={"search": first_ticket.ticket_code})
    assert by_code.json()["total"] == 2
    assert {item["id"] for item in by_code.json()["items"]} == {str(first_ticket_id), str(second_ticket_id)}
    by_code_and_branch = await client.get(
        "/api/superadmin/tickets",
        params={"search": first_ticket.ticket_code, "branch_id": second_branch["id"]},
    )
    assert by_code_and_branch.json()["total"] == 1
    assert by_code_and_branch.json()["items"][0]["id"] == str(second_ticket_id)
    by_name = await client.get("/api/superadmin/tickets", params={"search": "Cabang Dua"})
    assert by_name.json()["items"][0]["id"] == str(second_ticket_id)
    by_phone = await client.get("/api/superadmin/tickets", params={"search": "628111100001"})
    assert by_phone.json()["items"][0]["id"] == str(first_ticket_id)

    by_branch = await client.get("/api/superadmin/tickets", params={"branch_id": second_branch["id"]})
    assert by_branch.json()["total"] == 1
    assert by_branch.json()["items"][0]["id"] == str(second_ticket_id)
    by_service_code = await client.get("/api/superadmin/tickets", params={"service_code": "a"})
    assert by_service_code.json()["total"] == 2
    by_service = await client.get("/api/superadmin/tickets", params={"service_id": str(second_service.id)})
    assert by_service.json()["total"] == 1
    assert by_service.json()["items"][0]["id"] == str(second_ticket_id)
    by_date = await client.get("/api/superadmin/tickets", params={"date": business_today().isoformat()})
    assert by_date.json()["total"] == 2
    by_status = await client.get("/api/superadmin/tickets", params={"status": "waiting"})
    assert by_status.json()["total"] == 2

    page = await client.get("/api/superadmin/tickets", params={"limit": 1, "offset": 1})
    assert page.json()["total"] == 2
    assert len(page.json()["items"]) == 1
    assert (await client.get("/api/superadmin/tickets", params={"branch_id": str(uuid.uuid4())})).status_code == 404
    assert (
        await client.get(
            "/api/superadmin/tickets",
            params={"branch_id": second_branch["id"], "service_id": str(clean_db.services["A"].id)},
        )
    ).status_code == 404

    detail = await client.get(f"/api/superadmin/tickets/{second_ticket_id}")
    assert detail.status_code == 200, detail.text
    assert detail.json()["branch"]["code"] == "CAB2"
    created = next(item for item in detail.json()["activities"] if item["action"] == "ticket.created")
    assert created["branch_id"] == second_branch["id"]
    assert created["branch"]["code"] == "CAB2"
    assert created["actor_name"] == "Pelanggan"
    assert created["metadata"]["source"] == "whatsapp"
    assert "metadata" in created and "metadata_" not in created

    activity = await client.get(
        "/api/superadmin/activity",
        params={
            "branch_id": second_branch["id"],
            "action": "ticket.created",
            "entity_type": "ticket",
            "entity_id": str(second_ticket_id),
            "date": utcnow().date().isoformat(),
            "search": second_ticket.ticket_code,
            "limit": 10,
            "offset": 0,
        },
    )
    assert activity.status_code == 200, activity.text
    assert activity.json()["total"] == 1
    assert activity.json()["items"][0]["metadata"]["queue_number"] == 1


@pytest.mark.asyncio
async def test_ticket_lifecycle_records_actor_branch_and_customer_actions(client, clean_db) -> None:
    use_user(clean_db.staff)
    created = await client.post(
        "/api/tickets/backup",
        json={"service_id": str(clean_db.services["A"].id), "customer_name": "Pelanggan Loket"},
    )
    assert created.status_code == 201, created.text
    ticket_id = created.json()["id"]
    token = created.json()["token"]

    called = await client.post(f"/api/counters/{clean_db.counters['A'].id}/call-next")
    assert called.status_code == 200, called.text
    assert called.json()["ticket"]["id"] == ticket_id
    assert (await client.post(f"/api/tickets/{ticket_id}/recall")).status_code == 200
    assert (await client.post(f"/api/tickets/{ticket_id}/start")).status_code == 200
    assert (await client.post(f"/api/tickets/{ticket_id}/finish")).status_code == 200
    surveyed = await client.post(f"/api/tickets/{token}/survey", json={"rating": 5, "comment": "Baik"})
    assert surveyed.status_code == 200, surveyed.text

    cancelled_ticket = await client.post("/api/tickets/backup", json={"service_id": str(clean_db.services["A"].id)})
    assert cancelled_ticket.status_code == 201, cancelled_ticket.text
    cancelled_token = cancelled_ticket.json()["token"]
    cancelled_id = cancelled_ticket.json()["id"]
    assert (await client.post(f"/api/tickets/{cancelled_token}/cancel")).status_code == 200

    superadmin = await create_superadmin()
    use_user(superadmin)
    detail = await client.get(f"/api/superadmin/tickets/{ticket_id}")
    assert detail.status_code == 200, detail.text
    activities = {item["action"]: item for item in detail.json()["activities"]}
    assert set(activities) == {
        "ticket.created",
        "ticket.called",
        "ticket.recalled",
        "ticket.started",
        "ticket.completed",
        "ticket.surveyed",
    }
    for action in ("ticket.created", "ticket.called", "ticket.recalled", "ticket.started", "ticket.completed"):
        assert activities[action]["actor_id"] == str(clean_db.staff.id)
        assert activities[action]["actor_name"] == "Staff"
        assert activities[action]["actor_role"] == "staff"
        assert activities[action]["branch_id"] == str(clean_db.branch.id)
    assert activities["ticket.surveyed"]["actor_id"] is None
    assert activities["ticket.surveyed"]["actor_name"] == "Pelanggan"
    assert activities["ticket.surveyed"]["metadata"]["rating"] == 5
    assert token not in json.dumps(activities)

    cancelled_detail = await client.get(f"/api/superadmin/tickets/{cancelled_id}")
    cancelled_activity = next(
        item for item in cancelled_detail.json()["activities"] if item["action"] == "ticket.cancelled"
    )
    assert cancelled_activity["actor_id"] is None
    assert cancelled_activity["actor_name"] == "Pelanggan"
    assert cancelled_activity["branch_id"] == str(clean_db.branch.id)

    staff_activity = await client.get(
        "/api/superadmin/activity",
        params={"actor_id": str(clean_db.staff.id), "action": "ticket.completed"},
    )
    assert staff_activity.json()["total"] == 1
    assert staff_activity.json()["items"][0]["entity_id"] == ticket_id


@pytest.mark.asyncio
async def test_admin_mutations_are_audited_without_secret_values(client, clean_db) -> None:
    superadmin = await create_superadmin()
    use_user(superadmin)
    second_branch = await create_second_branch(client)
    whatsapp_token = "test-only-cab2-api-token"
    whatsapp_secret = "test-only-cab2-webhook-secret"
    configured = await client.put(
        f"/api/superadmin/branches/{second_branch['id']}/whatsapp",
        json={
            "enabled": True,
            "api_base_url": "https://chat.api.co.id/api/v1/public",
            "auth_token": whatsapp_token,
            "wa_number": "6289876543210",
            "phone_number_id": "cab2-phone-id",
            "webhook_secret": whatsapp_secret,
        },
    )
    assert configured.status_code == 200, configured.text
    assert whatsapp_token not in configured.text
    assert whatsapp_secret not in configured.text

    use_user(clean_db.admin)
    service_update = await client.patch(
        f"/api/admin/services/{clean_db.services['A'].id}",
        json={"avg_duration_minutes": 15},
    )
    assert service_update.status_code == 200, service_update.text
    counter = await client.post(
        "/api/admin/counters",
        json={"name": "Loket Tambahan", "service_id": str(clean_db.services["B"].id)},
    )
    assert counter.status_code == 201, counter.text
    staff_password = "test-only-staff-password"
    staff = await client.post(
        "/api/admin/staff",
        json={
            "name": "Staff Audit",
            "email": "staff.audit@example.com",
            "password": staff_password,
            "role": "staff",
            "counter_id": str(clean_db.counters["A"].id),
        },
    )
    assert staff.status_code == 201, staff.text
    staff_id = staff.json()["id"]
    updated_staff = await client.patch(
        f"/api/admin/staff/{staff_id}",
        json={"name": "Staff Audit Diperbarui", "password": "test-only-updated-password"},
    )
    assert updated_staff.status_code == 200, updated_staff.text
    settings = await client.put("/api/admin/settings", json={"settings": {"reminder_threshold": 8}})
    assert settings.status_code == 200, settings.text

    use_user(superadmin)
    branch_update = await client.patch(f"/api/superadmin/branches/{second_branch['id']}", json={"name": "Cabang Dua Baru"})
    assert branch_update.status_code == 200, branch_update.text
    managed_password = "test-only-managed-password"
    managed = await client.post(
        "/api/superadmin/users",
        json={
            "name": "Staff Cabang Dua",
            "email": "staff.cab2@example.com",
            "password": managed_password,
            "role": "staff",
            "branch_id": second_branch["id"],
        },
    )
    assert managed.status_code == 201, managed.text
    managed_id = managed.json()["id"]
    managed_update = await client.patch(
        f"/api/superadmin/users/{managed_id}",
        json={"active": False, "password": "test-only-managed-updated"},
    )
    assert managed_update.status_code == 200, managed_update.text
    assert (await client.delete(f"/api/superadmin/users/{managed_id}")).status_code == 204

    activity = await client.get("/api/superadmin/activity", params={"limit": 500})
    assert activity.status_code == 200, activity.text
    items = activity.json()["items"]
    actions = {item["action"] for item in items}
    assert {
        "branch.created",
        "branch.whatsapp_updated",
        "branch.updated",
        "service.updated",
        "counter.created",
        "user.created",
        "user.updated",
        "user.deleted",
        "settings.updated",
    } <= actions

    whatsapp_log = next(item for item in items if item["action"] == "branch.whatsapp_updated")
    assert whatsapp_log["actor_id"] == str(superadmin.id)
    assert whatsapp_log["branch_id"] == second_branch["id"]
    assert set(whatsapp_log["metadata"]) == {
        "enabled",
        "wa_number",
        "phone_number_id",
        "auth_token_changed",
        "webhook_secret_changed",
    }
    assert whatsapp_log["metadata"]["auth_token_changed"] is True
    assert whatsapp_log["metadata"]["webhook_secret_changed"] is True

    staff_log = next(
        item
        for item in items
        if item["action"] == "user.updated" and item["entity_id"] == staff_id and item["actor_id"] == str(clean_db.admin.id)
    )
    assert staff_log["branch_id"] == str(clean_db.branch.id)
    assert staff_log["metadata"]["password_changed"] is True
    assert "password" not in staff_log["metadata"]
    assert "password_hash" not in staff_log["metadata"]

    serialized = json.dumps(items)
    for secret in (whatsapp_token, whatsapp_secret, staff_password, managed_password, "fernet:", "$argon2"):
        assert secret not in serialized
    assert "api_base_url" not in serialized

    pusat_activity = await client.get("/api/superadmin/activity", params={"branch_id": str(clean_db.branch.id)})
    assert all(item["branch_id"] == str(clean_db.branch.id) for item in pusat_activity.json()["items"])
    assert all(item["branch"]["code"] == "PUSAT" for item in pusat_activity.json()["items"])


@pytest.mark.asyncio
async def test_public_booking_whatsapp_session_and_day_close_are_audited(client, clean_db) -> None:
    booking = await client.post(
        "/api/public/bookings",
        json={
            "branch_code": "PUSAT",
            "service_id": str(clean_db.services["B"].id),
            "customer_name": "Customer Booking",
            "phone": "081234567899",
            "booking_date": business_today().isoformat(),
            "booking_time": "10:00",
        },
    )
    assert booking.status_code == 201, booking.text
    booking_id = booking.json()["id"]

    use_user(clean_db.admin)
    converted = await client.post(f"/api/admin/bookings/{booking_id}/convert")
    assert converted.status_code == 200, converted.text
    ticket_id = converted.json()["ticket_id"]

    qr = await client.get("/api/kiosk/qr", params={"kiosk_id": "audit-kiosk"})
    assert qr.status_code == 200, qr.text
    async with SessionLocal() as db:
        await handle_inbound(
            db,
            {"phone": "628111100099", "text": qr.json()["token"], "provider_message_id": "audit-session-inbound"},
            clean_db.branch.id,
        )
        session = await db.scalar(select(WaSession).where(WaSession.phone == "628111100099"))
        session_id = session.id
        session.expires_at = utcnow() + timedelta(minutes=2)
        await db.commit()

    async with SessionLocal() as db:
        await process_session_reminder(db, {"session_id": str(session_id)}, clean_db.branch.id)
        session = await db.get(WaSession, session_id)
        session.expires_at = utcnow() - timedelta(seconds=1)
        await db.commit()
    async with SessionLocal() as db:
        await process_session_expire(db, {"session_id": str(session_id)}, clean_db.branch.id)
        waiting_ticket = await create_ticket(db, clean_db.services["A"].id, branch_id=clean_db.branch.id)
        await db.commit()
        waiting_ticket_id = waiting_ticket.id
    async with SessionLocal() as db:
        await process_day_close(db, {"date": business_today().isoformat()}, clean_db.branch.id)

    superadmin = await create_superadmin()
    use_user(superadmin)
    activity = await client.get("/api/superadmin/activity", params={"limit": 500})
    assert activity.status_code == 200, activity.text
    items = activity.json()["items"]
    booking_log = next(item for item in items if item["action"] == "booking.created")
    assert booking_log["entity_id"] == booking_id
    assert booking_log["actor_name"] == "Pelanggan"
    assert booking_log["metadata"] == {
        "service_code": "B",
        "booking_date": business_today().isoformat(),
        "booking_time": "10:00",
    }
    assert "Customer Booking" not in json.dumps(booking_log)
    assert "6281234567899" not in json.dumps(booking_log)

    converted_log = next(item for item in items if item["action"] == "booking.converted")
    assert converted_log["actor_id"] == str(clean_db.admin.id)
    assert converted_log["metadata"]["ticket_id"] == ticket_id
    created_ticket_log = next(
        item for item in items if item["action"] == "ticket.created" and item["entity_id"] == ticket_id
    )
    assert created_ticket_log["actor_id"] == str(clean_db.admin.id)
    assert created_ticket_log["metadata"]["source"] == "booking"

    session_logs = {item["action"]: item for item in items if item["entity_type"] == "wa_session"}
    assert set(session_logs) == {"wa.session.created", "wa.session.reminded", "wa.session.expired"}
    assert session_logs["wa.session.created"]["actor_name"] == "Pelanggan"
    assert session_logs["wa.session.reminded"]["actor_name"] == "Sistem"
    assert session_logs["wa.session.reminded"]["metadata"]["remaining_minutes"] == 2
    assert session_logs["wa.session.expired"]["actor_name"] == "Sistem"
    assert "628111100099" not in json.dumps(session_logs)

    day_close_log = next(
        item
        for item in items
        if item["action"] == "ticket.cancelled"
        and item["entity_id"] == str(waiting_ticket_id)
        and item["actor_name"] == "Sistem"
    )
    assert day_close_log["metadata"]["reason"] == "day_close"
    assert day_close_log["metadata"]["ticket_date"] == business_today().isoformat()
    assert day_close_log["metadata"]["ticket_code"] == "A-001"
    assert day_close_log["metadata"]["service_code"] == "A"


@pytest.mark.asyncio
async def test_deleted_user_activity_keeps_actor_snapshot(client, clean_db) -> None:
    use_user(clean_db.admin)
    staff = await client.post(
        "/api/admin/staff",
        json={
            "name": "Staff Sementara",
            "email": "staff.sementara@example.com",
            "password": "test-only-temporary-password",
            "role": "staff",
            "counter_id": str(clean_db.counters["A"].id),
        },
    )
    assert staff.status_code == 201, staff.text
    staff_id = staff.json()["id"]
    async with SessionLocal() as db:
        staff_user = await db.get(User, uuid.UUID(staff_id))
        await db.refresh(staff_user, ["branch"])
    use_user(staff_user)
    ticket = await client.post("/api/tickets/backup", json={"service_id": str(clean_db.services["A"].id)})
    assert ticket.status_code == 201, ticket.text

    superadmin = await create_superadmin()
    use_user(superadmin)
    assert (await client.delete(f"/api/superadmin/users/{staff_id}")).status_code == 204

    actor_foreign_key = next(iter(ActivityLog.__table__.c.actor_id.foreign_keys))
    assert actor_foreign_key.ondelete == "SET NULL"
    async with SessionLocal() as db:
        assert await db.get(User, uuid.UUID(staff_id)) is None
        log = await db.scalar(
            select(ActivityLog).where(
                ActivityLog.action == "ticket.created",
                ActivityLog.entity_id == ticket.json()["id"],
            )
        )
        assert log.actor_name == "Staff Sementara"
        assert log.actor_email == "staff.sementara@example.com"
        assert log.actor_role == UserRole.STAFF
        assert log.branch_id == clean_db.branch.id
