from .common import *
from .common import _delete_tickets_by_ids, _load_customer_api_state
from ....models import CrmCustomer
from ....schemas import CrmCustomerListResponse, CrmCustomerRead, CrmCustomerSyncStatusRead
from ....services.crm_customers import CRM_CUSTOMER_SYNC_STATE_KEY

def _mask_api_key(value: str | None) -> str | None:
    if not value:
        return None
    if len(value) <= 10:
        return f"••••{value[-4:]}"
    return f"{value[:9]}••••{value[-4:]}"


def _parse_iso_dt(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


async def _query_customers(
    db: AsyncSession,
    *,
    branch_id: uuid.UUID | None = None,
    search: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    transaction_outcome: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> CustomerListResponse:
    filters = [
        or_(
            func.length(func.trim(func.coalesce(Ticket.phone, ""))) > 0,
            func.length(func.trim(func.coalesce(Ticket.customer_name, ""))) > 0,
        )
    ]
    if branch_id is not None:
        filters.append(Ticket.branch_id == branch_id)
    if date_from is not None:
        filters.append(Ticket.ticket_date >= date_from)
    if date_to is not None:
        filters.append(Ticket.ticket_date <= date_to)
    if transaction_outcome in {"transacted", "no_transaction"}:
        filters.append(Ticket.transaction_outcome == transaction_outcome)
    if search and search.strip():
        term = f"%{search.strip()}%"
        filters.append(or_(Ticket.customer_name.ilike(term), Ticket.phone.ilike(term)))

    result = await db.execute(
        select(Ticket)
        .options(selectinload(Ticket.branch), selectinload(Ticket.service))
        .where(*filters)
        .order_by(Ticket.queued_at.desc())
        .limit(5000)
    )
    tickets = result.scalars().all()

    grouped: dict[tuple[uuid.UUID, str], dict[str, Any]] = {}
    for ticket in tickets:
        phone = (ticket.phone or "").strip() or None
        name = (ticket.customer_name or "").strip() or None
        if not phone and not name:
            continue
        identity = f"phone:{phone}" if phone else f"name:{name.lower()}"
        key = (ticket.branch_id, identity)
        entry = grouped.get(key)
        if entry is None:
            grouped[key] = {
                "branch_id": ticket.branch_id,
                "branch_code": ticket.branch.code if ticket.branch else "-",
                "branch_name": ticket.branch.name if ticket.branch else "-",
                "customer_name": name,
                "phone": phone,
                "total_visits": 1,
                "completed_visits": 1 if ticket.status == TicketStatus.COMPLETED else 0,
                "transacted_count": 1 if ticket.transaction_outcome == "transacted" else 0,
                "no_transaction_count": 1 if ticket.transaction_outcome == "no_transaction" else 0,
                "last_visit_at": ticket.queued_at,
                "last_ticket_code": ticket.ticket_code,
                "last_service_name": ticket.service.name if ticket.service else None,
                "last_status": ticket.status,
                "last_transaction_outcome": ticket.transaction_outcome,
                "last_xrf_result": ticket.xrf_result,
                "last_rating": ticket.satisfaction_rating,
                "last_rating_comment": ticket.satisfaction_comment,
            }
        else:
            entry["total_visits"] += 1
            if ticket.status == TicketStatus.COMPLETED:
                entry["completed_visits"] += 1
            if ticket.transaction_outcome == "transacted":
                entry["transacted_count"] += 1
            elif ticket.transaction_outcome == "no_transaction":
                entry["no_transaction_count"] += 1
            if not entry["customer_name"] and name:
                entry["customer_name"] = name
            if not entry["phone"] and phone:
                entry["phone"] = phone

    records = [CustomerRecordRead(**item) for item in grouped.values()]
    total = len(records)
    page = records[offset : offset + limit]
    return CustomerListResponse(total=total, limit=limit, offset=offset, items=page)


async def _get_external_usage() -> tuple[int, int]:
    today_key = business_today().isoformat()
    redis_client = hub.redis
    if redis_client is None:
        return 0, 0
    try:
        req_raw, bytes_raw = await redis_client.mget(
            f"antrian:external:req:{today_key}",
            f"antrian:external:bytes:{today_key}",
        )
        return int(req_raw or 0), int(bytes_raw or 0)
    except Exception:
        return 0, 0


async def _authorize_external_api(
    request: Request,
    db: AsyncSession,
    *,
    x_api_key: str | None,
    authorization: str | None,
    requested_limit: int,
) -> tuple[dict[str, Any], int]:
    provided = (x_api_key or "").strip()
    if not provided and authorization and authorization.lower().startswith("bearer "):
        provided = authorization[7:].strip()
    if not provided:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Header X-API-Key wajib diisi")

    row, raw = await _load_customer_api_state(db)
    saved_key = decrypt_secret(raw.get("api_key_encrypted"))
    if not row or not raw.get("enabled") or not saved_key:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="API Eksternal sedang nonaktif atau belum dikonfigurasi oleh Superadmin",
        )
    if not hmac.compare_digest(provided, saved_key):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="API Key tidak valid")

    allowed_ips_raw = str(raw.get("allowed_ips") or "").strip()
    if allowed_ips_raw:
        allowed_set = {ip.strip() for ip in allowed_ips_raw.split(",") if ip.strip()}
        caller_ip = client_ip(request)
        if allowed_set and caller_ip not in allowed_set:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"IP {caller_ip} tidak terdaftar dalam whitelist API",
            )

    rate_limit_rpm = max(1, int(raw.get("rate_limit_per_minute") or 60))
    await enforce_rate_limit("external-api", client_ip(request), rate_limit_rpm, 60)

    daily_quota = max(0, int(raw.get("daily_quota") if raw.get("daily_quota") is not None else 5000))
    today_key = business_today().isoformat()
    redis_client = hub.redis
    if daily_quota > 0 and redis_client is not None:
        try:
            req_key = f"antrian:external:req:{today_key}"
            count = int(await redis_client.incr(req_key))
            if count == 1:
                await redis_client.expire(req_key, 90000)
            if count > daily_quota:
                await redis_client.decr(req_key)
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail=f"Kuota harian API ({daily_quota} request/hari) telah tercapai",
                )
        except HTTPException:
            raise
        except Exception:
            pass
    elif redis_client is not None:
        try:
            req_key = f"antrian:external:req:{today_key}"
            count = int(await redis_client.incr(req_key))
            if count == 1:
                await redis_client.expire(req_key, 90000)
        except Exception:
            pass

    updated = dict(raw)
    updated["last_used_at"] = utcnow().isoformat()
    row.value = updated
    await db.commit()

    max_rows = max(1, min(500, int(raw.get("max_limit_per_request") or 100)))
    effective_limit = min(requested_limit, max_rows)
    return raw, effective_limit


async def _finalize_external_response(
    response: Response,
    raw: dict[str, Any],
    payload_model: Any,
) -> Any:
    encoded = payload_model.model_dump_json().encode("utf-8")
    max_kb = max(32, int(raw.get("max_response_kb") or 512))
    if len(encoded) > max_kb * 1024:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"Ukuran response ({len(encoded) // 1024} KB) melebihi batas {max_kb} KB. Kurangi parameter limit.",
        )

    today_key = business_today().isoformat()
    redis_client = hub.redis
    if redis_client is not None:
        try:
            bytes_key = f"antrian:external:bytes:{today_key}"
            total_bytes = int(await redis_client.incrby(bytes_key, len(encoded)))
            if total_bytes == len(encoded):
                await redis_client.expire(bytes_key, 90000)
        except Exception:
            pass

    response.headers["X-RateLimit-Limit"] = str(max(1, int(raw.get("rate_limit_per_minute") or 60)))
    response.headers["X-Daily-Quota-Limit"] = str(max(0, int(raw.get("daily_quota") if raw.get("daily_quota") is not None else 5000)))
    response.headers["X-Max-Response-KB"] = str(max_kb)
    return payload_model


@router.get("/customer-api-config", response_model=CustomerApiConfigRead)
async def get_customer_api_config(
    _current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    row, raw = await _load_customer_api_state(db)
    plain_key = decrypt_secret(raw.get("api_key_encrypted"))
    req_used, bytes_used = await _get_external_usage()
    return CustomerApiConfigRead(
        enabled=bool(raw.get("enabled", False)),
        has_api_key=bool(plain_key),
        api_key_masked=_mask_api_key(plain_key),
        api_key_label=str(raw.get("api_key_label") or "Integrasi Eksternal"),
        notes=str(raw.get("notes") or ""),
        endpoint_path="/api/external/customers",
        staff_endpoint_path="/api/external/staff",
        staff_sheet_url=str(raw.get("staff_sheet_url") or DEFAULT_STAFF_SHEET_URL),
        rate_limit_per_minute=int(raw.get("rate_limit_per_minute") or 60),
        daily_quota=int(raw.get("daily_quota") if raw.get("daily_quota") is not None else 5000),
        max_limit_per_request=int(raw.get("max_limit_per_request") or 100),
        max_response_kb=int(raw.get("max_response_kb") or 512),
        allowed_ips=str(raw.get("allowed_ips") or ""),
        daily_requests_used=req_used,
        daily_bytes_used=bytes_used,
        updated_at=row.updated_at if row else None,
        last_used_at=_parse_iso_dt(raw.get("last_used_at")),
        plain_api_key=None,
    )


@router.put("/customer-api-config", response_model=CustomerApiConfigRead)
async def update_customer_api_config(
    payload: CustomerApiConfigUpdate,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    row, raw = await _load_customer_api_state(db)
    current_plain = decrypt_secret(raw.get("api_key_encrypted"))
    revealed_key: str | None = None

    if payload.clear_key:
        current_plain = None
    elif payload.generate_new_key:
        current_plain = f"ant_cust_{secrets.token_urlsafe(24)}"
        revealed_key = current_plain
    elif payload.api_key is not None and payload.api_key.strip():
        candidate = payload.api_key.strip()
        if len(candidate) < 16:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="API Key minimal 16 karakter demi keamanan",
            )
        current_plain = candidate
        revealed_key = current_plain

    if payload.enabled and not current_plain:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Simpan atau generate API Key terlebih dahulu sebelum mengaktifkan akses API",
        )

    new_value = {
        "enabled": bool(payload.enabled),
        "api_key_encrypted": encrypt_secret(current_plain) if current_plain else None,
        "api_key_label": (payload.api_key_label or "Integrasi Eksternal").strip() or "Integrasi Eksternal",
        "notes": (payload.notes or "").strip(),
        "staff_sheet_url": (payload.staff_sheet_url or raw.get("staff_sheet_url") or DEFAULT_STAFF_SHEET_URL).strip(),
        "rate_limit_per_minute": int(payload.rate_limit_per_minute),
        "daily_quota": int(payload.daily_quota),
        "max_limit_per_request": int(payload.max_limit_per_request),
        "max_response_kb": int(payload.max_response_kb),
        "allowed_ips": (payload.allowed_ips or "").strip(),
        "last_used_at": raw.get("last_used_at"),
    }
    if row is None:
        row = Setting(key=CUSTOMER_API_SETTING_KEY, value=new_value)
        db.add(row)
    else:
        row.value = new_value

    await record_activity(
        db,
        actor=current_user,
        branch_id=None,
        action="superadmin.customer_api.updated",
        entity_type="setting",
        entity_id=CUSTOMER_API_SETTING_KEY,
        summary=f"Pengaturan API diperbarui ({'Aktif' if new_value['enabled'] else 'Nonaktif'}, {new_value['rate_limit_per_minute']} req/mnt)",
        metadata={
            "enabled": new_value["enabled"],
            "has_api_key": bool(current_plain),
            "label": new_value["api_key_label"],
            "rate_limit_per_minute": new_value["rate_limit_per_minute"],
            "daily_quota": new_value["daily_quota"],
            "max_response_kb": new_value["max_response_kb"],
        },
    )
    await db.commit()
    await db.refresh(row)
    req_used, bytes_used = await _get_external_usage()

    return CustomerApiConfigRead(
        enabled=new_value["enabled"],
        has_api_key=bool(current_plain),
        api_key_masked=_mask_api_key(current_plain),
        api_key_label=new_value["api_key_label"],
        notes=new_value["notes"],
        endpoint_path="/api/external/customers",
        staff_endpoint_path="/api/external/staff",
        staff_sheet_url=new_value["staff_sheet_url"],
        rate_limit_per_minute=new_value["rate_limit_per_minute"],
        daily_quota=new_value["daily_quota"],
        max_limit_per_request=new_value["max_limit_per_request"],
        max_response_kb=new_value["max_response_kb"],
        allowed_ips=new_value["allowed_ips"],
        daily_requests_used=req_used,
        daily_bytes_used=bytes_used,
        updated_at=row.updated_at,
        last_used_at=_parse_iso_dt(new_value.get("last_used_at")),
        plain_api_key=revealed_key,
    )


@router.get("/customers", response_model=CustomerListResponse)
async def list_superadmin_customers(
    branch_id: uuid.UUID | None = None,
    search: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    transaction_outcome: str | None = None,
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    _current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    return await _query_customers(
        db,
        branch_id=branch_id,
        search=search,
        date_from=date_from,
        date_to=date_to,
        transaction_outcome=transaction_outcome,
        limit=limit,
        offset=offset,
    )


@router.post("/customers/bulk-delete", response_model=BulkDeleteTicketsResponse)
async def bulk_delete_superadmin_customers(
    payload: BulkDeleteCustomersRequest,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    if not payload.delete_all and not payload.customers:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Pilih minimal satu data pelanggan atau gunakan hapus semua.",
        )

    if payload.delete_all:
        filters: list[Any] = [
            or_(
                func.length(func.trim(func.coalesce(Ticket.phone, ""))) > 0,
                func.length(func.trim(func.coalesce(Ticket.customer_name, ""))) > 0,
            )
        ]
        if payload.branch_id is not None:
            filters.append(Ticket.branch_id == payload.branch_id)
        if payload.transaction_outcome in {"transacted", "no_transaction"}:
            filters.append(Ticket.transaction_outcome == payload.transaction_outcome)
        if payload.search and payload.search.strip():
            term = f"%{payload.search.strip()}%"
            filters.append(or_(Ticket.customer_name.ilike(term), Ticket.phone.ilike(term)))
        ticket_ids = list((await db.scalars(select(Ticket.id).where(*filters))).all())
    else:
        match_clauses: list[Any] = []
        for item in payload.customers:
            phone = (item.phone or "").strip()
            name = (item.customer_name or "").strip()
            if phone:
                match_clauses.append(
                    and_(
                        Ticket.branch_id == item.branch_id,
                        func.trim(func.coalesce(Ticket.phone, "")) == phone,
                    )
                )
            elif name:
                match_clauses.append(
                    and_(
                        Ticket.branch_id == item.branch_id,
                        func.length(func.trim(func.coalesce(Ticket.phone, ""))) == 0,
                        func.lower(func.trim(func.coalesce(Ticket.customer_name, ""))) == name.lower(),
                    )
                )
        if not match_clauses:
            return BulkDeleteTicketsResponse(deleted_count=0)
        ticket_ids = list((await db.scalars(select(Ticket.id).where(or_(*match_clauses)))).all())

    deleted_count = await _delete_tickets_by_ids(db, ticket_ids)
    if deleted_count > 0:
        await record_activity(
            db,
            actor=current_user,
            branch_id=payload.branch_id,
            action="superadmin.customers.bulk_deleted",
            entity_type="ticket",
            entity_id=None,
            summary=f"Menghapus {deleted_count} riwayat data customer ({'semua sesuai filter' if payload.delete_all else 'terpilih'})",
            metadata={
                "deleted_count": deleted_count,
                "delete_all": payload.delete_all,
                "branch_id": str(payload.branch_id) if payload.branch_id else None,
            },
        )
    await db.commit()
    return BulkDeleteTicketsResponse(deleted_count=deleted_count)


@external_router.get("/customers", response_model=CustomerListResponse)
async def external_list_customers(
    request: Request,
    response: Response,
    branch_id: uuid.UUID | None = None,
    search: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    transaction_outcome: str | None = None,
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    raw, effective_limit = await _authorize_external_api(
        request, db, x_api_key=x_api_key, authorization=authorization, requested_limit=limit
    )
    data = await _query_customers(
        db,
        branch_id=branch_id,
        search=search,
        date_from=date_from,
        date_to=date_to,
        transaction_outcome=transaction_outcome,
        limit=effective_limit,
        offset=offset,
    )
    return await _finalize_external_response(response, raw, data)


async def _query_staff_directory(
    db: AsyncSession,
    *,
    branch: str | None = None,
    search: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> StaffDirectoryListResponse:
    _, raw_cfg = await _load_customer_api_state(db)
    sheet_url = raw_cfg.get("staff_sheet_url") or DEFAULT_STAFF_SHEET_URL
    try:
        source = await ensure_staff_directory_synced(db, sheet_url=sheet_url, max_age_minutes=30)
    except StaffDirectoryError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    total, rows = await query_staff_directory_db(db, branch=branch, search=search, limit=limit, offset=offset)
    synced_at = max((row.synced_at for row in rows), default=None)
    page = [
        StaffDirectoryEntryRead(
            nip=item.nip,
            name=item.name,
            branch_label=item.branch_label,
            company=item.company,
            sub_division=item.sub_division,
            position=item.position,
            employment_status=item.employment_status,
            phone=item.phone,
            email=item.email,
        )
        for item in rows
    ]
    return StaffDirectoryListResponse(
        total=total,
        limit=limit,
        offset=offset,
        source=source,
        synced_at=synced_at,
        items=page,
    )


@router.post("/staff-directory/sync", response_model=StaffDirectorySyncResponse)
async def sync_staff_directory_endpoint(
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    _, raw_cfg = await _load_customer_api_state(db)
    sheet_url = raw_cfg.get("staff_sheet_url") or DEFAULT_STAFF_SHEET_URL
    try:
        res = await sync_staff_directory_to_db(db, sheet_url=sheet_url)
    except StaffDirectoryError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    await record_activity(
        db,
        actor=current_user,
        branch_id=None,
        action="superadmin.staff_directory.synced",
        entity_type="staff_directory",
        entity_id="sheet",
        summary=f"Sinkronisasi data staff ke PostgreSQL ({res['total']} total, {res['created']} baru, {res['updated']} diperbarui)",
        metadata={
            "total": res["total"],
            "created": res["created"],
            "updated": res["updated"],
            "deleted": res["deleted"],
        },
    )
    await db.commit()
    return StaffDirectorySyncResponse(**res)


@router.get("/staff-directory", response_model=StaffDirectoryListResponse)
async def list_staff_directory(
    branch: str | None = None,
    search: str | None = None,
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    _current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    return await _query_staff_directory(db, branch=branch, search=search, limit=limit, offset=offset)


@external_router.get("/staff", response_model=StaffDirectoryListResponse)
async def external_list_staff(
    request: Request,
    response: Response,
    branch: str | None = None,
    search: str | None = None,
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
    authorization: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    raw, effective_limit = await _authorize_external_api(
        request, db, x_api_key=x_api_key, authorization=authorization, requested_limit=limit
    )
    data = await _query_staff_directory(db, branch=branch, search=search, limit=effective_limit, offset=offset)
    return await _finalize_external_response(response, raw, data)


@router.get("/crm-customers", response_model=CrmCustomerListResponse)
async def list_crm_customers(
    search: str | None = None,
    reviewed: bool | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    _current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    filters = []
    if reviewed is not None:
        filters.append(CrmCustomer.is_google_maps_reviewed.is_(reviewed))
    if search and search.strip():
        term = f"%{search.strip()}%"
        digits = "".join(ch for ch in search if ch.isdigit())
        search_clauses = [
            CrmCustomer.name.ilike(term),
            CrmCustomer.phone.ilike(term),
            CrmCustomer.email.ilike(term),
        ]
        if digits:
            search_clauses.append(CrmCustomer.phone_normalized.ilike(f"%{digits}%"))
        filters.append(or_(*search_clauses))

    total = int(await db.scalar(select(func.count()).select_from(CrmCustomer).where(*filters)) or 0)
    rows = (
        await db.execute(
            select(CrmCustomer)
            .where(*filters)
            .order_by(CrmCustomer.crm_id.desc())
            .limit(limit)
            .offset(offset)
        )
    ).scalars().all()

    settings = get_settings()
    state_row = await db.get(Setting, CRM_CUSTOMER_SYNC_STATE_KEY)
    state = state_row.value if state_row and isinstance(state_row.value, dict) else {}
    configured = bool(settings.crm_api_base_url.strip() and settings.crm_api_key.get_secret_value().strip())
    sync_status = CrmCustomerSyncStatusRead(
        enabled=bool(settings.crm_api_enabled),
        configured=configured,
        interval_seconds=max(60, int(settings.crm_customer_sync_interval_seconds)),
        backfill_done=bool(state.get("backfill_done", False)),
        last_synced_crm_id=int(state.get("last_synced_crm_id") or 0),
        last_synced_at=_parse_iso_dt(state.get("last_synced_at")),
        total_remote=int(state["total_remote"]) if state.get("total_remote") is not None else None,
        last_error=str(state.get("last_error")) if state.get("last_error") else None,
    )
    return CrmCustomerListResponse(
        total=total,
        items=[CrmCustomerRead.model_validate(item) for item in rows],
        sync_status=sync_status,
    )
