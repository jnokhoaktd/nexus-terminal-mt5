"""TradingView webhook ingestion, level cache, test-alert generator, and WebSocket hub."""

from __future__ import annotations

import asyncio
import hmac
import json
import re
import uuid
from collections import deque
from typing import Any

import httpx
from fastapi import HTTPException, WebSocket

from .config import Settings, settings
from .models import Level, LevelKind
from .util import now_ms, run_until_disconnect

VALID_KINDS: set[str] = {"CALL_WALL", "PUT_WALL", "POC", "SETUP"}
DEFAULT_ANCHORS: dict[str, float] = {
    "BTCUSDT": 100_000.0,
    "ETHUSDT": 3_450.0,
    "SOLUSDT": 195.0,
    "BNBUSDT": 695.0,
    "XRPUSDT": 2.25,
    "XAUUSD": 2_650.0,
}

_JSON_OBJECT_RE = re.compile(r"\{.*\}", re.DOTALL)


def normalize_symbol(raw: str) -> str:
    """Normalize TradingView ticker notations such as ``BINANCE:BTCUSDT.P`` -> ``BTCUSDT``."""
    sym = raw.strip().upper()
    if ":" in sym:
        sym = sym.split(":", 1)[1]
    for suffix in (".PERP", ".P", "PERP"):
        if sym.endswith(suffix) and len(sym) > len(suffix) + 2:
            sym = sym[: -len(suffix)]
            break
    sym = re.sub(r"[^A-Z0-9._-]", "", sym)
    return sym


def extract_json_payload(raw_bytes: bytes) -> dict[str, Any]:
    """Parse JSON body or extract an embedded JSON object from Pine plain-text alerts."""
    text = raw_bytes.decode("utf-8", errors="replace").strip()
    if not text:
        raise HTTPException(status_code=422, detail="Empty webhook body")
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        match = _JSON_OBJECT_RE.search(text)
        if not match:
            raise HTTPException(status_code=422, detail="Body is not valid JSON")
        try:
            parsed = json.loads(match.group(0))
        except json.JSONDecodeError as exc:
            raise HTTPException(status_code=422, detail=f"Invalid JSON payload: {exc}") from exc
    if not isinstance(parsed, dict):
        raise HTTPException(status_code=422, detail="Webhook JSON payload must be an object")
    return parsed


class SignalHub:
    """In-memory store of active TradingView levels + live WebSocket broadcaster."""

    def __init__(self, cfg: Settings = settings) -> None:
        self.cfg = cfg
        self._latest: dict[tuple[str, str], Level] = {}
        self._setups: deque[Level] = deque(maxlen=20)
        self._clients: set[WebSocket] = set()
        self._lock = asyncio.Lock()

    def health(self) -> dict[str, Any]:
        count = len(self._latest) + len(self._setups)
        return {
            "state": "live",
            "detail": f"{count} levels cached ({len(self._clients)} ws clients)",
            "secret_required": bool(self.cfg.tv_webhook_secret),
        }

    def list_levels(self, symbol: str | None = None) -> list[Level]:
        norm = normalize_symbol(symbol) if symbol else None
        items = list(self._latest.values()) + list(self._setups)
        if norm:
            items = [lvl for lvl in items if lvl.symbol == norm]
        items.sort(key=lambda l: l.ts)
        return items

    def parse_and_validate(self, data: dict[str, Any], source: str = "tradingview") -> Level:
        expected = self.cfg.tv_webhook_secret
        if expected:
            provided = str(data.get("secret", "") or "")
            if not provided or not hmac.compare_digest(provided, expected):
                raise HTTPException(status_code=401, detail="Invalid or missing webhook secret")

        raw_symbol = data.get("symbol") or data.get("ticker")
        if not raw_symbol or not str(raw_symbol).strip():
            raise HTTPException(status_code=422, detail="Missing 'symbol' (or 'ticker')")
        symbol = normalize_symbol(str(raw_symbol))
        if not symbol:
            raise HTTPException(status_code=422, detail="Invalid symbol")

        raw_kind = data.get("type") or data.get("kind") or data.get("level") or data.get("level_type")
        if not raw_kind:
            raise HTTPException(status_code=422, detail="Missing 'type' (CALL_WALL|PUT_WALL|POC|SETUP)")
        kind = str(raw_kind).strip().upper().replace("-", "_").replace(" ", "_")
        if kind not in VALID_KINDS:
            raise HTTPException(
                status_code=422,
                detail=f"Unsupported level type '{raw_kind}'. Must be one of {sorted(VALID_KINDS)}",
            )

        raw_price = data.get("price") if data.get("price") is not None else data.get("close")
        if raw_price is None:
            raise HTTPException(status_code=422, detail="Missing 'price' (or 'close')")
        try:
            price = float(raw_price)
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=422, detail="Invalid numeric 'price'") from exc
        if price <= 0 or price != price:  # <= 0 or NaN
            raise HTTPException(status_code=422, detail="Price must be positive")

        raw_side = data.get("side")
        side: str | None = None
        if raw_side is not None and str(raw_side).strip():
            s_up = str(raw_side).strip().upper()
            if s_up in ("BUY", "LONG", "BULL"):
                side = "LONG"
            elif s_up in ("SELL", "SHORT", "BEAR"):
                side = "SHORT"
            else:
                raise HTTPException(status_code=422, detail="Invalid 'side'; expected LONG or SHORT")

        note = str(data.get("note") or data.get("comment") or data.get("message") or "").strip()
        timeframe = str(data.get("timeframe") or data.get("tf") or data.get("interval") or "").strip()

        return Level(
            id=uuid.uuid4().hex[:12],
            symbol=symbol,
            kind=kind,  # type: ignore[arg-type]
            price=round(price, 8),
            side=side,  # type: ignore[arg-type]
            note=note,
            timeframe=timeframe,
            source="test" if source == "test" else "tradingview",
            ts=now_ms(),
        )

    async def publish(self, level: Level) -> Level:
        if level.kind == "SETUP":
            self._setups.append(level)
        else:
            self._latest[(level.symbol, level.kind)] = level
        await self._broadcast({"type": "level", "level": level.model_dump()})
        return level

    async def _broadcast(self, payload: dict[str, Any]) -> None:
        if not self._clients:
            return
        dead: list[WebSocket] = []
        async with self._lock:
            clients = list(self._clients)
        for ws in clients:
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        if dead:
            async with self._lock:
                for ws in dead:
                    self._clients.discard(ws)

    async def _resolve_anchor_price(self, symbol: str, explicit_price: float | None) -> float:
        if explicit_price is not None and explicit_price > 0:
            return float(explicit_price)
        try:
            from .live_quotes import live_quote_service
            q = await live_quote_service.get_quote(symbol)
            px = q.get("price")
            if px is not None and float(px) > 0:
                return float(px)
        except Exception:
            pass
        urls = [
            f"https://fapi.binance.com/fapi/v1/ticker/price?symbol={symbol}",
            f"https://api.binance.com/api/v3/ticker/price?symbol={symbol}",
        ]
        async with httpx.AsyncClient(timeout=2.5) as client:
            for url in urls:
                try:
                    resp = await client.get(url)
                    if resp.status_code == 200:
                        px = float(resp.json().get("price", 0))
                        if px > 0:
                            return px
                except Exception:
                    continue
        return DEFAULT_ANCHORS.get(symbol, 100_000.0)

    async def emit_test_levels(self, symbol: str = "BTCUSDT", price: float | None = None) -> tuple[str, float, list[Level]]:
        norm = normalize_symbol(symbol) or "BTCUSDT"
        anchor = await self._resolve_anchor_price(norm, price)
        decimals = 1 if anchor >= 1000 else (2 if anchor >= 10 else 4)
        specs: list[tuple[LevelKind, float, str | None, str]] = [
            ("CALL_WALL", round(anchor * 1.0085, decimals), None, "0DTE Gamma Call Wall"),
            ("POC", round(anchor * 1.0005, decimals), None, "Composite Session POC"),
            ("PUT_WALL", round(anchor * 0.9915, decimals), None, "0DTE Gamma Put Wall"),
            ("SETUP", round(anchor * 0.9982, decimals), "LONG", "Pine v5 Absorption Reclaim"),
        ]
        emitted: list[Level] = []
        for kind, px, side, note in specs:
            lvl = Level(
                id=uuid.uuid4().hex[:12],
                symbol=norm,
                kind=kind,
                price=px,
                side=side,  # type: ignore[arg-type]
                note=note,
                timeframe="1m",
                source="test",
                ts=now_ms(),
            )
            await self.publish(lvl)
            emitted.append(lvl)
        return norm, anchor, emitted

    async def serve_ws(self, ws: WebSocket) -> None:
        await ws.accept()
        async with self._lock:
            self._clients.add(ws)
        try:
            await ws.send_json({
                "type": "snapshot",
                "levels": [lvl.model_dump() for lvl in self.list_levels()],
            })

            async def pinger() -> None:
                while True:
                    await asyncio.sleep(15.0)
                    await ws.send_json({"type": "ping", "ts": now_ms()})

            await run_until_disconnect(ws, pinger)
        finally:
            async with self._lock:
                self._clients.discard(ws)


signal_hub = SignalHub()
