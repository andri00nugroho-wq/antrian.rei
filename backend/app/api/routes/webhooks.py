import hashlib
import hmac
import json
import re
import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ...config import get_settings
from ...database import get_db
from ...models import Branch, QrToken, SessionStatus, Ticket, TicketStatus, WaMessage, WaSession, WebhookEvent
from ...services.whatsapp import extract_phone, extract_provider_message_id, extract_text
from ...services.branch_service import DEFAULT_BRANCH_CODE, get_branch
from ...services.jobs import enqueue_job
from ...services.monitor_cs import process_monitor_cs_event
from ...services.secrets import decrypt_secret

router = APIRouter(prefix="/webhooks", tags=["Webhooks"])

_STATUS_EVENTS = {
    "message.sent": "sent",
    "message.delivered": "delivered",
    "message.read": "read",
    "message.failed": "failed",
}


def verify_signature(raw_body: bytes, signature: str, secret: str) -> bool:
    if not signature or not secret:
        return False
    clean_sig = signature.strip()
    if clean_sig.lower().startswith("sha256="):
        clean_sig = clean_sig[7:].strip()
    clean_sig = clean_sig.lower()
    expected = hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, clean_sig)


def collect_events(payload: dict[str, Any]) -> list[tuple[str, dict[str, Any]]]:
    event_type = str(payload.get("event_type") or "").lower()
    data = payload.get("data")
    if not isinstance(data, dict):
        return []
    if event_type == "message.received":
        return [("wa.inbound", normalize_inbound(data))]
    if event_type in _STATUS_EVENTS:
        return [("wa.status", extract_status(data, event_type))]
    return []


def extract_status(payload: dict[str, Any], event_type: str | None = None) -> dict[str, Any]:
    raw = payload.get("raw")
    status_value = _STATUS_EVENTS.get(event_type or "") or payload.get("status")
    if not status_value and isinstance(raw, dict):
        status_value = raw.get("type") or raw.get("status")
    return {
        "provider_message_id": extract_provider_message_id(payload),
        "status": str(status_value or "").lower() or None,
        "error": payload.get("error") or (raw.get("errors") if isinstance(raw, dict) else None),
    }


def normalize_inbound(payload: dict[str, Any]) -> dict[str, Any]:
    return {
        "phone": extract_phone(payload),
        "text": extract_text(payload),
        "provider_message_id": extract_provider_message_id(payload),
        "raw": payload,
    }


async def _resolve_central_target_branch_id(
    db: AsyncSession,
    event_type: str,
    data: dict[str, Any],
    default_branch_id: uuid.UUID,
) -> uuid.UUID:
    if event_type == "wa.status":
        provider_id = data.get("provider_message_id")
        if provider_id:
            found = await db.scalar(
                select(WaMessage.branch_id)
                .where(WaMessage.provider_message_id == str(provider_id))
                .order_by(WaMessage.created_at.desc())
                .limit(1)
            )
            if found:
                return found
        return default_branch_id

    if event_type == "wa.inbound":
        text = str(data.get("text") or "")
        match = re.search(r"Kode(?:\s+Kiosk)?:\s*([A-Za-z0-9_-]{20,})", text, flags=re.IGNORECASE)
        matched_token = match.group(1) if match else None
        if not matched_token:
            fallback_match = re.search(r"[A-Za-z0-9_-]{20,}", text)
            matched_token = fallback_match.group(0) if fallback_match else None
        if matched_token:
            found_qr = await db.scalar(
                select(QrToken.branch_id).where(QrToken.token == matched_token).limit(1)
            )
            if found_qr:
                return found_qr
        phone = str(data.get("phone") or "").strip()
        if phone:
            found_session = await db.scalar(
                select(WaSession.branch_id)
                .where(WaSession.phone == phone, WaSession.status == SessionStatus.WAITING_SERVICE)
                .order_by(WaSession.created_at.desc())
                .limit(1)
            )
            if found_session:
                return found_session
            found_ticket = await db.scalar(
                select(Ticket.branch_id)
                .where(
                    Ticket.phone == phone,
                    Ticket.status.in_([TicketStatus.WAITING, TicketStatus.CALLED, TicketStatus.SERVING]),
                )
                .order_by(Ticket.created_at.desc())
                .limit(1)
            )
            if found_ticket:
                return found_ticket
    return default_branch_id


async def process_apico_id_webhook(
    request: Request,
    db: AsyncSession,
    branch_code: str,
    *,
    central_router: bool = False,
) -> dict[str, bool | int]:
    branch = await get_branch(db, branch_code, active_only=True)
    secret = decrypt_secret(branch.apico_id_webhook_secret)
    wa_enabled = branch.apico_id_enabled
    if central_router and (not wa_enabled or not secret):
        fallback = await db.scalar(
            select(Branch)
            .where(Branch.active.is_(True), Branch.apico_id_enabled.is_(True))
            .order_by((Branch.code == "PUSAT").desc(), Branch.created_at)
            .limit(1)
        )
        if fallback:
            branch = fallback
            secret = decrypt_secret(fallback.apico_id_webhook_secret)
            wa_enabled = fallback.apico_id_enabled
    if not wa_enabled or not secret:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="WhatsApp cabang belum dikonfigurasi")
    raw_body = await request.body()
    supplied = request.headers.get("X-Webhook-Signature", "")
    if not verify_signature(raw_body, supplied, secret):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Signature webhook tidak valid")
    try:
        payload = json.loads(raw_body)
    except (ValueError, UnicodeDecodeError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="JSON tidak valid") from None
    if not isinstance(payload, dict):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Format webhook tidak valid")

    accepted = 0
    for event_type, data in collect_events(payload):
        target_branch_id = (
            await _resolve_central_target_branch_id(db, event_type, data, branch.id)
            if central_router
            else branch.id
        )
        provider_id = data.get("provider_message_id")
        if provider_id and event_type == "wa.status":
            event_id = f"{provider_id}:{data.get('status', '')}"
        elif provider_id:
            event_id = provider_id
        else:
            event_id = hashlib.sha256(json.dumps(data, sort_keys=True, default=str).encode()).hexdigest()
        if len(event_id) > 120:
            event_id = hashlib.sha256(event_id.encode()).hexdigest()
        try:
            async with db.begin_nested():
                db.add(
                    WebhookEvent(
                        branch_id=target_branch_id,
                        provider_event_id=f"{event_type}:{event_id}",
                        event_type=event_type,
                        payload=data,
                    )
                )
                await db.flush()
                await enqueue_job(
                    db,
                    event_type,
                    data,
                    branch_id=target_branch_id,
                    unique_key=f"webhook:{event_type}:{event_id}",
                )
        except IntegrityError:
            continue
        accepted += 1
    await db.commit()
    return {"received": True, "accepted": accepted}


@router.post("/whatsapp/{branch_code}")
async def whatsapp_webhook(branch_code: str, request: Request, db: AsyncSession = Depends(get_db)):
    return await process_apico_id_webhook(request, db, branch_code)


@router.post("/whatsapp")
async def whatsapp_webhook_default(request: Request, db: AsyncSession = Depends(get_db)):
    return await process_apico_id_webhook(request, db, "PUSAT", central_router=True)


@router.post("/dial-id")
async def dial_id_webhook(request: Request, db: AsyncSession = Depends(get_db)) -> dict[str, bool | int]:
    secret = get_settings().dial_id_webhook_secret.get_secret_value()
    if not secret:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Webhook Dial ID belum dikonfigurasi")

    content_type = request.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
    if content_type != "application/json":
        raise HTTPException(status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, detail="Content-Type harus application/json")

    raw_body = await request.body()
    if len(raw_body) > 1_048_576:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Payload webhook terlalu besar")
    supplied = request.headers.get("X-Webhook-Signature", "")
    if not verify_signature(raw_body, supplied, secret):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Signature webhook tidak valid")
    try:
        payload = json.loads(raw_body)
    except (ValueError, UnicodeDecodeError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="JSON tidak valid") from None
    if not isinstance(payload, dict):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Payload harus berupa objek JSON")

    event_type = payload.get("event_type") or payload.get("type") or "event"
    if not isinstance(event_type, str) or not event_type.strip() or len(event_type.strip()) > 52:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Jenis event tidak valid")
    event_type = event_type.strip()

    provider_id = payload.get("event_id") or payload.get("id")
    if provider_id is not None and not isinstance(provider_id, (str, int)):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="ID event tidak valid")
    event_id = str(provider_id).strip() if provider_id is not None else hashlib.sha256(raw_body).hexdigest()
    if not event_id:
        event_id = hashlib.sha256(raw_body).hexdigest()
    provider_event_id = f"dial-id:{event_type}:{event_id}"
    if len(provider_event_id) > 180:
        provider_event_id = f"dial-id:{event_type}:{hashlib.sha256(event_id.encode()).hexdigest()}"

    branch = await get_branch(db, DEFAULT_BRANCH_CODE, active_only=True)
    try:
        db.add(
            WebhookEvent(
                branch_id=branch.id,
                provider_event_id=provider_event_id,
                event_type=f"dial-id.{event_type}",
                payload=payload,
            )
        )
        await db.commit()
    except IntegrityError:
        await db.rollback()
        return {"received": True, "accepted": 0}
    return {"received": True, "accepted": 1}


@router.post("/monitor-cs")
async def monitor_cs_webhook(request: Request, db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    expected_key = get_settings().monitor_cs_api_key.get_secret_value().strip()
    if not expected_key:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Webhook Monitor-CS belum dikonfigurasi")

    auth_header = request.headers.get("Authorization", "").strip()
    supplied_key = auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else ""
    if not supplied_key or not hmac.compare_digest(supplied_key, expected_key):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Kunci API tidak valid")

    try:
        payload = await request.json()
    except (ValueError, UnicodeDecodeError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="JSON tidak valid") from None
    if not isinstance(payload, dict):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Payload harus berupa objek JSON")

    return await process_monitor_cs_event(db, payload)
