"""Auto-generated ``/llms.txt`` endpoint for NEXUS MCP Agent Bridge.

Documents the local MCP endpoint, 8-character pairing workflow, concise tool
schemas, sandboxed custom JS indicator contract (with native ``barColors`` for
Delta Heatmap coloring), strict non-execution guarantee, and mandatory visual
self-verification loop.
"""

from __future__ import annotations

import json
from typing import Any

from .schemas import (
    AnchoredVPObjectSpec,
    HLineObjectSpec,
    RRBoxObjectSpec,
    WorkspaceThemeConfig,
    ZoneObjectSpec,
)


def _compact_schema(model_cls: Any) -> str:
    schema = model_cls.model_json_schema()
    props = schema.get("properties", {})
    req = set(schema.get("required", []))
    fields = []
    for k, v in props.items():
        typ = v.get("type") or ("enum" if "enum" in v else "any")
        if "enum" in v:
            typ = "|".join(repr(x) for x in v["enum"])
        mark = "*" if k in req else "?"
        fields.append(f"{k}{mark}: {typ}")
    return "{ " + ", ".join(fields) + " }"


def render_llms_txt(base_url: str, tool_Catalog: list[dict[str, Any]] | None = None) -> str:
    """Renders a concise, high-signal ``/llms.txt`` guide for AI coding & trading co-pilots."""
    root = base_url.rstrip("/")
    mcp_url = f"{root}/mcp"
    ws_url = root.replace("https://", "wss://").replace("http://", "ws://") + "/ws/agent-bridge"

    tool_lines: list[str] = []
    if tool_Catalog:
        for t in tool_Catalog:
            params_str = json.dumps(t.get("parameters", {}), separators=(",", ":"))
            tool_lines.append(f"- `{t['name']}`: {t['description']}\n  Schema: `{params_str}`")
    else:
        tool_lines = [
            "- `connect_chart(pairing_code)` — Bind this MCP session to the active browser workspace.",
            "- `get_chart_state()` — Live symbol, tf, last_price, data_source badge, session levels (High/Low/VWAP/POC/VAH/VAL), orderflow delta/big_trades, active UI/indicators, and AI object IDs.",
            "- `set_workspace_and_theme(config)` — Switch workspace tabs, toggle Smart DOM / Footprint / Order Flow panels, and update theme/gridlines.",
            "- `draw_objects(objects)` — Draw horizontal levels (`hline`), FVG/Demand/Supply zones (`zone`), anchored Volume Profiles (`anchored_vp`), and Long/Short R:R position boxes (`rr_box`).",
            "- `remove_objects(target)` — Remove specific drawing IDs (`[\"ai-hl-...\"]`) or `\"all_ai\"`.",
            "- `manage_indicators(action, name, params)` — Add/update/remove/clear built-in indicators (`vwap_bands`, `ema_ribbon`, `supertrend`, `delta_heatmap`, `session_vp`).",
            "- `deploy_custom_indicator(name, code, params)` — Deploy a sandboxed custom JS indicator with `plots`, `markers`, `boxes`, `hlines`, and native `barColors`.",
            "- `capture_chart_screenshot(target=\"chart\")` — Capture live PNG (`\"chart\"` | `\"dom\"` | `\"workspace\"`), saved to scratch disk & returned inline as an MCP Image.",
        ]

    tools_block = "\n".join(tool_lines)

    return f"""# NEXUS Terminal // MCP Agent Bridge & Visual Self-Verification

> Strictly non-executing visual co-pilot bridge for NEXUS Quant Terminal (MT5 + 4-Source Live Data Hub).
> Trade execution (`mt5.order_send`) is NEVER exposed to MCP. All prices come from verified live feeds with an explicit `data_source` badge.

## 1. Endpoints & Pairing Workflow
- **MCP Streamable HTTP Endpoint**: `{mcp_url}`
- **Agent Guide (`llms.txt`)**: `{root}/llms.txt`
- **Browser Command Bus WS**: `{ws_url}`

### Pairing Steps
1. Ask the user to click **"Connect agent"** in the NEXUS top status bar and share the 8-character pairing code (valid for 5 minutes).
2. Call `connect_chart(pairing_code="XXXXXXXX")`.
3. Call `get_chart_state()` to inspect the live `symbol`, `tf`, `last_price`, `data_source` (`MT5 LIVE`, `BINANCE LIVE`, `PAXG 24/7`, `YAHOO LIVE`, etc.), `levels` (`high`, `low`, `vwap`, `poc`, `vah`, `val`), and `orderflow` (`session_delta`, `recent_delta`, `big_trades`).
4. Respect user control: if `ui.allow_ai_edit` is `false`, mutating tools return `USER_EDIT_LOCKED` until the user enables **"Let AI edit chart"**.

## 2. MCP Tools
{tools_block}

## 3. Compact Object & Config Shapes
- `WorkspaceThemeConfig`: `{_compact_schema(WorkspaceThemeConfig)}`
- `hline`: `{_compact_schema(HLineObjectSpec)}`
- `zone` (FVG / Demand / Supply): `{_compact_schema(ZoneObjectSpec)}`
- `anchored_vp` (Anchored Volume Profile): `{_compact_schema(AnchoredVPObjectSpec)}`
- `rr_box` (Long / Short R:R Position Box): `{_compact_schema(RRBoxObjectSpec)}`

## 4. Custom Indicator Sandbox Contract (`deploy_custom_indicator`)
Code executes inside an isolated browser Web Worker (no DOM, no `fetch`/`WebSocket`/`eval`, 250ms watchdog).
Define `function calculate(bars, params)` where each item in `bars` has:
`{{ time, open, high, low, close, volume, delta, bidVol, askVol, pocPrice }}` (`time` in UTC epoch seconds).

### Return Contract (with native `barColors` for Delta Heatmap coloring)
```javascript
function calculate(bars, params) {{
  const maxDelta = Math.max(1, ...bars.map((b) => Math.abs(b.delta || 0)));
  return {{
    plots: [
      {{ name: "VWAP", color: "#38bdf8", width: 2, data: bars.map((b) => ({{ time: b.time, value: b.close }})) }}
    ],
    markers: [
      // {{ time, position: "belowBar" | "aboveBar", shape: "arrowUp" | "arrowDown" | "circle", color: "#34d399", text: "ABS" }}
    ],
    boxes: [
      // {{ t1, t2, high, low, color: "rgba(56,189,248,0.14)", borderColor: "#38bdf8", label: "IMB" }}
    ],
    hlines: [
      // {{ price: 2655.0, color: "#f5a623", style: "dashed", label: "Key Level" }}
    ],
    barColors: bars.map((b) => {{
      const intensity = Math.min(1, Math.abs(b.delta || 0) / maxDelta);
      const hot = (b.delta || 0) >= 0
        ? `rgba(52, 211, 153, ${{(0.35 + intensity * 0.65).toFixed(2)}})`
        : `rgba(248, 113, 113, ${{(0.35 + intensity * 0.65).toFixed(2)}})`;
      return {{ time: b.time, color: hot, wickColor: hot, borderColor: hot }};
    }})
  }};
}}
```

## 5. Mandatory Visual Self-Verification Loop
Whenever you draw objects, switch layout/themes, or deploy/modify an indicator, you MUST execute this closed loop:
1. **Edit**: Apply `draw_objects`, `set_workspace_and_theme`, `manage_indicators`, or `deploy_custom_indicator`.
2. **Screenshot**: Immediately call `capture_chart_screenshot(target="chart")` (or `"workspace"` when verifying DOM + Chart together).
3. **Inspect**: Visually inspect the returned PNG image (or scratch file path) to check price-scale alignment, label overlap, R:R box geometry, and `barColors` contrast against the active theme.
4. **Fix**: If any level is off-scale, cluttered, or miscolored, call `remove_objects` / `deploy_custom_indicator` to refine and re-capture before reporting completion.
"""
