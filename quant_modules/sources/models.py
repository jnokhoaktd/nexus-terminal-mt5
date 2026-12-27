"""Pydantic v2 models mirroring ``API_CONTRACT.md``."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

# --------------------------------------------------------------------------- MT5

class AccountSnapshot(BaseModel):
    login: int = 0
    balance: float = 0.0
    equity: float = 0.0
    profit: float = 0.0


class Candle(BaseModel):
    time: int  # epoch seconds (bar open)
    open: float
    high: float
    low: float
    close: float
    volume: float


class TapePrint(BaseModel):
    time: str  # HH:MM:SS
    price: float
    vol: float
    side: Literal["ASK", "BID", "MID"]


class OrderFlow(BaseModel):
    cvd: float = 0.0
    buy_vol: float = 0.0
    sell_vol: float = 0.0


class Position(BaseModel):
    ticket: int
    symbol: str
    type: Literal["BUY", "SELL"]
    volume: float
    open: float
    sl: float
    tp: float
    profit: float
    source: Literal["AI_BOT", "MANUAL"]


class MT5Tick(BaseModel):
    type: Literal["mt5_tick"] = "mt5_tick"
    mode: Literal["live", "standby"]
    connected: bool
    symbol: str
    ts: int
    bid: float
    ask: float
    spread: float
    account: AccountSnapshot
    candle: Candle | None
    tape: TapePrint | None
    orderflow: OrderFlow
    positions: list[Position] = Field(default_factory=list)


class JournalTrade(BaseModel):
    id: str
    symbol: str
    side: Literal["BUY", "SELL"]
    volume: float
    open_time: int
    close_time: int
    open_price: float
    close_price: float
    pnl: float
    r_multiple: float
    setup: str


class JournalSummary(BaseModel):
    net_pnl: float = 0.0
    win_rate: float = 0.0  # percent, 0-100
    profit_factor: float = 0.0
    max_drawdown: float = 0.0  # account currency, positive number (peak-to-trough)
    expectancy: float = 0.0  # average pnl per trade, account currency
    avg_win: float = 0.0
    avg_loss: float = 0.0  # negative number (average losing trade)
    trades: int = 0


class Journal(BaseModel):
    mode: Literal["live", "mock"]
    ts: int
    starting_balance: float
    trades: list[JournalTrade]
    summary: JournalSummary


# --------------------------------------------------------------------- TradingView

LevelKind = Literal["CALL_WALL", "PUT_WALL", "POC", "SETUP"]


class Level(BaseModel):
    id: str
    symbol: str
    kind: LevelKind
    price: float
    side: Literal["LONG", "SHORT"] | None = None
    note: str = ""
    timeframe: str = ""
    source: Literal["tradingview", "test"] = "tradingview"
    ts: int


class WebhookAck(BaseModel):
    ok: bool = True
    level: Level


class LevelsResponse(BaseModel):
    levels: list[Level]


class TestAlertResponse(BaseModel):
    ok: bool = True
    symbol: str
    anchor_price: float
    levels: list[Level]


# ------------------------------------------------------------------------ Macro

class GlobalMetrics(BaseModel):
    total_market_cap: float = 0.0
    total_volume_24h: float = 0.0
    btc_dominance: float = 0.0
    eth_dominance: float = 0.0
    market_cap_change_24h: float = 0.0
    active_cryptocurrencies: int = 0


class Asset(BaseModel):
    rank: int
    symbol: str
    name: str
    price: float
    market_cap: float
    volume_24h: float
    change_1h: float = 0.0
    change_24h: float = 0.0
    change_7d: float = 0.0


class MarketOverview(BaseModel):
    provider: Literal["coinmarketcap", "coingecko", "binance", "static"]
    cached: bool
    ts: int
    global_: GlobalMetrics = Field(alias="global", serialization_alias="global")
    assets: list[Asset]

    model_config = {"populate_by_name": True}


# --------------------------------------------------------------------- Calendar

class EconomicEvent(BaseModel):
    id: str
    time: int  # epoch seconds
    country: str
    title: str
    impact: Literal["high", "medium", "low", "holiday"]
    forecast: str = ""
    previous: str = ""
    actual: str = ""


class CalendarResponse(BaseModel):
    provider: Literal["forexfactory", "synthetic"]
    ts: int
    events: list[EconomicEvent]
