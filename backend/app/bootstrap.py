import asyncio

from sqlalchemy import select

from .config import get_settings
from .database import SessionLocal
from .models import Counter, Service, User, UserRole
from .security import hash_password
from .services.branch_service import ensure_default_branch, ensure_standard_services
from .services.secrets import encrypt_secret
from .services.settings_service import ensure_defaults


async def bootstrap() -> None:
    settings = get_settings()
    async with SessionLocal() as db:
        branch = await ensure_default_branch(db)
        await ensure_defaults(db)
        if settings.apico_id_enabled and not branch.apico_id_auth_token:
            branch.apico_id_enabled = True
            branch.apico_id_api_base_url = settings.apico_id_api_base_url
            branch.apico_id_auth_token = encrypt_secret(settings.apico_id_auth_token.get_secret_value())
            branch.apico_id_wa_number = settings.apico_id_wa_number
            branch.apico_id_phone_number_id = settings.apico_id_phone_number_id
            branch.apico_id_webhook_secret = encrypt_secret(settings.apico_id_webhook_secret.get_secret_value())
        await ensure_standard_services(db, branch.id)
        await db.flush()
        for index, code in enumerate(("A", "B", "C", "D"), 1):
            service = await db.scalar(select(Service).where(Service.branch_id == branch.id, Service.code == code))
            existing = await db.scalar(select(Counter).where(Counter.branch_id == branch.id, Counter.name == f"Loket {index}"))
            if not existing:
                db.add(Counter(branch_id=branch.id, name=f"Loket {index}", service_id=service.id))
        if settings.admin_email and settings.admin_password.get_secret_value():
            email = settings.admin_email.lower()
            user = await db.scalar(select(User).where(User.email == email))
            if not user:
                password = settings.admin_password.get_secret_value()
                if len(password) < 10:
                    raise ValueError("ADMIN_PASSWORD minimal 10 karakter")
                db.add(User(name="Administrator", email=email, password_hash=hash_password(password), role="admin", branch_id=branch.id))
            elif user.role == UserRole.ADMIN and not user.branch_id:
                user.branch_id = branch.id
        await db.commit()
    print("Bootstrap selesai")


if __name__ == "__main__":
    asyncio.run(bootstrap())
