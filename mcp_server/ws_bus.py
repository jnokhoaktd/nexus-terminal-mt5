"""WebSocket Command Bus connecting FastMCP tools to the live React workspace.

Handles:
- Browser workspace registration & real-time state telemetry sync (``/ws/agent-bridge``)
- Correlated async RPC command dispatch with ``allow_ai_edit`` user permission gating
- Strict live-quote verification via ``live_quote_service`` (never emits mock/hardcoded prices)
"""

from __future__ import annotations

import asyncio
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect

from quant_modules.sources.live_quotes import live_quote_service

from .pairing import PairingRegistry
from .schemas import (
    ActiveIndicatorSummary,
    AiObjectSummary,
    ChartStatePayload,
    ChartUiSummary,
    OrderFlowSummary,
    SessionLevelsSummary,
)
from .screenshot_store import SavedScreenshot, ScreenshotStore


def _now_ms() -> int:
    return int(time.time() * 1000)


def compute_volume_profile_levels(candles: list[dict[str, Any]], bins: int = 20) -> dict[str, float]:
    """Computes real Session High, Low, VWAP, POC, VAH, and VAL (70% Value Area) from live candles."""
    if not candles:
        return {"high": 0.0, "low": 0.0, "vwap": 0.0, "poc": 0.0, "vah": 0.0, "val": 0.0}

    high = max(float(c["high"]) for c in candles)
    low = min(float(c["low"]) for c in candles)
    pv_sum = 0.0
    vol_sum = 0.0
    for c in candles:
        v = max(0.0, float(c.get("volume", 0.0)))
        tp = (float(c["high"]) + float(c["low"]) + float(c["close"])) / 3.0
        pv_sum += tp * v
        vol_sum += v

    vwap = pv_sum / vol_sum if vol_sum > 0 else float(candles[-1]["close"])
    if high <= low or bins < 2:
        px = round(float(candles[-1]["close"]), 6)
        return {"high": high, "low": low, "vwap": round(vwap, 6), "poc": px, "vah": high, "val": low}

    step = (high - low) / bins
    bucket_vols = [0.0] * bins
    for c in candles:
        tp = (float(c["high"]) + float(c["low"]) + float(c["close"])) / 3.0
        v = max(1e-6, float(c.get("volume", 0.0)))
        idx = min(bins - 1, max(0, int((tp - low) / step)))
        bucket_vols[idx] += v

    poc_idx = max(range(bins), key=lambda i: bucket_vols[i])
    total_v = sum(bucket_vols)
    target_v = total_v * 0.70
    acc_v = bucket_vols[poc_idx]
    lo_idx = poc_idx
    hi_idx = poc_idx

    while acc_v < target_v and (lo_idx > 0 or hi_idx < bins - 1):
        up_v = bucket_vols[hi_idx + 1] if hi_idx + 1 < bins else -1.0
        dn_v = bucket_vols[lo_idx - 1] if lo_idx - 1 >= 0 else -1.0
        if up_v >= dn_v and hi_idx + 1 < bins:
            hi_idx += 1
            acc_v += bucket_vols[hi_idx]
        elif lo_idx - 1 >= 0:
            lo_idx -= 1
            acc_v += bucket_vols[lo_idx]
        else:
            break

    poc = low + (poc_idx + 0.5) * step
    vah = low + (hi_idx + 1.0) * step
    val = low + lo_idx * step
    return {
        "high": round(high, 6),
        "low": round(low, 6),
        "vwap": round(vwap, 6),
        "poc": round(poc, 6),
        "vah": round(vah, 6),
        "val": round(val, 6),
    }


@dataclass
class BrowserWorkspaceClient:
    client_id: str
    websocket: WebSocket
    connected_at_ms: int = field(default_factory=_now_ms)
    last_sync_ms: int = field(default_factory=_now_ms)
    allow_ai_edit: bool = True
    snapshot: dict[str, Any] = field(default_factory=dict)


class AgentCommandBus:
    """Bidirectional WebSocket command & telemetry bus between MCP tools and browser UI."""

    def __init__(
        self,
        pairing: PairingRegistry | None = None,
        screenshots: ScreenshotStore | None = None,
    ) -> None:
        self.pairing = pairing or PairingRegistry()
        self.screenshots = screenshots or ScreenshotStore()
        self._clients: dict[str, BrowserWorkspaceClient] = {}
        self._pending_rpcs: dict[str, asyncio.Future[dict[str, Any]]] = {}

    @property
    def active_client_ids(self) -> list[str]:
        return list(self._clients.keys())

    def get_client(self, client_id: str | None) -> BrowserWorkspaceClient | None:
        if client_id and client_id in self._clients:
            return self._clients[client_id]
        if self._clients:
            return next(reversed(self._clients.values()))
        return None

    async def notify_paired(self, client_id: str | None, mcp_session_id: str, code: str) -> None:
        client = self.get_client(client_id)
        if client is None:
            return
        try:
            await client.websocket.send_json(
                {
                    "type": "bus.paired",
                    "session_id": mcp_session_id,
                    "pairing_code": code,
                    "agent_connected": True,
                    "ts": _now_ms(),
                }
            )
        except Exception:
            pass

    async def serve_ws(self, websocket: WebSocket) -> None:
        await websocket.accept()
        client_id = f"ws-{uuid.uuid4().hex[:10]}"
        client = BrowserWorkspaceClient(client_id=client_id, websocket=websocket)
        self._clients[client_id] = client

        try:
            await websocket.send_json({"type": "bus.welcome", "client_id": client_id, "ts": _now_ms()})
            while True:
                msg = await websocket.receive_json()
                if not isinstance(msg, dict):
                    continue
                mtype = msg.get("type", "")

                if mtype == "client.hello":
                    requested_id = str(msg.get("client_id") or "").strip()
                    if requested_id and requested_id != client_id:
                        self._clients.pop(client_id, None)
                        client_id = requested_id
                        client.client_id = client_id
                        self._clients[client_id] = client

                    if isinstance(msg.get("allow_ai_edit"), bool):
                        client.allow_ai_edit = bool(msg["allow_ai_edit"])
                    if isinstance(msg.get("snapshot"), dict):
                        client.snapshot = msg["snapshot"]
                        client.last_sync_ms = _now_ms()

                    code = str(msg.get("pairing_code") or "").strip()
                    bound = False
                    if code:
                        bound = self.pairing.attach_browser_client(code, client_id)
                    await websocket.send_json(
                        {
                            "type": "bus.hello_ack",
                            "client_id": client_id,
                            "code_bound": bound,
                            "paired": self.pairing.status_summary(self.active_client_ids)["paired"],
                        }
                    )

                elif mtype == "client.bind_code":
                    code = str(msg.get("pairing_code") or "").strip()
                    if isinstance(msg.get("allow_ai_edit"), bool):
                        client.allow_ai_edit = bool(msg["allow_ai_edit"])
                    bound = self.pairing.attach_browser_client(code, client_id) if code else False
                    await websocket.send_json(
                        {"type": "bus.bind_ack", "client_id": client_id, "pairing_code": code, "bound": bound}
                    )

                elif mtype == "client.state_sync":
                    if isinstance(msg.get("allow_ai_edit"), bool):
                        client.allow_ai_edit = bool(msg["allow_ai_edit"])
                    if isinstance(msg.get("snapshot"), dict):
                        client.snapshot = msg["snapshot"]
                        client.last_sync_ms = _now_ms()

                elif mtype == "client.rpc_result":
                    req_id = str(msg.get("request_id") or "")
                    fut = self._pending_rpcs.pop(req_id, None)
                    if fut is not None and not fut.done():
                        fut.set_result(msg)

        except WebSocketDisconnect:
            pass
        except Exception:
            pass
        finally:
            self._clients.pop(client_id, None)
            self.pairing.on_client_disconnect(client_id)

    def require_paired_client(
        self,
        mcp_session_id: str | None,
        *,
        require_live_ws: bool = True,
        require_edit_permission: bool = False,
    ) -> BrowserWorkspaceClient | None:
        is_paired, cid = self.pairing.resolve_client_for_session(mcp_session_id, self.active_client_ids)
        if not is_paired:
            raise PermissionError(
                "Session is not paired. Call `connect_chart(pairing_code)` first with the 8-char code from 'Connect agent'."
            )
        client = self._clients.get(cid) if cid else None
        if client is None and self._clients:
            client = next(reversed(self._clients.values()))

        if require_live_ws and client is None:
            raise RuntimeError(
                "No active NEXUS browser tab is connected to `/ws/agent-bridge`. Keep the terminal open in the browser."
            )
        if require_edit_permission and client is not None and not client.allow_ai_edit:
            raise PermissionError(
                "USER_EDIT_LOCKED: 'Let AI edit chart' is currently disabled by the user in the terminal UI."
            )
        return client

    async def dispatch_rpc(
        self,
        mcp_session_id: str | None,
        command: str,
        payload: dict[str, Any],
        *,
        require_edit_permission: bool = True,
        timeout: float = 10.0,
    ) -> dict[str, Any]:
        client = self.require_paired_client(
            mcp_session_id,
            require_live_ws=True,
            require_edit_permission=require_edit_permission,
        )
        assert client is not None

        req_id = f"rpc-{uuid.uuid4().hex[:12]}"
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[dict[str, Any]] = loop.create_future()
        self._pending_rpcs[req_id] = fut

        try:
            await client.websocket.send_json(
                {
                    "type": "bus.rpc_request",
                    "request_id": req_id,
                    "command": command,
                    "payload": payload,
                    "ts": _now_ms(),
                }
            )
            result = await asyncio.wait_for(fut, timeout=timeout)
        except asyncio.TimeoutError as exc:
            raise TimeoutError(f"Frontend timed out executing `{command}` after {timeout:.1f}s.") from exc
        finally:
            self._pending_rpcs.pop(req_id, None)

        if not result.get("ok", False):
            err_msg = str(result.get("error") or f"Frontend rejected `{command}`.")
            raise RuntimeError(err_msg)

        if isinstance(result.get("snapshot"), dict):
            client.snapshot = result["snapshot"]
            client.last_sync_ms = _now_ms()
        return result.get("data") if isinstance(result.get("data"), dict) else {"result": result.get("data")}

    async def get_verified_chart_state(self, mcp_session_id: str | None) -> ChartStatePayload:
        """Builds a verified live ChartStatePayload (zero mock or hardcoded prices)."""
        client = self.require_paired_client(
            mcp_session_id,
            require_live_ws=False,
            require_edit_permission=False,
        )
        snap = dict(client.snapshot) if (client and client.snapshot) else {}
        symbol = str(snap.get("symbol") or "BTCUSDT").strip().upper()
        tf = str(snap.get("tf") or "M1").strip().upper()
        if tf not in ("M1", "M5", "M15", "H1", "H4", "D1"):
            tf = "M1"

        snap_price = snap.get("last_price")
        snap_badge = str(snap.get("data_source") or "").strip()
        has_valid_browser_quote = (
            isinstance(snap_price, (int, float))
            and float(snap_price) > 0
            and bool(snap_badge)
            and "SYNCING" not in snap_badge.upper()
        )

        levels_dict = snap.get("levels") if isinstance(snap.get("levels"), dict) else {}
        orderflow_dict = snap.get("orderflow") if isinstance(snap.get("orderflow"), dict) else {}

        if has_valid_browser_quote:
            last_price: float | None = float(snap_price)
            bid = float(snap["bid"]) if isinstance(snap.get("bid"), (int, float)) and snap["bid"] > 0 else last_price
            ask = float(snap["ask"]) if isinstance(snap.get("ask"), (int, float)) and snap["ask"] > 0 else last_price
            spread = round(max(0.0, (ask or 0.0) - (bid or 0.0)), 6)
            data_source = snap_badge
            offline = bool(snap.get("offline", False))
            quote_ts = int(snap.get("quote_ts") or _now_ms())
        else:
            # Query live_quote_service directly — strictly real market feeds or explicit OFFLINE
            pack = await live_quote_service.get_klines(symbol, limit=120)
            quote = pack.get("quote") or {}
            candles = pack.get("candles") or []
            raw_px = quote.get("price")
            offline = bool(quote.get("offline", True)) or raw_px is None or float(raw_px) <= 0
            if offline:
                last_price = None
                bid = None
                ask = None
                spread = None
                data_source = str(quote.get("source_badge") or "OFFLINE — NO LIVE FEED")
                quote_ts = int(quote.get("quote_ts") or _now_ms())
            else:
                last_price = float(raw_px)
                bid = float(quote.get("bid") or last_price)
                ask = float(quote.get("ask") or last_price)
                spread = round(max(0.0, ask - bid), 6)
                data_source = str(pack.get("source_badge") or quote.get("source_badge") or "LIVE")
                quote_ts = int(quote.get("quote_ts") or _now_ms())
                if not levels_dict and candles:
                    levels_dict = compute_volume_profile_levels(candles, bins=20)

        ui_raw = snap.get("ui") if isinstance(snap.get("ui"), dict) else {}
        allow_edit = client.allow_ai_edit if client is not None else bool(ui_raw.get("allow_ai_edit", True))
        ui_summary = ChartUiSummary(
            workspace=ui_raw.get("workspace") or "orderflow",
            panels=ui_raw.get("panels")
            if isinstance(ui_raw.get("panels"), dict)
            else {"dom": True, "footprint": False, "orderflow": True, "tape": True},
            theme=ui_raw.get("theme") or "obsidian",
            gridlines=bool(ui_raw.get("gridlines", True)),
            allow_ai_edit=allow_edit,
        )

        raw_indicators = snap.get("indicators") if isinstance(snap.get("indicators"), list) else []
        indicators = [ActiveIndicatorSummary.model_validate(ind) for ind in raw_indicators if isinstance(ind, dict)]

        raw_objects = snap.get("ai_objects") if isinstance(snap.get("ai_objects"), list) else []
        ai_objects = [AiObjectSummary.model_validate(obj) for obj in raw_objects if isinstance(obj, dict)]
        ai_ids = [o.id for o in ai_objects if o.origin == "ai"]

        return ChartStatePayload(
            paired=True,
            symbol=symbol,
            tf=tf,  # type: ignore[arg-type]
            last_price=last_price,
            bid=bid,
            ask=ask,
            spread=spread,
            data_source=data_source,
            offline=offline,
            quote_ts=quote_ts,
            levels=SessionLevelsSummary.model_validate(levels_dict),
            orderflow=OrderFlowSummary.model_validate(orderflow_dict),
            ui=ui_summary,
            indicators=indicators,
            ai_object_ids=ai_ids,
            ai_objects=ai_objects,
        )

    async def capture_screenshot(self, mcp_session_id: str | None, target: str = "chart") -> SavedScreenshot:
        res = await self.dispatch_rpc(
            mcp_session_id,
            "capture_screenshot",
            {"target": target},
            require_edit_permission=False,
            timeout=12.0,
        )
        data_url = str(res.get("data_url") or "")
        symbol = str(res.get("symbol") or "CHART")
        return self.screenshots.save_capture(data_url, symbol=symbol, target=target)
