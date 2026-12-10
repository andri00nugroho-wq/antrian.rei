from pathlib import Path

import pytest
from sqlalchemy import select

from app.config import get_settings
from app.database import SessionLocal
from app.models import Branch, User, UserRole
from app.seed import run_seed
from app.services import s3_storage


def test_s3_presign_generates_sigv4_url(monkeypatch) -> None:
    monkeypatch.setenv("S3_ENDPOINT", "is3.cloudhost.id")
    monkeypatch.setenv("S3_BUCKET", "monitor")
    monkeypatch.setenv("S3_ACCESS_KEY_ID", "TESTACCESSKEY123456")
    monkeypatch.setenv("S3_SECRET_ACCESS_KEY", "testsecretkey1234567890abcdef")
    monkeypatch.setenv("S3_PREFIX", "antrian/media")
    get_settings.cache_clear()
    try:
        url = s3_storage.presign_s3_get_url("0000000000000000000000000000test.mp4", expires_seconds=300)
        assert url.startswith("https://is3.cloudhost.id/monitor/antrian/media/0000000000000000000000000000test.mp4?")
        assert "X-Amz-Algorithm=AWS4-HMAC-SHA256" in url
        assert "X-Amz-Expires=300" in url
        assert "X-Amz-Signature=" in url
    finally:
        get_settings.cache_clear()


@pytest.mark.asyncio
async def test_s3_upload_raises_when_not_configured(tmp_path: Path) -> None:
    sample = tmp_path / "video.mp4"
    sample.write_bytes(b"\x00\x00\x00\x18ftypisom")
    with pytest.raises(s3_storage.S3StorageError, match="belum lengkap"):
        await s3_storage.upload_file_to_s3(sample, "0000000000000000000000000000test.mp4", "video/mp4")


@pytest.mark.asyncio
async def test_run_seed_is_idempotent(clean_db) -> None:
    await run_seed(
        superadmin_email="seed.superadmin@example.com",
        superadmin_password="SeedPassword123!",
    )
    await run_seed(
        superadmin_email="seed.superadmin@example.com",
        superadmin_password="SeedPassword123!",
    )
    async with SessionLocal() as db:
        users = (await db.execute(select(User).where(User.email == "seed.superadmin@example.com"))).scalars().all()
        assert len(users) == 1
        assert users[0].role == UserRole.SUPERADMIN
        branch = await db.scalar(select(Branch).where(Branch.code == "PUSAT"))
        assert branch is not None
        assert branch.region == "pusat"
