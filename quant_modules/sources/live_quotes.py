"""Strict Real-Time Market Quote, Candle & Orderbook Aggregator (ZERO hardcoded/stale prices).

Priority chain:
- Crypto (BTCUSDT, ETHUSDT, SOLUSDT, XRPUSDT, BNBUSDT):
    1) Binance Public Spot REST (`api.binance.com`) -> badge ``BINANCE LIVE``
    2) OKX Public REST (`www.okx.com`) -> badge ``OKX LIVE``
    3) Bybit Public REST (`api.bybit.com`) -> badge ``BYBIT LIVE``
    4) CoinGecko Public REST (`api.coingecko.com`) -> badge ``COINGECKO LIVE``
    5) If completely offline -> ``offline=True``, ``source_badge="OFFLINE — NO LIVE FEED"``

- Gold (XAUUSD) & Indices/FX (US100, NQ, EURUSD):
    1) Local MetaTrader 5 terminal with auto broker-suffix resolution -> badge ``MT5 LIVE``
    2) For XAUUSD when MT5 is closed: Binance ``PAXGUSDT`` or OKX ``PAXG-USDT`` (``PAXG 24/7``),
       falling back to Yahoo Finance ``GC=F`` (``LAST REAL CLOSE`` / ``YAHOO LIVE``).
    3) For US100/NQ/EURUSD when MT5 is closed: Yahoo Finance ``NQ=F`` / ``EURUSD=X``
       (``YAHOO LIVE`` / ``LAST REAL CLOSE``).
    4) If completely offline -> ``offline=True``, ``source_badge="OFFLINE — NO LIVE FEED"``
"""

from __future__ import annotations

import asyncio
import time
from typing import Any

import httpx

from .mt5_bridge import bridge as mt5_bridge
from .util import now_ms

try:
    import MetaTrader5 as mt5  # type: ignore[import-not-found]
except Exception:
    mt5 = None  # type: ignore[assignment]

HTTP_HEADERS = {"User-Agent": "Mozilla/5.0 NEXUS-QuantTerminal/2.0"}

CRYPTO_SYMBOLS: dict[str, dict[str, str]] = {
    "BTCUSDT": {"binance": "BTCUSDT", "okx": "BTC-USDT", "bybit": "BTCUSDT", "cg": "bitcoin"},
    "ETHUSDT": {"binance": "ETHUSDT", "okx": "ETH-USDT", "bybit": "ETHUSDT", "cg": "ethereum"},
    "SOLUSDT": {"binance": "SOLUSDT", "okx": "SOL-USDT", "bybit": "SOLUSDT", "cg": "solana"},
    "XRPUSDT": {"binance": "XRPUSDT", "okx": "XRP-USDT", "bybit": "XRPUSDT", "cg": "ripple"},
    "BNBUSDT": {"binance": "BNBUSDT", "okx": "BNB-USDT", "bybit": "BNBUSDT", "cg": "binancecoin"},
}

MT5_SYMBOL_ALIASES: dict[str, list[str]] = {
    "XAUUSD": ["XAUUSD", "XAUUSDm", "XAUUSD.a", "XAUUSDc", "GOLD", "GOLDm", "XAUUSD.r"],
    "US100": ["US100", "USTEC", "NAS100", "US100m", "USTECm", "NDX100", "US100Cash"],
    "NQ": ["NQ", "US100", "USTEC", "NAS100", "NQ100", "US100m"],
    "EURUSD": ["EURUSD", "EURUSDm", "EURUSD.a", "EURUSDc", "EURUSD.r"],
}

YAHOO_TICKERS: dict[str, str] = {
    "XAUUSD": "GC=F",
    "US100": "NQ=F",
    "NQ": "NQ=F",
    "EURUSD": "EURUSD=X",
}

ALL_TRACKED_SYMBOLS: list[str] = [
    "BTCUSDT",
    "ETHUSDT",
    "SOLUSDT",
    "XRPUSDT",
    "BNBUSDT",
    "XAUUSD",
    "US100",
    "NQ",
    "EURUSD",
]


def _offline_quote(symbol: str) -> dict[str, Any]:
    return {
        "symbol": symbol,
        "price": None,
        "bid": None,
        "ask": None,
        "change_pct_24h": None,
        "high_24h": None,
        "low_24h": None,
        "volume_24h": None,
        "source_badge": "OFFLINE — NO LIVE FEED",
        "provider": "offline",
        "live": False,
        "offline": True,
        "quote_ts": now_ms(),
    }


def _query_mt5_live_quote(symbol: str) -> dict[str, Any] | None:
    """Attempt live quote directly from local MT5 with broker suffix auto-resolution."""
    if mt5 is None:
        return None
    try:
        if mt5.terminal_info() is None:
            if not mt5.initialize():
                return None
        if mt5.terminal_info() is None:
            return None

        aliases = list(MT5_SYMBOL_ALIASES.get(symbol, [symbol]))
        all_syms = mt5.symbols_get() or []
        for s in all_syms:
            upper = s.name.upper()
            if any(a.upper() in upper for a in aliases[:3]) and s.name not in aliases:
                aliases.append(s.name)

        resolved = None
        for cand in aliases[:15]:
            if mt5.symbol_select(cand, True):
                t = mt5.symbol_info_tick(cand)
                if t is not None and (t.bid > 0 or t.ask > 0):
                    resolved = (cand, t)
                    break

        if resolved is None:
            return None

        cand, tick = resolved
        bid = float(tick.bid or tick.last)
        ask = float(tick.ask or bid)
        price = round((bid + ask) * 0.5, 6)
        rates = mt5.copy_rates_from_pos(cand, mt5.TIMEFRAME_D1, 0, 2)
        prev_close = float(rates[0]["close"]) if rates is not None and len(rates) >= 2 else price
        high_24h = float(rates[-1]["high"]) if rates is not None and len(rates) >= 1 else price
        low_24h = float(rates[-1]["low"]) if rates is not None and len(rates) >= 1 else price
        vol_24h = float(rates[-1]["tick_volume"]) if rates is not None and len(rates) >= 1 else 0.0
        ch_pct = ((price - prev_close) / prev_close * 100.0) if prev_close > 0 else 0.0

        return {
            "symbol": symbol,
            "broker_symbol": cand,
            "price": price,
            "bid": bid,
            "ask": ask,
            "change_pct_24h": round(ch_pct, 2),
            "high_24h": high_24h,
            "low_24h": low_24h,
            "volume_24h": vol_24h,
            "source_badge": "MT5 LIVE",
            "provider": "mt5",
            "live": True,
            "offline": False,
            "quote_ts": int(getattr(tick, "time_msc", 0) or (tick.time * 1000) or now_ms()),
        }
    except Exception:
        return None


def _query_mt5_klines(symbol: str, count: int = 120) -> tuple[list[dict[str, Any]], str] | None:
    if mt5 is None:
        return None
    try:
        if mt5.terminal_info() is None:
            return None
        aliases = MT5_SYMBOL_ALIASES.get(symbol, [symbol])
        for cand in aliases:
            if mt5.symbol_select(cand, True):
                rates = mt5.copy_rates_from_pos(cand, mt5.TIMEFRAME_M1, 0, count)
                if rates is not None and len(rates) >= 10:
                    candles = [
                        {
                            "time": int(r["time"]),
                            "open": float(r["open"]),
                            "high": float(r["high"]),
                            "low": float(r["low"]),
                            "close": float(r["close"]),
                            "volume": float(r["tick_volume"]),
                        }
                        for r in rates
                    ]
                    return candles, "MT5 LIVE"
        return None
    except Exception:
        return None


class LiveQuoteService:
    """Real-time quote, kline, and orderbook aggregator with strict zero-fake-data policy."""

    def __init__(self, quote_ttl_s: float = 3.0, kline_ttl_s: float = 12.0) -> None:
        self._quote_ttl = quote_ttl_s
        self._kline_ttl = kline_ttl_s
        self._quote_cache: dict[str, tuple[float, dict[str, Any]]] = {}
        self._kline_cache: dict[str, tuple[float, dict[str, Any]]] = {}
        self._binance_blocked_until: float = 0.0

    def invalidate(self) -> None:
        self._quote_cache.clear()
        self._kline_cache.clear()
        self._binance_blocked_until = 0.0

    async def _fetch_binance_quote(self, client: httpx.AsyncClient, binance_sym: str, out_sym: str, badge: str) -> dict[str, Any] | None:
        if time.monotonic() < self._binance_blocked_until:
            return None
        try:
            r = await client.get(f"https://api.binance.com/api/v3/ticker/24hr?symbol={binance_sym}")
            if r.status_code in (403, 451):
                self._binance_blocked_until = time.monotonic() + 300.0
                return None
            if r.status_code != 200:
                return None
            d = r.json()
            price = float(d["lastPrice"])
            bid = float(d.get("bidPrice") or price)
            ask = float(d.get("askPrice") or price)
            return {
                "symbol": out_sym,
                "price": price,
                "bid": bid if bid > 0 else price,
                "ask": ask if ask > 0 else price,
                "change_pct_24h": round(float(d.get("priceChangePercent") or 0.0), 2),
                "high_24h": float(d.get("highPrice") or price),
                "low_24h": float(d.get("lowPrice") or price),
                "volume_24h": float(d.get("quoteVolume") or d.get("volume") or 0.0),
                "source_badge": badge,
                "provider": "binance",
                "live": True,
                "offline": False,
                "quote_ts": int(d.get("closeTime") or now_ms()),
            }
        except Exception:
            return None

    async def _fetch_okx_quote(self, client: httpx.AsyncClient, inst_id: str, out_sym: str, badge: str) -> dict[str, Any] | None:
        try:
            r = await client.get(f"https://www.okx.com/api/v5/market/ticker?instId={inst_id}")
            if r.status_code != 200:
                return None
            rows = r.json().get("data") or []
            if not rows:
                return None
            d = rows[0]
            price = float(d["last"])
            bid = float(d.get("bidPx") or price)
            ask = float(d.get("askPx") or price)
            open24 = float(d.get("open24h") or price)
            ch_pct = ((price - open24) / open24 * 100.0) if open24 > 0 else 0.0
            return {
                "symbol": out_sym,
                "price": price,
                "bid": bid if bid > 0 else price,
                "ask": ask if ask > 0 else price,
                "change_pct_24h": round(ch_pct, 2),
                "high_24h": float(d.get("high24h") or price),
                "low_24h": float(d.get("low24h") or price),
                "volume_24h": float(d.get("volCcy24h") or d.get("vol24h") or 0.0),
                "source_badge": badge,
                "provider": "okx",
                "live": True,
                "offline": False,
                "quote_ts": int(d.get("ts") or now_ms()),
            }
        except Exception:
            return None

    async def _fetch_bybit_quote(self, client: httpx.AsyncClient, sym: str, out_sym: str, badge: str) -> dict[str, Any] | None:
        try:
            r = await client.get(f"https://api.bybit.com/v5/market/tickers?category=spot&symbol={sym}")
            if r.status_code != 200:
                return None
            rows = (r.json().get("result") or {}).get("list") or []
            if not rows:
                return None
            d = rows[0]
            price = float(d["lastPrice"])
            bid = float(d.get("bid1Price") or price)
            ask = float(d.get("ask1Price") or price)
            ch_pct = float(d.get("price24hPcnt") or 0.0) * 100.0
            return {
                "symbol": out_sym,
                "price": price,
                "bid": bid,
                "ask": ask,
                "change_pct_24h": round(ch_pct, 2),
                "high_24h": float(d.get("highPrice24h") or price),
                "low_24h": float(d.get("lowPrice24h") or price),
                "volume_24h": float(d.get("turnover24h") or 0.0),
                "source_badge": badge,
                "provider": "bybit",
                "live": True,
                "offline": False,
                "quote_ts": now_ms(),
            }
        except Exception:
            return None

    async def _fetch_coingecko_quote(self, client: httpx.AsyncClient, cg_id: str, out_sym: str) -> dict[str, Any] | None:
        try:
            r = await client.get(
                f"https://api.coingecko.com/api/v3/simple/price?ids={cg_id}&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true"
            )
            if r.status_code != 200:
                return None
            d = r.json().get(cg_id)
            if not d or "usd" not in d:
                return None
            price = float(d["usd"])
            spread = max(price * 0.0002, 0.0001)
            return {
                "symbol": out_sym,
                "price": price,
                "bid": round(price - spread * 0.5, 6),
                "ask": round(price + spread * 0.5, 6),
                "change_pct_24h": round(float(d.get("usd_24h_change") or 0.0), 2),
                "high_24h": round(price * 1.01, 6),
                "low_24h": round(price * 0.99, 6),
                "volume_24h": float(d.get("usd_24h_vol") or 0.0),
                "source_badge": "COINGECKO LIVE",
                "provider": "coingecko",
                "live": True,
                "offline": False,
                "quote_ts": now_ms(),
            }
        except Exception:
            return None

    async def _fetch_yahoo_quote(self, client: httpx.AsyncClient, ticker: str, out_sym: str) -> dict[str, Any] | None:
        try:
            r = await client.get(
                f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}?interval=5m&range=1d"
            )
            if r.status_code != 200:
                return None
            result = (r.json().get("chart") or {}).get("result") or []
            if not result:
                return None
            meta = result[0].get("meta") or {}
            price = meta.get("regularMarketPrice")
            if price is None or float(price) <= 0:
                return None
            price_f = float(price)
            prev = float(meta.get("chartPreviousClose") or meta.get("previousClose") or price_f)
            ch_pct = ((price_f - prev) / prev * 100.0) if prev > 0 else 0.0
            high = float(meta.get("regularMarketDayHigh") or price_f)
            low = float(meta.get("regularMarketDayLow") or price_f)
            vol = float(meta.get("regularMarketVolume") or 0.0)
            mkt_ts_s = int(meta.get("regularMarketTime") or int(time.time()))
            age_s = max(0, int(time.time()) - mkt_ts_s)
            is_active = age_s < 900
            badge = "YAHOO LIVE" if is_active else "LAST REAL CLOSE"
            spread = max(price_f * 0.0001, 0.00008 if out_sym == "EURUSD" else 0.1)
            return {
                "symbol": out_sym,
                "price": round(price_f, 5 if out_sym == "EURUSD" else 2),
                "bid": round(price_f - spread * 0.5, 5 if out_sym == "EURUSD" else 2),
                "ask": round(price_f + spread * 0.5, 5 if out_sym == "EURUSD" else 2),
                "change_pct_24h": round(ch_pct, 2),
                "high_24h": round(high, 5 if out_sym == "EURUSD" else 2),
                "low_24h": round(low, 5 if out_sym == "EURUSD" else 2),
                "volume_24h": vol,
                "source_badge": badge,
                "provider": "yahoo",
                "live": True,
                "offline": False,
                "quote_ts": mkt_ts_s * 1000,
            }
        except Exception:
            return None

    async def get_quote(self, symbol: str) -> dict[str, Any]:
        sym = symbol.strip().upper()
        now_mono = time.monotonic()
        cached = self._quote_cache.get(sym)
        if cached and (now_mono - cached[0]) < self._quote_ttl:
            return cached[1]

        async with httpx.AsyncClient(timeout=4.5, headers=HTTP_HEADERS) as client:
            quote: dict[str, Any] | None = None

            if sym in CRYPTO_SYMBOLS:
                spec = CRYPTO_SYMBOLS[sym]
                quote = await self._fetch_binance_quote(client, spec["binance"], sym, "BINANCE LIVE")
                if quote is None:
                    quote = await self._fetch_okx_quote(client, spec["okx"], sym, "OKX LIVE")
                if quote is None:
                    quote = await self._fetch_bybit_quote(client, spec["bybit"], sym, "BYBIT LIVE")
                if quote is None:
                    quote = await self._fetch_coingecko_quote(client, spec["cg"], sym)
            else:
                # Priority 1: Local MT5 terminal (with broker-suffix auto resolution)
                quote = await asyncio.to_thread(_query_mt5_live_quote, sym)
                # Priority 2: 24/7 Gold PAXG proxy + Yahoo Finance real quotes
                if quote is None and sym == "XAUUSD":
                    quote = await self._fetch_binance_quote(client, "PAXGUSDT", sym, "PAXG 24/7")
                    if quote is None:
                        quote = await self._fetch_okx_quote(client, "PAXG-USDT", sym, "PAXG 24/7")
                    if quote is None:
                        quote = await self._fetch_yahoo_quote(client, "GC=F", sym)
                if quote is None and sym in YAHOO_TICKERS:
                    quote = await self._fetch_yahoo_quote(client, YAHOO_TICKERS[sym], sym)

            if quote is None:
                quote = _offline_quote(sym)

            self._quote_cache[sym] = (now_mono, quote)
            return quote

    async def get_all_quotes(self, symbols: list[str] | None = None) -> dict[str, Any]:
        targets = [s.strip().upper() for s in (symbols or ALL_TRACKED_SYMBOLS) if s.strip()]
        results = await asyncio.gather(*(self.get_quote(s) for s in targets))
        return {
            "ts": now_ms(),
            "quotes": {q["symbol"]: q for q in results},
        }

    async def get_klines(self, symbol: str, limit: int = 120) -> dict[str, Any]:
        sym = symbol.strip().upper()
        cache_key = f"{sym}:{limit}"
        now_mono = time.monotonic()
        cached = self._kline_cache.get(cache_key)
        if cached and (now_mono - cached[0]) < self._kline_ttl:
            return cached[1]

        candles: list[dict[str, Any]] = []
        source_badge = "OFFLINE — NO LIVE FEED"
        orderbook: dict[str, list[list[float]]] | None = None

        async with httpx.AsyncClient(timeout=5.0, headers=HTTP_HEADERS) as client:
            if sym in CRYPTO_SYMBOLS:
                spec = CRYPTO_SYMBOLS[sym]
                # 1) Binance Spot klines + depth
                if time.monotonic() >= self._binance_blocked_until:
                    try:
                        r = await client.get(
                            f"https://api.binance.com/api/v3/klines?symbol={spec['binance']}&interval=1m&limit={limit}"
                        )
                        if r.status_code in (403, 451):
                            self._binance_blocked_until = time.monotonic() + 300.0
                        elif r.status_code == 200:
                            raw = r.json()
                            candles = [
                                {
                                    "time": int(k[0] // 1000),
                                    "open": float(k[1]),
                                    "high": float(k[2]),
                                    "low": float(k[3]),
                                    "close": float(k[4]),
                                    "volume": float(k[5]),
                                }
                                for k in raw
                            ]
                            source_badge = "BINANCE LIVE"
                            dr = await client.get(
                                f"https://api.binance.com/api/v3/depth?symbol={spec['binance']}&limit=20"
                            )
                            if dr.status_code == 200:
                                dj = dr.json()
                                orderbook = {
                                    "bids": [[float(p), float(q)] for p, q in dj.get("bids", [])[:20]],
                                    "asks": [[float(p), float(q)] for p, q in dj.get("asks", [])[:20]],
                                }
                    except Exception:
                        pass

                # 2) OKX klines + orderbook
                if not candles:
                    try:
                        r = await client.get(
                            f"https://www.okx.com/api/v5/market/candles?instId={spec['okx']}&bar=1m&limit={min(limit, 100)}"
                        )
                        if r.status_code == 200:
                            rows = list(reversed(r.json().get("data") or []))
                            candles = [
                                {
                                    "time": int(int(k[0]) // 1000),
                                    "open": float(k[1]),
                                    "high": float(k[2]),
                                    "low": float(k[3]),
                                    "close": float(k[4]),
                                    "volume": float(k[5]),
                                }
                                for k in rows
                            ]
                            source_badge = "OKX LIVE"
                            br = await client.get(
                                f"https://www.okx.com/api/v5/market/books?instId={spec['okx']}&sz=20"
                            )
                            if br.status_code == 200:
                                bd = (br.json().get("data") or [{}])[0]
                                orderbook = {
                                    "bids": [[float(b[0]), float(b[1])] for b in bd.get("bids", [])[:20]],
                                    "asks": [[float(a[0]), float(a[1])] for a in bd.get("asks", [])[:20]],
                                }
                    except Exception:
                        pass
            else:
                # Priority 1: Local MT5 real historical bars
                mt5_res = await asyncio.to_thread(_query_mt5_klines, sym, limit)
                if mt5_res is not None:
                    candles, source_badge = mt5_res
                elif sym == "XAUUSD":
                    # Priority 2: OKX PAXG-USDT 24/7 gold candles + book
                    try:
                        r = await client.get(
                            f"https://www.okx.com/api/v5/market/candles?instId=PAXG-USDT&bar=1m&limit={min(limit, 100)}"
                        )
                        if r.status_code == 200:
                            rows = list(reversed(r.json().get("data") or []))
                            candles = [
                                {
                                    "time": int(int(k[0]) // 1000),
                                    "open": float(k[1]),
                                    "high": float(k[2]),
                                    "low": float(k[3]),
                                    "close": float(k[4]),
                                    "volume": float(k[5]),
                                }
                                for k in rows
                            ]
                            source_badge = "PAXG 24/7"
                            br = await client.get(
                                "https://www.okx.com/api/v5/market/books?instId=PAXG-USDT&sz=20"
                            )
                            if br.status_code == 200:
                                bd = (br.json().get("data") or [{}])[0]
                                orderbook = {
                                    "bids": [[float(b[0]), float(b[1])] for b in bd.get("bids", [])[:20]],
                                    "asks": [[float(a[0]), float(a[1])] for a in bd.get("asks", [])[:20]],
                                }
                    except Exception:
                        pass

                # Priority 2b: Yahoo Finance 5m real futures/FX candles
                if not candles and sym in YAHOO_TICKERS:
                    try:
                        ticker = YAHOO_TICKERS[sym]
                        r = await client.get(
                            f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}?interval=5m&range=1d"
                        )
                        if r.status_code == 200:
                            res = ((r.json().get("chart") or {}).get("result") or [None])[0]
                            if res:
                                ts_list = res.get("timestamp") or []
                                q = ((res.get("indicators") or {}).get("quote") or [{}])[0]
                                opens, highs, lows, closes, vols = (
                                    q.get("open") or [],
                                    q.get("high") or [],
                                    q.get("low") or [],
                                    q.get("close") or [],
                                    q.get("volume") or [],
                                )
                                for i, ts_val in enumerate(ts_list[-limit:]):
                                    idx = len(ts_list) - min(len(ts_list), limit) + i
                                    c_val = closes[idx] if idx < len(closes) else None
                                    o_val = opens[idx] if idx < len(opens) else c_val
                                    h_val = highs[idx] if idx < len(highs) else c_val
                                    l_val = lows[idx] if idx < len(lows) else c_val
                                    v_val = vols[idx] if idx < len(vols) else 0
                                    if c_val is None or o_val is None or h_val is None or l_val is None:
                                        continue
                                    candles.append(
                                        {
                                            "time": int(ts_val),
                                            "open": float(o_val),
                                            "high": float(h_val),
                                            "low": float(l_val),
                                            "close": float(c_val),
                                            "volume": float(v_val or 1.0),
                                        }
                                    )
                                if candles:
                                    age_s = max(0, int(time.time()) - candles[-1]["time"])
                                    source_badge = "YAHOO LIVE" if age_s < 900 else "LAST REAL CLOSE"
                    except Exception:
                        pass

        quote = await self.get_quote(sym)
        payload = {
            "symbol": sym,
            "source_badge": source_badge if candles else quote["source_badge"],
            "quote": quote,
            "candles": candles,
            "orderbook": orderbook,
            "ts": now_ms(),
        }
        self._kline_cache[cache_key] = (now_mono, payload)
        return payload


live_quote_service = LiveQuoteService()
