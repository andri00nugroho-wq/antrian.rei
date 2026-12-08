import asyncio

from sqlalchemy import select

from .config import get_settings
from .database import SessionLocal
from .models import Branch, User, UserRole
from .security import hash_password
from .services.branch_service import ensure_default_branch, ensure_standard_counters, ensure_standard_services
from .services.gold_price_service import infer_branch_gold_regions
from .services.secrets import encrypt_secret
from .services.settings_service import ensure_defaults


async def bootstrap() -> None:
    settings = get_settings()
    async with SessionLocal() as db:
        branch = await ensure_default_branch(db)
        await ensure_defaults(db)
        all_branches = (await db.execute(select(Branch))).scalars().all()
        for existing_branch in all_branches:
            if existing_branch.gold_karat_region == "jawa" and existing_branch.gold_buyback_region == "jawa":
                karat_region, buyback_region = infer_branch_gold_regions(existing_branch.code, existing_branch.name)
                if (karat_region, buyback_region) != ("jawa", "jawa"):
                    existing_branch.gold_karat_region = karat_region
                    existing_branch.gold_buyback_region = buyback_region
            await ensure_standard_services(db, existing_branch.id)
            await ensure_standard_counters(db, existing_branch.id)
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
