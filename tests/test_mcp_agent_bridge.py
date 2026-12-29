"""Comprehensive unit & integration tests for NEXUS MCP Agent Bridge + Visual Self-Verification."""

from __future__ import annotations

import ast
import asyncio
import base64
import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from main import app
from mcp_server import agent_bus
from mcp_server.pairing import PairingRegistry
from mcp_server.sandbox_validator import validate_custom_indicator_code
from mcp_server.screenshot_store import ScreenshotStore
from quant_modules.sources.config import settings
from quant_modules.sources.live_quotes import live_quote_service

# Minimal valid 2x2 PNG image (base64)
TINY_PNG_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNk+M9QzwAEjDAGACAAAwcB"
    "9m+pPAAAAABJRU5ErkJggg=="
)
# Standard valid 1x1 PNG fallback
ONE_PX_PNG_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAA"
    "AABJRU5ErkJggg=="
)

MCP_HEADERS = {"Accept": "application/json, text/event-stream"}


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture(autouse=True)
def _reset_mcp_bus(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setattr(settings, "warmup", False)
    agent_bus.pairing = PairingRegistry()
    agent_bus.screenshots = ScreenshotStore(scratch_dir=tmp_path / "screenshots", max_files=10)
    agent_bus._clients.clear()
    agent_bus._pending_rpcs.clear()


def _mcp_init(client: TestClient) -> str:
    r = client.post(
        "/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "pytest-mcp", "version": "1.0.0"},
            },
        },
        headers=MCP_HEADERS,
    )
    assert r.status_code == 200, r.text
    sid = r.headers.get("mcp-session-id")
    assert sid
    client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "method": "notifications/initialized"},
        headers={**MCP_HEADERS, "mcp-session-id": sid},
    )
    return sid


def _mcp_call(client: TestClient, sid: str, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    r = client.post(
        "/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        },
        headers={**MCP_HEADERS, "mcp-session-id": sid},
    )
    assert r.status_code == 200, r.text
    return r.json()["result"]


def test_strict_non_execution_ast_and_tool_audit() -> None:
    """Guarantees mcp_server never imports order_send / trade execution or exposes order tools."""
    mcp_dir = Path(__file__).resolve().parent.parent / "mcp_server"
    forbidden_symbols = {
        "order_send",
        "place_order",
        "close_position",
        "move_breakeven",
        "AutonomousQuantTrader",
        "QuantRiskManager",
        "TRADE_ACTION_DEAL",
    }

    for py_file in mcp_dir.glob("*.py"):
        if py_file.name == "llms_txt.py":
            # llms_txt mentions order_send in prose documentation only; still parse AST names/attrs
            pass
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        for node in ast.walk(tree):
            if isinstance(node, ast.Name) and node.id in forbidden_symbols:
                pytest.fail(f"Forbidden trade execution symbol `{node.id}` found in {py_file}")
            if isinstance(node, ast.Attribute) and node.attr in forbidden_symbols:
                pytest.fail(f"Forbidden trade execution attribute `{node.attr}` found in {py_file}")

    with TestClient(app) as client:
        sid = _mcp_init(client)
        r = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 99, "method": "tools/list", "params": {}},
            headers={**MCP_HEADERS, "mcp-session-id": sid},
        )
        tools = {t["name"] for t in r.json()["result"]["tools"]}
        expected = {
            "connect_chart",
            "get_chart_state",
            "set_workspace_and_theme",
            "draw_objects",
            "remove_objects",
            "manage_indicators",
            "deploy_custom_indicator",
            "capture_chart_screenshot",
        }
        assert tools == expected


def test_llms_txt_documents_pairing_barcolors_and_self_verification() -> None:
    with TestClient(app) as client:
        resp = client.get("/llms.txt")
        assert resp.status_code == 200
        assert "text/plain" in resp.headers["content-type"]
        txt = resp.text
        assert "/mcp" in txt
        assert "connect_chart" in txt
        assert "get_chart_state" in txt
        assert "deploy_custom_indicator" in txt
        assert "capture_chart_screenshot" in txt
        assert "barColors" in txt
        assert "Mandatory Visual Self-Verification Loop" in txt
        assert "NEVER exposed to MCP" in txt


def test_pairing_and_verified_live_chart_state_without_mock_prices(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _fake_live_klines(symbol: str, limit: int = 120) -> dict[str, Any]:
        return {
            "symbol": symbol,
            "source_badge": "MT5 LIVE",
            "quote": {
                "symbol": symbol,
                "price": 2658.4,
                "bid": 2658.25,
                "ask": 2658.55,
                "source_badge": "MT5 LIVE",
                "offline": False,
                "quote_ts": 1735441000000,
            },
            "candles": [
                {"time": 1735440900, "open": 2655.0, "high": 2659.5, "low": 2654.0, "close": 2657.2, "volume": 120.0},
                {"time": 1735440960, "open": 2657.2, "high": 2660.0, "low": 2656.5, "close": 2658.4, "volume": 185.0},
            ],
        }

    monkeypatch.setattr(live_quote_service, "get_klines", _fake_live_klines)

    with TestClient(app) as client:
        sid = _mcp_init(client)

        # Calling get_chart_state before connect_chart must fail with pairing prompt
        unpaired = _mcp_call(client, sid, "get_chart_state", {})
        assert unpaired["isError"] is True
        assert "connect_chart" in unpaired["content"][0]["text"]

        # Invalid pairing code rejected
        bad_pair = _mcp_call(client, sid, "connect_chart", {"pairing_code": "BADCODE1"})
        assert bad_pair["isError"] is True

        # Generate valid 8-char code via status-bar REST endpoint
        pair_resp = client.post("/api/agent/pair", json={"ttl_sec": 300})
        assert pair_resp.status_code == 200
        pdata = pair_resp.json()
        assert len(pdata["pairing_code"]) == 8
        assert pdata["mcp_url"].endswith("/mcp")
        assert pdata["llms_txt_url"].endswith("/llms.txt")

        # Pair MCP session
        ok_pair = _mcp_call(client, sid, "connect_chart", {"pairing_code": pdata["pairing_code"]})
        assert ok_pair["isError"] is False
        paired_payload = json.loads(ok_pair["content"][0]["text"])
        assert paired_payload["ok"] is True
        assert paired_payload["data_source"] == "MT5 LIVE"

        # Verify get_chart_state returns real live price + computed VP levels
        st_res = _mcp_call(client, sid, "get_chart_state", {})
        assert st_res["isError"] is False
        state = json.loads(st_res["content"][0]["text"])
        assert state["last_price"] == 2658.4
        assert state["data_source"] == "MT5 LIVE"
        assert state["offline"] is False
        assert state["levels"]["high"] == 2660.0
        assert state["levels"]["low"] == 2654.0
        assert state["levels"]["poc"] > 0
        assert state["levels"]["vah"] >= state["levels"]["val"]


def test_sandbox_validator_enforces_security_and_barcolors_contract() -> None:
    valid_js = """
    function calculate(bars, params) {
      return {
        plots: [],
        markers: [],
        boxes: [],
        hlines: [],
        barColors: bars.map(b => ({ time: b.time, color: '#22d3ee' }))
      };
    }
    """
    assert "barColors" in validate_custom_indicator_code("Delta Heat", valid_js)

    for bad_snippet in [
        "function calculate(bars) { fetch('https://evil.tld'); return {}; }",
        "function calculate(bars) { new WebSocket('ws://evil.tld'); return {}; }",
        "function calculate(bars) { return window.location; }",
        "function calculate(bars) { return document.cookie; }",
        "function calculate(bars) { return eval('1+1'); }",
        "const notCalculate = (bars) => ({});",
    ]:
        with pytest.raises(ValueError):
            validate_custom_indicator_code("BadInd", bad_snippet)


@pytest.mark.anyio
async def test_websocket_command_bus_drawings_edit_lock_and_screenshot_roundtrip() -> None:
    """Tests full RPC dispatch, 'Let AI edit chart' user lock, R:R geometry, and PNG screenshot storage."""
    from mcp_server.server import (
        capture_chart_screenshot,
        connect_chart,
        deploy_custom_indicator,
        draw_objects,
        get_chart_state,
        manage_indicators,
        remove_objects,
        set_workspace_and_theme,
    )
    from mcp_server.schemas import (
        AnchoredVPObjectSpec,
        HLineObjectSpec,
        RRBoxObjectSpec,
        WorkspaceThemeConfig,
        ZoneObjectSpec,
    )
    from mcp_server.ws_bus import BrowserWorkspaceClient

    class FakeBrowserWebSocket:
        def __init__(self) -> None:
            self.sent: list[dict[str, Any]] = []
            self.objects: list[dict[str, Any]] = []
            self.indicators: list[dict[str, Any]] = []
            self.theme = "obsidian"
            self.workspace = "orderflow"

        async def send_json(self, msg: dict[str, Any]) -> None:
            self.sent.append(msg)
            if msg.get("type") == "bus.rpc_request":
                req_id = msg["request_id"]
                cmd = msg["command"]
                payload = msg["payload"]
                data: dict[str, Any] = {}

                if cmd == "set_layout":
                    self.workspace = payload.get("workspace", self.workspace)
                    self.theme = payload.get("theme", self.theme)
                    data = {"workspace": self.workspace, "theme": self.theme}
                elif cmd == "draw_objects":
                    for o in payload["objects"]:
                        self.objects.append(
                            {"id": o["id"], "type": o["type"], "label": o.get("label", ""), "visible": True, "origin": "ai"}
                        )
                    data = {"total_objects": len(self.objects)}
                elif cmd == "remove_objects":
                    target = payload["target"]
                    if target == "all_ai":
                        removed = [o["id"] for o in self.objects]
                        self.objects.clear()
                    else:
                        removed = [o["id"] for o in self.objects if o["id"] in set(target)]
                        self.objects = [o for o in self.objects if o["id"] not in set(target)]
                    data = {"removed_ids": removed, "remaining_count": len(self.objects)}
                elif cmd == "manage_indicators":
                    self.indicators.append(
                        {"name": payload["name"], "kind": "builtin", "enabled": True, "params": payload["params"]}
                    )
                    data = {"active_indicators": [i["name"] for i in self.indicators]}
                elif cmd == "deploy_custom_indicator":
                    self.indicators.append(
                        {
                            "name": payload["name"],
                            "kind": "custom",
                            "enabled": True,
                            "params": payload["params"],
                            "has_bar_colors": True,
                        }
                    )
                    data = {"deployed": True, "bar_colors": 60}
                elif cmd == "capture_screenshot":
                    data = {
                        "data_url": f"data:image/png;base64,{ONE_PX_PNG_B64}",
                        "symbol": "XAUUSD",
                    }

                snapshot = {
                    "symbol": "XAUUSD",
                    "tf": "M5",
                    "last_price": 2662.75,
                    "bid": 2662.60,
                    "ask": 2662.90,
                    "data_source": "MT5 LIVE",
                    "offline": False,
                    "quote_ts": 1735442000000,
                    "levels": {"high": 2668.0, "low": 2651.0, "vwap": 2660.2, "poc": 2661.0, "vah": 2664.5, "val": 2657.5},
                    "orderflow": {
                        "session_delta": 520.4,
                        "recent_delta": 94.1,
                        "cvd": 520.4,
                        "big_trades": [{"time": 1735441999000, "price": 2662.8, "qty": 15.0, "side": "buy"}],
                    },
                    "ui": {
                        "workspace": self.workspace,
                        "panels": {"dom": True, "footprint": True, "orderflow": True, "tape": True},
                        "theme": self.theme,
                        "gridlines": False,
                        "allow_ai_edit": client_entry.allow_ai_edit,
                    },
                    "indicators": self.indicators,
                    "ai_objects": self.objects,
                }
                fut = agent_bus._pending_rpcs.pop(req_id, None)
                if fut and not fut.done():
                    fut.set_result({"type": "client.rpc_result", "request_id": req_id, "ok": True, "data": data, "snapshot": snapshot})

    fake_ws = FakeBrowserWebSocket()
    client_entry = BrowserWorkspaceClient(
        client_id="ws-browser-1",
        websocket=fake_ws,  # type: ignore[arg-type]
        allow_ai_edit=True,
        snapshot={
            "symbol": "XAUUSD",
            "tf": "M5",
            "last_price": 2662.75,
            "data_source": "MT5 LIVE",
            "offline": False,
        },
    )
    agent_bus._clients["ws-browser-1"] = client_entry

    ticket = agent_bus.pairing.create_ticket(client_id="ws-browser-1", ttl_sec=300)
    pair_res = await connect_chart(ticket.code)
    assert pair_res["ok"] is True
    assert pair_res["symbol"] == "XAUUSD"

    # 1) Set workspace and theme
    layout_res = await set_workspace_and_theme(
        WorkspaceThemeConfig(workspace="orderflow", theme="midnight", show_footprint=True, gridlines=False)
    )
    assert layout_res["ok"] is True
    assert layout_res["theme"] == "midnight"

    # 2) Draw all 4 object types (hline, zone, anchored_vp, rr_box)
    objs = [
        HLineObjectSpec(id="ai-hl-1", price=2660.0, label="VWAP Pivot"),
        ZoneObjectSpec(id="ai-fvg-1", subtype="fvg", price_high=2658.5, price_low=2656.0, label="M5 Bull FVG"),
        AnchoredVPObjectSpec(id="ai-vp-1", bins=24, label="London AVP"),
        RRBoxObjectSpec(id="ai-rr-1", side="LONG", entry=2658.5, sl=2655.5, r_multiple=3.0),
    ]
    assert objs[3].tp == 2667.5  # auto-computed 3R TP
    draw_res = await draw_objects(objs)
    assert draw_res["drawn_ids"] == ["ai-hl-1", "ai-fvg-1", "ai-vp-1", "ai-rr-1"]

    # 3) Manage built-in indicator + deploy custom indicator with barColors
    ind_res = await manage_indicators(action="add", name="vwap_bands", params={"stdev": 2.0})
    assert "vwap_bands" in ind_res["active_indicators"]

    custom_res = await deploy_custom_indicator(
        name="Delta Surge Bars",
        code="function calculate(bars, params) { return { plots: [], barColors: bars.map(b => ({ time: b.time, color: '#22d3ee' })) }; }",
    )
    assert custom_res["deployed"] is True
    assert custom_res["bar_colors"] == 60

    # 4) Capture chart screenshot -> saves PNG to scratch dir & returns MCP Image + metadata
    snap_out = await capture_chart_screenshot(target="chart")
    assert len(snap_out) == 2
    img_obj, meta = snap_out
    assert meta["ok"] is True
    assert meta["width"] == 1 and meta["height"] == 1
    saved_path = Path(meta["path"])
    assert saved_path.is_file()
    assert saved_path.read_bytes() == base64.b64decode(ONE_PX_PNG_B64)

    # 5) Check get_chart_state reflects AI objects & custom indicator barColors flag
    state = await get_chart_state()
    assert set(state["ai_object_ids"]) == {"ai-hl-1", "ai-fvg-1", "ai-vp-1", "ai-rr-1"}
    assert any(i["name"] == "Delta Surge Bars" and i["has_bar_colors"] for i in state["indicators"])

    # 6) User toggles OFF "Let AI edit chart" -> mutating calls rejected, screenshot/state still allowed!
    client_entry.allow_ai_edit = False
    with pytest.raises(Exception, match="USER_EDIT_LOCKED"):
        await remove_objects("all_ai")

    # Screenshot remains permitted for read-only inspection even when edit is locked
    snap_locked = await capture_chart_screenshot(target="chart")
    assert snap_locked[1]["ok"] is True

    # User unlocks -> remove_objects("all_ai") succeeds
    client_entry.allow_ai_edit = True
    rem_res = await remove_objects("all_ai")
    assert len(rem_res["removed_ids"]) == 4
    assert rem_res["remaining_count"] == 0
