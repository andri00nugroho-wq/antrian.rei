import hashlib
import hmac
import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ...config import get_settings
from ...database import get_db
from ...models import WebhookEvent
from ...services.branch_service import DEFAULT_BRANCH_CODE, get_branch
from ...services.monitor_cs import process_monitor_cs_event

router = APIRouter(prefix="/webhooks", tags=["Webhooks"])


def verify_signature(raw_body: bytes, signature: str, secret: str) -> bool:
    if not signature or not secret:
        return False
    clean_sig = signature.strip()
    if clean_sig.lower().startswith("sha256="):
        clean_sig = clean_sig[7:].strip()
    clean_sig = clean_sig.lower()
    expected = hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, clean_sig)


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
