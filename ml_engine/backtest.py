"""Event-driven bar-by-bar backtester with realistic execution friction & risk controls.

Features:
- Instrument presets for ``XAUUSD``, ``US100`` (``NQ``), and ``BTCUSDT``.
- Next-bar-open execution with Bid/Ask spread, adverse slippage, and per-lot or
  bps commission.
- Conservative intra-bar SL-before-TP checking with gap-aware stop fills.
- Daily Max-Drawdown Kill-Switch (marks open positions to worst intra-bar and
  close equity, force-liquidates on breach, halts trading until next UTC day).
- Exact accounting identity: ``final_equity - initial_capital == sum(net_pnl)``.
- Full institutional tearsheet: Sharpe, Sortino, Profit Factor, Calmar, Max DD,
  Win Rate, Expectancy ($ & R), friction cost breakdown, and Expectancy by regime.
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass, field
from typing import Any, Optional

import numpy as np
import pandas as pd

from ml_engine.mt5_compat import canonicalize_symbol

_EPS = 1e-9


@dataclass(frozen=True)
class InstrumentSpec:
    symbol: str
    point: float
    digits: int
    contract_size: float
    spread_points: float
    slippage_points: float
    commission_per_lot_rt: float = 0.0
    commission_bps_per_side: float = 0.0
    min_lot: float = 0.01
    max_lot: float = 100.0
    lot_step: float = 0.01


INSTRUMENT_SPECS: dict[str, InstrumentSpec] = {
    "XAUUSD": InstrumentSpec(
        symbol="XAUUSD",
        point=0.01,
        digits=2,
        contract_size=100.0,
        spread_points=16.0,
        slippage_points=4.0,
        commission_per_lot_rt=7.0,
        commission_bps_per_side=0.0,
        min_lot=0.01,
        max_lot=50.0,
        lot_step=0.01,
    ),
    "US100": InstrumentSpec(
        symbol="US100",
        point=0.01,
        digits=2,
        contract_size=10.0,
        spread_points=120.0,
        slippage_points=25.0,
        commission_per_lot_rt=4.0,
        commission_bps_per_side=0.0,
        min_lot=0.01,
        max_lot=100.0,
        lot_step=0.01,
    ),
    "BTCUSDT": InstrumentSpec(
        symbol="BTCUSDT",
        point=0.01,
        digits=2,
        contract_size=1.0,
        spread_points=250.0,
        slippage_points=100.0,
        commission_per_lot_rt=0.0,
        commission_bps_per_side=3.0,  # 0.03% per side (0.06% RT)
        min_lot=0.001,
        max_lot=25.0,
        lot_step=0.001,
    ),
}


def get_instrument_spec(symbol: str) -> InstrumentSpec:
    canon = canonicalize_symbol(symbol)
    if canon in INSTRUMENT_SPECS:
        return INSTRUMENT_SPECS[canon]
    return INSTRUMENT_SPECS["XAUUSD"]


@dataclass(frozen=True)
class BacktestConfig:
    symbol: str = "XAUUSD"
    initial_capital: float = 100_000.0
    risk_per_trade_pct: float = 0.50
    max_daily_dd_pct: float = 3.00
    rr_ratio: float = 3.0
    sl_atr_mult: float = 1.0
    max_holding_bars: int = 45
    spread_points_override: Optional[float] = None
    slippage_points_override: Optional[float] = None
    commission_per_lot_rt_override: Optional[float] = None
    commission_bps_override: Optional[float] = None
    annualization_factor: float = 365.0  # daily equity returns annualization


@dataclass
class TradeRecord:
    trade_id: int
    symbol: str
    side: str
    direction: int
    entry_time: int
    exit_time: int
    entry_bar: int
    exit_bar: int
    bars_held: int
    lots: float
    entry_mid: float
    exit_mid: float
    entry_price: float
    exit_price: float
    sl_price: float
    tp_price: float
    risk_usd: float
    gross_mid_pnl: float
    price_pnl: float
    spread_cost_usd: float
    slippage_cost_usd: float
    commission_usd: float
    net_pnl: float
    realized_r: float
    exit_reason: str
    regime: str


@dataclass
class BacktestTearsheet:
    symbol: str
    initial_capital: float
    final_equity: float
    net_profit: float
    net_return_pct: float
    total_trades: int
    winning_trades: int
    losing_trades: int
    win_rate_pct: float
    profit_factor: float
    sharpe_ratio: float
    sortino_ratio: float
    calmar_ratio: float
    max_drawdown_pct: float
    max_drawdown_usd: float
    expectancy_usd: float
    expectancy_r: float
    avg_win_usd: float
    avg_loss_usd: float
    avg_bars_held: float
    total_spread_cost_usd: float
    total_slippage_cost_usd: float
    total_commission_usd: float
    kill_switch_triggers: int
    halted_days: int
    regime_breakdown: dict[str, dict[str, Any]] = field(default_factory=dict)
    trades: list[TradeRecord] = field(default_factory=list)
    equity_curve: list[dict[str, Any]] = field(default_factory=list)

    def summary_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d.pop("trades", None)
        d.pop("equity_curve", None)
        d["equity_curve_points"] = len(self.equity_curve)
        return d


class EventDrivenBacktester:
    """Bar-by-bar causal backtester with Bid/Ask friction and Daily DD Kill-Switch."""

    def __init__(self, config: Optional[BacktestConfig] = None) -> None:
        self.config = config or BacktestConfig()
        base = get_instrument_spec(self.config.symbol)
        self.spec = InstrumentSpec(
            symbol=base.symbol,
            point=base.point,
            digits=base.digits,
            contract_size=base.contract_size,
            spread_points=(
                self.config.spread_points_override
                if self.config.spread_points_override is not None
                else base.spread_points
            ),
            slippage_points=(
                self.config.slippage_points_override
                if self.config.slippage_points_override is not None
                else base.slippage_points
            ),
            commission_per_lot_rt=(
                self.config.commission_per_lot_rt_override
                if self.config.commission_per_lot_rt_override is not None
                else base.commission_per_lot_rt
            ),
            commission_bps_per_side=(
                self.config.commission_bps_override
                if self.config.commission_bps_override is not None
                else base.commission_bps_per_side
            ),
            min_lot=base.min_lot,
            max_lot=base.max_lot,
            lot_step=base.lot_step,
        )

    def _side_commission(self, price: float, lots: float) -> float:
        fixed = 0.5 * self.spec.commission_per_lot_rt * lots
        bps = price * lots * self.spec.contract_size * (self.spec.commission_bps_per_side * 1e-4)
        return float(fixed + bps)

    def _compute_lots(self, equity: float, sl_dist: float, size_mult: float) -> float:
        if equity <= 0.0 or sl_dist <= _EPS or size_mult <= 0.0:
            return 0.0
        risk_usd = equity * (self.config.risk_per_trade_pct / 100.0) * min(max(size_mult, 0.0), 1.5)
        raw_lots = risk_usd / (sl_dist * self.spec.contract_size)
        step = self.spec.lot_step
        lots = math.floor(raw_lots / step) * step
        lots = max(self.spec.min_lot, min(self.spec.max_lot, lots))
        # Ensure minimum lot doesn't violate positive equity sanity
        return round(lots, 6)

    def run(self, bars_df: pd.DataFrame) -> BacktestTearsheet:
        """Execute event-driven backtest over bars containing signals.

        Required columns: ``["time", "open", "high", "low", "close", "atr", "signal"]``.
        Optional columns: ``["size_mult", "hmm_regime"]``.
        Signals emitted at bar ``t - 1`` execute strictly at bar ``t`` open.
        """
        cfg = self.config
        spec = self.spec
        required = ("time", "open", "high", "low", "close", "atr", "signal")
        missing = [c for c in required if c not in bars_df.columns]
        if missing:
            raise ValueError(f"Backtest input missing required columns: {missing}")

        n = len(bars_df)
        if n < 2:
            return self._build_tearsheet(
                trades=[],
                equity_curve=[{"time": 0, "value": cfg.initial_capital}],
                final_equity=cfg.initial_capital,
                kill_switch_triggers=0,
                halted_days=0,
            )

        times = bars_df["time"].to_numpy(dtype=np.int64)
        opens = bars_df["open"].to_numpy(dtype=np.float64)
        highs = bars_df["high"].to_numpy(dtype=np.float64)
        lows = bars_df["low"].to_numpy(dtype=np.float64)
        closes = bars_df["close"].to_numpy(dtype=np.float64)
        atrs = bars_df["atr"].to_numpy(dtype=np.float64)
        signals = bars_df["signal"].to_numpy(dtype=np.int32)
        size_mults = (
            bars_df["size_mult"].to_numpy(dtype=np.float64)
            if "size_mult" in bars_df.columns
            else np.ones(n, dtype=np.float64)
        )
        regimes = (
            bars_df["hmm_regime"].astype(str).to_numpy()
            if "hmm_regime" in bars_df.columns
            else np.full(n, "UNKNOWN", dtype=object)
        )

        half_spread = 0.5 * spec.spread_points * spec.point
        slippage = spec.slippage_points * spec.point

        balance = float(cfg.initial_capital)
        current_day = int(times[0] // 86400)
        day_start_equity = balance
        daily_halted = False
        halted_day_set: set[int] = set()
        kill_switch_triggers = 0

        pos: Optional[dict[str, Any]] = None
        trades: list[TradeRecord] = []
        equity_curve: list[dict[str, Any]] = []
        stride_eq = max(1, n // 400)

        def _close_position(
            p: dict[str, Any],
            exit_bar: int,
            exit_time: int,
            exit_mid: float,
            exit_price: float,
            slip_applied: float,
            reason: str,
        ) -> None:
            nonlocal balance
            direction = int(p["direction"])
            lots = float(p["lots"])
            entry_comm = float(p["entry_commission"])
            exit_comm = self._side_commission(exit_price, lots)
            total_comm = entry_comm + exit_comm

            gross_mid = direction * (exit_mid - p["entry_mid"]) * lots * spec.contract_size
            price_pnl = direction * (exit_price - p["entry_price"]) * lots * spec.contract_size
            net_pnl = price_pnl - total_comm

            # Exact friction decomposition: gross_mid - spread - slippage - comm == net_pnl
            spread_cost = (half_spread + half_spread) * lots * spec.contract_size
            slip_cost = (slippage + slip_applied) * lots * spec.contract_size

            balance += price_pnl - exit_comm
            realized_r = net_pnl / max(float(p["risk_usd"]), _EPS)

            trades.append(
                TradeRecord(
                    trade_id=len(trades) + 1,
                    symbol=spec.symbol,
                    side="LONG" if direction == 1 else "SHORT",
                    direction=direction,
                    entry_time=int(p["entry_time"]),
                    exit_time=int(exit_time),
                    entry_bar=int(p["entry_bar"]),
                    exit_bar=int(exit_bar),
                    bars_held=int(exit_bar - p["entry_bar"]),
                    lots=round(lots, 6),
                    entry_mid=float(p["entry_mid"]),
                    exit_mid=float(exit_mid),
                    entry_price=float(p["entry_price"]),
                    exit_price=float(exit_price),
                    sl_price=float(p["sl_price"]),
                    tp_price=float(p["tp_price"]),
                    risk_usd=float(p["risk_usd"]),
                    gross_mid_pnl=float(gross_mid),
                    price_pnl=float(price_pnl),
                    spread_cost_usd=float(spread_cost),
                    slippage_cost_usd=float(slip_cost),
                    commission_usd=float(total_comm),
                    net_pnl=float(net_pnl),
                    realized_r=float(realized_r),
                    exit_reason=reason,
                    regime=str(p["regime"]),
                )
            )

        for t in range(n):
            bar_day = int(times[t] // 86400)
            if bar_day != current_day:
                current_day = bar_day
                # Mark equity at new day boundary using open price
                open_mtm = balance
                if pos is not None:
                    d = int(pos["direction"])
                    mark_px = opens[t] - half_spread if d == 1 else opens[t] + half_spread
                    open_mtm += d * (mark_px - pos["entry_price"]) * pos["lots"] * spec.contract_size
                day_start_equity = open_mtm
                daily_halted = False

            # 1. Execute previous bar's signal strictly at current bar OPEN
            if t > 0 and pos is None and not daily_halted:
                sig = int(signals[t - 1])
                sig_atr = float(atrs[t - 1])
                s_mult = float(size_mults[t - 1])
                if sig != 0 and np.isfinite(sig_atr) and sig_atr > _EPS and s_mult > 0.0:
                    direction = 1 if sig > 0 else -1
                    entry_mid = float(opens[t])
                    sl_dist = cfg.sl_atr_mult * sig_atr
                    tp_dist = cfg.rr_ratio * sl_dist
                    lots = self._compute_lots(balance, sl_dist, s_mult)
                    if lots > 0.0:
                        entry_px = entry_mid + half_spread + slippage if direction == 1 else entry_mid - half_spread - slippage
                        sl_px = entry_px - sl_dist if direction == 1 else entry_px + sl_dist
                        tp_px = entry_px + tp_dist if direction == 1 else entry_px - tp_dist
                        entry_comm = self._side_commission(entry_px, lots)
                        balance -= entry_comm
                        risk_usd = sl_dist * lots * spec.contract_size
                        pos = {
                            "direction": direction,
                            "lots": lots,
                            "entry_bar": t,
                            "entry_time": int(times[t]),
                            "entry_mid": entry_mid,
                            "entry_price": entry_px,
                            "sl_price": sl_px,
                            "tp_price": tp_px,
                            "risk_usd": risk_usd,
                            "entry_commission": entry_comm,
                            "regime": str(regimes[t - 1]),
                        }

            # 2. Check Daily Max-Drawdown Kill-Switch against worst intra-bar mark-to-market
            if pos is not None and cfg.max_daily_dd_pct > 0.0 and day_start_equity > 0.0:
                d = int(pos["direction"])
                lots = float(pos["lots"])
                worst_mark = (lows[t] - half_spread) if d == 1 else (highs[t] + half_spread)
                worst_eq = balance + d * (worst_mark - pos["entry_price"]) * lots * spec.contract_size
                worst_dd_pct = (day_start_equity - worst_eq) / day_start_equity * 100.0
                if worst_dd_pct >= cfg.max_daily_dd_pct:
                    # Force-close immediately at realistic breached price (clamped to bar range)
                    dd_budget = day_start_equity * (cfg.max_daily_dd_pct / 100.0)
                    target_eq = day_start_equity - dd_budget
                    # Price corresponding to DD breach
                    breach_px = pos["entry_price"] + (target_eq - balance) / (d * lots * spec.contract_size)
                    if d == 1:
                        exit_mid_raw = max(float(lows[t]), min(float(highs[t]), breach_px + half_spread))
                        exit_px = (exit_mid_raw - half_spread) - slippage
                    else:
                        exit_mid_raw = max(float(lows[t]), min(float(highs[t]), breach_px - half_spread))
                        exit_px = (exit_mid_raw + half_spread) + slippage
                    _close_position(pos, t, int(times[t]), exit_mid_raw, exit_px, slippage, "DAILY_DD_KILL_SWITCH")
                    pos = None
                    daily_halted = True
                    halted_day_set.add(bar_day)
                    kill_switch_triggers += 1

            # 3. Manage open position SL / TP / Time-Barrier (conservative SL-first)
            if pos is not None:
                d = int(pos["direction"])
                if d == 1:
                    bid_open = float(opens[t]) - half_spread
                    bid_high = float(highs[t]) - half_spread
                    bid_low = float(lows[t]) - half_spread
                    if bid_low <= pos["sl_price"]:
                        raw_fill = min(bid_open, float(pos["sl_price"]))
                        exit_px = raw_fill - slippage
                        exit_mid = raw_fill + half_spread
                        _close_position(pos, t, int(times[t]), exit_mid, exit_px, slippage, "SL")
                        pos = None
                    elif bid_high >= pos["tp_price"]:
                        exit_px = float(pos["tp_price"])
                        exit_mid = exit_px + half_spread
                        _close_position(pos, t, int(times[t]), exit_mid, exit_px, 0.0, "TP")
                        pos = None
                else:
                    ask_open = float(opens[t]) + half_spread
                    ask_high = float(highs[t]) + half_spread
                    ask_low = float(lows[t]) + half_spread
                    if ask_high >= pos["sl_price"]:
                        raw_fill = max(ask_open, float(pos["sl_price"]))
                        exit_px = raw_fill + slippage
                        exit_mid = raw_fill - half_spread
                        _close_position(pos, t, int(times[t]), exit_mid, exit_px, slippage, "SL")
                        pos = None
                    elif ask_low <= pos["tp_price"]:
                        exit_px = float(pos["tp_price"])
                        exit_mid = exit_px - half_spread
                        _close_position(pos, t, int(times[t]), exit_mid, exit_px, 0.0, "TP")
                        pos = None

            if pos is not None and (t - pos["entry_bar"]) >= cfg.max_holding_bars:
                d = int(pos["direction"])
                exit_mid = float(closes[t])
                exit_px = (exit_mid - half_spread - slippage) if d == 1 else (exit_mid + half_spread + slippage)
                _close_position(pos, t, int(times[t]), exit_mid, exit_px, slippage, "TIME_BARRIER")
                pos = None

            # 4. Close mark-to-market equity & kill-switch check
            eq_close = balance
            if pos is not None:
                d = int(pos["direction"])
                mark_px = float(closes[t]) - half_spread if d == 1 else float(closes[t]) + half_spread
                eq_close += d * (mark_px - pos["entry_price"]) * pos["lots"] * spec.contract_size

            if not daily_halted and cfg.max_daily_dd_pct > 0.0 and day_start_equity > 0.0:
                if (day_start_equity - eq_close) / day_start_equity * 100.0 >= cfg.max_daily_dd_pct:
                    if pos is not None:
                        d = int(pos["direction"])
                        exit_mid = float(closes[t])
                        exit_px = (exit_mid - half_spread - slippage) if d == 1 else (exit_mid + half_spread + slippage)
                        _close_position(pos, t, int(times[t]), exit_mid, exit_px, slippage, "DAILY_DD_KILL_SWITCH")
                        pos = None
                        eq_close = balance
                    daily_halted = True
                    halted_day_set.add(bar_day)
                    kill_switch_triggers += 1

            if t == 0 or t == n - 1 or (t % stride_eq == 0):
                equity_curve.append({"time": int(times[t]), "value": round(eq_close, 2)})

        # Force close any residual position at final bar close
        if pos is not None:
            d = int(pos["direction"])
            exit_mid = float(closes[-1])
            exit_px = (exit_mid - half_spread - slippage) if d == 1 else (exit_mid + half_spread + slippage)
            _close_position(pos, n - 1, int(times[-1]), exit_mid, exit_px, slippage, "END_OF_TEST")
            pos = None
            equity_curve[-1] = {"time": int(times[-1]), "value": round(balance, 2)}

        return self._build_tearsheet(
            trades=trades,
            equity_curve=equity_curve,
            final_equity=balance,
            kill_switch_triggers=kill_switch_triggers,
            halted_days=len(halted_day_set),
        )

    def _build_tearsheet(
        self,
        trades: list[TradeRecord],
        equity_curve: list[dict[str, Any]],
        final_equity: float,
        kill_switch_triggers: int,
        halted_days: int,
    ) -> BacktestTearsheet:
        init_cap = float(self.config.initial_capital)
        net_profit = final_equity - init_cap
        net_ret_pct = (net_profit / init_cap * 100.0) if init_cap > 0 else 0.0

        eq_vals = np.array([pt["value"] for pt in equity_curve], dtype=np.float64)
        peaks = np.maximum.accumulate(eq_vals)
        dd_usd_arr = peaks - eq_vals
        dd_pct_arr = np.where(peaks > 0.0, dd_usd_arr / peaks * 100.0, 0.0)
        max_dd_usd = float(np.max(dd_usd_arr)) if len(dd_usd_arr) else 0.0
        max_dd_pct = float(np.max(dd_pct_arr)) if len(dd_pct_arr) else 0.0

        pnls = np.array([tr.net_pnl for tr in trades], dtype=np.float64)
        rs = np.array([tr.realized_r for tr in trades], dtype=np.float64)
        wins = pnls[pnls > 0.0]
        losses = pnls[pnls <= 0.0]

        total_trades = len(trades)
        win_rate = float(len(wins) / total_trades * 100.0) if total_trades else 0.0
        gross_profit = float(np.sum(wins))
        gross_loss = float(abs(np.sum(losses)))
        profit_factor = (gross_profit / gross_loss) if gross_loss > _EPS else (99.99 if gross_profit > 0.0 else 0.0)

        expectancy_usd = float(np.mean(pnls)) if total_trades else 0.0
        expectancy_r = float(np.mean(rs)) if total_trades else 0.0
        avg_win = float(np.mean(wins)) if len(wins) else 0.0
        avg_loss = float(np.mean(losses)) if len(losses) else 0.0
        avg_bars = float(np.mean([tr.bars_held for tr in trades])) if total_trades else 0.0

        # Annualized Sharpe/Sortino from daily equity returns when sample spans >= 15 days;
        # otherwise use trade-level R-multiple Sharpe/Sortino to avoid degenerate denominators
        # on short multi-day OOS windows where daily DD caps cluster daily returns.
        if total_trades >= 2:
            eq_times = np.array([pt["time"] for pt in equity_curve], dtype=np.int64)
            eq_days = eq_times // 86400
            unique_days = np.unique(eq_days)
            if len(unique_days) >= 15:
                daily_eq = np.array([eq_vals[eq_days == d][-1] for d in unique_days], dtype=np.float64)
                daily_rets = np.diff(daily_eq) / np.maximum(daily_eq[:-1], _EPS)
                ret_std = float(np.std(daily_rets, ddof=1))
                ann = math.sqrt(self.config.annualization_factor)
                sharpe = float(np.mean(daily_rets) / ret_std * ann) if ret_std > 1e-6 else 0.0
                downside = daily_rets[daily_rets < 0.0]
                down_std = float(np.sqrt(np.mean(downside ** 2))) if len(downside) else 0.0
                sortino = float(np.mean(daily_rets) / down_std * ann) if down_std > 1e-6 else (sharpe if np.mean(daily_rets) > 0 else 0.0)
                calmar = float((np.mean(daily_rets) * self.config.annualization_factor * 100.0) / max_dd_pct) if max_dd_pct > _EPS else 0.0
            else:
                std_r = float(np.std(rs, ddof=1))
                sharpe = float(np.mean(rs) / std_r * math.sqrt(total_trades)) if std_r > 1e-6 else 0.0
                neg_r = rs[rs < 0.0]
                down_r = float(np.sqrt(np.mean(neg_r ** 2))) if len(neg_r) else 0.0
                sortino = float(np.mean(rs) / down_r * math.sqrt(total_trades)) if down_r > 1e-6 else 0.0
                calmar = float(net_ret_pct / max_dd_pct) if max_dd_pct > _EPS else 0.0
        else:
            sharpe = 0.0
            sortino = 0.0
            calmar = 0.0

        # Regime attribution
        regime_breakdown: dict[str, dict[str, Any]] = {}
        reg_names = sorted({tr.regime for tr in trades})
        for reg in reg_names:
            r_trades = [tr for tr in trades if tr.regime == reg]
            r_pnls = np.array([tr.net_pnl for tr in r_trades], dtype=np.float64)
            r_rs = np.array([tr.realized_r for tr in r_trades], dtype=np.float64)
            r_wins = r_pnls[r_pnls > 0.0]
            r_losses = r_pnls[r_pnls <= 0.0]
            r_gp = float(np.sum(r_wins))
            r_gl = float(abs(np.sum(r_losses)))
            regime_breakdown[reg] = {
                "trades": len(r_trades),
                "win_rate_pct": round(float(len(r_wins) / len(r_trades) * 100.0), 2),
                "profit_factor": round(r_gp / r_gl, 3) if r_gl > _EPS else (99.99 if r_gp > 0 else 0.0),
                "net_profit_usd": round(float(np.sum(r_pnls)), 2),
                "expectancy_usd": round(float(np.mean(r_pnls)), 2),
                "expectancy_r": round(float(np.mean(r_rs)), 4),
            }

        return BacktestTearsheet(
            symbol=self.spec.symbol,
            initial_capital=round(init_cap, 2),
            final_equity=round(final_equity, 2),
            net_profit=round(net_profit, 2),
            net_return_pct=round(net_ret_pct, 3),
            total_trades=total_trades,
            winning_trades=int(len(wins)),
            losing_trades=int(len(losses)),
            win_rate_pct=round(win_rate, 2),
            profit_factor=round(profit_factor, 3),
            sharpe_ratio=round(sharpe, 3),
            sortino_ratio=round(sortino, 3),
            calmar_ratio=round(calmar, 3),
            max_drawdown_pct=round(max_dd_pct, 3),
            max_drawdown_usd=round(max_dd_usd, 2),
            expectancy_usd=round(expectancy_usd, 2),
            expectancy_r=round(expectancy_r, 4),
            avg_win_usd=round(avg_win, 2),
            avg_loss_usd=round(avg_loss, 2),
            avg_bars_held=round(avg_bars, 2),
            total_spread_cost_usd=round(float(sum(tr.spread_cost_usd for tr in trades)), 2),
            total_slippage_cost_usd=round(float(sum(tr.slippage_cost_usd for tr in trades)), 2),
            total_commission_usd=round(float(sum(tr.commission_usd for tr in trades)), 2),
            kill_switch_triggers=kill_switch_triggers,
            halted_days=halted_days,
            regime_breakdown=regime_breakdown,
            trades=trades,
            equity_curve=equity_curve,
        )
