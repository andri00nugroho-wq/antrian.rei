import re
import secrets
from datetime import timedelta
from urllib.parse import quote

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response, status
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from ...config import get_settings
from ...database import get_db
from ...models import CrmCustomer, QrToken, Ticket, User
from ...schemas import KioskTicketCreate, KioskTicketReceipt, QrRead
from ...security import get_current_user, resolve_user_branch
from ...services.whatsapp import WaGatewayError, normalize_phone
from ...services.branch_service import resolve_branch_wa_config
from ...services.crm_customers import lookup_and_cache_crm_customer_by_phone
from ...services.jobs import enqueue_branch_counter_updates, enqueue_realtime_event
from ...services.queue_service import create_ticket, enqueue_message, queue_metrics
from ...services.shortener import shorten_url
from ...services.realtime import hub
from ...services.settings_service import get_setting, get_settings_map, render_template
from ...state_machine import utcnow

router = APIRouter(prefix="/kiosk", tags=["Kiosk"])


@router.get("/qr", response_model=QrRead)
async def get_qr(
    kiosk_id: str = Query(default="kiosk-1", min_length=1, max_length=80),
    branch: str | None = Query(default=None, min_length=2, max_length=24),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    branch_data = await resolve_user_branch(db, user, branch)
    wa_config = await resolve_branch_wa_config(db, branch_data)
    if not wa_config or not wa_config.wa_number:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="WhatsApp cabang belum dikonfigurasi",
        )
    now = utcnow()
    if db.bind.dialect.name == "postgresql":
        await db.execute(
            text("SELECT pg_advisory_xact_lock(hashtext(:key))"),
            {"key": f"kiosk:{branch_data.id}:{kiosk_id}"},
        )
    result = await db.execute(
        select(QrToken)
        .where(QrToken.branch_id == branch_data.id, QrToken.kiosk_id == kiosk_id, QrToken.used_at.is_(None), QrToken.expires_at > now)
        .order_by(QrToken.created_at.desc())
        .limit(1)
    )
    token = result.scalar_one_or_none()
    if not token:
        previous = await db.execute(
            select(QrToken)
            .where(QrToken.branch_id == branch_data.id, QrToken.kiosk_id == kiosk_id, QrToken.used_at.is_(None))
            .with_for_update()
        )
        for old_token in previous.scalars():
            old_token.used_at = now
        ttl = int(await get_setting(db, "qr_ttl_seconds", 300, branch_id=branch_data.id))
        token = QrToken(
            branch_id=branch_data.id,
            token=secrets.token_urlsafe(32),
            kiosk_id=kiosk_id,
            expires_at=now + timedelta(seconds=ttl),
        )
        db.add(token)
        await db.commit()
        await db.refresh(token)
    prefill_text = f"Halo Raja Emas Indonesia ({branch_data.name}), saya ingin mengambil nomor antrian.\nKode Kiosk: {token.token}"
    qr_payload = f"https://wa.me/{wa_config.wa_number}?text={quote(prefill_text)}"
    return QrRead(
        token=token.token,
        qr_payload=qr_payload,
        expires_at=token.expires_at,
        kiosk_id=token.kiosk_id,
        branch={"id": branch_data.id, "code": branch_data.code, "name": branch_data.name, "active": branch_data.active},
    )


@router.get("/customer-lookup")
async def lookup_customer(
    response: Response,
    phone: str = Query(min_length=4, max_length=32),
    branch: str | None = Query(default=None, min_length=2, max_length=24),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    response.headers["Cache-Control"] = "private, no-store"
    branch_data = await resolve_user_branch(db, user, branch)
    clean_phone = "".join(ch for ch in phone if ch.isdigit())
    if len(clean_phone) < 6:
        return {"found": False, "customer_name": None}
    result = await db.execute(
        select(Ticket.customer_name)
        .where(
            Ticket.branch_id == branch_data.id,
            Ticket.phone.is_not(None),
            Ticket.customer_name.is_not(None),
            Ticket.phone.ilike(f"%{clean_phone[-8:]}"),
        )
        .order_by(Ticket.created_at.desc())
        .limit(1)
    )
    name = result.scalar_one_or_none()
    if not name:
        crm_result = await db.execute(
            select(CrmCustomer.name)
            .where(
                CrmCustomer.phone_normalized.is_not(None),
                CrmCustomer.phone_normalized.ilike(f"%{clean_phone[-8:]}"),
            )
            .order_by(CrmCustomer.crm_id.desc())
            .limit(1)
        )
        name = crm_result.scalar_one_or_none()
    if not name:
        name = await lookup_and_cache_crm_customer_by_phone(db, clean_phone)
    return {"found": bool(name), "customer_name": name}


@router.post("/tickets", response_model=KioskTicketReceipt, status_code=status.HTTP_201_CREATED)
async def create_kiosk_ticket(
    payload: KioskTicketCreate,
    branch: str | None = Query(default=None, min_length=2, max_length=24),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key", max_length=128),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    branch_data = await resolve_user_branch(db, user, branch)
    clean_idem = idempotency_key.strip() if idempotency_key else None
    idem_cache_key = f"antrian:idem:kiosk:{branch_data.code}:{clean_idem}" if clean_idem else None
    redis_client = hub.redis
    if idem_cache_key and redis_client is not None:
        try:
            cached_receipt = await redis_client.get(idem_cache_key)
            if cached_receipt:
                return KioskTicketReceipt.model_validate_json(cached_receipt)
        except Exception:
            pass
    wa_phone: str | None = None
    if payload.phone:
        if re.search(r"[^\d\s+\-()]", payload.phone):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Format nomor HP/WhatsApp tidak valid",
            )
        try:
            wa_phone = normalize_phone(payload.phone)
        except WaGatewayError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Format nomor HP/WhatsApp tidak valid (gunakan 10-15 digit nomor Indonesia)",
            ) from exc

    ticket = await create_ticket(
        db,
        payload.service_id,
        source="kiosk",
        branch_id=branch_data.id,
        customer_name=payload.customer_name,
        phone=wa_phone or payload.phone,
    )
    if wa_phone:
        wa_config = await resolve_branch_wa_config(db, branch_data)
        if wa_config:
            settings = await get_settings_map(db, branch_id=branch_data.id)
            position, estimate, _ = await queue_metrics(db, ticket)
            tracking_link = await shorten_url(f"{get_settings().effective_tracking_base_url}/t/{ticket.token}")
            wa_text = render_template(
                settings["wa_templates"]["ticket"],
                {
                    "nomor_antrian": ticket.ticket_code,
                    "kode": ticket.ticket_code,
                    "layanan": ticket.service.name,
                    "posisi": position,
                    "estimasi": estimate,
                    "link": tracking_link,
                    "nama": ticket.customer_name or wa_phone,
                    "hp": wa_phone,
                },
            )
            await enqueue_message(
                db,
                branch_id=branch_data.id,
                phone=wa_phone,
                text=wa_text,
                kind="ticket",
                ticket_id=ticket.id,
                unique_key=f"kiosk-ticket:{ticket.id}",
            )
    await enqueue_realtime_event(
        db,
        f"queue.{branch_data.code}.{ticket.service.code}",
        "queue.updated",
        {"ticket_code": ticket.ticket_code},
        branch_id=branch_data.id,
    )
    await enqueue_realtime_event(
        db,
        f"display.{branch_data.code}",
        "display.updated",
        {"ticket_code": ticket.ticket_code, "status": ticket.status.value},
        branch_id=branch_data.id,
    )
    await enqueue_branch_counter_updates(
        db,
        branch_data.id,
        {"ticket_code": ticket.ticket_code, "status": ticket.status.value},
    )
    await db.commit()
    await db.refresh(ticket, ["service", "branch"])
    receipt = KioskTicketReceipt(
        ticket_code=ticket.ticket_code,
        service_name=ticket.service.name,
        branch_name=ticket.branch.name,
        queued_at=ticket.queued_at,
        token=ticket.token,
        customer_name=ticket.customer_name,
        phone=ticket.phone,
    )
    if idem_cache_key and redis_client is not None:
        try:
            await redis_client.setex(idem_cache_key, 120, receipt.model_dump_json())
        except Exception:
            pass
    return receipt
