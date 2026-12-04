from .common import *

@router.get("/branches/{branch_id}/services", response_model=list[ServiceRead])
async def list_branch_services(
    branch_id: uuid.UUID,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    branch = await db.get(Branch, branch_id)
    if not branch:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
    result = await db.execute(
        select(Service).where(Service.branch_id == branch.id).order_by(Service.sort_order, Service.code)
    )
    return result.scalars().all()


@router.post("/branches/{branch_id}/services", response_model=ServiceRead, status_code=status.HTTP_201_CREATED)
async def create_branch_service(
    branch_id: uuid.UUID,
    payload: ServiceCreate,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    branch = await db.get(Branch, branch_id)
    if not branch:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
    service = Service(
        branch_id=branch.id,
        code=payload.code.strip().upper(),
        name=payload.name.strip(),
        avg_duration_minutes=payload.avg_duration_minutes,
        active=payload.active,
        sort_order=payload.sort_order,
    )
    db.add(service)
    try:
        await db.flush()
        await record_activity(
            db,
            actor=current_user,
            branch_id=branch.id,
            action="service.created",
            entity_type="service",
            entity_id=service.id,
            summary=f"Layanan {service.code} - {service.name} dibuat di cabang {branch.code}",
            metadata={"code": service.code, "name": service.name, "branch_code": branch.code},
        )
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Kode layanan sudah tersedia di cabang ini") from None
    await db.refresh(service)
    return service


@router.post("/services/batch", response_model=SuperadminServiceBatchResult, status_code=status.HTTP_201_CREATED)
async def create_services_for_branches(
    payload: SuperadminServiceBatchCreate,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    if payload.apply_all:
        branch_result = await db.execute(select(Branch).order_by(Branch.name))
        branches = branch_result.scalars().all()
    else:
        if not payload.branch_ids:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Pilih minimal satu cabang")
        branch_result = await db.execute(select(Branch).where(Branch.id.in_(payload.branch_ids)).order_by(Branch.name))
        branches = branch_result.scalars().all()
    if not branches:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")

    clean_code = payload.code.strip().upper()
    clean_name = payload.name.strip()
    existing_result = await db.execute(
        select(Service.branch_id).where(Service.branch_id.in_([b.id for b in branches]), Service.code == clean_code)
    )
    existing_branch_ids = set(existing_result.scalars().all())

    created: list[Service] = []
    skipped_branches: list[str] = []
    for branch in branches:
        if branch.id in existing_branch_ids:
            skipped_branches.append(branch.name)
            continue
        service = Service(
            branch_id=branch.id,
            code=clean_code,
            name=clean_name,
            avg_duration_minutes=payload.avg_duration_minutes,
            active=payload.active,
            sort_order=payload.sort_order,
        )
        db.add(service)
        await db.flush()
        await record_activity(
            db,
            actor=current_user,
            branch_id=branch.id,
            action="service.created",
            entity_type="service",
            entity_id=service.id,
            summary=f"Layanan {service.code} - {service.name} dibuat di cabang {branch.code}",
            metadata={"code": service.code, "name": service.name, "branch_code": branch.code},
        )
        created.append(service)

    await db.commit()
    for service in created:
        await db.refresh(service)
    return SuperadminServiceBatchResult(created=created, skipped_branches=skipped_branches)


@router.patch("/services/{service_id}", response_model=ServiceRead)
async def update_branch_service(
    service_id: uuid.UUID,
    payload: ServiceUpdate,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    service = await db.get(Service, service_id)
    if not service:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Layanan tidak ditemukan")
    values = payload.model_dump(exclude_unset=True)
    if any(value is None for value in values.values()):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Field layanan tidak boleh null")
    if "code" in values:
        values["code"] = values["code"].strip().upper()
    if "name" in values:
        values["name"] = values["name"].strip()
    for key, value in values.items():
        setattr(service, key, value)
    await record_activity(
        db,
        actor=current_user,
        branch_id=service.branch_id,
        action="service.updated",
        entity_type="service",
        entity_id=service.id,
        summary=f"Layanan {service.code} - {service.name} diperbarui",
        metadata={"changed_fields": sorted(values)},
    )
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Kode layanan sudah digunakan di cabang ini") from None
    await db.refresh(service)
    return service


@router.delete("/services/{service_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_branch_service(
    service_id: uuid.UUID,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    service = await db.get(Service, service_id)
    if not service:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Layanan tidak ditemukan")
    used = await db.scalar(select(func.count()).select_from(Ticket).where(Ticket.service_id == service_id))
    if used:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Layanan sudah memiliki riwayat tiket; nonaktifkan saja",
        )
    assigned = await db.scalar(select(func.count()).select_from(Counter).where(Counter.service_id == service_id))
    if assigned:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Layanan masih digunakan loket; nonaktifkan saja",
        )
    await record_activity(
        db,
        actor=current_user,
        branch_id=service.branch_id,
        action="service.deleted",
        entity_type="service",
        entity_id=service.id,
        summary=f"Layanan {service.code} - {service.name} dihapus",
        metadata={"code": service.code, "name": service.name},
    )
    await db.delete(service)
    await db.commit()

