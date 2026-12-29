"""Concise, token-frugal Pydantic v2 schemas for NEXUS MCP Agent Bridge.

Strictly non-executing: covers workspace pairing, live chart telemetry,
UI/theme layout controls, chart drawings, indicator management, sandboxed
custom JS indicators (with native ``barColors``), and PNG screenshot capture.
"""

from __future__ import annotations

import uuid
from typing import Annotated, Any, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

WorkspaceId = Literal["overview", "orbit", "orderflow", "liqmap", "macro", "journal"]
TimeframeId = Literal["M1", "M5", "M15", "H1", "H4", "D1"]
ChartThemeId = Literal["obsidian", "midnight", "high_contrast"]
LineStyleId = Literal["solid", "dashed", "dotted"]
ScreenshotTarget = Literal["chart", "dom", "workspace"]
IndicatorAction = Literal["add", "update", "remove", "clear"]


def _short_uid(prefix: str) -> str:
    return f"ai-{prefix}-{uuid.uuid4().hex[:6]}"


# ---------------------------------------------------------------------------
# Workspace & Theme Control
# ---------------------------------------------------------------------------


class WorkspaceThemeConfig(BaseModel):
    """Compact UI layout, workspace, panel, and chart theme configuration."""

    model_config = ConfigDict(extra="forbid")

    workspace: WorkspaceId | None = Field(default=None, description="Target workspace tab")
    symbol: str | None = Field(default=None, min_length=2, max_length=20, description="Active symbol e.g. XAUUSD, BTCUSDT")
    tf: TimeframeId | None = Field(default=None, description="Chart timeframe")
    show_dom: bool | None = Field(default=None, description="Toggle Smart DOM L2 panel")
    show_footprint: bool | None = Field(default=None, description="Toggle Footprint cluster zoom mode")
    show_orderflow: bool | None = Field(default=None, description="Switch to Order Flow canvas vs TV embed")
    show_tape: bool | None = Field(default=None, description="Toggle Time & Sales tape sub-panel")
    show_bubbles: bool | None = Field(default=None, description="Toggle volume bubbles overlay")
    theme: ChartThemeId | None = Field(default=None, description="Chart color theme")
    gridlines: bool | None = Field(default=None, description="Show or hide chart price gridlines")

    @field_validator("symbol")
    @classmethod
    def _clean_symbol(cls, v: str | None) -> str | None:
        return v.strip().upper() if v else None


# ---------------------------------------------------------------------------
# AI Drawing Object Specifications (Discriminated Union on ``type``)
# ---------------------------------------------------------------------------


class HLineObjectSpec(BaseModel):
    """Horizontal price level line."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(default_factory=lambda: _short_uid("hl"), min_length=1, max_length=48)
    type: Literal["hline"] = "hline"
    price: float = Field(..., gt=0, description="Exact price level")
    label: str = Field(default="", max_length=64)
    color: str = Field(default="#38bdf8", max_length=32)
    style: LineStyleId = Field(default="dashed")
    width: int = Field(default=1, ge=1, le=4)


class ZoneObjectSpec(BaseModel):
    """FVG, Demand, or Supply price zone rectangle."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(default_factory=lambda: _short_uid("zn"), min_length=1, max_length=48)
    type: Literal["zone"] = "zone"
    subtype: Literal["fvg", "demand", "supply"] = Field(default="fvg")
    price_high: float = Field(..., gt=0, description="Upper zone price")
    price_low: float = Field(..., gt=0, description="Lower zone price")
    t_start: int | None = Field(default=None, ge=0, description="Optional anchor start epoch sec")
    t_end: int | None = Field(default=None, ge=0, description="Optional end epoch sec (null = extend right)")
    label: str = Field(default="", max_length=64)
    color: str | None = Field(default=None, max_length=32)

    @model_validator(mode="after")
    def _order_bounds(self) -> "ZoneObjectSpec":
        if self.price_high < self.price_low:
            self.price_high, self.price_low = self.price_low, self.price_high
        if self.price_high == self.price_low:
            raise ValueError("zone price_high and price_low must differ")
        return self


class AnchoredVPObjectSpec(BaseModel):
    """Anchored Volume Profile histogram with POC, VAH, and VAL."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(default_factory=lambda: _short_uid("vp"), min_length=1, max_length=48)
    type: Literal["anchored_vp"] = "anchored_vp"
    t_start: int | None = Field(default=None, ge=0, description="Start epoch sec (null = visible range start)")
    t_end: int | None = Field(default=None, ge=0, description="End epoch sec (null = latest bar)")
    bins: int = Field(default=20, ge=8, le=48, description="Number of price histogram buckets")
    show_poc: bool = Field(default=True)
    show_va: bool = Field(default=True, description="Show 70% Value Area High/Low")
    label: str = Field(default="AVP", max_length=48)
    color: str = Field(default="#38bdf8", max_length=32)


class RRBoxObjectSpec(BaseModel):
    """Visual Long/Short Risk:Reward position planning box (non-executing)."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(default_factory=lambda: _short_uid("rr"), min_length=1, max_length=48)
    type: Literal["rr_box"] = "rr_box"
    side: Literal["LONG", "SHORT"]
    entry: float = Field(..., gt=0)
    sl: float = Field(..., gt=0)
    tp: float | None = Field(default=None, gt=0, description="Take-profit price (computed from r_multiple if omitted)")
    r_multiple: float | None = Field(default=None, gt=0, le=50, description="R-multiple (computed from tp if omitted)")
    t_start: int | None = Field(default=None, ge=0)
    t_end: int | None = Field(default=None, ge=0)
    label: str = Field(default="", max_length=64)

    @model_validator(mode="after")
    def _validate_rr_geometry(self) -> "RRBoxObjectSpec":
        risk = abs(self.entry - self.sl)
        if risk <= 0:
            raise ValueError("entry and sl cannot be equal")
        if self.side == "LONG" and self.sl >= self.entry:
            raise ValueError("LONG rr_box requires sl < entry")
        if self.side == "SHORT" and self.sl <= self.entry:
            raise ValueError("SHORT rr_box requires sl > entry")

        if self.tp is None and self.r_multiple is None:
            self.r_multiple = 2.5

        if self.tp is None and self.r_multiple is not None:
            self.tp = (
                self.entry + risk * self.r_multiple
                if self.side == "LONG"
                else self.entry - risk * self.r_multiple
            )
            if self.tp <= 0:
                raise ValueError("Computed tp must be > 0")

        assert self.tp is not None
        if self.side == "LONG" and self.tp <= self.entry:
            raise ValueError("LONG rr_box requires tp > entry")
        if self.side == "SHORT" and self.tp >= self.entry:
            raise ValueError("SHORT rr_box requires tp < entry")

        self.r_multiple = round(abs(self.tp - self.entry) / risk, 2)
        if not self.label:
            self.label = f"{self.side} {self.r_multiple}R"
        return self


DrawObjectSpec = Annotated[
    Union[HLineObjectSpec, ZoneObjectSpec, AnchoredVPObjectSpec, RRBoxObjectSpec],
    Field(discriminator="type"),
]


# ---------------------------------------------------------------------------
# Telemetry & Chart State Snapshot Models
# ---------------------------------------------------------------------------


class SessionLevelsSummary(BaseModel):
    model_config = ConfigDict(extra="ignore")

    high: float = 0.0
    low: float = 0.0
    vwap: float = 0.0
    poc: float = 0.0
    vah: float = 0.0
    val: float = 0.0


class BigTradePrint(BaseModel):
    model_config = ConfigDict(extra="ignore")

    time: int
    price: float
    qty: float
    side: Literal["buy", "sell"]


class OrderFlowSummary(BaseModel):
    model_config = ConfigDict(extra="ignore")

    session_delta: float = 0.0
    recent_delta: float = 0.0
    cvd: float = 0.0
    bought_vol: float = 0.0
    sold_vol: float = 0.0
    big_trades: list[BigTradePrint] = Field(default_factory=list)


class ChartUiSummary(BaseModel):
    model_config = ConfigDict(extra="ignore")

    workspace: WorkspaceId = "orderflow"
    panels: dict[str, bool] = Field(
        default_factory=lambda: {"dom": True, "footprint": False, "orderflow": True, "tape": True}
    )
    theme: ChartThemeId = "obsidian"
    gridlines: bool = True
    allow_ai_edit: bool = True


class ActiveIndicatorSummary(BaseModel):
    model_config = ConfigDict(extra="ignore")

    name: str
    kind: Literal["builtin", "custom"] = "builtin"
    enabled: bool = True
    params: dict[str, Any] = Field(default_factory=dict)
    has_bar_colors: bool = False
    last_error: str | None = None


class AiObjectSummary(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    type: Literal["hline", "zone", "anchored_vp", "rr_box"]
    label: str = ""
    visible: bool = True
    origin: Literal["ai", "user"] = "ai"
    meta: dict[str, Any] = Field(default_factory=dict)


class ChartStatePayload(BaseModel):
    """Token-frugal live chart state returned by ``get_chart_state()``."""

    model_config = ConfigDict(extra="ignore")

    paired: bool = True
    symbol: str
    tf: TimeframeId = "M1"
    last_price: float | None = None
    bid: float | None = None
    ask: float | None = None
    spread: float | None = None
    data_source: str
    offline: bool = False
    quote_ts: int = 0
    levels: SessionLevelsSummary = Field(default_factory=SessionLevelsSummary)
    orderflow: OrderFlowSummary = Field(default_factory=OrderFlowSummary)
    ui: ChartUiSummary = Field(default_factory=ChartUiSummary)
    indicators: list[ActiveIndicatorSummary] = Field(default_factory=list)
    ai_object_ids: list[str] = Field(default_factory=list)
    ai_objects: list[AiObjectSummary] = Field(default_factory=list)


class PairGenerateRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    client_id: str | None = Field(default=None, max_length=64)
    ttl_sec: int = Field(default=300, ge=60, le=1800)


class PairGenerateResponse(BaseModel):
    pairing_code: str
    expires_at_ms: int
    ttl_sec: int
    mcp_url: str
    llms_txt_url: str
    client_bound: bool
