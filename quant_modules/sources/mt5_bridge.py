"""MetaTrader 5 bridge with a deterministic synthetic fallback ("standby" mode).

The legacy backend (repo-root ``main.py``) imports ``MetaTrader5`` at module import
time and therefore only runs on Windows with the terminal open. This bridge imports
it *optionally* and degrades to a seeded random walk whenever the package is missing
or ``mt5.initialize()`` fails, so the web terminal always has a live-looking feed.

The live-mode logic mirrors the legacy code exactly:
* ``ensure_mt5`` / ``resolve_symbol`` symbol resolution,
* ``TICK_FLAG_BUY`` -> ``ASK`` print / ``TICK_FLAG_SELL`` -> ``BID`` print feeding CVD,
* positions with ``magic == 202688`` tagged ``AI_BOT`` (else ``MANUAL``),
* ``account_info()`` login / balance / equity / profit.

The MetaTrader5 Python API is blocking and not thread-safe, so every call is made
under a process-wide lock from a worker thread (``asyncio.to_thread``).
"""

from __future__ import annotations

import asyncio
import math
import random
import threading
import time
import zlib
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any

from .config import Settings, settings
from .models import (
    AccountSnapshot,
    Candle,
    Journal,
    JournalSummary,
    JournalTrade,
    MT5Tick,
    OrderFlow,
    Position,
    TapePrint,
)
from .util import now_ms, now_s

try:  # Windows-only, optional.
    import MetaTrader5 as mt5  # type: ignore[import-not-found]
except Exception:  # ImportError on Linux/macOS; anything else = broken install
    mt5 = None  # type: ignore[assignment]

AI_BOT_MAGIC = 202688
MOCK_STARTING_BALANCE = 10_000.0
_REINIT_COOLDOWN_S = 5.0

# Per-symbol synthetic parameters: (base price, typical spread, price decimals).
_SYNTH_PARAMS: dict[str, tuple[float, float, int]] = {
    "XAUUSD": (2650.0, 0.25, 2),
    "XAGUSD": (31.0, 0.03, 3),
    "BTCUSD": (97000.0, 12.0, 2),
    "ETHUSD": (3400.0, 1.5, 2),
    "EURUSD": (1.0850, 0.00008, 5),
    "GBPUSD": (1.2700, 0.00010, 5),
    "USDJPY": (157.00, 0.010, 3),
    "AUDUSD": (0.6250, 0.00009, 5),
    "NAS100": (21000.0, 1.0, 1),
    "US100": (21420.0, 1.0, 2),
    "NQ": (21465.0, 0.5, 2),
    "US30": (43000.0, 2.0, 1),
    "SPX500": (5950.0, 0.5, 1),
    "USOIL": (70.0, 0.03, 2),
}

TIMEFRAME_SECONDS: dict[str, int] = {
    "M1": 60, "M5": 300, "M15": 900, "M30": 1800, "H1": 3600, "H4": 14400, "D1": 86400,
}


def _synth_params(symbol: str) -> tuple[float, float, int]:
    key = symbol.upper()
    if key in _SYNTH_PARAMS:
        return _SYNTH_PARAMS[key]
    for name, params in _SYNTH_PARAMS.items():  # broker suffixes, e.g. XAUUSDm, BTCUSD.r
        if name in key:
            return params
    return (100.0, 0.02, 2)


def _stable_seed(text: str) -> int:
    """Process-independent seed (``hash()`` is salted per interpreter run)."""
    return zlib.crc32(text.upper().encode("utf-8"))


# ------------------------------------------------------------------ stream state

@dataclass
class StreamState:
    """Per-WebSocket accumulator (CVD is session-cumulative, like the legacy stream)."""

    symbol: str
    timeframe: str = "M1"
    cvd: float = 0.0
    buy_vol: float = 0.0
    sell_vol: float = 0.0
    last_tick_msc: int = 0
    # Synthetic-only fields.
    rng: random.Random = field(default_factory=random.Random)
    price: float = 0.0
    candle: dict[str, float] | None = None
    seeded: bool = False


class SyntheticFeed:
    """Deterministic random walk producing contract-shaped standby ticks."""

    @staticmethod
    def seed(state: StreamState) -> None:
        base, _, _ = _synth_params(state.symbol)
        state.rng = random.Random(_stable_seed(state.symbol))
        state.price = base
        state.candle = None
        state.seeded = True

    @staticmethod
    def step(state: StreamState, detail_login: int = 0) -> MT5Tick:
        if not state.seeded:
            SyntheticFeed.seed(state)
        rng = state.rng
        base, spread, digits = _synth_params(state.symbol)

        # Mean-reverting random walk (~0.8 bp per step) so price never drifts away.
        sigma = base * 0.00008
        drift = (base - state.price) * 0.0005
        prev = state.price
        state.price = max(base * 0.2, state.price + drift + rng.gauss(0.0, sigma))
        mid = round(state.price, digits)
        half = spread / 2.0
        bid, ask = round(mid - half, digits), round(mid + half, digits)

        # Aggressor side from the micro move; volume is lognormal "lots".
        vol = round(max(0.01, rng.lognormvariate(-0.7, 0.9)), 2)
        if state.price > prev:
            side, price = "ASK", ask
            state.buy_vol += vol
            state.cvd += vol
        elif state.price < prev:
            side, price = "BID", bid
            state.sell_vol += vol
            state.cvd -= vol
        else:
            side, price = "MID", mid

        now = time.time()
        tf_s = TIMEFRAME_SECONDS.get(state.timeframe, 60)
        bar_time = int(now // tf_s * tf_s)
        c = state.candle
        if c is None or int(c["time"]) != bar_time:
            open_px = c["close"] if c is not None else mid
            c = {"time": bar_time, "open": open_px, "high": max(open_px, mid),
                 "low": min(open_px, mid), "close": mid, "volume": 0.0}
            state.candle = c
        c["high"] = max(c["high"], mid)
        c["low"] = min(c["low"], mid)
        c["close"] = mid
        c["volume"] += 1  # tick volume, like MT5 ``tick_volume``

        return MT5Tick(
            mode="standby",
            connected=False,
            symbol=state.symbol,
            ts=now_ms(),
            bid=bid,
            ask=ask,
            spread=round(ask - bid, digits),
            account=AccountSnapshot(login=detail_login, balance=MOCK_STARTING_BALANCE,
                                    equity=MOCK_STARTING_BALANCE, profit=0.0),
            candle=Candle(time=bar_time, open=c["open"], high=c["high"], low=c["low"],
                          close=c["close"], volume=c["volume"]),
            tape=TapePrint(time=datetime.fromtimestamp(now).strftime("%H:%M:%S"),
                           price=price, vol=vol, side=side),  # type: ignore[arg-type]
            orderflow=OrderFlow(cvd=round(state.cvd, 2), buy_vol=round(state.buy_vol, 2),
                                sell_vol=round(state.sell_vol, 2)),
            positions=[],
        )


# ------------------------------------------------------------------------ bridge

class MT5Bridge:
    """Thread-safe wrapper around the optional MetaTrader5 package."""

    def __init__(self, cfg: Settings = settings) -> None:
        self.cfg = cfg
        self._lock = threading.Lock()
        self._last_init_attempt = 0.0
        self._connected = False
        self._detail = (
            "MetaTrader5 package not installed (Windows-only) - synthetic standby feed"
            if mt5 is None else "not connected yet"
        )

    # ---- connection -------------------------------------------------------

    @property
    def available(self) -> bool:
        return mt5 is not None

    def _ensure_locked(self) -> bool:
        """Legacy ``ensure_mt5`` with a re-init cooldown. Caller holds ``_lock``."""
        if mt5 is None:
            self._connected = False
            return False
        try:
            info = mt5.terminal_info()
            if info is not None:
                self._mark_connected()
                return True
            now = time.monotonic()
            if now - self._last_init_attempt < _REINIT_COOLDOWN_S:
                self._connected = False
                return False
            self._last_init_attempt = now
            kwargs: dict[str, Any] = {}
            if self.cfg.mt5_path:
                kwargs["path"] = self.cfg.mt5_path
            if self.cfg.mt5_login:
                kwargs["login"] = self.cfg.mt5_login
                if self.cfg.mt5_password:
                    kwargs["password"] = self.cfg.mt5_password
                if self.cfg.mt5_server:
                    kwargs["server"] = self.cfg.mt5_server
            ok = bool(mt5.initialize(**kwargs))
            if ok:
                self._mark_connected()
                return True
            err = mt5.last_error() if hasattr(mt5, "last_error") else None
            self._connected = False
            self._detail = f"mt5.initialize() failed {err} - synthetic standby feed"
            return False
        except Exception as exc:  # never let a broken terminal crash the hub
            self._connected = False
            self._detail = f"MT5 error: {exc} - synthetic standby feed"
            return False

    def _mark_connected(self) -> None:
        self._connected = True
        try:
            acc = mt5.account_info()
            self._detail = (f"terminal connected, login {acc.login} @ {acc.server}"
                            if acc else "terminal connected (no account)")
        except Exception:
            self._detail = "terminal connected"

    def ensure(self) -> bool:
        with self._lock:
            return self._ensure_locked()

    async def probe(self) -> dict[str, str]:
        """Health-check state (runs the blocking probe off the event loop)."""
        await asyncio.to_thread(self.ensure)
        return {"state": "live" if self._connected else "standby", "detail": self._detail}

    def _resolve_symbol_locked(self, requested: str) -> str:
        """Legacy ``resolve_symbol``: exact -> substring match -> first visible."""
        req = requested.strip().upper()
        if mt5.symbol_select(req, True):
            return req
        all_syms = mt5.symbols_get()
        if all_syms:
            for s in all_syms:
                if req in s.name.upper():
                    mt5.symbol_select(s.name, True)
                    return s.name
            visible = [s.name for s in all_syms if s.visible]
            if visible:
                return visible[0]
        return req

    # ---- streaming --------------------------------------------------------

    def _live_snapshot(self, state: StreamState) -> MT5Tick | None:
        """One live tick; returns ``None`` if MT5 is (or just became) unavailable."""
        with self._lock:
            if not self._ensure_locked():
                return None
            try:
                real_sym = self._resolve_symbol_locked(state.symbol)
                tf_const = getattr(mt5, f"TIMEFRAME_{state.timeframe}", mt5.TIMEFRAME_M1)
                acc = mt5.account_info()
                tick = mt5.symbol_info_tick(real_sym)
                rates = mt5.copy_rates_from_pos(real_sym, tf_const, 0, 1)
                positions = mt5.positions_get()
            except Exception as exc:
                self._connected = False
                self._detail = f"MT5 error: {exc} - synthetic standby feed"
                return None

        candle = None
        if rates is not None and len(rates) > 0:
            r = rates[-1]
            candle = Candle(time=int(r["time"]), open=float(r["open"]), high=float(r["high"]),
                            low=float(r["low"]), close=float(r["close"]),
                            volume=float(r["tick_volume"]))

        tape = None
        if tick and tick.time_msc != state.last_tick_msc:
            state.last_tick_msc = tick.time_msc
            vol = float(tick.volume) if tick.volume > 0 else 1.0
            if tick.flags & mt5.TICK_FLAG_BUY:
                side = "ASK"
                state.buy_vol += vol
                state.cvd += vol
            elif tick.flags & mt5.TICK_FLAG_SELL:
                side = "BID"
                state.sell_vol += vol
                state.cvd -= vol
            else:
                side = "MID"
            tape = TapePrint(
                time=datetime.fromtimestamp(tick.time).strftime("%H:%M:%S"),
                price=float(tick.ask if side == "ASK" else tick.bid),
                vol=vol,
                side=side,  # type: ignore[arg-type]
            )

        pos_list: list[Position] = []
        for p in positions or ():
            pos_list.append(Position(
                ticket=int(p.ticket), symbol=p.symbol,
                type="BUY" if p.type == mt5.POSITION_TYPE_BUY else "SELL",
                volume=float(p.volume), open=float(p.price_open), sl=float(p.sl),
                tp=float(p.tp), profit=float(p.profit),
                source="AI_BOT" if p.magic == AI_BOT_MAGIC else "MANUAL",
            ))

        bid = float(tick.bid) if tick else 0.0
        ask = float(tick.ask) if tick else 0.0
        return MT5Tick(
            mode="live",
            connected=True,
            symbol=real_sym,
            ts=now_ms(),
            bid=bid,
            ask=ask,
            spread=round(ask - bid, 8) if tick else 0.0,
            account=AccountSnapshot(
                login=int(acc.login) if acc else 0,
                balance=float(acc.balance) if acc else 0.0,
                equity=float(acc.equity) if acc else 0.0,
                profit=float(acc.profit) if acc else 0.0,
            ),
            candle=candle,
            tape=tape,
            orderflow=OrderFlow(cvd=round(state.cvd, 2), buy_vol=round(state.buy_vol, 2),
                                sell_vol=round(state.sell_vol, 2)),
            positions=pos_list,
        )

    async def next_tick(self, state: StreamState) -> MT5Tick:
        """Live tick when possible, otherwise the next synthetic standby tick."""
        if mt5 is not None:
            live = await asyncio.to_thread(self._live_snapshot, state)
            if live is not None:
                return live
        return SyntheticFeed.step(state)

    # ---- journal ----------------------------------------------------------

    def _live_journal(self, days: int) -> Journal | None:
        """Closed trades from ``history_deals_get`` paired IN/OUT by ``position_id``."""
        with self._lock:
            if not self._ensure_locked():
                return None
            try:
                to_dt = datetime.now() + timedelta(days=1)  # broker server time may lead UTC
                from_dt = datetime.now() - timedelta(days=days)
                deals = mt5.history_deals_get(from_dt, to_dt)
                acc = mt5.account_info()
            except Exception:
                return None
        if deals is None:
            return None

        entry_in = getattr(mt5, "DEAL_ENTRY_IN", 0)
        entry_out = getattr(mt5, "DEAL_ENTRY_OUT", 1)
        entry_inout = getattr(mt5, "DEAL_ENTRY_INOUT", 2)
        entry_out_by = getattr(mt5, "DEAL_ENTRY_OUT_BY", 3)
        deal_buy = getattr(mt5, "DEAL_TYPE_BUY", 0)
        deal_sell = getattr(mt5, "DEAL_TYPE_SELL", 1)

        groups: dict[int, list[Any]] = defaultdict(list)
        for d in deals:
            if d.type not in (deal_buy, deal_sell) or not d.position_id:
                continue  # skip balance/credit/commission rows
            groups[int(d.position_id)].append(d)

        raw: list[dict[str, Any]] = []
        for pos_id, items in groups.items():
            items.sort(key=lambda d: d.time_msc)
            ins = [d for d in items if d.entry in (entry_in, entry_inout)]
            outs = [d for d in items if d.entry in (entry_out, entry_out_by, entry_inout)]
            if not ins or not outs:
                continue  # still open, or opened before the window
            first_in = ins[0]
            in_vol = sum(float(d.volume) for d in ins) or float(first_in.volume)
            out_vol = sum(float(d.volume) for d in outs) or 1.0
            open_price = sum(float(d.price) * float(d.volume) for d in ins) / in_vol
            close_price = sum(float(d.price) * float(d.volume) for d in outs) / out_vol
            pnl = sum(float(d.profit) + float(getattr(d, "commission", 0.0))
                      + float(getattr(d, "swap", 0.0)) + float(getattr(d, "fee", 0.0))
                      for d in items)
            comment = (first_in.comment or "").strip()
            if first_in.magic == AI_BOT_MAGIC:
                setup = "AI_BOT" + (f" · {comment}" if comment else "")
            else:
                setup = comment or "MANUAL"
            raw.append({
                "id": str(pos_id),
                "symbol": first_in.symbol,
                "side": "BUY" if first_in.type == deal_buy else "SELL",
                "volume": round(in_vol, 2),
                "open_time": int(first_in.time),
                "close_time": int(outs[-1].time),
                "open_price": round(open_price, 6),
                "close_price": round(close_price, 6),
                "pnl": round(pnl, 2),
                "setup": setup,
            })

        # Deals carry no SL, so 1R = average losing trade (common journal proxy).
        losses = [t["pnl"] for t in raw if t["pnl"] < 0]
        balance = float(acc.balance) if acc else MOCK_STARTING_BALANCE
        risk_unit = abs(sum(losses) / len(losses)) if losses else max(balance * 0.01, 1.0)
        trades = [JournalTrade(**t, r_multiple=round(t["pnl"] / risk_unit, 2)) for t in raw]
        trades.sort(key=lambda t: t.close_time)
        net = sum(t.pnl for t in trades)
        starting = round(balance - net, 2) if acc else MOCK_STARTING_BALANCE
        return Journal(mode="live", ts=now_ms(), starting_balance=starting, trades=trades,
                       summary=summarize(trades, starting))

    async def journal(self, days: int) -> Journal:
        if mt5 is not None:
            live = await asyncio.to_thread(self._live_journal, days)
            if live is not None:
                return live
        return mock_journal(days)


# ------------------------------------------------------------------- journal math

def summarize(trades: list[JournalTrade], starting_balance: float) -> JournalSummary:
    """Aggregate stats. ``win_rate`` in percent; ``max_drawdown`` in currency (>= 0)."""
    n = len(trades)
    if n == 0:
        return JournalSummary()
    wins = [t.pnl for t in trades if t.pnl > 0]
    losses = [t.pnl for t in trades if t.pnl < 0]
    gross_win, gross_loss = sum(wins), -sum(losses)
    net = sum(t.pnl for t in trades)
    if gross_loss > 0:
        profit_factor = gross_win / gross_loss
    else:
        profit_factor = 999.0 if gross_win > 0 else 0.0  # JSON has no Infinity

    equity = peak = starting_balance
    max_dd = 0.0
    for t in trades:  # already sorted by close_time
        equity += t.pnl
        peak = max(peak, equity)
        max_dd = max(max_dd, peak - equity)

    return JournalSummary(
        net_pnl=round(net, 2),
        win_rate=round(len(wins) / n * 100.0, 2),
        profit_factor=round(profit_factor, 2),
        max_drawdown=round(max_dd, 2),
        expectancy=round(net / n, 2),
        avg_win=round(gross_win / len(wins), 2) if wins else 0.0,
        avg_loss=round(-gross_loss / len(losses), 2) if losses else 0.0,
        trades=n,
    )


# symbol -> (weight, start price, contract size, typical stop distance, decimals, lot step)
_MOCK_SYMBOLS: dict[str, tuple[float, float, float, float, int, float]] = {
    "XAUUSD": (0.38, 2380.0, 100.0, 6.0, 2, 0.01),
    "BTCUSD": (0.24, 64000.0, 1.0, 650.0, 2, 0.01),
    "EURUSD": (0.20, 1.0850, 100_000.0, 0.0018, 5, 0.01),
    "NAS100": (0.18, 19500.0, 1.0, 45.0, 1, 0.1),
}
_SETUPS = ["POC Reclaim", "Call Wall Fade", "Put Wall Bounce", "Absorption",
           "VWAP Reversion", "Delta Divergence", "Liquidity Sweep"]
_SETUP_WEIGHTS = [0.2, 0.17, 0.17, 0.16, 0.12, 0.1, 0.08]
# Per-setup win probability: gives the journal a realistic "edge per setup" spread.
_SETUP_EDGE = {"POC Reclaim": 0.56, "Call Wall Fade": 0.52, "Put Wall Bounce": 0.55,
               "Absorption": 0.58, "VWAP Reversion": 0.47, "Delta Divergence": 0.45,
               "Liquidity Sweep": 0.50}


def mock_journal(days: int) -> Journal:
    """Seeded, realistic, positive-expectancy journal (stable within a UTC day)."""
    days = max(1, min(int(days), 3650))
    today = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    end_ts = int(today.timestamp()) + 86400  # end of today (UTC)
    start_ts = end_ts - days * 86400
    rng = random.Random(_stable_seed(f"nexus-journal-{days}-{today.date().isoformat()}"))

    n = max(12, min(600, round(days * 1.0)))  # ~120 trades for the default 120 days
    names = list(_MOCK_SYMBOLS)
    weights = [_MOCK_SYMBOLS[s][0] for s in names]
    prices = {s: _MOCK_SYMBOLS[s][1] for s in names}

    # Spread trade open times over the window (weekday-biased), ascending.
    span = end_ts - start_ts - 8 * 3600
    opens = sorted(start_ts + int(rng.random() * span) for _ in range(n))

    balance = MOCK_STARTING_BALANCE
    trades: list[JournalTrade] = []
    for i, open_time in enumerate(opens):
        sym = rng.choices(names, weights)[0]
        _, _, contract, stop_dist, digits, lot_step = _MOCK_SYMBOLS[sym]
        # Drift the symbol's price between trades (geometric random walk).
        prices[sym] *= math.exp(rng.gauss(0.0004, 0.012))
        open_px = round(prices[sym], digits)
        setup = rng.choices(_SETUPS, _SETUP_WEIGHTS)[0]
        side = rng.choice(("BUY", "SELL"))
        direction = 1 if side == "BUY" else -1

        stop = stop_dist * (open_px / _MOCK_SYMBOLS[sym][1]) * rng.uniform(0.7, 1.4)
        risk_usd = balance * rng.uniform(0.004, 0.01)
        volume = max(lot_step, round(risk_usd / (stop * contract) / lot_step) * lot_step)
        volume = round(volume, 2)

        u = rng.random()
        if u < _SETUP_EDGE[setup]:
            r = rng.uniform(0.8, 3.2)  # winner
        elif u < _SETUP_EDGE[setup] + 0.06:
            r = rng.uniform(-0.15, 0.15)  # scratch / breakeven
        else:
            r = -rng.uniform(0.6, 1.05)  # loser (stopped or cut early)
        close_px = round(open_px + direction * r * stop, digits)
        pnl = round((close_px - open_px) * direction * contract * volume, 2)
        actual_risk = stop * contract * volume
        duration = int(rng.uniform(4 * 60, 9 * 3600))
        close_time = min(open_time + duration, end_ts - 1)
        balance += pnl
        trades.append(JournalTrade(
            id=f"MOCK-{i + 1:05d}", symbol=sym, side=side, volume=volume,  # type: ignore[arg-type]
            open_time=open_time, close_time=close_time, open_price=open_px,
            close_price=close_px, pnl=pnl,
            r_multiple=round(pnl / actual_risk, 2) if actual_risk else 0.0, setup=setup,
        ))

    trades.sort(key=lambda t: t.close_time)
    return Journal(mode="mock", ts=now_ms(), starting_balance=MOCK_STARTING_BALANCE,
                   trades=trades, summary=summarize(trades, MOCK_STARTING_BALANCE))


bridge = MT5Bridge()

__all__ = ["bridge", "MT5Bridge", "StreamState", "SyntheticFeed", "mock_journal",
           "summarize", "TIMEFRAME_SECONDS", "now_s"]
