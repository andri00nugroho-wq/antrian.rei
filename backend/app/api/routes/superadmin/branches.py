from . import common as _common
from .common import *
from .common import _build_branch_traffic_summary, _load_customer_api_state
import app.api.routes.superadmin as superadmin_pkg

@router.get("/dashboard", response_model=SuperadminDashboardRead)
async def dashboard(
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    today = business_today()
    branch_rows = (await db.execute(select(Branch).order_by(Branch.name))).scalars().all()
    branches = len(branch_rows)
    active_branches = sum(1 for b in branch_rows if b.active)
    branch_admins = int(
        await db.scalar(
            select(func.count()).select_from(User).where(User.role == UserRole.ADMIN, User.active, User.branch_id.is_not(None))
        )
        or 0
    )
    staff = int(await db.scalar(select(func.count()).select_from(User).where(User.role == UserRole.STAFF, User.active)) or 0)
    today_tickets = (
        await db.execute(select(Ticket).where(Ticket.ticket_date == today))
    ).scalars().all()
    tickets_today = len(today_tickets)
    pending_jobs = int(
        await db.scalar(
            select(func.count()).select_from(Job).where(Job.status.in_([JobStatus.PENDING, JobStatus.QUEUED]))
        )
        or 0
    )
    tickets_by_branch: dict[uuid.UUID, list[Ticket]] = {}
    for ticket in today_tickets:
        tickets_by_branch.setdefault(ticket.branch_id, []).append(ticket)
    busiest = [
        _build_branch_traffic_summary(branch, tickets_by_branch.get(branch.id, []))
        for branch in branch_rows
    ]
    busiest.sort(key=lambda item: (-item.active_queue_count, -item.total_today, item.branch_name.lower()))
    return SuperadminDashboardRead(
        branches=branches,
        active_branches=active_branches,
        branch_admins=branch_admins,
        staff=staff,
        tickets_today=tickets_today,
        pending_jobs=pending_jobs,
        busiest_branches=busiest,
    )


@router.get("/branches/{branch_id}/traffic", response_model=BranchTrafficDetailRead)
async def get_branch_traffic_detail(
    branch_id: uuid.UUID,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    branch = await db.get(Branch, branch_id)
    if not branch:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
    today = business_today()
    services = (
        await db.execute(select(Service).where(Service.branch_id == branch_id).order_by(Service.code))
    ).scalars().all()
    tickets = (
        await db.execute(
            select(Ticket)
            .options(selectinload(Ticket.service), selectinload(Ticket.counter))
            .where(Ticket.branch_id == branch_id, Ticket.ticket_date == today)
            .order_by(Ticket.queued_at.asc())
        )
    ).scalars().all()

    summary = _build_branch_traffic_summary(branch, list(tickets))
    tickets_by_service: dict[uuid.UUID, list[Ticket]] = {}
    for ticket in tickets:
        tickets_by_service.setdefault(ticket.service_id, []).append(ticket)

    service_items: list[BranchTrafficServiceRead] = []
    for svc in services:
        svc_tickets = tickets_by_service.get(svc.id, [])
        service_items.append(
            BranchTrafficServiceRead(
                service_id=svc.id,
                service_code=svc.code,
                service_name=svc.name,
                waiting_count=sum(1 for t in svc_tickets if t.status == TicketStatus.WAITING),
                called_count=sum(1 for t in svc_tickets if t.status == TicketStatus.CALLED),
                serving_count=sum(1 for t in svc_tickets if t.status == TicketStatus.SERVING),
                completed_count=sum(1 for t in svc_tickets if t.status == TicketStatus.COMPLETED),
                total_today=len(svc_tickets),
            )
        )

    status_rank = {TicketStatus.SERVING: 0, TicketStatus.CALLED: 1, TicketStatus.WAITING: 2}
    active_tickets = [
        BranchTrafficTicketRead(
            id=t.id,
            ticket_code=t.ticket_code,
            customer_name=t.customer_name,
            phone=t.phone,
            status=t.status,
            service_code=t.service.code if t.service else "-",
            service_name=t.service.name if t.service else "-",
            counter_name=t.counter.name if t.counter else None,
            call_count=t.call_count,
            queued_at=t.queued_at,
            called_at=t.called_at,
            started_at=t.started_at,
        )
        for t in sorted(
            [t for t in tickets if t.status in {TicketStatus.WAITING, TicketStatus.CALLED, TicketStatus.SERVING}],
            key=lambda item: (status_rank.get(item.status, 9), item.queued_at),
        )
    ]
    return BranchTrafficDetailRead(summary=summary, services=service_items, active_tickets=active_tickets)


@router.get("/branches", response_model=BranchListResponse)
async def list_branches(
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(select(Branch).order_by(Branch.name, Branch.code))
    return BranchListResponse(items=[branch_read(branch) for branch in result.scalars()])


@router.get("/rei-branches", response_model=ReiBranchListResponse)
async def list_rei_branches(
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    try:
        remote_branches = await superadmin_pkg.fetch_rei_branches()
    except ReiBranchError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    result = await db.execute(select(Branch.id, Branch.code))
    local_branches = {code: branch_id for branch_id, code in result.all()}
    return ReiBranchListResponse(
        items=[
            ReiBranchRead(
                source_id=branch.source_id,
                code=branch.code,
                name=branch.name,
                local_branch_id=local_branches.get(branch.code),
                linked=branch.code in local_branches,
            )
            for branch in remote_branches
        ]
    )


async def _auto_sync_branch_staff(db: AsyncSession, *, branch: Branch, actor: User) -> None:
    try:
        _, raw_cfg = await _load_customer_api_state(db)
        sheet_url = raw_cfg.get("staff_sheet_url") or DEFAULT_STAFF_SHEET_URL
        async with db.begin_nested():
            sync_res = await sync_branch_staff_from_sheet(db, branch=branch, sheet_url=sheet_url)
        if sync_res["created_count"]:
            await record_activity(
                db,
                actor=actor,
                branch_id=branch.id,
                action="branch.staff_synced",
                entity_type="branch",
                entity_id=branch.id,
                summary=f"{sync_res['created_count']} staf ditambahkan (Nonaktif) ke cabang {branch.code}",
                metadata=sync_res,
            )
    except Exception as exc:
        logger.warning("Auto-sync staff gagal untuk cabang %s: %s", branch.code, exc)


@router.post("/branches", response_model=BranchRead, status_code=status.HTTP_201_CREATED)
async def create_branch(
    payload: BranchCreate,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    validate_regions(payload.gold_karat_region, payload.gold_buyback_region)
    branch = Branch(
        code=payload.code.upper(),
        name=payload.name.strip(),
        active=payload.active,
        gold_karat_region=payload.gold_karat_region,
        gold_buyback_region=payload.gold_buyback_region,
    )
    db.add(branch)
    try:
        await db.flush()
        await ensure_standard_services(db, branch.id)
        await ensure_standard_counters(db, branch.id)
        await _auto_sync_branch_staff(db, branch=branch, actor=_user)
        await record_activity(
            db,
            actor=_user,
            branch_id=branch.id,
            action="branch.created",
            entity_type="branch",
            entity_id=branch.id,
            summary=f"Cabang {branch.code} - {branch.name} dibuat",
            metadata={
                "code": branch.code,
                "name": branch.name,
                "gold_karat_region": branch.gold_karat_region,
                "gold_buyback_region": branch.gold_buyback_region,
            },
        )
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Kode cabang sudah digunakan") from None
    return branch_read(branch)


@router.post("/branch-onboarding", response_model=BranchOnboardingRead, status_code=status.HTTP_201_CREATED)
async def onboard_branch_admin(
    payload: BranchOnboardingCreate,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    validate_regions(payload.branch.gold_karat_region, payload.branch.gold_buyback_region)
    code = payload.branch.code.upper()
    email = payload.admin.email.lower()
    branch = await db.scalar(select(Branch).where(Branch.code == code))
    branch_created = branch is None
    if branch_created:
        branch = Branch(
            code=code,
            name=payload.branch.name.strip(),
            active=payload.branch.active,
            gold_karat_region=payload.branch.gold_karat_region,
            gold_buyback_region=payload.branch.gold_buyback_region,
        )
        db.add(branch)
        await db.flush()
        await ensure_standard_services(db, branch.id)
        await ensure_standard_counters(db, branch.id)
    if await db.scalar(select(User.id).where(User.email == email)):
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email sudah digunakan")
    user = User(
        name=payload.admin.name.strip(),
        email=email,
        password_hash=hash_password(payload.admin.password),
        role=UserRole.ADMIN,
        branch_id=branch.id,
        active=payload.admin.active,
    )
    db.add(user)
    try:
        await db.flush()
        if branch_created:
            await _auto_sync_branch_staff(db, branch=branch, actor=_user)
        await record_activity(
            db,
            actor=_user,
            branch_id=branch.id,
            action="branch.onboarded",
            entity_type="branch",
            entity_id=branch.id,
            summary=f"Admin {user.name} ditambahkan ke cabang {branch.code}",
            metadata={"branch_created": branch_created, "user_id": str(user.id)},
        )
        await record_activity(
            db,
            actor=_user,
            branch_id=branch.id,
            action="user.created",
            entity_type="user",
            entity_id=user.id,
            summary=f"Akun admin {user.name} dibuat untuk cabang {branch.code}",
            metadata={"name": user.name, "email": user.email, "role": user.role.value},
        )
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email sudah digunakan atau kode cabang bentrok",
        ) from None
    await db.refresh(user, ["branch"])
    return BranchOnboardingRead(branch=branch_read(branch), user=UserRead.model_validate(user), branch_created=branch_created)


@router.patch("/branches/{branch_id}", response_model=BranchRead)
async def update_branch(
    branch_id: uuid.UUID,
    payload: BranchUpdate,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    branch = await db.get(Branch, branch_id)
    if not branch:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
    values = payload.model_dump(exclude_unset=True)
    validate_regions(
        values.get("gold_karat_region", branch.gold_karat_region),
        values.get("gold_buyback_region", branch.gold_buyback_region),
    )
    for key, value in values.items():
        setattr(branch, key, value.strip() if isinstance(value, str) else value)
    await record_activity(
        db,
        actor=_user,
        branch_id=branch.id,
        action="branch.updated",
        entity_type="branch",
        entity_id=branch.id,
        summary=f"Cabang {branch.code} - {branch.name} diperbarui",
        metadata={"changed_fields": sorted(values)},
    )
    await db.commit()
    return branch_read(branch)


@router.put("/branches/{branch_id}/whatsapp", response_model=BranchRead)
async def update_branch_whatsapp(
    branch_id: uuid.UUID,
    payload: BranchWhatsAppUpdate,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    branch = await db.get(Branch, branch_id)
    if not branch:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
    parsed = urlparse(payload.api_base_url)
    settings = get_settings()
    if parsed.scheme not in {"http", "https"} or not parsed.netloc or parsed.username or parsed.password:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="URL API.co.id tidak valid")
    if parsed.scheme == "http" and parsed.hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="API non-lokal harus menggunakan HTTPS")
    if settings.environment == "production" and parsed.scheme != "https":
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="API production harus menggunakan HTTPS")
    token = payload.auth_token if payload.auth_token is not None else decrypt_secret(branch.apico_id_auth_token)
    webhook_secret = (
        payload.webhook_secret
        if payload.webhook_secret is not None
        else decrypt_secret(branch.apico_id_webhook_secret)
    )
    try:
        wa_number = normalize_phone(payload.wa_number) if payload.wa_number else ""
    except WaGatewayError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
    if payload.enabled and (not token or not wa_number or not webhook_secret):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Token, nomor WhatsApp, dan webhook secret wajib diisi",
        )
    if webhook_secret and len(webhook_secret) < 16:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Webhook secret minimal 16 karakter")
    branch.apico_id_enabled = payload.enabled
    branch.apico_id_api_base_url = payload.api_base_url.rstrip("/")
    branch.apico_id_auth_token = encrypt_secret(token)
    branch.apico_id_wa_number = wa_number
    branch.apico_id_phone_number_id = payload.phone_number_id.strip()
    branch.apico_id_webhook_secret = encrypt_secret(webhook_secret)
    await record_activity(
        db,
        actor=_user,
        branch_id=branch.id,
        action="branch.whatsapp_updated",
        entity_type="branch",
        entity_id=branch.id,
        summary=f"Konfigurasi WhatsApp cabang {branch.code} diperbarui",
        metadata={
            "enabled": branch.apico_id_enabled,
            "wa_number": branch.apico_id_wa_number,
            "phone_number_id": branch.apico_id_phone_number_id,
            "auth_token_changed": payload.auth_token is not None,
            "webhook_secret_changed": payload.webhook_secret is not None,
        },
    )
    await db.commit()
    return branch_read(branch)


@router.post("/branches/{branch_id}/sync-staff", response_model=BranchStaffSyncResponse)
async def sync_branch_staff(
    branch_id: uuid.UUID,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    branch = await db.get(Branch, branch_id)
    if not branch:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
    _, raw_cfg = await _load_customer_api_state(db)
    sheet_url = raw_cfg.get("staff_sheet_url") or DEFAULT_STAFF_SHEET_URL
    try:
        res = await sync_branch_staff_from_sheet(db, branch=branch, sheet_url=sheet_url)
    except StaffDirectoryError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    if res["created_count"]:
        await record_activity(
            db,
            actor=current_user,
            branch_id=branch.id,
            action="branch.staff_synced",
            entity_type="branch",
            entity_id=branch.id,
            summary=f"{res['created_count']} staf dari Google Sheets ditambahkan (Nonaktif) ke cabang {branch.code}",
            metadata=res,
        )
    await db.commit()
    return BranchStaffSyncResponse(
        branch_id=branch.id,
        branch_code=branch.code,
        branch_name=branch.name,
        created_count=int(res["created_count"]),
        skipped_count=int(res["skipped_count"]),
        matched_branch_labels=list(res["matched_branch_labels"]),
        default_password=str(res["default_password"]),
    )

