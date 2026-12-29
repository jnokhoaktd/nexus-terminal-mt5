"""Official Python MCP SDK (``MCPServer`` / ``FastMCP``) integration for NEXUS Terminal.

Strictly non-executing by design:
- Exposes 8 chart intelligence, layout, drawing, indicator sandbox, and visual
  self-verification tools over Streamable HTTP at ``/mcp``.
- Serves pairing REST endpoints (``/api/agent/pair``, ``/api/agent/status``),
  WebSocket command bus (``/ws/agent-bridge``), and auto-generated ``/llms.txt``.
- Zero imports of ``mt5.order_send`` or any order-execution module.
"""

from __future__ import annotations

import contextlib
from collections.abc import AsyncIterator
from typing import Any, Literal

from fastapi import APIRouter, FastAPI, Request, WebSocket
from fastapi.responses import PlainTextResponse
from starlette.routing import Route

try:
    # Official MCP Python SDK v2+
    from mcp.server.mcpserver import Context, Image, MCPServer
    from mcp.server.mcpserver.exceptions import ToolError
    from mcp.server.transport_security import TransportSecuritySettings
except ImportError:  # pragma: no cover - fallback for mcp v1
    from mcp.server.fastmcp import Context, FastMCP as MCPServer, Image  # type: ignore[assignment,no-redef]
    from mcp.server.fastmcp.exceptions import ToolError  # type: ignore[no-redef]
    from mcp.server.transport_security import TransportSecuritySettings

from .llms_txt import render_llms_txt
from .pairing import normalize_pairing_code
from .sandbox_validator import validate_custom_indicator_code
from .schemas import (
    DrawObjectSpec,
    IndicatorAction,
    PairGenerateRequest,
    PairGenerateResponse,
    ScreenshotTarget,
    WorkspaceThemeConfig,
)
from .ws_bus import AgentCommandBus

BUILTIN_INDICATORS: set[str] = {
    "vwap_bands",
    "ema_ribbon",
    "supertrend",
    "delta_heatmap",
    "session_vp",
}

agent_bus = AgentCommandBus()

mcp_server = MCPServer(
    name="nexus-terminal-mcp",
    instructions=(
        "Non-executing visual quant co-pilot for NEXUS Terminal. "
        "Pair via connect_chart(pairing_code), read live prices via get_chart_state(), "
        "and ALWAYS run capture_chart_screenshot() after drawing or deploying custom indicators."
    ),
)


def _extract_mcp_session_id(ctx: Context | None) -> str:  # type: ignore[type-arg]
    if ctx is not None:
        with contextlib.suppress(Exception):
            req = ctx.request_context.request
            if req is not None and hasattr(req, "headers"):
                sid = req.headers.get("mcp-session-id")
                if sid:
                    return str(sid)
    return "local-default-session"


# ---------------------------------------------------------------------------
# 8 Strictly Non-Executing MCP Tools
# ---------------------------------------------------------------------------


@mcp_server.tool(
    name="connect_chart",
    description="Bind this MCP agent session to the active NEXUS browser workspace using the 8-char pairing code.",
)
async def connect_chart(pairing_code: str, ctx: Context | None = None) -> dict[str, Any]:  # type: ignore[type-arg]
    sid = _extract_mcp_session_id(ctx)
    active_ids = agent_bus.active_client_ids
    fallback_cid = active_ids[-1] if active_ids else None
    try:
        ticket, client_id = agent_bus.pairing.bind_mcp_session(
            pairing_code,
            mcp_session_id=sid,
            fallback_active_client_id=fallback_cid,
        )
        await agent_bus.notify_paired(client_id, mcp_session_id=sid, code=ticket.code)
        state = await agent_bus.get_verified_chart_state(sid)
    except (PermissionError, ValueError, RuntimeError, TimeoutError) as exc:
        raise ToolError(str(exc)) from exc
    return {
        "ok": True,
        "session_id": sid,
        "paired_code": normalize_pairing_code(pairing_code),
        "client_connected": client_id is not None,
        "symbol": state.symbol,
        "tf": state.tf,
        "data_source": state.data_source,
        "workspace": state.ui.workspace,
        "allow_ai_edit": state.ui.allow_ai_edit,
    }


@mcp_server.tool(
    name="get_chart_state",
    description=(
        "Return compact live chart JSON: symbol, timeframe, verified live last_price & data_source badge, "
        "session levels (High/Low/VWAP/POC/VAH/VAL), orderflow delta/big_trades, UI state, indicators, and AI object IDs."
    ),
)
async def get_chart_state(ctx: Context | None = None) -> dict[str, Any]:  # type: ignore[type-arg]
    sid = _extract_mcp_session_id(ctx)
    try:
        state = await agent_bus.get_verified_chart_state(sid)
    except (PermissionError, ValueError, RuntimeError, TimeoutError) as exc:
        raise ToolError(str(exc)) from exc
    return state.model_dump(exclude_none=True)


@mcp_server.tool(
    name="set_workspace_and_theme",
    description=(
        "Switch workspace tabs, change active symbol/timeframe, toggle Smart DOM / Footprint / Order Flow / Tape panels, "
        "and update chart theme ('obsidian' | 'midnight' | 'high_contrast') or gridlines."
    ),
)
async def set_workspace_and_theme(
    config: WorkspaceThemeConfig,
    ctx: Context | None = None,  # type: ignore[type-arg]
) -> dict[str, Any]:
    sid = _extract_mcp_session_id(ctx)
    updates = config.model_dump(exclude_none=True)
    if not updates:
        raise ToolError("Provide at least one field in `config`.")
    try:
        res = await agent_bus.dispatch_rpc(
            sid,
            "set_layout",
            updates,
            require_edit_permission=True,
        )
    except (PermissionError, ValueError, RuntimeError, TimeoutError) as exc:
        raise ToolError(str(exc)) from exc
    return {"ok": True, "applied": updates, **res}


@mcp_server.tool(
    name="draw_objects",
    description=(
        "Draw non-executing chart objects with unique IDs: horizontal levels ('hline'), "
        "FVG/Demand/Supply zones ('zone'), anchored Volume Profiles ('anchored_vp'), "
        "and Long/Short R:R position boxes ('rr_box' with entry, sl, tp, r_multiple, label)."
    ),
)
async def draw_objects(
    objects: list[DrawObjectSpec],
    ctx: Context | None = None,  # type: ignore[type-arg]
) -> dict[str, Any]:
    if not objects:
        raise ToolError("`objects` list cannot be empty.")
    if len(objects) > 32:
        raise ToolError("Maximum 32 objects per `draw_objects` call.")
    sid = _extract_mcp_session_id(ctx)
    serialized = [obj.model_dump() for obj in objects]
    try:
        res = await agent_bus.dispatch_rpc(
            sid,
            "draw_objects",
            {"objects": serialized},
            require_edit_permission=True,
        )
    except (PermissionError, ValueError, RuntimeError, TimeoutError) as exc:
        raise ToolError(str(exc)) from exc
    return {
        "ok": True,
        "drawn_ids": [o["id"] for o in serialized],
        **res,
    }


@mcp_server.tool(
    name="remove_objects",
    description="Remove specific AI-drawn object IDs (list of strings) or pass 'all_ai' to clear all AI drawings.",
)
async def remove_objects(
    ids: list[str] | Literal["all_ai"],
    ctx: Context | None = None,  # type: ignore[type-arg]
) -> dict[str, Any]:
    sid = _extract_mcp_session_id(ctx)
    try:
        res = await agent_bus.dispatch_rpc(
            sid,
            "remove_objects",
            {"target": ids},
            require_edit_permission=True,
        )
    except (PermissionError, ValueError, RuntimeError, TimeoutError) as exc:
        raise ToolError(str(exc)) from exc
    return {"ok": True, **res}


@mcp_server.tool(
    name="manage_indicators",
    description=(
        "Add, update, remove, or clear built-in indicators ('vwap_bands', 'ema_ribbon', "
        "'supertrend', 'delta_heatmap', 'session_vp') or remove an active custom indicator."
    ),
)
async def manage_indicators(
    action: IndicatorAction,
    name: str = "",
    params: dict[str, Any] | None = None,
    ctx: Context | None = None,  # type: ignore[type-arg]
) -> dict[str, Any]:
    clean_name = name.strip()
    if action != "clear" and not clean_name:
        raise ToolError("`name` is required unless `action == 'clear'`.")
    if action in ("add", "update") and clean_name.lower() not in BUILTIN_INDICATORS:
        raise ToolError(
            f"Unknown built-in indicator '{clean_name}'. Supported built-ins: {sorted(BUILTIN_INDICATORS)}. "
            "Use `deploy_custom_indicator` for custom JS indicators."
        )
    sid = _extract_mcp_session_id(ctx)
    try:
        res = await agent_bus.dispatch_rpc(
            sid,
            "manage_indicators",
            {"action": action, "name": clean_name.lower() if clean_name else "", "params": params or {}},
            require_edit_permission=True,
        )
    except (PermissionError, ValueError, RuntimeError, TimeoutError) as exc:
        raise ToolError(str(exc)) from exc
    return {"ok": True, "action": action, "name": clean_name, **res}


@mcp_server.tool(
    name="deploy_custom_indicator",
    description=(
        "Deploy a sandboxed custom JS indicator defining `calculate(bars, params)` returning "
        "`{ plots, markers, boxes, hlines, barColors }` (including native `barColors` for Delta Heatmap candles)."
    ),
)
async def deploy_custom_indicator(
    name: str,
    code: str,
    params: dict[str, Any] | None = None,
    ctx: Context | None = None,  # type: ignore[type-arg]
) -> dict[str, Any]:
    try:
        validated_code = validate_custom_indicator_code(name, code)
        sid = _extract_mcp_session_id(ctx)
        res = await agent_bus.dispatch_rpc(
            sid,
            "deploy_custom_indicator",
            {"name": name.strip(), "code": validated_code, "params": params or {}},
            require_edit_permission=True,
            timeout=10.0,
        )
    except (PermissionError, ValueError, RuntimeError, TimeoutError) as exc:
        raise ToolError(str(exc)) from exc
    return {"ok": True, "name": name.strip(), **res}


@mcp_server.tool(
    name="capture_chart_screenshot",
    description=(
        "Capture the live chart ('chart'), L2 DOM & Tape ('dom'), or combined view ('workspace') as PNG, "
        "save to a local scratch path, and return both the inline PNG image and file path for visual self-verification."
    ),
)
async def capture_chart_screenshot(
    target: ScreenshotTarget = "chart",
    ctx: Context | None = None,  # type: ignore[type-arg]
) -> list[Any]:
    sid = _extract_mcp_session_id(ctx)
    try:
        saved = await agent_bus.capture_screenshot(sid, target=target)
    except (PermissionError, ValueError, RuntimeError, TimeoutError) as exc:
        raise ToolError(str(exc)) from exc
    meta = {
        "ok": True,
        "target": saved.target,
        "symbol": saved.symbol,
        "width": saved.width,
        "height": saved.height,
        "captured_at_ms": saved.captured_at_ms,
        "path": str(saved.path),
    }
    return [Image(data=saved.png_bytes, format="png"), meta]


# ---------------------------------------------------------------------------
# Re-entrant ASGI Proxy + FastAPI Routers (/api/agent/*, /ws/agent-bridge, /llms.txt)
# ---------------------------------------------------------------------------


class ReentrantMCPASGIProxy:
    """Allows FastAPI lifespan (and pytest TestClient) to start/stop MCP Streamable HTTP cleanly multiple times."""

    def __init__(self, server: MCPServer) -> None:
        self.server = server
        self.current_app: Any = None
        self.transport_security = TransportSecuritySettings(
            enable_dns_rebinding_protection=True,
            allowed_hosts=["127.0.0.1:*", "localhost:*", "[::1]:*", "testserver"],
        )

    @contextlib.asynccontextmanager
    async def lifespan(self) -> AsyncIterator[None]:
        self.server._session_manager = None
        app_inst = self.server.streamable_http_app(
            streamable_http_path="/mcp",
            json_response=True,
            stateless_http=False,
            transport_security=self.transport_security,
        )
        self.current_app = app_inst
        try:
            async with app_inst.router.lifespan_context(app_inst):
                yield
        finally:
            self.current_app = None

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if self.current_app is None:
            raise RuntimeError("MCP Streamable HTTP session manager is not running.")
        await self.current_app(scope, receive, send)


mcp_asgi_proxy = ReentrantMCPASGIProxy(mcp_server)
agent_http_router = APIRouter(tags=["MCP Agent Bridge"])
agent_ws_router = APIRouter(tags=["MCP Agent Bridge WS"])


@agent_http_router.post("/api/agent/pair", response_model=PairGenerateResponse)
async def api_generate_agent_pairing_code(
    request: Request,
    body: PairGenerateRequest | None = None,
) -> PairGenerateResponse:
    req_body = body or PairGenerateRequest()
    active_ids = agent_bus.active_client_ids
    client_id = req_body.client_id if (req_body.client_id in active_ids) else (active_ids[-1] if active_ids else req_body.client_id)
    ticket = agent_bus.pairing.create_ticket(client_id=client_id, ttl_sec=req_body.ttl_sec)
    base = str(request.base_url).rstrip("/")
    return PairGenerateResponse(
        pairing_code=ticket.code,
        expires_at_ms=ticket.expires_at_ms,
        ttl_sec=ticket.ttl_sec,
        mcp_url=f"{base}/mcp",
        llms_txt_url=f"{base}/llms.txt",
        client_bound=bool(ticket.client_id and ticket.client_id in active_ids),
    )


@agent_http_router.get("/api/agent/status")
async def api_agent_bridge_status(request: Request) -> dict[str, Any]:
    base = str(request.base_url).rstrip("/")
    summary = agent_bus.pairing.status_summary(agent_bus.active_client_ids)
    return {
        "status": "ready",
        "non_executing": True,
        "mcp_url": f"{base}/mcp",
        "llms_txt_url": f"{base}/llms.txt",
        **summary,
    }


@agent_http_router.get("/llms.txt", response_class=PlainTextResponse)
async def serve_llms_txt(request: Request) -> PlainTextResponse:
    base = str(request.base_url).rstrip("/")
    tools = await mcp_server.list_tools()
    catalog = [
        {
            "name": t.name,
            "description": t.description or "",
            "parameters": getattr(t, "input_schema", None) or getattr(t, "inputSchema", {}),
        }
        for t in tools
    ]
    content = render_llms_txt(base_url=base, tool_Catalog=catalog)
    return PlainTextResponse(content=content, media_type="text/plain; charset=utf-8")


@agent_ws_router.websocket("/ws/agent-bridge")
async def ws_agent_bridge_endpoint(websocket: WebSocket) -> None:
    await agent_bus.serve_ws(websocket)


def mount_mcp_server(app: FastAPI) -> None:
    """Attaches ``/api/agent/*``, ``/llms.txt``, ``/ws/agent-bridge``, and Streamable HTTP ``/mcp`` onto FastAPI."""
    app.include_router(agent_http_router)
    app.include_router(agent_ws_router)
    app.router.routes.append(
        Route("/mcp", endpoint=mcp_asgi_proxy, methods=["GET", "POST", "DELETE"])
    )
