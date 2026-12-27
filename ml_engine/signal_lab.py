"""Event-Study Signal Lab & Strict Anti-Overfitting Gate.

Implements:
1. Fixed, canonical, zero-tuned, strictly causal baseline trading signals.
2. Chronological purged walk-forward event-study forward return path analysis.
3. Vectorized block-bootstrap / Monte Carlo permutation test (>= 1,000 shuffles)
   with exact Benjamini-Hochberg FDR multiple-testing correction (q_value < 0.05).
4. Explicit no-"inverse-flip" overfitting policy (forbids auto-inverting weak
   signals unless validated on a strictly disjoint future holdout after full
   spread + slippage costs).
5. Chronological time-slice and causal volatility regime stability check
   (rejects any signal whose edge collapses in >= 40% of evaluated regimes).
6. Downsampled normalized forward path arrays (<= 300 trajectories per view)
   ready for Cosmic Obsidian Canvas fan-chart rendering.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Any, Mapping, Sequence

import numpy as np

# ---------------------------------------------------------------------------
# Fixed, Canonical, Zero-Tuned Signal Definitions (Frozen)
# ---------------------------------------------------------------------------

CANONICAL_SIGNAL_NAMES: tuple[str, ...] = (
    "rsi_extreme",
    "prev_day_sr_bounce",
    "liquidity_sweep_reclaim",
    "fair_value_gap_retest",
    "fib_618_retrace",
    "macd_cross_12_26_9",
    "ma_cross_50_200",
    "double_top_bottom_break",
)

CANONICAL_SIGNAL_SPECS: Mapping[str, Mapping[str, Any]] = MappingProxyType(
    {
        "rsi_extreme": MappingProxyType(
            {
                "label": "RSI Extreme (14: <30 / >70)",
                "period": 14,
                "oversold": 30.0,
                "overbought": 70.0,
                "description": "Wilder RSI-14 crossing strictly below 30 (long) or above 70 (short).",
            }
        ),
        "prev_day_sr_bounce": MappingProxyType(
            {
                "label": "Prev Day S/R First Bounce",
                "session_seconds": 86400,
                "description": "First touch and close rejection off completed prior UTC day High/Low.",
            }
        ),
        "liquidity_sweep_reclaim": MappingProxyType(
            {
                "label": "Liquidity Sweep & Reclaim",
                "session_seconds": 86400,
                "description": "Sweep beyond prior UTC day High/Low followed by close reclaim back inside.",
            }
        ),
        "fair_value_gap_retest": MappingProxyType(
            {
                "label": "3-Candle FVG Retest",
                "max_age_bars": 48,
                "max_active_gaps": 20,
                "description": "First retest of an unmitigated 3-candle Fair Value Gap formed strictly prior.",
            }
        ),
        "fib_618_retrace": MappingProxyType(
            {
                "label": "Fib 0.618 Retracement",
                "fractal_len": 5,
                "retrace_entry": 0.618,
                "retrace_invalidation": 0.786,
                "description": "Retracement to 0.618 between causally confirmed fractal swing pivots.",
            }
        ),
        "macd_cross_12_26_9": MappingProxyType(
            {
                "label": "MACD Cross (12/26/9)",
                "fast": 12,
                "slow": 26,
                "signal": 9,
                "description": "Canonical EMA(12)-EMA(26) line crossing its EMA(9) signal line.",
            }
        ),
        "ma_cross_50_200": MappingProxyType(
            {
                "label": "MA Cross (50/200)",
                "fast": 50,
                "slow": 200,
                "description": "Canonical SMA(50) crossing SMA(200) (Golden / Death Cross).",
            }
        ),
        "double_top_bottom_break": MappingProxyType(
            {
                "label": "Double Top/Bottom Break",
                "fractal_len": 5,
                "min_separation": 10,
                "max_separation": 120,
                "tolerance_atr": 0.5,
                "description": "Neckline break of causally confirmed twin fractal highs/lows within 0.5 ATR.",
            }
        ),
    }
)

DEFAULT_HORIZONS_MINUTES: Mapping[str, int] = MappingProxyType(
    {
        "30m": 30,
        "1h": 60,
        "2h": 120,
        "4h": 240,
    }
)


# ---------------------------------------------------------------------------
# OHLCV Normalization & Strictly Causal Indicators
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class OHLCVData:
    """Normalized contiguous OHLCV arrays in chronological order."""

    time: np.ndarray  # int64 unix seconds
    open: np.ndarray  # float64
    high: np.ndarray  # float64
    low: np.ndarray  # float64
    close: np.ndarray  # float64
    volume: np.ndarray  # float64
    symbol: str = "UNKNOWN"
    timeframe: str = "M15"

    def __len__(self) -> int:
        return int(self.close.shape[0])

    def slice(self, start: int, end: int) -> "OHLCVData":
        return OHLCVData(
            time=self.time[start:end].copy(),
            open=self.open[start:end].copy(),
            high=self.high[start:end].copy(),
            low=self.low[start:end].copy(),
            close=self.close[start:end].copy(),
            volume=self.volume[start:end].copy(),
            symbol=self.symbol,
            timeframe=self.timeframe,
        )


def _to_unix_seconds(raw_time: np.ndarray | Sequence[Any] | None, n: int) -> np.ndarray:
    if raw_time is None:
        return (1_700_000_000 + np.arange(n, dtype=np.int64) * 900).astype(np.int64)
    arr = np.asarray(raw_time)
    if np.issubdtype(arr.dtype, np.datetime64):
        return (arr.astype("datetime64[s]").astype(np.int64)).copy()
    t = arr.astype(np.float64)
    finite = t[np.isfinite(t)]
    if finite.size > 0 and float(np.median(finite)) > 1e12:
        t = t / 1000.0
    return t.astype(np.int64)


def normalize_ohlcv(
    data: OHLCVData | Mapping[str, Any] | Sequence[Mapping[str, Any]] | Any,
    symbol: str = "UNKNOWN",
    timeframe: str = "M15",
) -> OHLCVData:
    """Normalize DataFrame, column dict, candle-dict list, or OHLCVData."""
    if isinstance(data, OHLCVData):
        return data

    # pandas DataFrame or duck-typed frame
    if hasattr(data, "columns") and hasattr(data, "__getitem__"):
        cols = {str(c).lower(): c for c in data.columns}
        o = np.asarray(data[cols["open"]], dtype=np.float64)
        h = np.asarray(data[cols["high"]], dtype=np.float64)
        l = np.asarray(data[cols["low"]], dtype=np.float64)
        c = np.asarray(data[cols["close"]], dtype=np.float64)
        vol_key = cols.get("volume") or cols.get("tick_volume")
        v = np.asarray(data[vol_key], dtype=np.float64) if vol_key else np.ones_like(c)
        t_key = cols.get("time") or cols.get("timestamp")
        if t_key is not None:
            raw_t = data[t_key].to_numpy() if hasattr(data[t_key], "to_numpy") else data[t_key]
        else:
            raw_t = None
        t = _to_unix_seconds(raw_t, len(c))
    elif isinstance(data, Mapping):
        lower = {str(k).lower(): v for k, v in data.items()}
        o = np.asarray(lower["open"], dtype=np.float64)
        h = np.asarray(lower["high"], dtype=np.float64)
        l = np.asarray(lower["low"], dtype=np.float64)
        c = np.asarray(lower["close"], dtype=np.float64)
        v_raw = lower.get("volume", lower.get("tick_volume"))
        v = np.asarray(v_raw, dtype=np.float64) if v_raw is not None else np.ones_like(c)
        t_raw = lower.get("time", lower.get("timestamp"))
        t = _to_unix_seconds(t_raw, len(c))
    elif isinstance(data, Sequence) and not isinstance(data, (str, bytes)):
        if len(data) == 0:
            empty_f = np.empty(0, dtype=np.float64)
            return OHLCVData(
                time=np.empty(0, dtype=np.int64),
                open=empty_f,
                high=empty_f,
                low=empty_f,
                close=empty_f,
                volume=empty_f,
                symbol=symbol,
                timeframe=timeframe,
            )
        o = np.array([float(r["open"]) for r in data], dtype=np.float64)
        h = np.array([float(r["high"]) for r in data], dtype=np.float64)
        l = np.array([float(r["low"]) for r in data], dtype=np.float64)
        c = np.array([float(r["close"]) for r in data], dtype=np.float64)
        v = np.array(
            [float(r.get("volume", r.get("tick_volume", 1.0))) for r in data],
            dtype=np.float64,
        )
        if "time" in data[0]:
            t = _to_unix_seconds([r["time"] for r in data], len(c))
        elif "timestamp" in data[0]:
            t = _to_unix_seconds([r["timestamp"] for r in data], len(c))
        else:
            t = _to_unix_seconds(None, len(c))
    else:
        raise TypeError(f"Unsupported OHLCV input type: {type(data)!r}")

    n = len(c)
    if not (len(o) == len(h) == len(l) == len(v) == len(t) == n):
        raise ValueError("OHLCV arrays must all have equal length.")

    return OHLCVData(
        time=t,
        open=o,
        high=h,
        low=l,
        close=c,
        volume=v,
        symbol=symbol,
        timeframe=timeframe,
    )


def infer_bar_minutes(timestamps: np.ndarray, default_minutes: float = 15.0) -> float:
    """Infer bar spacing in minutes from median positive timestamp delta."""
    if len(timestamps) < 2:
        return default_minutes
    diffs = np.diff(timestamps.astype(np.int64))
    pos = diffs[diffs > 0]
    if pos.size == 0:
        return default_minutes
    minutes = float(np.median(pos)) / 60.0
    if minutes <= 0.0 or not np.isfinite(minutes):
        return default_minutes
    return minutes


def causal_ema(arr: np.ndarray, period: int) -> np.ndarray:
    """Strictly causal Exponential Moving Average (seeded from bar 0)."""
    x = np.asarray(arr, dtype=np.float64)
    n = x.shape[0]
    out = np.empty(n, dtype=np.float64)
    if n == 0:
        return out
    alpha = 2.0 / (float(period) + 1.0)
    one_minus = 1.0 - alpha
    out[0] = x[0]
    for i in range(1, n):
        out[i] = alpha * x[i] + one_minus * out[i - 1]
    return out


def causal_sma(arr: np.ndarray, period: int) -> np.ndarray:
    """Strictly causal Simple Moving Average (NaN before warmup completes)."""
    x = np.asarray(arr, dtype=np.float64)
    n = x.shape[0]
    out = np.full(n, np.nan, dtype=np.float64)
    if period <= 0 or n < period:
        return out
    csum = np.cumsum(x, dtype=np.float64)
    out[period - 1] = csum[period - 1] / period
    if n > period:
        out[period:] = (csum[period:] - csum[:-period]) / period
    return out


def causal_atr(
    high: np.ndarray,
    low: np.ndarray,
    close: np.ndarray,
    period: int = 14,
) -> np.ndarray:
    """Strictly causal Wilder ATR (NaN prior to index ``period``)."""
    h = np.asarray(high, dtype=np.float64)
    l = np.asarray(low, dtype=np.float64)
    c = np.asarray(close, dtype=np.float64)
    n = c.shape[0]
    atr = np.full(n, np.nan, dtype=np.float64)
    if n <= period:
        return atr

    tr = np.empty(n, dtype=np.float64)
    tr[0] = h[0] - l[0]
    prev_c = c[:-1]
    tr[1:] = np.maximum(
        h[1:] - l[1:],
        np.maximum(np.abs(h[1:] - prev_c), np.abs(l[1:] - prev_c)),
    )

    first = float(np.mean(tr[1 : period + 1]))
    atr[period] = first
    inv_p = 1.0 / float(period)
    pm1 = float(period - 1)
    for i in range(period + 1, n):
        atr[i] = (atr[i - 1] * pm1 + tr[i]) * inv_p
    return atr


def causal_rsi(close: np.ndarray, period: int = 14) -> np.ndarray:
    """Strictly causal Wilder RSI (NaN prior to index ``period``)."""
    c = np.asarray(close, dtype=np.float64)
    n = c.shape[0]
    rsi = np.full(n, np.nan, dtype=np.float64)
    if n <= period:
        return rsi

    deltas = np.diff(c)
    gains = np.where(deltas > 0.0, deltas, 0.0)
    losses = np.where(deltas < 0.0, -deltas, 0.0)

    avg_gain = float(np.mean(gains[:period]))
    avg_loss = float(np.mean(losses[:period]))
    if avg_loss == 0.0:
        rsi[period] = 100.0 if avg_gain > 0.0 else 50.0
    else:
        rs = avg_gain / avg_loss
        rsi[period] = 100.0 - (100.0 / (1.0 + rs))

    inv_p = 1.0 / float(period)
    pm1 = float(period - 1)
    for i in range(period, n - 1):
        avg_gain = (avg_gain * pm1 + float(gains[i])) * inv_p
        avg_loss = (avg_loss * pm1 + float(losses[i])) * inv_p
        if avg_loss == 0.0:
            rsi[i + 1] = 100.0 if avg_gain > 0.0 else 50.0
        else:
            rs = avg_gain / avg_loss
            rsi[i + 1] = 100.0 - (100.0 / (1.0 + rs))
    return rsi


def causal_realized_vol(close: np.ndarray, window: int = 20) -> np.ndarray:
    """Strictly causal trailing realized volatility of log returns."""
    c = np.asarray(close, dtype=np.float64)
    n = c.shape[0]
    vol = np.full(n, np.nan, dtype=np.float64)
    if n <= window:
        return vol
    safe_c = np.maximum(c, 1e-12)
    rets = np.diff(np.log(safe_c), prepend=np.log(safe_c[0]))
    for i in range(window, n):
        vol[i] = float(np.std(rets[i - window + 1 : i + 1], ddof=0))
    return vol


# ---------------------------------------------------------------------------
# Non-Parametric Candidate Signal Library (All Strictly Causal)
# ---------------------------------------------------------------------------


def _sig_rsi_extreme(ohlcv: OHLCVData) -> np.ndarray:
    spec = CANONICAL_SIGNAL_SPECS["rsi_extreme"]
    period = int(spec["period"])
    os_lvl = float(spec["oversold"])
    ob_lvl = float(spec["overbought"])

    n = len(ohlcv)
    sig = np.zeros(n, dtype=np.int8)
    rsi = causal_rsi(ohlcv.close, period=period)
    for t in range(period + 1, n):
        prev_r = rsi[t - 1]
        cur_r = rsi[t]
        if not (np.isfinite(prev_r) and np.isfinite(cur_r)):
            continue
        if prev_r >= os_lvl and cur_r < os_lvl:
            sig[t] = 1
        elif prev_r <= ob_lvl and cur_r > ob_lvl:
            sig[t] = -1
    return sig


def _sig_prev_day_sr_bounce(ohlcv: OHLCVData) -> np.ndarray:
    spec = CANONICAL_SIGNAL_SPECS["prev_day_sr_bounce"]
    day_sec = int(spec["session_seconds"])

    n = len(ohlcv)
    sig = np.zeros(n, dtype=np.int8)
    if n == 0:
        return sig

    day_ids = ohlcv.time // day_sec
    cur_day = int(day_ids[0])
    cur_high = float(ohlcv.high[0])
    cur_low = float(ohlcv.low[0])

    prev_high = np.nan
    prev_low = np.nan
    touched_high_today = False
    touched_low_today = False

    for t in range(1, n):
        d = int(day_ids[t])
        h_t = float(ohlcv.high[t])
        l_t = float(ohlcv.low[t])
        c_t = float(ohlcv.close[t])

        if d != cur_day:
            prev_high = cur_high
            prev_low = cur_low
            cur_day = d
            cur_high = h_t
            cur_low = l_t
            touched_high_today = False
            touched_low_today = False
        else:
            if h_t > cur_high:
                cur_high = h_t
            if l_t < cur_low:
                cur_low = l_t

        if not (np.isfinite(prev_high) and np.isfinite(prev_low)):
            continue

        touch_low_now = (not touched_low_today) and (l_t <= prev_low)
        touch_high_now = (not touched_high_today) and (h_t >= prev_high)

        if touch_low_now and touch_high_now:
            touched_low_today = True
            touched_high_today = True
            sig[t] = 0
        elif touch_low_now:
            touched_low_today = True
            if c_t > prev_low:
                sig[t] = 1
        elif touch_high_now:
            touched_high_today = True
            if c_t < prev_high:
                sig[t] = -1
    return sig


def _sig_liquidity_sweep_reclaim(ohlcv: OHLCVData) -> np.ndarray:
    spec = CANONICAL_SIGNAL_SPECS["liquidity_sweep_reclaim"]
    day_sec = int(spec["session_seconds"])

    n = len(ohlcv)
    sig = np.zeros(n, dtype=np.int8)
    if n == 0:
        return sig

    day_ids = ohlcv.time // day_sec
    cur_day = int(day_ids[0])
    cur_high = float(ohlcv.high[0])
    cur_low = float(ohlcv.low[0])

    prev_high = np.nan
    prev_low = np.nan
    reclaimed_low_today = False
    reclaimed_high_today = False

    for t in range(1, n):
        d = int(day_ids[t])
        o_t = float(ohlcv.open[t])
        h_t = float(ohlcv.high[t])
        l_t = float(ohlcv.low[t])
        c_t = float(ohlcv.close[t])
        prev_c = float(ohlcv.close[t - 1])

        if d != cur_day:
            prev_high = cur_high
            prev_low = cur_low
            cur_day = d
            cur_high = h_t
            cur_low = l_t
            reclaimed_low_today = False
            reclaimed_high_today = False
        else:
            if h_t > cur_high:
                cur_high = h_t
            if l_t < cur_low:
                cur_low = l_t

        if not (np.isfinite(prev_high) and np.isfinite(prev_low) and prev_high > prev_low):
            continue

        inside = prev_low < c_t < prev_high
        bull_sweep = (
            (not reclaimed_low_today)
            and (l_t < prev_low or prev_c < prev_low)
            and inside
            and (c_t > o_t)
        )
        bear_sweep = (
            (not reclaimed_high_today)
            and (h_t > prev_high or prev_c > prev_high)
            and inside
            and (c_t < o_t)
        )

        if bull_sweep and bear_sweep:
            reclaimed_low_today = True
            reclaimed_high_today = True
            sig[t] = 0
        elif bull_sweep:
            reclaimed_low_today = True
            sig[t] = 1
        elif bear_sweep:
            reclaimed_high_today = True
            sig[t] = -1
    return sig


def _sig_fair_value_gap_retest(ohlcv: OHLCVData) -> np.ndarray:
    spec = CANONICAL_SIGNAL_SPECS["fair_value_gap_retest"]
    max_age = int(spec["max_age_bars"])
    max_pool = int(spec["max_active_gaps"])

    n = len(ohlcv)
    sig = np.zeros(n, dtype=np.int8)
    high = ohlcv.high
    low = ohlcv.low
    close = ohlcv.close

    # Active gaps: tuples of (direction, gap_low, gap_high, created_idx)
    active_gaps: list[tuple[int, float, float, int]] = []

    for t in range(n):
        h_t = float(high[t])
        l_t = float(low[t])
        c_t = float(close[t])

        # 1. Evaluate strictly prior active FVGs against current bar t
        bull_hit = False
        bear_hit = False
        remaining: list[tuple[int, float, float, int]] = []

        for direction, gap_low, gap_high, created_idx in active_gaps:
            if t - created_idx > max_age:
                continue
            if direction == 1:
                if c_t < gap_low:
                    # Invalidated by close below gap
                    continue
                if l_t <= gap_high and c_t >= gap_low:
                    bull_hit = True
                    continue  # Consume on first retest
                remaining.append((direction, gap_low, gap_high, created_idx))
            else:
                if c_t > gap_high:
                    # Invalidated by close above gap
                    continue
                if h_t >= gap_low and c_t <= gap_high:
                    bear_hit = True
                    continue  # Consume on first retest
                remaining.append((direction, gap_low, gap_high, created_idx))

        active_gaps = remaining

        if bull_hit and not bear_hit:
            sig[t] = 1
        elif bear_hit and not bull_hit:
            sig[t] = -1

        # 2. After evaluating bar t, register any new 3-candle FVG completed at t
        if t >= 2:
            if float(low[t]) > float(high[t - 2]):
                active_gaps.append((1, float(high[t - 2]), float(low[t]), t))
            elif float(high[t]) < float(low[t - 2]):
                active_gaps.append((-1, float(high[t]), float(low[t - 2]), t))
            if len(active_gaps) > max_pool:
                active_gaps = active_gaps[-max_pool:]

    return sig


def _confirmed_pivots_at_bar(
    high: np.ndarray,
    low: np.ndarray,
    t: int,
    fractal_len: int,
) -> tuple[tuple[int, float] | None, tuple[int, float] | None]:
    """Check if pivot ``p = t - fractal_len`` is confirmed strictly using ``[t-2L..t]``."""
    if t < 2 * fractal_len:
        return None, None
    p = t - fractal_len
    start = t - 2 * fractal_len
    end = t + 1
    h_win = high[start:end]
    l_win = low[start:end]

    pivot_h: tuple[int, float] | None = None
    pivot_l: tuple[int, float] | None = None

    h_val = float(high[p])
    if h_val == float(np.max(h_win)) and int(np.sum(h_win == h_val)) == 1:
        pivot_h = (p, h_val)

    l_val = float(low[p])
    if l_val == float(np.min(l_win)) and int(np.sum(l_win == l_val)) == 1:
        pivot_l = (p, l_val)

    return pivot_h, pivot_l


def _sig_fib_618_retrace(ohlcv: OHLCVData) -> np.ndarray:
    spec = CANONICAL_SIGNAL_SPECS["fib_618_retrace"]
    L = int(spec["fractal_len"])
    r_entry = float(spec["retrace_entry"])
    r_inv = float(spec["retrace_invalidation"])

    n = len(ohlcv)
    sig = np.zeros(n, dtype=np.int8)
    high = ohlcv.high
    low = ohlcv.low
    close = ohlcv.close

    last_high: tuple[int, float] | None = None
    last_low: tuple[int, float] | None = None
    fired_pairs: set[tuple[int, int]] = set()

    for t in range(2 * L, n):
        ph, pl = _confirmed_pivots_at_bar(high, low, t, L)
        if ph is not None:
            last_high = ph
        if pl is not None:
            last_low = pl

        if last_high is None or last_low is None:
            continue

        idx_h, p_h = last_high
        idx_l, p_l = last_low
        if p_h <= p_l or idx_h == idx_l:
            continue

        pair_key = (idx_l, idx_h)
        if pair_key in fired_pairs:
            continue

        swing = p_h - p_l
        l_t = float(low[t])
        h_t = float(high[t])
        c_t = float(close[t])

        if idx_h > idx_l:
            # Confirmed upswing: wait for pullback to 0.618 holding above 0.786
            fib_618 = p_h - r_entry * swing
            fib_786 = p_h - r_inv * swing
            if l_t <= fib_618 and c_t >= fib_786:
                sig[t] = 1
                fired_pairs.add(pair_key)
        else:
            # Confirmed downswing: wait for bounce to 0.618 holding below 0.786
            fib_618 = p_l + r_entry * swing
            fib_786 = p_l + r_inv * swing
            if h_t >= fib_618 and c_t <= fib_786:
                sig[t] = -1
                fired_pairs.add(pair_key)

    return sig


def _sig_macd_cross_12_26_9(ohlcv: OHLCVData) -> np.ndarray:
    spec = CANONICAL_SIGNAL_SPECS["macd_cross_12_26_9"]
    fast_p = int(spec["fast"])
    slow_p = int(spec["slow"])
    sig_p = int(spec["signal"])

    n = len(ohlcv)
    sig = np.zeros(n, dtype=np.int8)
    warmup = slow_p + sig_p - 1
    if n <= warmup:
        return sig

    ema_fast = causal_ema(ohlcv.close, fast_p)
    ema_slow = causal_ema(ohlcv.close, slow_p)
    macd_line = ema_fast - ema_slow
    signal_line = causal_ema(macd_line, sig_p)
    hist = macd_line - signal_line

    for t in range(warmup, n):
        if hist[t - 1] <= 0.0 and hist[t] > 0.0:
            sig[t] = 1
        elif hist[t - 1] >= 0.0 and hist[t] < 0.0:
            sig[t] = -1
    return sig


def _sig_ma_cross_50_200(ohlcv: OHLCVData) -> np.ndarray:
    spec = CANONICAL_SIGNAL_SPECS["ma_cross_50_200"]
    fast_p = int(spec["fast"])
    slow_p = int(spec["slow"])

    n = len(ohlcv)
    sig = np.zeros(n, dtype=np.int8)
    if n <= slow_p:
        return sig

    sma_fast = causal_sma(ohlcv.close, fast_p)
    sma_slow = causal_sma(ohlcv.close, slow_p)
    diff = sma_fast - sma_slow

    for t in range(slow_p, n):
        prev_d = diff[t - 1]
        cur_d = diff[t]
        if not (np.isfinite(prev_d) and np.isfinite(cur_d)):
            continue
        if prev_d <= 0.0 and cur_d > 0.0:
            sig[t] = 1
        elif prev_d >= 0.0 and cur_d < 0.0:
            sig[t] = -1
    return sig


def _sig_double_top_bottom_break(ohlcv: OHLCVData) -> np.ndarray:
    spec = CANONICAL_SIGNAL_SPECS["double_top_bottom_break"]
    L = int(spec["fractal_len"])
    min_sep = int(spec["min_separation"])
    max_sep = int(spec["max_separation"])
    tol_atr = float(spec["tolerance_atr"])

    n = len(ohlcv)
    sig = np.zeros(n, dtype=np.int8)
    high = ohlcv.high
    low = ohlcv.low
    close = ohlcv.close
    atr = causal_atr(high, low, close, period=14)

    swing_highs: list[tuple[int, float]] = []
    swing_lows: list[tuple[int, float]] = []
    fired_tops: set[tuple[int, int]] = set()
    fired_bottoms: set[tuple[int, int]] = set()

    for t in range(max(2 * L, 15), n):
        ph, pl = _confirmed_pivots_at_bar(high, low, t, L)
        if ph is not None:
            swing_highs.append(ph)
            if len(swing_highs) > 6:
                swing_highs = swing_highs[-6:]
        if pl is not None:
            swing_lows.append(pl)
            if len(swing_lows) > 6:
                swing_lows = swing_lows[-6:]

        cur_atr = atr[t]
        if not np.isfinite(cur_atr):
            continue
        tol = tol_atr * max(float(cur_atr), 1e-6 * float(close[t]))
        c_t = float(close[t])
        prev_c = float(close[t - 1])

        top_fire = False
        bot_fire = False

        if len(swing_highs) >= 2:
            (i1, h1), (i2, h2) = swing_highs[-2], swing_highs[-1]
            key = (i1, i2)
            sep = i2 - i1
            if (
                key not in fired_tops
                and min_sep <= sep <= max_sep
                and t >= i2 + L
                and abs(h1 - h2) <= tol
            ):
                neck = float(np.min(low[i1 : i2 + 1]))
                if c_t < neck and prev_c >= neck:
                    top_fire = True
                    fired_tops.add(key)

        if len(swing_lows) >= 2:
            (i1, l1), (i2, l2) = swing_lows[-2], swing_lows[-1]
            key = (i1, i2)
            sep = i2 - i1
            if (
                key not in fired_bottoms
                and min_sep <= sep <= max_sep
                and t >= i2 + L
                and abs(l1 - l2) <= tol
            ):
                neck = float(np.max(high[i1 : i2 + 1]))
                if c_t > neck and prev_c <= neck:
                    bot_fire = True
                    fired_bottoms.add(key)

        if bot_fire and not top_fire:
            sig[t] = 1
        elif top_fire and not bot_fire:
            sig[t] = -1

    return sig


_SIGNAL_DETECTORS = {
    "rsi_extreme": _sig_rsi_extreme,
    "prev_day_sr_bounce": _sig_prev_day_sr_bounce,
    "liquidity_sweep_reclaim": _sig_liquidity_sweep_reclaim,
    "fair_value_gap_retest": _sig_fair_value_gap_retest,
    "fib_618_retrace": _sig_fib_618_retrace,
    "macd_cross_12_26_9": _sig_macd_cross_12_26_9,
    "ma_cross_50_200": _sig_ma_cross_50_200,
    "double_top_bottom_break": _sig_double_top_bottom_break,
}


def detect_signal(
    name: str,
    ohlcv: OHLCVData | Mapping[str, Any] | Sequence[Mapping[str, Any]] | Any,
) -> np.ndarray:
    """Compute a single canonical, strictly causal signal array in {-1, 0, +1}."""
    if name not in _SIGNAL_DETECTORS:
        raise ValueError(
            f"Unknown canonical signal '{name}'. Expected one of {CANONICAL_SIGNAL_NAMES}."
        )
    norm = normalize_ohlcv(ohlcv)
    return _SIGNAL_DETECTORS[name](norm)


def detect_all_signals(
    ohlcv: OHLCVData | Mapping[str, Any] | Sequence[Mapping[str, Any]] | Any,
    names: Sequence[str] | None = None,
) -> dict[str, np.ndarray]:
    """Compute all canonical strictly causal signals as int8 arrays."""
    norm = normalize_ohlcv(ohlcv)
    target_names = tuple(names) if names is not None else CANONICAL_SIGNAL_NAMES
    out: dict[str, np.ndarray] = {}
    for name in target_names:
        if name not in _SIGNAL_DETECTORS:
            raise ValueError(f"Unknown canonical signal '{name}'.")
        out[name] = _SIGNAL_DETECTORS[name](norm)
    return out


# ---------------------------------------------------------------------------
# Multiple-Testing Statistics: Block-Bootstrap Permutation & BH FDR
# ---------------------------------------------------------------------------


def benjamini_hochberg_fdr(p_values: Sequence[float] | np.ndarray) -> np.ndarray:
    """Compute exact Benjamini-Hochberg step-up adjusted q-values."""
    p = np.asarray(p_values, dtype=np.float64)
    m = p.shape[0]
    if m == 0:
        return np.empty(0, dtype=np.float64)

    p_clipped = np.clip(np.where(np.isfinite(p), p, 1.0), 0.0, 1.0)
    order = np.argsort(p_clipped, kind="mergesort")
    ranked = p_clipped[order]
    ranks = np.arange(1, m + 1, dtype=np.float64)
    scaled = ranked * (float(m) / ranks)
    # Enforce monotonicity from largest rank down to smallest
    q_sorted = np.minimum.accumulate(scaled[::-1])[::-1]
    q_sorted = np.clip(q_sorted, 0.0, 1.0)

    q = np.empty(m, dtype=np.float64)
    q[order] = q_sorted
    return q


def block_bootstrap_permutation_test(
    event_rel_indices: np.ndarray,
    event_directions: np.ndarray,
    forward_returns_oos: np.ndarray,
    block_size: int = 8,
    n_permutations: int = 1000,
    seed: int = 42,
    cost_fraction: float = 0.0,
) -> tuple[float, float, float]:
    """Vectorized block-bootstrap / circular block-shift permutation test.

    Preserves autocorrelation of overlapping forward returns within blocks of
    length ``block_size`` while decoupling signal event timing from market
    returns. Tests the one-sided null hypothesis H0: E[dir * r_fwd - cost] <= 0.

    Returns ``(p_value, observed_mean_net_return, null_mean_return)``.
    """
    n_events = int(event_rel_indices.shape[0])
    m = int(forward_returns_oos.shape[0])
    if n_events == 0 or m == 0:
        return 1.0, 0.0, 0.0

    dirs = event_directions.astype(np.float64)
    idx = event_rel_indices.astype(np.int64)
    obs_rets = dirs * forward_returns_oos[idx] - cost_fraction
    t_obs = float(np.mean(obs_rets))

    if n_permutations < 1:
        raise ValueError("n_permutations must be >= 1.")

    b_len = max(1, min(int(block_size), m))
    # Divide event sequence into contiguous blocks (preserving local clustering)
    block_ids = np.arange(n_events, dtype=np.int64) // b_len
    block_offsets = np.arange(n_events, dtype=np.int64) % b_len
    n_blocks = int(block_ids[-1]) + 1

    rng = np.random.default_rng(seed)
    # Chunked vectorization keeps memory bounded for large event counts
    chunk_size = max(1, min(n_permutations, int(250_000 // max(1, n_events))))
    exceed_count = 0
    perm_sum = 0.0
    total_done = 0

    while total_done < n_permutations:
        cur = min(chunk_size, n_permutations - total_done)
        starts = rng.integers(0, m, size=(cur, n_blocks), dtype=np.int64)
        mapped = (starts[:, block_ids] + block_offsets[None, :]) % m
        sampled = forward_returns_oos[mapped] * dirs[None, :] - cost_fraction
        t_perm = np.mean(sampled, axis=1)
        exceed_count += int(np.sum(t_perm >= t_obs - 1e-15))
        perm_sum += float(np.sum(t_perm))
        total_done += cur

    p_value = float((1 + exceed_count) / (n_permutations + 1))
    null_mean = float(perm_sum / n_permutations)
    return p_value, t_obs, null_mean


# ---------------------------------------------------------------------------
# Configuration, Data Models & Downsampling
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class SignalLabConfig:
    """Configuration for the Event-Study Signal Lab & Anti-Overfitting Gate."""

    horizons_minutes: Mapping[str, int] = field(
        default_factory=lambda: dict(DEFAULT_HORIZONS_MINUTES)
    )
    primary_horizon: str = "1h"
    is_ratio: float = 0.35
    n_folds: int = 5
    n_permutations: int = 1000
    fdr_alpha: float = 0.05
    spread_bps: float = 1.5
    slippage_bps: float = 0.5
    min_oos_events: int = 20
    min_hit_rate: float = 0.50
    max_regime_collapse_ratio: float = 0.40
    min_regime_events: int = 3
    min_populated_regimes: int = 3
    regime_hit_rate_floor: float = 0.45
    max_fan_paths: int = 300
    vol_window: int = 20
    seed: int = 42

    @property
    def round_trip_cost_fraction(self) -> float:
        """Full round-trip transaction cost (spread + entry/exit slippage)."""
        return (float(self.spread_bps) + 2.0 * float(self.slippage_bps)) / 10_000.0


def _downsample_group(paths: list[list[float]], cap: int) -> list[list[float]]:
    """Deterministic stratified quantile selection sorted by terminal ATR value."""
    n = len(paths)
    if cap <= 0 or n == 0:
        return []
    if n <= cap:
        return paths
    sorted_paths = sorted(paths, key=lambda p: p[-1] if p else 0.0)
    if cap == 1:
        return [sorted_paths[n // 2]]
    indices = np.linspace(0, n - 1, cap, dtype=int)
    return [sorted_paths[int(i)] for i in indices]


def _downsample_fan_paths(
    correct_paths: list[list[float]],
    wrong_paths: list[list[float]],
    max_total: int = 300,
) -> tuple[list[list[float]], list[list[float]]]:
    """Proportionally cap correct + wrong paths at ``max_total`` trajectories."""
    n_c = len(correct_paths)
    n_w = len(wrong_paths)
    total = n_c + n_w
    if total <= max_total:
        return correct_paths, wrong_paths
    if max_total <= 0:
        return [], []

    cap_c = int(round(max_total * (n_c / total)))
    if n_c > 0 and cap_c == 0:
        cap_c = 1
    if n_w > 0 and cap_c >= max_total:
        cap_c = max(0, max_total - 1)
    cap_w = max_total - cap_c

    # Reallocate unused budget if one side has fewer paths than its share
    if cap_c > n_c:
        cap_w = min(n_w, cap_w + (cap_c - n_c))
        cap_c = n_c
    if cap_w > n_w:
        cap_c = min(n_c, cap_c + (cap_w - n_w))
        cap_w = n_w

    return _downsample_group(correct_paths, cap_c), _downsample_group(wrong_paths, cap_w)


def _compute_median_path(paths: list[list[float]], path_len: int) -> list[float]:
    if not paths or path_len <= 0:
        return []
    arr = np.asarray(paths, dtype=np.float64)
    med = np.median(arr, axis=0)
    return [round(float(x), 4) for x in med]


def _summarize_path_slice(
    raw_correct: list[list[float]],
    raw_wrong: list[list[float]],
    horizon_stats: dict[str, dict[str, Any]],
    primary_horizon: str,
    max_fan_paths: int,
    path_len: int,
) -> dict[str, Any]:
    total_events = len(raw_correct) + len(raw_wrong)
    ds_correct, ds_wrong = _downsample_fan_paths(raw_correct, raw_wrong, max_fan_paths)
    all_raw = raw_correct + raw_wrong
    primary = horizon_stats.get(primary_horizon, {})
    return {
        "event_count": total_events,
        "correct_count": len(raw_correct),
        "wrong_count": len(raw_wrong),
        "hit_rate": primary.get("hit_rate", 0.0),
        "gross_expectancy_bps": primary.get("gross_expectancy_bps", 0.0),
        "net_expectancy_bps": primary.get("net_expectancy_bps", 0.0),
        "net_expectancy": primary.get("net_expectancy", 0.0),
        "correct_paths": ds_correct,
        "wrong_paths": ds_wrong,
        "median_correct_path": _compute_median_path(raw_correct, path_len),
        "median_wrong_path": _compute_median_path(raw_wrong, path_len),
        "median_all_path": _compute_median_path(all_raw, path_len),
        "horizons": horizon_stats,
    }


@dataclass
class SignalEvaluation:
    """Full anti-overfitting audit record for one canonical candidate signal."""

    name: str
    label: str
    description: str
    oos_event_count: int
    is_event_count: int
    oos_hit_rate: float
    is_hit_rate: float
    gross_expectancy_bps: float
    net_expectancy_bps: float
    net_expectancy: float
    p_value: float
    q_value: float
    null_mean_bps: float
    regime_stability_score: float
    collapsed_regime_ratio: float
    collapsed_regimes: int
    evaluated_regimes: int
    regimes: list[dict[str, Any]]
    passed: bool
    badge: str  # "PASS" | "REJECT"
    rejection_reasons: list[str]
    inverse_flip_blocked: bool
    inverse_audit: dict[str, Any]
    in_sample: dict[str, Any]
    out_of_sample: dict[str, Any]
    horizon_bars: dict[str, int]
    primary_horizon: str

    def to_api_dict(self) -> dict[str, Any]:
        """Serialize for ``GET /api/ml/signal-lab/{symbol}``."""
        return {
            "name": self.name,
            "label": self.label,
            "description": self.description,
            "badge": self.badge,
            "passed": self.passed,
            "oos_event_count": self.oos_event_count,
            "is_event_count": self.is_event_count,
            "oos_hit_rate": round(self.oos_hit_rate, 4),
            "is_hit_rate": round(self.is_hit_rate, 4),
            "gross_expectancy_bps": round(self.gross_expectancy_bps, 3),
            "net_expectancy_bps": round(self.net_expectancy_bps, 3),
            "net_expectancy": round(self.net_expectancy, 6),
            "p_value": round(self.p_value, 6),
            "q_value": round(self.q_value, 6),
            "null_mean_bps": round(self.null_mean_bps, 3),
            "regime_stability_score": round(self.regime_stability_score, 4),
            "collapsed_regime_ratio": round(self.collapsed_regime_ratio, 4),
            "collapsed_regimes": self.collapsed_regimes,
            "evaluated_regimes": self.evaluated_regimes,
            "regimes": self.regimes,
            "rejection_reasons": self.rejection_reasons,
            "inverse_flip_blocked": self.inverse_flip_blocked,
            "inverse_audit": self.inverse_audit,
            # Top-level downsampled OOS paths for direct Cosmic Obsidian Canvas use
            "correct_paths": self.out_of_sample["correct_paths"],
            "wrong_paths": self.out_of_sample["wrong_paths"],
            "median_correct_path": self.out_of_sample["median_correct_path"],
            "median_wrong_path": self.out_of_sample["median_wrong_path"],
            "median_all_path": self.out_of_sample["median_all_path"],
            "in_sample": self.in_sample,
            "out_of_sample": self.out_of_sample,
            "horizon_bars": self.horizon_bars,
            "primary_horizon": self.primary_horizon,
        }


@dataclass
class SignalLabReport:
    """Complete Event-Study Signal Lab report across all candidate signals."""

    symbol: str
    timeframe: str
    data_source: str
    total_bars: int
    bar_minutes: float
    primary_horizon: str
    horizon_bars: dict[str, int]
    spread_bps: float
    slippage_bps: float
    round_trip_cost_bps: float
    n_permutations: int
    fdr_alpha: float
    is_bars: int
    oos_bars: int
    n_folds: int
    signals: list[SignalEvaluation]
    approved_signals: list[str]
    rejected_signals: list[str]
    warnings: list[str] = field(default_factory=list)

    def get_signal(self, name: str) -> SignalEvaluation | None:
        for s in self.signals:
            if s.name == name:
                return s
        return None

    def to_api_payload(self) -> dict[str, Any]:
        return {
            "symbol": self.symbol,
            "timeframe": self.timeframe,
            "data_source": self.data_source,
            "total_bars": self.total_bars,
            "bar_minutes": round(self.bar_minutes, 2),
            "primary_horizon": self.primary_horizon,
            "horizon_bars": self.horizon_bars,
            "max_horizon_bars": max(self.horizon_bars.values()) if self.horizon_bars else 0,
            "costs": {
                "spread_bps": self.spread_bps,
                "slippage_bps": self.slippage_bps,
                "round_trip_cost_bps": round(self.round_trip_cost_bps, 3),
            },
            "validation": {
                "n_permutations": self.n_permutations,
                "fdr_alpha": self.fdr_alpha,
                "is_bars": self.is_bars,
                "oos_bars": self.oos_bars,
                "n_folds": self.n_folds,
            },
            "summary": {
                "total_signals": len(self.signals),
                "approved_count": len(self.approved_signals),
                "rejected_count": len(self.rejected_signals),
                "approved_signals": self.approved_signals,
                "rejected_signals": self.rejected_signals,
            },
            "warnings": self.warnings,
            "signals": [s.to_api_dict() for s in self.signals],
        }


# ---------------------------------------------------------------------------
# SignalLab Validation Engine
# ---------------------------------------------------------------------------


class SignalLab:
    """Runs strictly causal event-study analysis & anti-overfitting gates."""

    def __init__(self, config: SignalLabConfig | None = None) -> None:
        self.config = config or SignalLabConfig()
        if self.config.primary_horizon not in self.config.horizons_minutes:
            raise ValueError(
                f"primary_horizon '{self.config.primary_horizon}' not in horizons_minutes."
            )

    def _resolve_horizon_bars(self, bar_minutes: float) -> dict[str, int]:
        out: dict[str, int] = {}
        for label, mins in self.config.horizons_minutes.items():
            out[label] = max(1, int(round(float(mins) / max(bar_minutes, 1e-6))))
        return out

    def _collect_events(
        self,
        sig_arr: np.ndarray,
        ohlcv: OHLCVData,
        atr: np.ndarray,
        horizon_bars: dict[str, int],
        max_h: int,
        cost_frac: float,
        allowed_ranges: Sequence[tuple[int, int, str]],
        vol_series: np.ndarray,
        vol_q33: float,
        vol_q67: float,
    ) -> tuple[
        list[int],
        list[int],
        list[str],
        list[str],
        list[list[float]],
        list[list[float]],
        dict[str, dict[str, Any]],
    ]:
        close = ohlcv.close
        primary_h = self.config.primary_horizon
        primary_bars = horizon_bars[primary_h]

        event_indices: list[int] = []
        event_dirs: list[int] = []
        event_folds: list[str] = []
        event_vol_regimes: list[str] = []
        raw_correct: list[list[float]] = []
        raw_wrong: list[list[float]] = []

        per_h_gross: dict[str, list[float]] = {k: [] for k in horizon_bars}
        per_h_net: dict[str, list[float]] = {k: [] for k in horizon_bars}
        per_h_wins: dict[str, list[float]] = {k: [] for k in horizon_bars}

        for start_i, end_i, fold_label in allowed_ranges:
            last_valid = min(end_i - max_h, len(close) - 1 - max_h)
            if last_valid < start_i:
                continue
            segment = sig_arr[start_i : last_valid + 1]
            local_hits = np.flatnonzero(segment != 0)
            for off in local_hits:
                t = start_i + int(off)
                d = int(sig_arr[t])
                entry = float(close[t])
                if entry <= 0.0 or not np.isfinite(entry):
                    continue
                atr_t = float(atr[t]) if np.isfinite(atr[t]) else 0.0
                if atr_t <= 0.0:
                    atr_t = max(entry * 0.001, 1e-9)

                # Normalized forward path in causal ATR units: k = 0..max_h
                fwd_closes = close[t : t + max_h + 1]
                norm_path = (d * (fwd_closes - entry)) / atr_t
                path_list = [round(float(x), 4) for x in norm_path]

                # Horizon returns (net of full round-trip spread + slippage)
                primary_net = 0.0
                for h_label, h_len in horizon_bars.items():
                    g_ret = d * (float(close[t + h_len]) - entry) / entry
                    n_ret = g_ret - cost_frac
                    per_h_gross[h_label].append(g_ret)
                    per_h_net[h_label].append(n_ret)
                    per_h_wins[h_label].append(1.0 if n_ret > 0.0 else 0.0)
                    if h_label == primary_h:
                        primary_net = n_ret

                event_indices.append(t)
                event_dirs.append(d)
                event_folds.append(fold_label)

                v_val = vol_series[t]
                if not np.isfinite(v_val) or not (np.isfinite(vol_q33) and np.isfinite(vol_q67)):
                    event_vol_regimes.append("vol_mid")
                elif v_val <= vol_q33:
                    event_vol_regimes.append("vol_low")
                elif v_val <= vol_q67:
                    event_vol_regimes.append("vol_mid")
                else:
                    event_vol_regimes.append("vol_high")

                if primary_net > 0.0:
                    raw_correct.append(path_list)
                else:
                    raw_wrong.append(path_list)

        horizon_stats: dict[str, dict[str, Any]] = {}
        for h_label, h_len in horizon_bars.items():
            g_arr = np.asarray(per_h_gross[h_label], dtype=np.float64)
            n_arr = np.asarray(per_h_net[h_label], dtype=np.float64)
            w_arr = np.asarray(per_h_wins[h_label], dtype=np.float64)
            if n_arr.size == 0:
                horizon_stats[h_label] = {
                    "bars": h_len,
                    "event_count": 0,
                    "hit_rate": 0.0,
                    "gross_expectancy_bps": 0.0,
                    "net_expectancy_bps": 0.0,
                    "net_expectancy": 0.0,
                }
            else:
                mean_g = float(np.mean(g_arr))
                mean_n = float(np.mean(n_arr))
                horizon_stats[h_label] = {
                    "bars": h_len,
                    "event_count": int(n_arr.size),
                    "hit_rate": round(float(np.mean(w_arr)), 4),
                    "gross_expectancy_bps": round(mean_g * 10_000.0, 3),
                    "net_expectancy_bps": round(mean_n * 10_000.0, 3),
                    "net_expectancy": round(mean_n, 6),
                }

        return (
            event_indices,
            event_dirs,
            event_folds,
            event_vol_regimes,
            raw_correct,
            raw_wrong,
            horizon_stats,
        )

    def _evaluate_regimes(
        self,
        event_indices: list[int],
        event_dirs: list[int],
        event_folds: list[str],
        event_vol_regimes: list[str],
        close: np.ndarray,
        primary_bars: int,
        cost_frac: float,
    ) -> tuple[list[dict[str, Any]], float, int, int]:
        cfg = self.config
        buckets: dict[str, tuple[str, list[float]]] = {}

        for idx, d, fold_lbl, vol_lbl in zip(
            event_indices, event_dirs, event_folds, event_vol_regimes
        ):
            entry = float(close[idx])
            n_ret = d * (float(close[idx + primary_bars]) - entry) / entry - cost_frac
            buckets.setdefault(fold_lbl, ("time_slice", []))[1].append(n_ret)
            buckets.setdefault(vol_lbl, ("volatility", []))[1].append(n_ret)

        ordered_keys = [f"fold_{k}" for k in range(1, cfg.n_folds + 1)] + [
            "vol_low",
            "vol_mid",
            "vol_high",
        ]
        regimes: list[dict[str, Any]] = []
        evaluated = 0
        collapsed = 0

        for key in ordered_keys:
            if key not in buckets:
                continue
            r_type, rets = buckets[key]
            n_r = len(rets)
            arr = np.asarray(rets, dtype=np.float64)
            hit_rate = float(np.mean(arr > 0.0)) if n_r > 0 else 0.0
            net_bps = float(np.mean(arr) * 10_000.0) if n_r > 0 else 0.0

            sufficient = n_r >= cfg.min_regime_events
            is_collapsed = False
            if sufficient:
                evaluated += 1
                is_collapsed = (net_bps <= 0.0) or (hit_rate < cfg.regime_hit_rate_floor)
                if is_collapsed:
                    collapsed += 1

            regimes.append(
                {
                    "name": key,
                    "type": r_type,
                    "event_count": n_r,
                    "evaluated": sufficient,
                    "hit_rate": round(hit_rate, 4),
                    "net_expectancy_bps": round(net_bps, 3),
                    "collapsed": is_collapsed,
                }
            )

        if evaluated < cfg.min_populated_regimes:
            collapse_ratio = 1.0
        else:
            collapse_ratio = float(collapsed / evaluated)

        return regimes, collapse_ratio, collapsed, evaluated

    def _audit_inverse_on_holdout(
        self,
        signal_name: str,
        parent_ohlcv: OHLCVData,
        holdout_ohlcv: OHLCVData,
        seed_offset: int,
    ) -> dict[str, Any]:
        """Independently test ``-signal`` on strictly disjoint future holdout data."""
        if holdout_ohlcv.time.size == 0:
            raise ValueError("inverse_holdout_ohlcv must not be empty.")
        if int(holdout_ohlcv.time[0]) <= int(parent_ohlcv.time[-1]):
            raise ValueError(
                "inverse_holdout_ohlcv must be strictly disjoint and chronologically after "
                "the primary dataset (no look-ahead / reuse overfitting allowed)."
            )

        cfg = self.config
        bar_min = infer_bar_minutes(holdout_ohlcv.time)
        h_bars = self._resolve_horizon_bars(bar_min)
        max_h = max(h_bars.values())
        primary_bars = h_bars[cfg.primary_horizon]
        cost_frac = cfg.round_trip_cost_fraction

        inv_sig = (-detect_signal(signal_name, holdout_ohlcv)).astype(np.int8)
        n_h = len(holdout_ohlcv)
        if n_h <= max_h + 2:
            return {
                "attempted": True,
                "allowed": False,
                "holdout_validated": False,
                "reason": "INSUFFICIENT_HOLDOUT_BARS",
            }

        # Split holdout into causal vol reference (first 30%) and folds
        vol_series = causal_realized_vol(holdout_ohlcv.close, cfg.vol_window)
        ref_end = max(cfg.vol_window + 1, int(n_h * 0.30))
        ref_vol = vol_series[:ref_end]
        ref_fin = ref_vol[np.isfinite(ref_vol)]
        q33, q67 = (
            (float(np.quantile(ref_fin, 0.33)), float(np.quantile(ref_fin, 0.67)))
            if ref_fin.size >= 5
            else (np.nan, np.nan)
        )

        # Build contiguous folds across the full holdout
        fold_edges = np.linspace(0, n_h, cfg.n_folds + 1, dtype=int)
        ranges = [
            (int(fold_edges[k]), int(fold_edges[k + 1]) - 1, f"fold_{k + 1}")
            for k in range(cfg.n_folds)
        ]
        atr = causal_atr(holdout_ohlcv.high, holdout_ohlcv.low, holdout_ohlcv.close, 14)

        ev_idx, ev_dir, ev_folds, ev_vols, _, _, h_stats = self._collect_events(
            inv_sig,
            holdout_ohlcv,
            atr,
            h_bars,
            max_h,
            cost_frac,
            ranges,
            vol_series,
            q33,
            q67,
        )
        n_ev = len(ev_idx)
        p_stats = h_stats[cfg.primary_horizon]
        hit_rate = float(p_stats["hit_rate"])
        net_bps = float(p_stats["net_expectancy_bps"])

        if n_ev < cfg.min_oos_events:
            return {
                "attempted": True,
                "allowed": False,
                "holdout_validated": False,
                "holdout_events": n_ev,
                "holdout_hit_rate": hit_rate,
                "holdout_net_expectancy_bps": net_bps,
                "holdout_p_value": 1.0,
                "reason": "INSUFFICIENT_HOLDOUT_EVENTS",
            }

        # Unsigned forward returns across the holdout domain
        max_start = n_h - 1 - primary_bars
        fwd_all = (
            holdout_ohlcv.close[primary_bars : max_start + 1 + primary_bars]
            - holdout_ohlcv.close[: max_start + 1]
        ) / np.maximum(holdout_ohlcv.close[: max_start + 1], 1e-12)

        rel_idx = np.asarray(ev_idx, dtype=np.int64)
        dirs_arr = np.asarray(ev_dir, dtype=np.int64)
        valid = rel_idx < len(fwd_all)
        p_val, _, _ = block_bootstrap_permutation_test(
            rel_idx[valid],
            dirs_arr[valid],
            fwd_all,
            block_size=max(primary_bars, 8),
            n_permutations=cfg.n_permutations,
            seed=cfg.seed + 10_000 + seed_offset,
            cost_fraction=cost_frac,
        )

        _, collapse_ratio, _, _ = self._evaluate_regimes(
            ev_idx, ev_dir, ev_folds, ev_vols, holdout_ohlcv.close, primary_bars, cost_frac
        )
        stability = 1.0 - collapse_ratio

        validated = (
            n_ev >= cfg.min_oos_events
            and hit_rate > 0.50
            and net_bps > 0.0
            and p_val < cfg.fdr_alpha
            and collapse_ratio < cfg.max_regime_collapse_ratio
        )
        return {
            "attempted": True,
            "allowed": bool(validated),
            "holdout_validated": bool(validated),
            "holdout_events": n_ev,
            "holdout_hit_rate": round(hit_rate, 4),
            "holdout_net_expectancy_bps": round(net_bps, 3),
            "holdout_p_value": round(p_val, 6),
            "holdout_regime_stability_score": round(stability, 4),
            "reason": (
                "INDEPENDENT_HOLDOUT_PASSED" if validated else "INDEPENDENT_HOLDOUT_FAILED"
            ),
        }

    def evaluate(
        self,
        ohlcv: OHLCVData | Mapping[str, Any] | Sequence[Mapping[str, Any]] | Any,
        signal_names: Sequence[str] | None = None,
        symbol: str | None = None,
        timeframe: str | None = None,
        data_source: str = "REAL_MT5",
        evaluate_inverse_on_holdout: bool = False,
        inverse_holdout_ohlcv: OHLCVData | Mapping[str, Any] | Sequence[Mapping[str, Any]] | None = None,
        signal_overrides: Mapping[str, np.ndarray] | None = None,
    ) -> SignalLabReport:
        """Run full Event-Study + Anti-Overfitting Gate across candidate signals."""
        norm = normalize_ohlcv(ohlcv)
        sym = symbol or norm.symbol
        tf = timeframe or norm.timeframe
        cfg = self.config
        n = len(norm)

        if evaluate_inverse_on_holdout and inverse_holdout_ohlcv is None:
            raise ValueError(
                "evaluate_inverse_on_holdout=True requires a strictly disjoint "
                "inverse_holdout_ohlcv dataset."
            )
        holdout_norm = (
            normalize_ohlcv(inverse_holdout_ohlcv, symbol=sym, timeframe=tf)
            if inverse_holdout_ohlcv is not None
            else None
        )
        if evaluate_inverse_on_holdout and holdout_norm is not None:
            if holdout_norm.time.size == 0 or int(holdout_norm.time[0]) <= int(norm.time[-1]):
                raise ValueError(
                    "inverse_holdout_ohlcv must be strictly disjoint and chronologically after "
                    "the evaluation dataset."
                )

        target_names = list(signal_names) if signal_names is not None else list(CANONICAL_SIGNAL_NAMES)
        bar_minutes = infer_bar_minutes(norm.time)
        horizon_bars = self._resolve_horizon_bars(bar_minutes)
        max_h = max(horizon_bars.values())
        primary_h = cfg.primary_horizon
        primary_bars = horizon_bars[primary_h]
        cost_frac = cfg.round_trip_cost_fraction
        cost_bps = cost_frac * 10_000.0

        warnings: list[str] = []
        is_end = int(n * cfg.is_ratio)
        is_bars = max(0, is_end - max_h)
        oos_bars = max(0, n - is_end)

        if oos_bars < cfg.n_folds * (max_h + 2):
            warnings.append(
                f"Short OOS window ({oos_bars} bars) for {cfg.n_folds} walk-forward folds "
                f"and max horizon {max_h} bars."
            )

        # Strictly purged IS range vs contiguous non-overlapping OOS walk-forward folds
        is_ranges: list[tuple[int, int, str]] = [(0, max(0, is_end - 1), "in_sample")]
        oos_fold_edges = np.linspace(is_end, n, cfg.n_folds + 1, dtype=int)
        oos_ranges: list[tuple[int, int, str]] = [
            (int(oos_fold_edges[k]), int(oos_fold_edges[k + 1]) - 1, f"fold_{k + 1}")
            for k in range(cfg.n_folds)
        ]

        atr = causal_atr(norm.high, norm.low, norm.close, period=14)
        vol_series = causal_realized_vol(norm.close, window=cfg.vol_window)

        # Strictly causal volatility terciles fit ONLY on the In-Sample segment
        is_vol_slice = vol_series[:is_end]
        is_vol_fin = is_vol_slice[np.isfinite(is_vol_slice)]
        if is_vol_fin.size >= 10:
            vol_q33 = float(np.quantile(is_vol_fin, 1.0 / 3.0))
            vol_q67 = float(np.quantile(is_vol_fin, 2.0 / 3.0))
        else:
            vol_q33, vol_q67 = np.nan, np.nan

        # Unsigned forward returns on the OOS slice for permutation testing
        oos_max_start = n - 1 - primary_bars
        if oos_max_start >= is_end:
            oos_fwd_base = norm.close[is_end : oos_max_start + 1]
            oos_fwd_end = norm.close[is_end + primary_bars : oos_max_start + 1 + primary_bars]
            fwd_oos = (oos_fwd_end - oos_fwd_base) / np.maximum(oos_fwd_base, 1e-12)
        else:
            fwd_oos = np.empty(0, dtype=np.float64)

        # Compute signals (allow explicit overrides only for controlled unit tests)
        sig_map: dict[str, np.ndarray] = {}
        for name in target_names:
            if signal_overrides is not None and name in signal_overrides:
                arr = np.asarray(signal_overrides[name], dtype=np.int8)
                if arr.shape != (n,):
                    raise ValueError(f"Override signal '{name}' must have shape ({n},).")
                sig_map[name] = arr
            else:
                sig_map[name] = detect_signal(name, norm)

        raw_evals: list[dict[str, Any]] = []
        p_values: list[float] = []

        for s_idx, name in enumerate(target_names):
            sig_arr = sig_map[name]
            spec = CANONICAL_SIGNAL_SPECS.get(name, {})

            (
                is_idx,
                _is_dir,
                _is_folds,
                _is_vols,
                is_corr,
                is_wrong,
                is_h_stats,
            ) = self._collect_events(
                sig_arr,
                norm,
                atr,
                horizon_bars,
                max_h,
                cost_frac,
                is_ranges,
                vol_series,
                vol_q33,
                vol_q67,
            )

            (
                oos_idx,
                oos_dir,
                oos_folds,
                oos_vols,
                oos_corr,
                oos_wrong,
                oos_h_stats,
            ) = self._collect_events(
                sig_arr,
                norm,
                atr,
                horizon_bars,
                max_h,
                cost_frac,
                oos_ranges,
                vol_series,
                vol_q33,
                vol_q67,
            )

            n_oos = len(oos_idx)
            if n_oos >= cfg.min_oos_events and fwd_oos.size > 0:
                rel_idx = np.asarray([t - is_end for t in oos_idx], dtype=np.int64)
                dirs_arr = np.asarray(oos_dir, dtype=np.int64)
                valid_mask = (rel_idx >= 0) & (rel_idx < fwd_oos.size)
                if np.any(valid_mask):
                    p_val, _obs_net, null_mean = block_bootstrap_permutation_test(
                        rel_idx[valid_mask],
                        dirs_arr[valid_mask],
                        fwd_oos,
                        block_size=max(primary_bars, 8),
                        n_permutations=cfg.n_permutations,
                        seed=cfg.seed + s_idx * 97,
                        cost_fraction=cost_frac,
                    )
                else:
                    p_val, null_mean = 1.0, 0.0
            else:
                p_val, null_mean = 1.0, 0.0

            regimes, collapse_ratio, n_collapsed, n_evaluated = self._evaluate_regimes(
                oos_idx,
                oos_dir,
                oos_folds,
                oos_vols,
                norm.close,
                primary_bars,
                cost_frac,
            )

            p_values.append(p_val)
            raw_evals.append(
                {
                    "name": name,
                    "label": str(spec.get("label", name)),
                    "description": str(spec.get("description", "")),
                    "is_count": len(is_idx),
                    "oos_count": n_oos,
                    "is_slice": _summarize_path_slice(
                        is_corr, is_wrong, is_h_stats, primary_h, cfg.max_fan_paths, max_h + 1
                    ),
                    "oos_slice": _summarize_path_slice(
                        oos_corr, oos_wrong, oos_h_stats, primary_h, cfg.max_fan_paths, max_h + 1
                    ),
                    "p_value": p_val,
                    "null_mean_bps": null_mean * 10_000.0,
                    "regimes": regimes,
                    "collapse_ratio": collapse_ratio,
                    "collapsed_regimes": n_collapsed,
                    "evaluated_regimes": n_evaluated,
                    "s_idx": s_idx,
                }
            )

        q_values = benjamini_hochberg_fdr(p_values)

        evaluations: list[SignalEvaluation] = []
        approved: list[str] = []
        rejected: list[str] = []

        for item, q_val in zip(raw_evals, q_values):
            name = item["name"]
            oos_slice = item["oos_slice"]
            is_slice = item["is_slice"]
            n_oos = item["oos_count"]
            oos_hit = float(oos_slice["hit_rate"])
            is_hit = float(is_slice["hit_rate"])
            gross_bps = float(oos_slice["gross_expectancy_bps"])
            net_bps = float(oos_slice["net_expectancy_bps"])
            net_exp = float(oos_slice["net_expectancy"])
            p_val = float(item["p_value"])
            q_f = float(q_val)
            collapse_ratio = float(item["collapse_ratio"])
            stability = round(1.0 - collapse_ratio, 4)

            reasons: list[str] = []
            if n_oos < cfg.min_oos_events:
                reasons.append(f"INSUFFICIENT_OOS_EVENTS ({n_oos} < {cfg.min_oos_events})")
            if net_bps <= 0.0:
                reasons.append(f"NEGATIVE_NET_EXPECTANCY ({net_bps:.2f} bps)")
            if oos_hit < cfg.min_hit_rate:
                reasons.append(f"LOW_OOS_HIT_RATE ({oos_hit:.3f} < {cfg.min_hit_rate:.2f})")
            if q_f >= cfg.fdr_alpha:
                reasons.append(f"FDR_FAILED (q={q_f:.4f} >= {cfg.fdr_alpha:.2f})")
            if collapse_ratio >= cfg.max_regime_collapse_ratio:
                reasons.append(
                    f"REGIME_COLLAPSE ({collapse_ratio:.2f} >= {cfg.max_regime_collapse_ratio:.2f})"
                )

            # Explicit No-"Inverse-Flip" Overfitting Policy
            inverse_blocked = False
            inverse_audit: dict[str, Any] = {
                "attempted": False,
                "allowed": False,
                "holdout_validated": False,
                "reason": "NOT_APPLICABLE",
            }
            if oos_hit < 0.50:
                inverse_blocked = True
                if evaluate_inverse_on_holdout and holdout_norm is not None:
                    inverse_audit = self._audit_inverse_on_holdout(
                        name, norm, holdout_norm, seed_offset=int(item["s_idx"])
                    )
                else:
                    inverse_audit = {
                        "attempted": False,
                        "allowed": False,
                        "holdout_validated": False,
                        "reason": "AUTO_INVERSE_FORBIDDEN_WITHOUT_INDEPENDENT_HOLDOUT",
                    }

            passed = len(reasons) == 0
            badge = "PASS" if passed else "REJECT"
            if passed:
                approved.append(name)
            else:
                rejected.append(name)

            evaluations.append(
                SignalEvaluation(
                    name=name,
                    label=item["label"],
                    description=item["description"],
                    oos_event_count=n_oos,
                    is_event_count=item["is_count"],
                    oos_hit_rate=oos_hit,
                    is_hit_rate=is_hit,
                    gross_expectancy_bps=gross_bps,
                    net_expectancy_bps=net_bps,
                    net_expectancy=net_exp,
                    p_value=p_val,
                    q_value=q_f,
                    null_mean_bps=float(item["null_mean_bps"]),
                    regime_stability_score=stability,
                    collapsed_regime_ratio=collapse_ratio,
                    collapsed_regimes=int(item["collapsed_regimes"]),
                    evaluated_regimes=int(item["evaluated_regimes"]),
                    regimes=item["regimes"],
                    passed=passed,
                    badge=badge,
                    rejection_reasons=reasons,
                    inverse_flip_blocked=inverse_blocked,
                    inverse_audit=inverse_audit,
                    in_sample=is_slice,
                    out_of_sample=oos_slice,
                    horizon_bars=horizon_bars,
                    primary_horizon=primary_h,
                )
            )

        return SignalLabReport(
            symbol=sym,
            timeframe=tf,
            data_source=data_source,
            total_bars=n,
            bar_minutes=bar_minutes,
            primary_horizon=primary_h,
            horizon_bars=horizon_bars,
            spread_bps=cfg.spread_bps,
            slippage_bps=cfg.slippage_bps,
            round_trip_cost_bps=cost_bps,
            n_permutations=cfg.n_permutations,
            fdr_alpha=cfg.fdr_alpha,
            is_bars=is_bars,
            oos_bars=oos_bars,
            n_folds=cfg.n_folds,
            signals=evaluations,
            approved_signals=approved,
            rejected_signals=rejected,
            warnings=warnings,
        )


# ---------------------------------------------------------------------------
# Explicit Synthetic Data Generators (Stress Tests & Offline Demo Only)
# ---------------------------------------------------------------------------


def generate_random_walk_ohlcv(
    n_bars: int = 2500,
    seed: int = 42,
    bar_minutes: int = 15,
    start_price: float = 2000.0,
    vol_per_bar: float = 0.0022,
    start_time: int = 1_700_000_000,
    symbol: str = "SYNTH_RW",
) -> OHLCVData:
    """Generate pure geometric random-walk OHLCV bars (zero alpha null)."""
    rng = np.random.default_rng(seed)
    rets = rng.normal(0.0, vol_per_bar, size=n_bars)
    close = start_price * np.exp(np.cumsum(rets))
    open_ = np.empty(n_bars, dtype=np.float64)
    open_[0] = start_price
    open_[1:] = close[:-1]

    wick_up = np.abs(rng.normal(0.0, vol_per_bar * 0.45, size=n_bars))
    wick_dn = np.abs(rng.normal(0.0, vol_per_bar * 0.45, size=n_bars))
    high = np.maximum(open_, close) * (1.0 + wick_up)
    low = np.minimum(open_, close) * np.maximum(1.0 - wick_dn, 0.5)
    vol = rng.lognormal(mean=6.0, sigma=0.5, size=n_bars)
    times = start_time + np.arange(n_bars, dtype=np.int64) * (bar_minutes * 60)

    return OHLCVData(
        time=times,
        open=open_,
        high=high,
        low=low,
        close=close,
        volume=vol,
        symbol=symbol,
        timeframe=f"M{bar_minutes}",
    )


def generate_mean_reverting_ohlcv(
    n_bars: int = 3000,
    seed: int = 7,
    bar_minutes: int = 15,
    start_price: float = 2000.0,
    kappa: float = 0.06,
    noise_vol: float = 0.0028,
    start_time: int = 1_700_000_000,
    symbol: str = "SYNTH_MR",
) -> OHLCVData:
    """Generate Ornstein-Uhlenbeck mean-reverting OHLCV bars (positive control)."""
    rng = np.random.default_rng(seed)
    mu = float(np.log(start_price))
    x = np.empty(n_bars, dtype=np.float64)
    x[0] = mu
    eps = rng.normal(0.0, noise_vol, size=n_bars)
    for i in range(1, n_bars):
        x[i] = x[i - 1] + kappa * (mu - x[i - 1]) + eps[i]

    close = np.exp(x)
    open_ = np.empty(n_bars, dtype=np.float64)
    open_[0] = start_price
    open_[1:] = close[:-1]

    wick_up = np.abs(rng.normal(0.0, noise_vol * 0.35, size=n_bars))
    wick_dn = np.abs(rng.normal(0.0, noise_vol * 0.35, size=n_bars))
    high = np.maximum(open_, close) * (1.0 + wick_up)
    low = np.minimum(open_, close) * np.maximum(1.0 - wick_dn, 0.5)
    vol = rng.lognormal(mean=6.0, sigma=0.45, size=n_bars)
    times = start_time + np.arange(n_bars, dtype=np.int64) * (bar_minutes * 60)

    return OHLCVData(
        time=times,
        open=open_,
        high=high,
        low=low,
        close=close,
        volume=vol,
        symbol=symbol,
        timeframe=f"M{bar_minutes}",
    )
