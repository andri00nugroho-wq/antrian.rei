import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models import BranchSetting, Setting

DEFAULT_SETTINGS: dict[str, Any] = {
    "business_name": "Sistem Antrian Emas",
    "business_address": "",
    "opening_time": "08:00",
    "closing_time": "17:00",
    "reminder_threshold": 2,
    "reminder_enabled": True,
    "qr_ttl_seconds": 300,
    "session_ttl_seconds": 600,
    "booking_slot_capacity": 10,
    "tv_video_enabled": False,
    "tv_video_url": "",
    "tv_video_title": "Informasi Raja Emas Indonesia",
    "gold_prices_enabled": True,
    "wa_templates": {
        "services": "Halo {nama}! Silakan pilih layanan dengan membalas kode atau nomor:\n\n{daftar_layanan}",
        "expired": "Sesi pilihan layanan telah kedaluwarsa. Silakan scan QR terbaru di kiosk.",
        "ticket": "Nomor antrian: {nomor_antrian}\nNama customer: {nama}\nNomor HP: {hp}\nJenis transaksi: {layanan}\nLink live tracing nomor antrian: {link}",
        "called": "Nomor antrian *{nomor_antrian}*, giliran Anda!\nSilakan menuju {loket} sekarang.",
        "reminder": "Halo {nama}, tinggal {posisi} antrian lagi untuk nomor *{kode}*. Mohon bersiap.",
        "completed": "Nomor antrian *{nomor_antrian}* telah selesai dilayani.\nMohon berikan penilaian Anda melalui tautan berikut: {link_penilaian}",
        "survey": "Bagaimana pelayanan kami? Balas dengan angka 1 (sangat kurang) sampai 5 (sangat puas).",
        "booking": "Booking Anda untuk *{layanan}* pada {tanggal} pukul {jam} telah tercatat. Nomor: {kode}.",
    },
    "wa_meta_templates": {
        "ticket": "",
        "called": "",
        "reminder": "",
        "completed": "",
    },
}


class SafeDict(dict):
    def __missing__(self, key: str) -> str:
        return ""


def render_template(template: str, values: dict[str, Any]) -> str:
    try:
        return template.format_map(SafeDict(values))
    except (ValueError, KeyError):
        return template


async def ensure_defaults(db: AsyncSession) -> None:
    result = await db.execute(select(Setting))
    existing = {setting.key for setting in result.scalars()}
    for key, value in DEFAULT_SETTINGS.items():
        if key not in existing:
            db.add(Setting(key=key, value=value))


async def get_setting(db: AsyncSession, key: str, default: Any = None, *, branch_id: uuid.UUID | None = None) -> Any:
    if branch_id:
        branch_value = await db.scalar(select(BranchSetting.value).where(BranchSetting.branch_id == branch_id, BranchSetting.key == key))
        if branch_value is not None:
            return branch_value
    result = await db.execute(select(Setting.value).where(Setting.key == key))
    value = result.scalar_one_or_none()
    return default if value is None else value


async def get_settings_map(db: AsyncSession, *, branch_id: uuid.UUID | None = None) -> dict[str, Any]:
    await ensure_defaults(db)
    result = await db.execute(select(Setting))
    values = {setting.key: setting.value for setting in result.scalars()}
    if branch_id:
        branch_result = await db.execute(select(BranchSetting).where(BranchSetting.branch_id == branch_id))
        values.update({setting.key: setting.value for setting in branch_result.scalars()})
    return values


async def set_settings(db: AsyncSession, values: dict[str, Any], *, branch_id: uuid.UUID | None = None) -> None:
    allowed = set(DEFAULT_SETTINGS)
    unknown = set(values) - allowed
    if unknown:
        from fastapi import HTTPException, status

        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=f"Pengaturan tidak dikenal: {', '.join(sorted(unknown))}")
    for key, value in values.items():
        if branch_id:
            setting = await db.get(BranchSetting, (branch_id, key))
            if setting:
                setting.value = value
            else:
                db.add(BranchSetting(branch_id=branch_id, key=key, value=value))
        else:
            setting = await db.get(Setting, key)
            if setting:
                setting.value = value
            else:
                db.add(Setting(key=key, value=value))
