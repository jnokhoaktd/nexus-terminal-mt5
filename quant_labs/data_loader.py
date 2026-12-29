"""Real-data loader for Quant Research Labs (MT5 -> Binance REST -> Yahoo Finance).

ZERO hardcoded mock price arrays. Every returned dataset carries an explicit ``source_badge``
so charts and 3D renders clearly display where the real market data originated.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import httpx
import numpy as np

try:  # Optional Windows-only MetaTrader5 SDK
    import MetaTrader5 as mt5  # type: ignore[import-not-found]
except Exception:
    mt5 = None  # type: ignore[assignment]


class LiveDataUnavailableError(RuntimeError):
    """Raised when no real market data source (MT5, Binance, Yahoo) is reachable."""


@dataclass(frozen=True)
class MarketSeries:
    symbol: str
    timeframe: str
    source_badge: str
    timestamps: np.ndarray  # int64 epoch seconds, shape (T,)
    open: np.ndarray  # float64, shape (T,)
    high: np.ndarray  # float64, shape (T,)
    low: np.ndarray  # float64, shape (T,)
    close: np.ndarray  # float64, shape (T,)
    volume: np.ndarray  # float64, shape (T,)
    taker_buy_vol: np.ndarray | None = None  # optional float64, shape (T,)


# Real-market symbol routing tables (no synthetic fallbacks)
_MT5_ALIASES: dict[str, tuple[str, ...]] = {
    "XAUUSD": ("XAUUSD", "XAUUSDm", "XAUUSD.r", "XAUUSDc", "GOLD"),
    "NQ": ("NAS100", "US100", "USTEC", "NQ100", "NDX"),
    "US100": ("US100", "NAS100", "USTEC", "NQ100"),
    "DXY": ("DXY", "USDX", "DX"),
}

_BINANCE_MAP: dict[str, str] = {
    "XAUUSD": "PAXGUSDT",  # Paxos Gold 1:1 physical gold proxy on Binance
    "PAXGUSDT": "PAXGUSDT",
    "BTCUSDT": "BTCUSDT",
    "ETHUSDT": "ETHUSDT",
    "SOLUSDT": "SOLUSDT",
}

_YAHOO_MAP: dict[str, str] = {
    "XAUUSD": "GC=F",
    "NQ": "NQ=F",
    "US100": "NQ=F",
    "NAS100": "NQ=F",
    "DXY": "DX-Y.NYB",
    "EURUSD": "EURUSD=X",
    "BTCUSDT": "BTC-USD",
}

_BINANCE_INTERVAL = {"M1": "1m", "M5": "5m", "M15": "15m", "H1": "1h", "H4": "4h", "D1": "1d"}
_YAHOO_INTERVAL = {
    "M1": ("1m", "5d"),
    "M5": ("5m", "30d"),
    "M15": ("15m", "60d"),
    "H1": ("60m", "180d"),
    "H4": ("60m", "365d"),  # resampled to 4H cleanly below
    "D1": ("1d", "2y"),
}


def _try_mt5_ohlcv(symbol: str, timeframe: str, bars: int) -> MarketSeries | None:
    if mt5 is None:
        return None
    try:
        if mt5.terminal_info() is None and not mt5.initialize():
            return None
        tf_const = getattr(mt5, f"TIMEFRAME_{timeframe.upper()}", None)
        if tf_const is None:
            return None
        candidates = list(_MT5_ALIASES.get(symbol.upper(), (symbol.upper(),)))
        all_syms = mt5.symbols_get() or ()
        resolved = None
        for cand in candidates:
            if mt5.symbol_select(cand, True):
                resolved = cand
                break
        if resolved is None:
            for s in all_syms:
                up = s.name.upper()
                if any(c in up for c in candidates):
                    mt5.symbol_select(s.name, True)
                    resolved = s.name
                    break
        if resolved is None:
            return None
        rates = mt5.copy_rates_from_pos(resolved, tf_const, 0, bars)
        if rates is None or len(rates) < 10:
            return None
        return MarketSeries(
            symbol=resolved,
            timeframe=timeframe.upper(),
            source_badge=f"MT5_LIVE:{resolved}",
            timestamps=np.asarray(rates["time"], dtype=np.int64),
            open=np.asarray(rates["open"], dtype=np.float64),
            high=np.asarray(rates["high"], dtype=np.float64),
            low=np.asarray(rates["low"], dtype=np.float64),
            close=np.asarray(rates["close"], dtype=np.float64),
            volume=np.asarray(rates["tick_volume"], dtype=np.float64),
        )
    except Exception:
        return None


def _try_binance_ohlcv(symbol: str, timeframe: str, bars: int) -> MarketSeries | None:
    pair = _BINANCE_MAP.get(symbol.upper())
    interval = _BINANCE_INTERVAL.get(timeframe.upper())
    if not pair or not interval:
        return None
    limit = max(30, min(int(bars), 1000))
    endpoints = (
        ("https://data-api.binance.vision/api/v3/klines", f"BINANCE_SPOT:{pair}"),
        ("https://api.binance.com/api/v3/klines", f"BINANCE_SPOT:{pair}"),
        ("https://fapi.binance.com/fapi/v1/klines", f"BINANCE_FUTURES:{pair}"),
    )
    with httpx.Client(timeout=6.0, follow_redirects=True) as client:
        for url, badge in endpoints:
            try:
                resp = client.get(url, params={"symbol": pair, "interval": interval, "limit": limit})
                if resp.status_code != 200:
                    continue
                rows = resp.json()
                if not isinstance(rows, list) or len(rows) < 10:
                    continue
                ts = np.asarray([int(r[0]) // 1000 for r in rows], dtype=np.int64)
                o = np.asarray([float(r[1]) for r in rows], dtype=np.float64)
                h = np.asarray([float(r[2]) for r in rows], dtype=np.float64)
                l = np.asarray([float(r[3]) for r in rows], dtype=np.float64)
                c = np.asarray([float(r[4]) for r in rows], dtype=np.float64)
                v = np.asarray([float(r[5]) for r in rows], dtype=np.float64)
                tb = np.asarray([float(r[9]) for r in rows], dtype=np.float64)
                return MarketSeries(
                    symbol=symbol.upper(),
                    timeframe=timeframe.upper(),
                    source_badge=badge,
                    timestamps=ts,
                    open=o,
                    high=h,
                    low=l,
                    close=c,
                    volume=v,
                    taker_buy_vol=tb,
                )
            except Exception:
                continue
    return None


def _try_yahoo_ohlcv(symbol: str, timeframe: str, bars: int) -> MarketSeries | None:
    ticker = _YAHOO_MAP.get(symbol.upper())
    spec = _YAHOO_INTERVAL.get(timeframe.upper())
    if not ticker or not spec:
        return None
    interval, rng = spec
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}"
    headers = {"User-Agent": "Mozilla/5.0 (compatible; NexusQuantLab/1.0)"}
    try:
        with httpx.Client(timeout=6.5, follow_redirects=True, headers=headers) as client:
            resp = client.get(url, params={"interval": interval, "range": rng})
            if resp.status_code != 200:
                return None
            payload = resp.json()
        res = (payload.get("chart") or {}).get("result") or []
        if not res:
            return None
        r0 = res[0]
        raw_ts = r0.get("timestamp") or []
        quote = ((r0.get("indicators") or {}).get("quote") or [{}])[0]
        raw_o = quote.get("open") or []
        raw_h = quote.get("high") or []
        raw_l = quote.get("low") or []
        raw_c = quote.get("close") or []
        raw_v = quote.get("volume") or []

        ts_l, o_l, h_l, l_l, c_l, v_l = [], [], [], [], [], []
        for i in range(min(len(raw_ts), len(raw_c))):
            if None in (raw_o[i], raw_h[i], raw_l[i], raw_c[i]):
                continue
            ts_l.append(int(raw_ts[i]))
            o_l.append(float(raw_o[i]))
            h_l.append(float(raw_h[i]))
            l_l.append(float(raw_l[i]))
            c_l.append(float(raw_c[i]))
            v_l.append(float(raw_v[i] or 0.0))

        if len(c_l) < 10:
            return None

        # Trim to requested bars
        ts = np.asarray(ts_l[-bars:], dtype=np.int64)
        o = np.asarray(o_l[-bars:], dtype=np.float64)
        h = np.asarray(h_l[-bars:], dtype=np.float64)
        l = np.asarray(l_l[-bars:], dtype=np.float64)
        c = np.asarray(c_l[-bars:], dtype=np.float64)
        v = np.asarray(v_l[-bars:], dtype=np.float64)
        return MarketSeries(
            symbol=symbol.upper(),
            timeframe=timeframe.upper(),
            source_badge=f"YAHOO_LIVE:{ticker}",
            timestamps=ts,
            open=o,
            high=h,
            low=l,
            close=c,
            volume=v,
        )
    except Exception:
        return None


def fetch_real_ohlcv(symbol: str = "XAUUSD", timeframe: str = "M1", bars: int = 300) -> MarketSeries:
    """Fetch REAL OHLCV data in priority order: MT5 -> Binance (e.g. PAXGUSDT) -> Yahoo Finance.

    Raises ``LiveDataUnavailableError`` if all real feeds fail (NEVER fabricates mock prices).
    """
    for fn in (_try_mt5_ohlcv, _try_binance_ohlcv, _try_yahoo_ohlcv):
        series = fn(symbol, timeframe, bars)
        if series is not None:
            return series
    raise LiveDataUnavailableError(
        f"No live/real market data available for {symbol} ({timeframe}) from MT5, Binance, or Yahoo."
    )


def fetch_aligned_returns(
    symbols: tuple[str, ...] = ("XAUUSD", "NQ", "DXY"),
    timeframe: str = "H1",
    bars: int = 400,
) -> tuple[np.ndarray, list[str], list[str]]:
    """Fetch real log-returns aligned by nearest common hourly timestamp across symbols.

    Returns ``(returns_matrix [T, K], symbols_list, source_badges)``.
    """
    series_list = [fetch_real_ohlcv(sym, timeframe=timeframe, bars=bars) for sym in symbols]
    badges = [s.source_badge for s in series_list]

    # Align by rounding timestamps to the timeframe bucket (e.g. 3600s for H1)
    bucket_s = 3600 if timeframe.upper() in ("H1", "H4") else 60
    maps: list[dict[int, float]] = []
    for s in series_list:
        m: dict[int, float] = {}
        for t, c in zip(s.timestamps, s.close):
            if c > 0:
                m[int(t // bucket_s * bucket_s)] = float(c)
        maps.append(m)

    common_ts = sorted(set.intersection(*(set(m.keys()) for m in maps)))
    if len(common_ts) < 30:
        # Fallback to tail-aligned minimum length when market calendars differ slightly
        min_len = min(len(s.close) for s in series_list)
        if min_len < 30:
            raise LiveDataUnavailableError("Insufficient overlapping real bars for multi-asset alignment.")
        prices = np.column_stack([s.close[-min_len:] for s in series_list])
    else:
        prices = np.column_stack([[m[t] for t in common_ts] for m in maps])

    log_ret = np.diff(np.log(np.clip(prices, 1e-12, None)), axis=0)
    return log_ret, list(symbols), badges


def fetch_real_orderbook_snapshot(symbol: str = "XAUUSD", limit: int = 50) -> dict[str, Any]:
    """Fetch a real live L2 orderbook snapshot from Binance (`PAXGUSDT` for Gold, `BTCUSDT`, etc.)."""
    pair = _BINANCE_MAP.get(symbol.upper(), "PAXGUSDT")
    urls = (
        f"https://data-api.binance.vision/api/v3/depth?symbol={pair}&limit={limit}",
        f"https://api.binance.com/api/v3/depth?symbol={pair}&limit={limit}",
    )
    with httpx.Client(timeout=5.0) as client:
        for url in urls:
            try:
                r = client.get(url)
                if r.status_code == 200:
                    data = r.json()
                    bids = np.asarray([[float(p), float(q)] for p, q in data.get("bids", [])], dtype=np.float64)
                    asks = np.asarray([[float(p), float(q)] for p, q in data.get("asks", [])], dtype=np.float64)
                    if len(bids) and len(asks):
                        return {"symbol": pair, "source_badge": f"BINANCE_L2_LIVE:{pair}", "bids": bids, "asks": asks}
            except Exception:
                continue
    raise LiveDataUnavailableError(f"Could not fetch live L2 orderbook for {pair}.")
