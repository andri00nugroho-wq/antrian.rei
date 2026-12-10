import pytest
from sqlalchemy import select

from app.database import SessionLocal
from app.models import GoldPriceSnapshot
from app.services.lm_rei_prices import TARGET_LM_REI_ORDER, parse_lm_rei_csv


def test_parse_lm_rei_csv_filters_only_target_13_codes() -> None:
    sample_csv = "\n".join(
        [
            "KODE,NAMA,BERAT,HARGA",
            "OTHER-99,Produk Lain,5,1000000",
            "LMK-20,Kitkat Gold,20,46926300",
            "LMB-01,LM Raja Emas,0.1,290000",
            "LMB-05,LM Raja Emas,0.5,1235000",
            "LMB-1,LM Raja Emas,1,2358000",
            "LMB-2,LM Raja Emas,2,4715000",
            "LMB-5,LM Raja Emas,5,11760000",
            "LMB-10,LM Raja Emas,10,23463000",
            "LMB-25,LM Raja Emas,25,58380000",
            "LMB-50,LM Raja Emas,50,116482000",
            "LMB-100,LM Raja Emas,100,232408000",
            "LMB-250,LM Raja Emas,250,578240000",
            "LMB-500,LM Raja Emas,500,1153700000",
            "LMB-1000,LM Raja Emas,1000,2301840000",
            "XYZ-1,Ignore Me,1,999999",
        ]
    )
    items = parse_lm_rei_csv(sample_csv)
    assert [item["code"] for item in items] == list(TARGET_LM_REI_ORDER)
    assert items[0]["price"] == 46926300
    assert items[0]["price_format"] == "Rp 46.926.300"
    assert items[1]["weight_grams"] == 0.1


def test_parse_lm_rei_csv_rejects_html_login_page() -> None:
    assert parse_lm_rei_csv("<!DOCTYPE html><html><body>Login</body></html>") == []


@pytest.mark.asyncio
async def test_lm_rei_endpoint_and_display_include_prices(client, clean_db, monkeypatch) -> None:
    from types import SimpleNamespace

    from app.services import lm_rei_prices

    sample_csv = "\n".join(
        [
            "KODE,NAMA,BERAT,HARGA",
            "LMK-20,Kitkat Gold,20,46926300",
            "LMB-01,LM Raja Emas,0.1,290000",
            "LMB-05,LM Raja Emas,0.5,1235000",
            "LMB-1,LM Raja Emas,1,2358000",
            "LMB-2,LM Raja Emas,2,4715000",
            "LMB-5,LM Raja Emas,5,11760000",
            "LMB-10,LM Raja Emas,10,23463000",
            "LMB-25,LM Raja Emas,25,58380000",
            "LMB-50,LM Raja Emas,50,116482000",
            "LMB-100,LM Raja Emas,100,232408000",
            "LMB-250,LM Raja Emas,250,578240000",
            "LMB-500,LM Raja Emas,500,1153700000",
            "LMB-1000,LM Raja Emas,1000,2301840000",
        ]
    )

    class MockAsyncClient:
        def __init__(self, *args, **kwargs) -> None:
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args) -> None:
            return None

        async def get(self, url: str):
            if "api-harga" in url:
                import httpx
                raise httpx.ConnectError("offline")
            return SimpleNamespace(status_code=200, text=sample_csv)

    monkeypatch.setattr(lm_rei_prices.httpx, "AsyncClient", MockAsyncClient)
    monkeypatch.setitem(lm_rei_prices._MEM_CACHE, "data", None)
    monkeypatch.setitem(lm_rei_prices._MEM_CACHE, "expires_at", 0.0)

    res = await client.get("/api/prices/lm-rei")
    assert res.status_code == 200, res.text
    data = res.json()
    assert [item["code"] for item in data["items"]] == list(TARGET_LM_REI_ORDER)

    from conftest import use_user
    use_user(clean_db.staff)
    disp = await client.get("/api/display")
    assert disp.status_code == 200, disp.text
    disp_data = disp.json()
    assert disp_data["lm_rei_prices"] is not None
    assert len(disp_data["lm_rei_prices"]["items"]) == 13
    assert len(disp_data["gold_price_history"]) >= 1
    latest_point = disp_data["gold_price_history"][-1]
    assert latest_point["jual"] == 2358000
    assert latest_point["beli"] == round(46926300 / 20)

    hist = await client.get("/api/prices/history")
    assert hist.status_code == 200, hist.text
    assert hist.json()[-1]["jual"] == 2358000

    async with SessionLocal() as db:
        snap = await db.scalar(select(GoldPriceSnapshot).limit(1))
        assert snap is not None
        assert "lm_rei" in snap.payload
