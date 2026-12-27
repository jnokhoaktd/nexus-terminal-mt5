"""Offline unit & integration tests for the NEXUS 4-source Data Hub."""

from __future__ import annotations

import httpx
import pytest
from fastapi.testclient import TestClient

from data_hub.config import settings
from data_hub.main import app
from data_hub.sources.calendar import calendar_service
from data_hub.sources.marketcap import marketcap_service
from data_hub.sources.tradingview import signal_hub


@pytest.fixture(autouse=True)
def _disable_warmup_and_reset(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "warmup", False)
    monkeypatch.setattr(settings, "tv_webhook_secret", "")
    signal_hub._latest.clear()
    signal_hub._setups.clear()
    marketcap_service.invalidate()
    calendar_service.invalidate()


def test_health_endpoint() -> None:
    with TestClient(app) as client:
        resp = client.get("/api/health")
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "ok"
        assert set(body["sources"].keys()) == {"mt5", "tradingview", "marketcap", "binance"}
        assert body["sources"]["mt5"]["state"] in ("live", "standby")


def test_mt5_journal_mock_shape() -> None:
    with TestClient(app) as client:
        resp = client.get("/api/mt5/journal?days=90")
        assert resp.status_code == 200
        data = resp.json()
        assert data["mode"] in ("live", "mock")
        assert data["starting_balance"] > 0
        assert len(data["trades"]) >= 12
        summary = data["summary"]
        assert summary["trades"] == len(data["trades"])
        assert summary["net_pnl"] > 0  # positive-expectancy mock journal
        # Sorted ascending by close_time
        close_times = [t["close_time"] for t in data["trades"]]
        assert close_times == sorted(close_times)


def test_mt5_websocket_standby_tick() -> None:
    with TestClient(app) as client:
        with client.websocket_connect("/ws/mt5/XAUUSD") as ws:
            tick = ws.receive_json()
            assert tick["type"] == "mt5_tick"
            assert tick["symbol"] == "XAUUSD"
            assert tick["mode"] in ("live", "standby")
            assert tick["ask"] >= tick["bid"] > 0
            assert "orderflow" in tick and "account" in tick


def test_tradingview_webhook_variants_and_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    with TestClient(app) as client:
        # 1) Standard JSON with exchange prefix & perp suffix normalization
        r1 = client.post(
            "/webhook/tradingview",
            json={
                "symbol": "BINANCE:BTCUSDT.P",
                "type": "CALL_WALL",
                "price": 102500.5,
                "note": "Gamma Wall",
            },
        )
        assert r1.status_code == 200
        lvl1 = r1.json()["level"]
        assert lvl1["symbol"] == "BTCUSDT"
        assert lvl1["kind"] == "CALL_WALL"
        assert lvl1["price"] == 102500.5

        # 2) Plain-text body containing JSON + alias fields (ticker, kind, close)
        r2 = client.post(
            "/webhook/tradingview",
            content='Pine Alert -> {"ticker":"ETHUSDT","kind":"poc","close":"3450.25","tf":"15m"}',
            headers={"Content-Type": "text/plain"},
        )
        assert r2.status_code == 200
        assert r2.json()["level"]["symbol"] == "ETHUSDT"
        assert r2.json()["level"]["kind"] == "POC"
        assert r2.json()["level"]["price"] == 3450.25

        # 3) Bad payload -> 422
        r_bad = client.post("/webhook/tradingview", json={"symbol": "BTCUSDT", "type": "INVALID", "price": 10})
        assert r_bad.status_code == 422

        # 4) Secret enforcement -> 401 when wrong/missing, 200 when matching
        monkeypatch.setattr(settings, "tv_webhook_secret", "obsidian-42")
        r_unauth = client.post(
            "/webhook/tradingview",
            json={"symbol": "BTCUSDT", "type": "PUT_WALL", "price": 95000},
        )
        assert r_unauth.status_code == 401

        r_auth = client.post(
            "/webhook/tradingview",
            json={"secret": "obsidian-42", "symbol": "BTCUSDT", "type": "PUT_WALL", "price": 95000},
        )
        assert r_auth.status_code == 200

        # 5) Levels GET filter
        btc_levels = client.get("/api/signals/levels?symbol=BINANCE:BTCUSDT.P").json()["levels"]
        assert {l["kind"] for l in btc_levels} == {"CALL_WALL", "PUT_WALL"}


def test_signals_websocket_snapshot_and_broadcast(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _fast_anchor(_symbol: str, explicit_price: float | None) -> float:
        return explicit_price or 99_000.0

    monkeypatch.setattr(signal_hub, "_resolve_anchor_price", _fast_anchor)

    with TestClient(app) as client:
        client.post("/webhook/tradingview", json={"symbol": "SOLUSDT", "type": "POC", "price": 195.0})
        with client.websocket_connect("/ws/signals") as ws:
            snap = ws.receive_json()
            assert snap["type"] == "snapshot"
            assert len(snap["levels"]) == 1
            assert snap["levels"][0]["symbol"] == "SOLUSDT"

            # Trigger a webhook while connected -> live broadcast frame arrives
            client.post(
                "/webhook/tradingview",
                json={"symbol": "BTCUSDT", "type": "SETUP", "price": 98800, "side": "LONG"},
            )
            msg = ws.receive_json()
            assert msg["type"] == "level"
            assert msg["level"]["kind"] == "SETUP"
            assert msg["level"]["side"] == "LONG"

        # Test-alert endpoint emits 4 levels
        rt = client.post("/api/signals/test?symbol=BTCUSDT&price=100000")
        assert rt.status_code == 200
        assert len(rt.json()["levels"]) == 4


def test_marketcap_and_calendar_offline_fallbacks(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _offline_get(*_args: object, **_kwargs: object) -> httpx.Response:
        raise httpx.ConnectError("simulated offline")

    monkeypatch.setattr(httpx.AsyncClient, "get", _offline_get)

    with TestClient(app) as client:
        mc = client.get("/api/marketcap/overview?limit=15")
        assert mc.status_code == 200
        mc_body = mc.json()
        assert mc_body["provider"] == "static"
        assert mc_body["cached"] is False
        assert len(mc_body["assets"]) == 15
        assert mc_body["global"]["total_market_cap"] > 0

        # Second request hits 60s cache
        mc2 = client.get("/api/marketcap/overview?limit=10").json()
        assert mc2["cached"] is True
        assert len(mc2["assets"]) == 10

        cal = client.get("/api/calendar/economic")
        assert cal.status_code == 200
        cal_body = cal.json()
        assert cal_body["provider"] == "synthetic"
        assert len(cal_body["events"]) >= 15
