import math
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ...database import get_db
from ...models import User
from ...schemas import ChangePasswordRequest, LoginRequest, TokenResponse, UserRead
from ...security import create_access_token, get_current_user, hash_password, verify_password
from ...services.activity_service import record_activity
from ...services.rate_limit import (
    client_ip,
    enforce_rate_limit,
    request_identity,
)
from ...state_machine import ensure_aware, utcnow

router = APIRouter(prefix="/auth", tags=["Authentication"])
FIRST_LOGIN_COOLDOWN_ATTEMPT = 5
SECOND_LOGIN_COOLDOWN_ATTEMPT = 8
PERMANENT_LOGIN_BLOCK_ATTEMPT = 9
MAX_PASSWORD_CHANGES = 3


async def _enforce_login_rate_limit(category: str, identifier: str, limit: int, window_seconds: int) -> dict[str, str]:
    try:
        return await enforce_rate_limit(category, identifier, limit, window_seconds)
    except HTTPException as exc:
        retry_after = max(1, int((exc.headers or {}).get("Retry-After", window_seconds)))
        wait_minutes = max(1, math.ceil(retry_after / 60))
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Terlalu banyak percobaan login. Tunggu {wait_minutes} menit sebelum mencoba lagi.",
            headers=exc.headers,
        ) from exc


@router.post("/login", response_model=TokenResponse)
async def login(payload: LoginRequest, request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    email = payload.email.lower()
    ip_headers = await _enforce_login_rate_limit("login-ip", client_ip(request), 15, 300)
    rl_headers = await _enforce_login_rate_limit("login", request_identity(request, email), 10, 300)
    merged_headers = {**ip_headers, **rl_headers}
    for header_key, header_val in merged_headers.items():
        response.headers[header_key] = header_val
    result = await db.execute(select(User).where(User.email == email).with_for_update())
    user = result.scalar_one_or_none()
    if not user:
        remaining = min(
            int(ip_headers.get("X-RateLimit-Remaining", "0")),
            int(rl_headers.get("X-RateLimit-Remaining", "0")),
        )
        detail = (
            f"Email atau password salah. Sisa {remaining} kali percobaan sebelum jeda 5 menit."
            if remaining > 0
            else "Email atau password salah."
        )
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=detail, headers=merged_headers)
    if user.login_blocked:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Akun diblokir setelah terlalu banyak percobaan login. Hubungi Super Admin untuk membuka blokir.",
            headers=merged_headers,
        )
    if not user.active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Akun Anda tidak aktif atau diblokir. Hubungi Admin IT untuk membuka blokir.",
            headers=merged_headers,
        )
    now = utcnow()
    if user.login_locked_until:
        locked_until = ensure_aware(user.login_locked_until)
        if now < locked_until:
            retry_after = max(1, math.ceil((locked_until - now).total_seconds()))
            wait_minutes = max(1, math.ceil(retry_after / 60))
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Terlalu banyak percobaan login. Tunggu {wait_minutes} menit lagi sebelum mencoba kembali.",
                headers={**merged_headers, "Retry-After": str(retry_after)},
            )
        user.login_locked_until = None
    if not verify_password(user.password_hash, payload.password):
        user.login_failed_attempts += 1
        failures = user.login_failed_attempts
        cooldown = None
        if failures == FIRST_LOGIN_COOLDOWN_ATTEMPT:
            cooldown = timedelta(minutes=5)
        elif failures == SECOND_LOGIN_COOLDOWN_ATTEMPT:
            cooldown = timedelta(minutes=10)
        elif failures >= PERMANENT_LOGIN_BLOCK_ATTEMPT:
            user.login_blocked = True
            await record_activity(
                db,
                actor=None,
                actor_name="Sistem",
                branch_id=user.branch_id,
                action="auth.account_blocked",
                entity_type="user",
                entity_id=user.id,
                summary=f"Akun {user.email} diblokir setelah terlalu banyak percobaan login",
                metadata={"failed_attempts": failures},
            )
        if cooldown:
            user.login_locked_until = now + cooldown
        await db.commit()
        if user.login_blocked:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Akun diblokir setelah terlalu banyak percobaan login. Hubungi Super Admin untuk membuka blokir.",
                headers=merged_headers,
            )
        if cooldown:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Terlalu banyak percobaan login. Tunggu {int(cooldown.total_seconds()) // 60} menit sebelum mencoba lagi.",
                headers={**merged_headers, "Retry-After": str(int(cooldown.total_seconds()))},
            )
        if failures < FIRST_LOGIN_COOLDOWN_ATTEMPT:
            remaining = FIRST_LOGIN_COOLDOWN_ATTEMPT - failures
            detail = f"Email atau password salah. Sisa {remaining} kali percobaan sebelum jeda 5 menit."
        else:
            remaining = SECOND_LOGIN_COOLDOWN_ATTEMPT - failures
            detail = f"Email atau password salah. Sisa {remaining} kali percobaan sebelum jeda 10 menit."
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=detail, headers=merged_headers)

    user.login_failed_attempts = 0
    user.login_locked_until = None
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
