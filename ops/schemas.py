"""Pydantic v2 schemas and token-budget helpers for the Nexus Ops & Growth OS."""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field

REPO_ROOT = Path(__file__).resolve().parent.parent
OPS_DIR = REPO_ROOT / "ops"
STATE_DIR = OPS_DIR / "state"
QUEUE_DIR = OPS_DIR / "queue"
REPORTS_DIR = OPS_DIR / "reports"
CONFIG_DIR = OPS_DIR / "config"

SNAPSHOT_PATH = STATE_DIR / "trade_snapshot.json"
WINNING_PATTERNS_PATH = STATE_DIR / "winning_patterns.json"
EVENTS_PATH = STATE_DIR / "events.jsonl"
MORNING_DIGEST_PATH = REPORTS_DIR / "morning_digest.md"

MAX_SNAPSHOT_TOKENS = 800
MAX_DIGEST_LINES = 15

STANDARD_DISCLAIMER_VI = (
    "Miễn trừ trách nhiệm tài chính: Nội dung trên dựa trên dữ liệu thị trường theo thời gian thực "
    "chỉ nhằm mục đích thông tin và phân tích kỹ thuật, không phải lời khuyên đầu tư tài chính. "
    "Giao dịch CFD/Futures/Crypto tiềm ẩn rủi ro thua lỗ cao."
)

DISCLAIMER_MARKERS: tuple[str, ...] = (
    "miễn trừ trách nhiệm",
    "không phải lời khuyên đầu tư",
    "not financial advice",
    "financial disclaimer",
)

FeedStatus = Literal["LIVE", "MARKET_CLOSED", "STANDBY", "ERROR"]
QueueStatus = Literal["pending", "approved", "dispatched", "rejected"]
QueueKind = Literal[
    "market_post",
    "video_script",
    "newsletter",
    "community_alert",
    "seo_release",
    "deploy_patch",
    "weekly_plan",
]
EventType = Literal["page_view", "signup", "ib_click", "frontend_error", "api_error"]


def estimate_tokens(text: str) -> int:
    """Conservative token estimator (~3.5 chars/token for mixed EN/VI/JSON)."""
    if not text:
        return 0
    return math.ceil(len(text) / 3.5)


def has_valid_disclaimer(text: str) -> bool:
    low = (text or "").lower()
    return any(marker in low for marker in DISCLAIMER_MARKERS)


class FeedHealth(BaseModel):
    name: str
    status: FeedStatus
    latency_ms: int | None = None
    live_publishable: bool = False
    detail: str = ""


class LiveMover(BaseModel):
    symbol: str
    price: float
    chg_24h: float
    source: Literal["binance_live", "mt5_live", "coinmarketcap", "coingecko"]


class Metrics24h(BaseModel):
    active_users: int = 0
    new_signups: int = 0
    ib_clicks: int = 0
    page_views: int = 0
    frontend_errors: int = 0
    api_errors: int = 0


class QueueCounts(BaseModel):
    pending: int = 0
    approved: int = 0
    dispatched: int = 0
    rejected: int = 0


class TradeSnapshot(BaseModel):
    ts_utc: str
    vn_time: str
    overall: Literal["OK", "DEGRADED", "MARKET_CLOSED_OK", "ERROR"]
    tradfi_market_closed: bool
    feeds: list[FeedHealth] = Field(default_factory=list)
    live_movers: list[LiveMover] = Field(default_factory=list)
    metrics_24h: Metrics24h = Field(default_factory=Metrics24h)
    top_errors: list[str] = Field(default_factory=list)
    queue: QueueCounts = Field(default_factory=QueueCounts)
    token_est: int = 0


class OpsEvent(BaseModel):
    ts: int = 0  # epoch seconds
    event_type: EventType
    user_id: str = "anon"
    source: str = "local"
    slug: str = ""
    campaign: str = ""
    detail: str = ""


class WinningPattern(BaseModel):
    rank: int
    topic: str
    format: str
    channel: str
    signups: int = 0
    ib_clicks: int = 0
    page_views: int = 0
    score: float = 0.0
    sample_hook: str = ""


class WinningPatternsState(BaseModel):
    updated_utc: str
    window_days: int = 7
    top_patterns: list[WinningPattern] = Field(default_factory=list)
    recommended_next_hooks: list[str] = Field(default_factory=list)
    avoid_topics: list[str] = Field(default_factory=list)


class QueueItem(BaseModel):
    id: str
    created_utc: str
    kind: QueueKind
    channel: str
    status: QueueStatus = "pending"
    title: str
    subject: str = ""
    body: str
    symbols: list[str] = Field(default_factory=list)
    data_sources: list[str] = Field(default_factory=list)
    has_disclaimer: bool = False
    campaign: str = ""
    metadata: dict[str, Any] = Field(default_factory=dict)
    approved_utc: str | None = None
    dispatched_utc: str | None = None
    rejected_reason: str | None = None


class FilterItem(BaseModel):
    id: str
    text: str
    source: str = "unknown"


class FilterDecision(BaseModel):
    id: str
    category: Literal[
        "macro_high_impact",
        "market_noise",
        "ib_inquiry",
        "signal_question",
        "bug_report",
        "feature_request",
        "spam",
    ]
    keep: bool
    priority: Literal["high", "medium", "low"]
    reason: str
    engine: Literal["ollama", "rule_fallback"]
