import hashlib
import hmac
import json
from types import SimpleNamespace

import pytest
from pydantic import SecretStr
from sqlalchemy import select

from app.api.routes.webhooks import collect_events, normalize_inbound
from app.database import SessionLocal
from app.models import WebhookEvent
from app.services.apico_id import ApiCoIdClient, extract_phone, extract_provider_message_id, extract_text


def test_apico_id_inbound_normalization() -> None:
    payload = {
        "event_type": "message.received",
        "data": {
            "message_id": "msg-inbound-1",
            "customer_phone": "6281234567890",
            "channel": "whatsapp",
            "content": "A",
        },
    }
    events = collect_events(payload)
    assert events[0][0] == "wa.inbound"
    assert events[0][1]["phone"] == "6281234567890"
    assert events[0][1]["text"] == "A"
    assert events[0][1]["provider_message_id"] == "msg-inbound-1"


def test_apico_id_interactive_list_reply_normalization() -> None:
    inbound = normalize_inbound(
        {
            "message_id": "msg-inbound-2",
            "customer_phone": "081234567890",
            "raw": {"interactive": {"list_reply": {"id": "service:B", "title": "Cek Kadar"}}},
        }
    )
    assert inbound["phone"] == "6281234567890"
    assert inbound["text"] == "service:B"


def test_apico_id_status_events_use_envelope_type() -> None:
    for event_type, expected in (("message.sent", "sent"), ("message.delivered", "delivered"), ("message.read", "read")):
        events = collect_events(
            {
                "event_type": event_type,
                "data": {"message_id": "msg-out-1", "raw": {"type": expected}},
            }
        )
        assert events[0][0] == "wa.status"
        assert events[0][1]["provider_message_id"] == "msg-out-1"
        assert events[0][1]["status"] == expected
    failed = collect_events(
        {
            "event_type": "message.failed",
            "data": {"message_id": "msg-out-1", "raw": {"errors": [{"message": "undeliverable"}]}},
        }
    )
    assert failed[0][1]["status"] == "failed"
    assert failed[0][1]["error"] == [{"message": "undeliverable"}]


def test_apico_id_extractors_prefer_customer_content_and_message_id() -> None:
    payload = {
        "message_id": "msg-provider-id",
        "customer_phone": "6281234567890",
        "content": "token-value",
        "raw": {"id": "wamid.raw-id", "text": {"body": "other"}},
    }
    assert extract_text(payload) == "token-value"
    assert extract_provider_message_id(payload) == "msg-provider-id"
    assert extract_phone({"customer_phone": "081234567890"}) == "6281234567890"


def test_apico_id_menu_uses_interactive_reply_buttons() -> None:
    client = ApiCoIdClient()
    client.settings = SimpleNamespace(apico_id_phone_number_id="phone-record-id")
    payload = client._payload(
        "6281234567890",
        "Pilih layanan",
        [{"id": "service:A", "title": "A - Jual Emas"}, {"id": "service:B", "title": "B - Cek Kadar"}],
    )
    assert payload["message_type"] == "interactive"
    assert payload["interactive"]["body"]["text"] == "Pilih layanan"
    assert payload["interactive"]["action"]["buttons"][0]["reply"] == {"id": "service:A", "title": "A - Jual Emas"}


@pytest.mark.asyncio
async def test_apico_id_send_uses_public_endpoint_and_response_message_id(monkeypatch) -> None:
    captured: dict = {}

    class FakeAsyncClient:
        def __init__(self, *_args, **_kwargs) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args) -> None:
            return None

        async def post(self, url, **kwargs):
            captured["url"] = url
            captured.update(kwargs)
            return SimpleNamespace(status_code=200, json=lambda: {"success": True, "data": {"message_id": "msg-sent-1"}})

    client = ApiCoIdClient()
    client.settings = SimpleNamespace(
        apico_id_enabled=True,
        apico_id_api_base_url="https://chat.api.co.id/api/v1/public",
        apico_id_auth_token=SecretStr("test-token"),
        apico_id_phone_number_id="",
    )
    monkeypatch.setattr("app.services.apico_id.httpx.AsyncClient", FakeAsyncClient)
    assert await client.send_text("6281234567890", "Pesan") == "msg-sent-1"
    assert captured["url"] == "https://chat.api.co.id/api/v1/public/messages/send"
    assert captured["headers"]["Authorization"] == "Bearer test-token"
    assert captured["json"]["content"] == "Pesan"


@pytest.mark.asyncio
async def test_apico_id_webhook_verifies_raw_body_hmac(client) -> None:
    secret = "test-only-webhook-secret"
    payload = {
        "event_type": "message.received",
        "data": {"message_id": "msg-signed-1", "customer_phone": "6281234567890", "content": "A"},
    }
    raw_body = json.dumps(payload, separators=(",", ":")).encode()
    signature = hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()

    rejected = await client.post(
        "/api/webhooks/apico-id",
        content=raw_body,
        headers={"Content-Type": "application/json", "X-Webhook-Signature": "invalid"},
    )
    assert rejected.status_code == 403

    accepted = await client.post(
        "/api/webhooks/apico-id",
        content=raw_body,
        headers={"Content-Type": "application/json", "X-Webhook-Signature": signature},
    )
    assert accepted.status_code == 200
    assert accepted.json()["accepted"] == 1


@pytest.mark.asyncio
async def test_dial_id_webhook_authenticates_and_stores_json(client, clean_db, monkeypatch) -> None:
    secret = "test-only-dial-id-webhook-secret-with-32-chars"
    monkeypatch.setattr(
        "app.api.routes.webhooks.get_settings",
        lambda: SimpleNamespace(dial_id_webhook_secret=SecretStr(secret)),
    )
    payload = {"event_id": "event-001", "event_type": "customer.updated", "data": {"customer_id": 123}}
    body = json.dumps(payload, separators=(",", ":")).encode()
    signature = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    headers = {"Content-Type": "application/json", "X-Webhook-Signature": signature}

    rejected = await client.post(
        "/api/webhooks/dial-id",
        content=body,
        headers={**headers, "X-Webhook-Signature": "wrong-signature"},
    )
    assert rejected.status_code == 403
    missing_signature = await client.post(
        "/api/webhooks/dial-id",
        content=body,
        headers={"Content-Type": "application/json"},
    )
    assert missing_signature.status_code == 403

    accepted = await client.post("/api/webhooks/dial-id", content=body, headers=headers)
    assert accepted.status_code == 200
    assert accepted.json() == {"received": True, "accepted": 1}

    duplicate = await client.post(
        "/api/webhooks/dial-id",
        content=body,
        headers={**headers, "X-Webhook-Signature": f"sha256={signature.upper()}"},
    )
    assert duplicate.status_code == 200
    assert duplicate.json() == {"received": True, "accepted": 0}

    async with SessionLocal() as db:
        event = await db.scalar(select(WebhookEvent).where(WebhookEvent.provider_event_id == "dial-id:customer.updated:event-001"))
    assert event is not None
    assert event.payload == payload


def test_apico_id_test_and_unknown_events_are_ignored() -> None:
    assert collect_events({"event_type": "test", "data": {"message": "test"}}) == []
    assert collect_events({"event_type": "unknown", "data": {}}) == []
