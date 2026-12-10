import pytest
from conftest import use_user


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "bad_phone",
    [
        "08123456",          # 8 digits (too short)
        "0812abc34567",      # letters
        "0812!@#456789",     # invalid symbols
        "08123456789012345", # > 15 digits
    ],
)
async def test_kiosk_rejects_invalid_phone_numbers(client, clean_db, bad_phone: str) -> None:
    use_user(clean_db.staff)
    resp = await client.post(
        "/api/kiosk/tickets",
        json={
            "service_id": str(clean_db.services["A"].id),
            "customer_name": "Budi Santoso",
            "phone": bad_phone,
        },
    )
    assert resp.status_code == 422, resp.text


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "good_phone",
    [
        "081234567890",
        "+62 812-3456-7890",
    ],
)
async def test_kiosk_accepts_and_normalizes_valid_indonesian_phone(client, clean_db, good_phone: str) -> None:
    use_user(clean_db.staff)
    resp = await client.post(
        "/api/kiosk/tickets",
        json={
            "service_id": str(clean_db.services["A"].id),
            "customer_name": "Sari Dewi",
            "phone": good_phone,
        },
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["phone"] == "6281234567890"
