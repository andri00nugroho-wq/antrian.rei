from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ...database import get_db
from ...models import User
from ...schemas import LoginRequest, TokenResponse, UserRead
from ...security import create_access_token, get_current_user, verify_password
from ...services.activity_service import record_activity
from ...services.rate_limit import (
    clear_failed_login,
    client_ip,
    enforce_rate_limit,
    record_failed_login,
    request_identity,
)

router = APIRouter(prefix="/auth", tags=["Authentication"])
MAX_LOGIN_FAILURES = 10


@router.post("/login", response_model=TokenResponse)
async def login(payload: LoginRequest, request: Request, db: AsyncSession = Depends(get_db)):
    email = payload.email.lower()
    await enforce_rate_limit("login-ip", client_ip(request), 15, 300)
    await enforce_rate_limit("login", request_identity(request, email), 10, 300)
    result = await db.execute(select(User).where(User.email == email))
    user = result.scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Email atau password salah")
    if not user.active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Akun Anda tidak aktif atau diblokir. Hubungi administrator.",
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
                detail="Akun diblokir karena 10 kali percobaan login gagal. Hubungi administrator untuk mengaktifkan kembali.",
            )
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Email atau password salah")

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
