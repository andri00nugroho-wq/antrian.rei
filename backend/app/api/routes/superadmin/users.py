from .common import *

@router.get("/users", response_model=list[UserRead])
async def list_users(
    branch_id: uuid.UUID | None = None,
    role: UserRole | None = None,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    query = select(User).order_by(User.name, User.email)
    if branch_id:
        query = query.where(User.branch_id == branch_id)
    if role:
        query = query.where(User.role == role)
    result = await db.execute(query)
    return result.scalars().all()


@router.post("/users", response_model=UserRead, status_code=status.HTTP_201_CREATED)
async def create_user(
    payload: UserCreate,
    _user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    if payload.role == UserRole.SUPERADMIN:
        if payload.branch_id or payload.counter_id:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="SUPERADMIN tidak terikat cabang atau counter")
        branch_id = None
    else:
        if not payload.branch_id:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Cabang wajib dipilih")
        branch = await db.get(Branch, payload.branch_id)
        if not branch:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
        branch_id = branch.id
    if payload.role != UserRole.STAFF and payload.counter_id:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Hanya staff yang dapat ditugaskan ke counter")
    if branch_id and payload.counter_id:
        await validate_counter(db, branch_id, payload.counter_id)
    user = User(
        name=payload.name.strip(),
        email=payload.email.lower(),
        password_hash=hash_password(payload.password),
        role=payload.role,
        branch_id=branch_id,
        counter_id=payload.counter_id,
        active=payload.active,
    )
    db.add(user)
    try:
        await db.flush()
        await record_activity(
            db,
            actor=_user,
            branch_id=branch_id,
            action="user.created",
            entity_type="user",
            entity_id=user.id,
            summary=f"Akun {user.role.value} {user.name} dibuat",
            metadata={
                "name": user.name,
                "email": user.email,
                "role": user.role.value,
                "active": user.active,
            },
        )
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email sudah digunakan") from None
    await db.refresh(user, ["branch"])
    return user


@router.patch("/users/{user_id}", response_model=UserRead)
async def update_user(
    user_id: uuid.UUID,
    payload: UserUpdate,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pengguna tidak ditemukan")
    values = payload.model_dump(exclude_unset=True)
    role = values.get("role", user.role)
    branch_id = values.get("branch_id", user.branch_id)
    counter_id = values.get("counter_id", user.counter_id)
    active = values.get("active", user.active)
    if role == UserRole.SUPERADMIN:
        if branch_id or counter_id:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="SUPERADMIN tidak terikat cabang atau counter")
        values["branch_id"] = None
        values["counter_id"] = None
        branch_id = None
        counter_id = None
    else:
        if not branch_id:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Cabang wajib dipilih")
        branch = await db.get(Branch, branch_id)
        if not branch:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cabang tidak ditemukan")
        if role != UserRole.STAFF:
            if counter_id:
                raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Hanya staff yang dapat ditugaskan ke counter")
            values["counter_id"] = None
            counter_id = None
        elif counter_id and branch_id != user.branch_id and "counter_id" not in values:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Pilih counter untuk cabang baru")
    if branch_id and counter_id:
        await validate_counter(db, branch_id, counter_id)
    await ensure_superadmin_remains(db, user, {**values, "active": active})
    await ensure_branch_admin_remains(db, user, {**values, "active": active})
    changed_fields = sorted(values)
    password_changed = "password" in values
    if password_changed:
        values["password_hash"] = hash_password(values.pop("password"))
        values["password_change_count"] = 0
    for key, value in values.items():
        setattr(user, key, value.strip() if isinstance(value, str) else value)
    await record_activity(
        db,
        actor=current_user,
        branch_id=user.branch_id,
        action="user.updated",
        entity_type="user",
        entity_id=user.id,
        summary=f"Akun {user.name} diperbarui",
        metadata={
            "changed_fields": changed_fields,
            "password_changed": password_changed,
            "name": user.name,
            "email": user.email,
            "role": user.role.value,
            "active": user.active,
            "branch_id": str(user.branch_id) if user.branch_id else None,
        },
    )
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email sudah digunakan") from None
    await db.refresh(user, ["branch"])
    return user


@router.post("/users/{user_id}/unblock-login", response_model=UserRead)
async def unblock_user_login(
    user_id: uuid.UUID,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pengguna tidak ditemukan")
    if not user.login_blocked:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Akun tidak sedang diblokir akibat percobaan login")
    user.login_blocked = False
    user.login_failed_attempts = 0
    user.login_locked_until = None
    await record_activity(
        db,
        actor=current_user,
        branch_id=user.branch_id,
        action="auth.account_unblocked",
        entity_type="user",
        entity_id=user.id,
        summary=f"Blokir login akun {user.email} dibuka oleh SUPERADMIN",
    )
    await db.commit()
    await db.refresh(user, ["branch"])
    return user


@router.delete("/users/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_user(
    user_id: uuid.UUID,
    current_user: User = Depends(require_superadmin),
    db: AsyncSession = Depends(get_db),
):
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pengguna tidak ditemukan")
    if user.id == current_user.id:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Tidak dapat menghapus akun sendiri")
    await ensure_superadmin_remains(db, user, {"active": False})
    await ensure_branch_admin_remains(db, user, {"active": False})
    await record_activity(
        db,
        actor=current_user,
        branch_id=user.branch_id,
        action="user.deleted",
        entity_type="user",
        entity_id=user.id,
        summary=f"Akun {user.name} dihapus",
        metadata={"name": user.name, "email": user.email, "role": user.role.value},
    )
    await db.delete(user)
    await db.commit()

