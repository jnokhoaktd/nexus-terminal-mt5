"""NEXUS Unified 4-Source Data Hub — FastAPI entrypoint.

Exposes:
* ``GET /api/health``
* ``WS  /ws/mt5/{symbol}`` + ``GET /api/mt5/journal``
* ``POST /webhook/tradingview`` + ``GET /api/signals/levels`` + ``POST /api/signals/test`` + ``WS /ws/signals``
* ``GET /api/marketcap/overview``
* ``GET /api/calendar/economic``
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import AsyncIterator

from fastapi import FastAPI, Query, Request, WebSocket
from fastapi.middleware.cors import CORSMiddleware

from .config import settings
from .models import (
    CalendarResponse,
    Journal,
    LevelsResponse,
    MarketOverview,
    TestAlertResponse,
    WebhookAck,
)
from .sources.calendar import calendar_service
from .sources.marketcap import marketcap_service
from .sources.mt5_bridge import StreamState, bridge
from .sources.tradingview import extract_json_payload, signal_hub
from .util import now_ms, run_until_disconnect


@contextlib.asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    warmup_task: asyncio.Task[None] | None = None
    if settings.warmup:
        async def _warm() -> None:
            with contextlib.suppress(Exception):
                await asyncio.gather(
                    marketcap_service.get_overview(30),
                    calendar_service.get_calendar(),
                )

        warmup_task = asyncio.create_task(_warm())
    try:
        yield
    finally:
        if warmup_task and not warmup_task.done():
            warmup_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await warmup_task


app = FastAPI(
    title="NEXUS // Unified 4-Source Data Hub",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------- Health

@app.get("/api/health")
async def api_health() -> dict[str, object]:
    mt5_status = await bridge.probe()
    return {
        "status": "ok",
        "version": "1.0.0",
        "ts": now_ms(),
        "sources": {
            "mt5": mt5_status,
            "tradingview": signal_hub.health(),
            "marketcap": marketcap_service.health(),
            "binance": {
                "state": "client-direct",
                "detail": "wss://fstream.binance.com/stream",
            },
        },
    }


# ------------------------------------------------------------------------- MT5

@app.websocket("/ws/mt5/{symbol}")
async def ws_mt5_stream(websocket: WebSocket, symbol: str, tf: str = "M1") -> None:
    await websocket.accept()
    state = StreamState(symbol=symbol.strip().upper() or "XAUUSD", timeframe=tf.strip().upper() or "M1")

    async def producer() -> None:
        while True:
            tick = await bridge.next_tick(state)
            await websocket.send_json(tick.model_dump())
            interval = 1.0 / max(1.0, min(settings.mt5_stream_hz, 20.0))
            await asyncio.sleep(interval)

    await run_until_disconnect(websocket, producer)


@app.get("/api/mt5/journal", response_model=Journal)
async def api_mt5_journal(days: int = Query(default=120, ge=1, le=3650)) -> Journal:
    return await bridge.journal(days)


# ----------------------------------------------------------------- TradingView

@app.post("/webhook/tradingview", response_model=WebhookAck)
async def webhook_tradingview(request: Request) -> WebhookAck:
    raw = await request.body()
    payload = extract_json_payload(raw)
    level = signal_hub.parse_and_validate(payload, source="tradingview")
    await signal_hub.publish(level)
    return WebhookAck(ok=True, level=level)


@app.get("/api/signals/levels", response_model=LevelsResponse)
async def api_signals_levels(symbol: str | None = Query(default=None)) -> LevelsResponse:
    return LevelsResponse(levels=signal_hub.list_levels(symbol))


@app.post("/api/signals/test", response_model=TestAlertResponse)
async def api_signals_test(
    symbol: str = Query(default="BTCUSDT"),
    price: float | None = Query(default=None),
) -> TestAlertResponse:
    norm, anchor, levels = await signal_hub.emit_test_levels(symbol=symbol, price=price)
    return TestAlertResponse(ok=True, symbol=norm, anchor_price=anchor, levels=levels)


@app.websocket("/ws/signals")
async def ws_signals(websocket: WebSocket) -> None:
    await signal_hub.serve_ws(websocket)


# -------------------------------------------------------- CoinMarketCap & Macro

@app.get("/api/marketcap/overview")
async def api_marketcap_overview(limit: int = Query(default=30, ge=1, le=100)) -> dict[str, object]:
    overview: MarketOverview = await marketcap_service.get_overview(limit=limit)
    return overview.model_dump(by_alias=True)


@app.get("/api/calendar/economic", response_model=CalendarResponse)
async def api_economic_calendar() -> CalendarResponse:
    return await calendar_service.get_calendar()


# ------------------------------------------------------ Local Ops Telemetry
try:
    from ops.telemetry import router as _ops_router

    app.include_router(_ops_router)
except Exception:
    pass


# -------------------------------------------- Quant Research Lab Status (Read-Only)
@app.get("/api/quant-lab/status")
async def api_quant_lab_status() -> dict[str, object]:
    import json as _json
    from pathlib import Path as _Path

    status_path = _Path(__file__).resolve().parent.parent / "state" / "mt5_lab_status.json"
    if status_path.is_file():
        try:
            return _json.loads(status_path.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {
        "ts_utc": "",
        "passed": "0/6",
        "defense_gate": "MANUAL_REQUIRED",
        "onnx_export": "LOCKED",
        "labs": {},
    }


