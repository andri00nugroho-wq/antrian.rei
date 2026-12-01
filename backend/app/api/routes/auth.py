from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ...database import get_db
from ...models import User
from ...schemas import ChangePasswordRequest, LoginRequest, TokenResponse, UserRead
from ...security import create_access_token, get_current_user, hash_password, verify_password
from ...services.activity_service import record_activity
from ...services.rate_limit import (
    clear_failed_login,
    client_ip,
    enforce_rate_limit,
    record_failed_login,
    request_identity,
)

router = APIRouter(prefix="/auth", tags=["Authentication"])
MAX_LOGIN_FAILURES = 5
MAX_PASSWORD_CHANGES = 3


@router.post("/login", response_model=TokenResponse)
async def login(payload: LoginRequest, request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    email = payload.email.lower()
    ip_headers = await enforce_rate_limit("login-ip", client_ip(request), 15, 300)
    rl_headers = await enforce_rate_limit("login", request_identity(request, email), 10, 300)
    merged_headers = {**ip_headers, **rl_headers}
    for header_key, header_val in merged_headers.items():
        response.headers[header_key] = header_val
    result = await db.execute(select(User).where(User.email == email))
    user = result.scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Email atau password salah", headers=merged_headers)
    if not user.active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Akun Anda tidak aktif atau diblokir. Hubungi Admin IT untuk membuka blokir.",
            headers=merged_headers,
        )
    if not verify_password(user.password_hash, payload.password):
        failures = await record_failed_login(str(user.id))
        if failures >= MAX_LOGIN_FAILURES:
            user.active = False
            await record_activity(
                db,
                actor=user,
                branch_id=user.branch_id,
                action="auth.login_blocked",
                entity_type="auth",
                entity_id=user.id,
                summary=f"Akun {user.name} diblokir otomatis setelah {MAX_LOGIN_FAILURES} kali gagal login",
            )
            await db.commit()
            await clear_failed_login(str(user.id))
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Akun diblokir karena {MAX_LOGIN_FAILURES} kali percobaan login gagal. Hubungi Admin IT untuk membuka blokir.",
                headers=merged_headers,
            )
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Email atau password salah", headers=merged_headers)

    await clear_failed_login(str(user.id))
    await record_activity(
        db,
        actor=user,
        branch_id=user.branch_id,
        action="auth.login",
        entity_type="auth",
        entity_id=user.id,
        summary=f"{user.name} berhasil masuk",
    )
    await db.commit()
    return TokenResponse(access_token=create_access_token(user), user=UserRead.model_validate(user))


@router.get("/me", response_model=UserRead)
async def me(user: User = Depends(get_current_user)):
    return user


@router.post("/change-password", response_model=UserRead)
async def change_password(
    payload: ChangePasswordRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if user.password_change_count >= MAX_PASSWORD_CHANGES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Batas maksimal 3 kali ubah password sudah tercapai. Hubungi Admin IT untuk mengubah password.",
        )
    if not verify_password(user.password_hash, payload.current_password):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Password saat ini salah.",
        )
    if payload.current_password == payload.new_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Password baru harus berbeda dari password saat ini.",
        )
    user.password_hash = hash_password(payload.new_password)
    user.password_change_count += 1
    await record_activity(
        db,
        actor=user,
        branch_id=user.branch_id,
        action="auth.password_changed",
        entity_type="auth",
        entity_id=user.id,
        summary=f"{user.name} mengubah password ({user.password_change_count}/{MAX_PASSWORD_CHANGES})",
    )
    await db.commit()
    await db.refresh(user)
    return user
