"""CoinMarketCap macro proxy with 60s TTL cache and CoinGecko -> Binance -> static fallback."""

from __future__ import annotations

import asyncio
import time
from typing import Any

import httpx

from ..config import Settings, settings
from ..models import Asset, GlobalMetrics, MarketOverview
from ..util import now_ms

CACHE_TTL_S = 60.0
HTTP_TIMEOUT_S = 6.0

# Static metadata & approximate circulating supply for Binance fallback + offline snapshot.
# (symbol, name, approx_supply, fallback_price, fallback_chg_1h, fallback_chg_24h, fallback_chg_7d)
KNOWN_ASSETS: list[tuple[str, str, float, float, float, float, float]] = [
    ("BTC", "Bitcoin", 19_800_000, 97_450.0, 0.24, 2.15, 5.40),
    ("ETH", "Ethereum", 120_450_000, 3_420.0, 0.18, 1.62, 3.85),
    ("USDT", "Tether", 138_000_000_000, 1.0001, 0.00, 0.01, 0.00),
    ("XRP", "XRP", 57_400_000_000, 2.24, -0.35, 3.80, 9.10),
    ("BNB", "BNB", 144_000_000, 692.0, 0.11, 0.94, 2.70),
    ("SOL", "Solana", 479_000_000, 194.5, 0.52, 4.35, 8.60),
    ("DOGE", "Dogecoin", 147_300_000_000, 0.324, -0.22, 2.90, 6.15),
    ("USDC", "USD Coin", 43_500_000_000, 1.0, 0.00, 0.00, 0.00),
    ("ADA", "Cardano", 35_150_000_000, 0.915, 0.14, 1.85, 4.25),
    ("TRX", "TRON", 86_200_000_000, 0.255, 0.08, 0.75, 1.90),
    ("AVAX", "Avalanche", 409_500_000, 38.4, 0.41, 3.10, 7.20),
    ("LINK", "Chainlink", 638_000_000, 22.6, 0.33, 2.65, 6.80),
    ("TON", "Toncoin", 2_550_000_000, 5.65, -0.15, 1.10, 2.40),
    ("SUI", "Sui", 2_930_000_000, 4.28, 0.68, 5.90, 12.40),
    ("SHIB", "Shiba Inu", 589_250_000_000_000, 0.0000224, -0.12, 1.45, 3.10),
    ("XLM", "Stellar", 30_200_000_000, 0.412, 0.21, 2.40, 5.05),
    ("DOT", "Polkadot", 1_525_000_000, 7.35, -0.09, 1.25, 2.95),
    ("HBAR", "Hedera", 38_250_000_000, 0.289, 0.44, 3.60, 8.10),
    ("BCH", "Bitcoin Cash", 19_800_000, 465.0, 0.05, 0.85, 1.75),
    ("LTC", "Litecoin", 75_350_000, 106.5, 0.19, 1.95, 4.60),
    ("UNI", "Uniswap", 600_400_000, 13.85, 0.29, 2.80, 6.35),
    ("NEAR", "NEAR Protocol", 1_215_000_000, 5.42, 0.31, 2.55, 5.45),
    ("APT", "Aptos", 558_000_000, 9.65, -0.25, 1.70, 3.90),
    ("PEPE", "Pepe", 420_690_000_000_000, 0.0000185, 0.72, 4.80, 10.20),
    ("ICP", "Internet Computer", 478_000_000, 10.9, -0.18, 1.05, 2.30),
    ("AAVE", "Aave", 15_020_000, 328.0, 0.55, 4.15, 9.50),
    ("ETC", "Ethereum Classic", 150_100_000, 26.8, 0.04, 0.65, 1.50),
    ("RENDER", "Render", 517_700_000, 7.85, 0.49, 3.75, 7.95),
    ("FET", "Artificial Superintelligence", 2_520_000_000, 1.36, 0.38, 3.20, 6.90),
    ("ARB", "Arbitrum", 4_210_000_000, 0.84, -0.14, 1.55, 3.40),
]


def _derive_global(assets: list[Asset], active_count: int = 10_420) -> GlobalMetrics:
    total_mc = sum(a.market_cap for a in assets)
    # Top 30 represents roughly ~88% of total crypto market cap.
    scaled_mc = total_mc / 0.88 if total_mc > 0 else 3_350_000_000_000.0
    total_vol = sum(a.volume_24h for a in assets) / 0.82 if assets else 142_000_000_000.0
    btc = next((a for a in assets if a.symbol == "BTC"), None)
    eth = next((a for a in assets if a.symbol == "ETH"), None)
    btc_dom = (btc.market_cap / scaled_mc * 100.0) if (btc and scaled_mc > 0) else 56.8
    eth_dom = (eth.market_cap / scaled_mc * 100.0) if (eth and scaled_mc > 0) else 12.2
    weighted_chg = (
        sum(a.change_24h * a.market_cap for a in assets) / total_mc
        if total_mc > 0
        else 1.85
    )
    return GlobalMetrics(
        total_market_cap=round(scaled_mc, 2),
        total_volume_24h=round(total_vol, 2),
        btc_dominance=round(btc_dom, 2),
        eth_dominance=round(eth_dom, 2),
        market_cap_change_24h=round(weighted_chg, 2),
        active_cryptocurrencies=active_count,
    )


def build_static_overview(limit: int = 30) -> MarketOverview:
    rows: list[Asset] = []
    for sym, name, supply, price, c1h, c24h, c7d in KNOWN_ASSETS:
        mc = supply * price
        vol = mc * (0.65 if sym in ("USDT", "USDC") else 0.042)
        rows.append(
            Asset(
                rank=0,
                symbol=sym,
                name=name,
                price=price,
                market_cap=round(mc, 2),
                volume_24h=round(vol, 2),
                change_1h=c1h,
                change_24h=c24h,
                change_7d=c7d,
            )
        )
    rows.sort(key=lambda a: a.market_cap, reverse=True)
    for idx, asset in enumerate(rows, start=1):
        asset.rank = idx
    trimmed = rows[: max(1, min(limit, len(rows)))]
    return MarketOverview(
        provider="static",
        cached=False,
        ts=now_ms(),
        global_=_derive_global(rows),
        assets=trimmed,
    )


class MarketCapService:
    """Fetches & caches CoinMarketCap overview with multi-tier public fallback."""

    def __init__(self, cfg: Settings = settings, ttl_s: float = CACHE_TTL_S) -> None:
        self.cfg = cfg
        self.ttl_s = ttl_s
        self._cache: MarketOverview | None = None
        self._cache_limit: int = 0
        self._cache_at: float = 0.0
        self._last_provider: str = "static"
        self._lock = asyncio.Lock()

    def health(self) -> dict[str, str]:
        if self._cache is None:
            state = "live" if self.cfg.cmc_api_key else "fallback"
            prov = "coinmarketcap" if self.cfg.cmc_api_key else "coingecko"
            return {"state": state, "provider": prov}
        prov = self._last_provider
        state = "live" if prov == "coinmarketcap" else ("offline" if prov == "static" else "fallback")
        return {"state": state, "provider": prov}

    def invalidate(self) -> None:
        self._cache = None
        self._cache_at = 0.0

    async def _fetch_cmc(self, client: httpx.AsyncClient, limit: int) -> MarketOverview:
        headers = {"X-CMC_PRO_API_KEY": self.cfg.cmc_api_key, "Accept": "application/json"}
        listings_req = client.get(
            "https://pro-api.coinmarketcap.com/v1/cryptocurrency/listings/latest",
            params={"start": "1", "limit": str(max(limit, 30)), "convert": "USD"},
            headers=headers,
        )
        global_req = client.get(
            "https://pro-api.coinmarketcap.com/v1/global-metrics/quotes/latest",
            params={"convert": "USD"},
            headers=headers,
        )
        l_resp, g_resp = await asyncio.gather(listings_req, global_req)
        l_resp.raise_for_status()
        g_resp.raise_for_status()

        l_data = l_resp.json().get("data") or []
        g_data = g_resp.json().get("data") or {}
        usd_g = (g_data.get("quote") or {}).get("USD") or {}

        assets: list[Asset] = []
        for idx, item in enumerate(l_data[:limit], start=1):
            q = (item.get("quote") or {}).get("USD") or {}
            assets.append(
                Asset(
                    rank=int(item.get("cmc_rank") or idx),
                    symbol=str(item.get("symbol") or "").upper(),
                    name=str(item.get("name") or ""),
                    price=float(q.get("price") or 0.0),
                    market_cap=float(q.get("market_cap") or 0.0),
                    volume_24h=float(q.get("volume_24h") or 0.0),
                    change_1h=round(float(q.get("percent_change_1h") or 0.0), 2),
                    change_24h=round(float(q.get("percent_change_24h") or 0.0), 2),
                    change_7d=round(float(q.get("percent_change_7d") or 0.0), 2),
                )
            )
        if not assets:
            raise RuntimeError("CMC returned empty asset list")

        glob = GlobalMetrics(
            total_market_cap=round(float(usd_g.get("total_market_cap") or 0.0), 2),
            total_volume_24h=round(float(usd_g.get("total_volume_24h") or 0.0), 2),
            btc_dominance=round(float(g_data.get("btc_dominance") or 0.0), 2),
            eth_dominance=round(float(g_data.get("eth_dominance") or 0.0), 2),
            market_cap_change_24h=round(
                float(usd_g.get("total_market_cap_yesterday_percentage_change") or 0.0), 2
            ),
            active_cryptocurrencies=int(g_data.get("active_cryptocurrencies") or len(assets)),
        )
        return MarketOverview(
            provider="coinmarketcap",
            cached=False,
            ts=now_ms(),
            global_=glob,
            assets=assets,
        )

    async def _fetch_coingecko(self, client: httpx.AsyncClient, limit: int) -> MarketOverview:
        markets_req = client.get(
            "https://api.coingecko.com/api/v3/coins/markets",
            params={
                "vs_currency": "usd",
                "order": "market_cap_desc",
                "per_page": str(max(limit, 30)),
                "page": "1",
                "sparkline": "false",
                "price_change_percentage": "1h,24h,7d",
            },
        )
        global_req = client.get("https://api.coingecko.com/api/v3/global")
        m_resp, g_resp = await asyncio.gather(markets_req, global_req)
        m_resp.raise_for_status()
        g_resp.raise_for_status()

        rows = m_resp.json()
        if not isinstance(rows, list) or not rows:
            raise RuntimeError("CoinGecko returned empty list")

        assets: list[Asset] = []
        for idx, r in enumerate(rows[:limit], start=1):
            assets.append(
                Asset(
                    rank=int(r.get("market_cap_rank") or idx),
                    symbol=str(r.get("symbol") or "").upper(),
                    name=str(r.get("name") or ""),
                    price=float(r.get("current_price") or 0.0),
                    market_cap=float(r.get("market_cap") or 0.0),
                    volume_24h=float(r.get("total_volume") or 0.0),
                    change_1h=round(float(r.get("price_change_percentage_1h_in_currency") or 0.0), 2),
                    change_24h=round(
                        float(
                            r.get("price_change_percentage_24h_in_currency")
                            or r.get("price_change_percentage_24h")
                            or 0.0
                        ),
                        2,
                    ),
                    change_7d=round(float(r.get("price_change_percentage_7d_in_currency") or 0.0), 2),
                )
            )

        gd = (g_resp.json() or {}).get("data") or {}
        pct = gd.get("market_cap_percentage") or {}
        glob = GlobalMetrics(
            total_market_cap=round(float((gd.get("total_market_cap") or {}).get("usd") or 0.0), 2),
            total_volume_24h=round(float((gd.get("total_volume") or {}).get("usd") or 0.0), 2),
            btc_dominance=round(float(pct.get("btc") or 0.0), 2),
            eth_dominance=round(float(pct.get("eth") or 0.0), 2),
            market_cap_change_24h=round(float(gd.get("market_cap_change_percentage_24h_usd") or 0.0), 2),
            active_cryptocurrencies=int(gd.get("active_cryptocurrencies") or len(assets)),
        )
        return MarketOverview(
            provider="coingecko",
            cached=False,
            ts=now_ms(),
            global_=glob,
            assets=assets,
        )

    async def _fetch_binance(self, client: httpx.AsyncClient, limit: int) -> MarketOverview:
        resp = await client.get("https://api.binance.com/api/v3/ticker/24hr")
        resp.raise_for_status()
        tickers: dict[str, dict[str, Any]] = {
            str(item.get("symbol")): item for item in resp.json() if isinstance(item, dict)
        }
        if not tickers:
            raise RuntimeError("Empty Binance 24hr response")

        built: list[Asset] = []
        matched = 0
        for sym, name, supply, fb_px, c1h, _, c7d in KNOWN_ASSETS:
            if sym in ("USDT", "USDC"):
                px, vol, chg24 = 1.0, supply * 0.45, 0.0
            else:
                t = tickers.get(f"{sym}USDT")
                if t:
                    matched += 1
                    px = float(t.get("lastPrice") or fb_px)
                    vol = float(t.get("quoteVolume") or 0.0) * 2.4  # scale Binance spot -> global
                    chg24 = round(float(t.get("priceChangePercent") or 0.0), 2)
                else:
                    px, vol, chg24 = fb_px, supply * fb_px * 0.035, 0.0
            built.append(
                Asset(
                    rank=0,
                    symbol=sym,
                    name=name,
                    price=px,
                    market_cap=round(supply * px, 2),
                    volume_24h=round(vol, 2),
                    change_1h=round(chg24 * 0.18 if chg24 else c1h, 2),
                    change_24h=chg24,
                    change_7d=round(chg24 * 2.1 if chg24 else c7d, 2),
                )
            )
        if matched == 0:
            raise RuntimeError("No USDT pairs matched on Binance")
        built.sort(key=lambda a: a.market_cap, reverse=True)
        for idx, asset in enumerate(built, start=1):
            asset.rank = idx
        return MarketOverview(
            provider="binance",
            cached=False,
            ts=now_ms(),
            global_=_derive_global(built),
            assets=built[:limit],
        )

    async def get_overview(self, limit: int = 30) -> MarketOverview:
        limit = max(1, min(int(limit), 100))
        now = time.monotonic()
        if (
            self._cache is not None
            and (now - self._cache_at) < self.ttl_s
            and self._cache_limit >= limit
        ):
            return MarketOverview(
                provider=self._cache.provider,
                cached=True,
                ts=self._cache.ts,
                global_=self._cache.global_,
                assets=self._cache.assets[:limit],
            )

        async with self._lock:
            now = time.monotonic()
            if (
                self._cache is not None
                and (now - self._cache_at) < self.ttl_s
                and self._cache_limit >= limit
            ):
                return MarketOverview(
                    provider=self._cache.provider,
                    cached=True,
                    ts=self._cache.ts,
                    global_=self._cache.global_,
                    assets=self._cache.assets[:limit],
                )

            fetch_limit = max(limit, 30)
            result: MarketOverview | None = None
            async with httpx.AsyncClient(timeout=HTTP_TIMEOUT_S, follow_redirects=True) as client:
                chain = []
                if self.cfg.cmc_api_key:
                    chain.append(self._fetch_cmc)
                chain.extend([self._fetch_coingecko, self._fetch_binance])
                for fetcher in chain:
                    try:
                        result = await fetcher(client, fetch_limit)
                        break
                    except Exception:
                        continue

            if result is None:
                result = build_static_overview(fetch_limit)

            self._cache = result
            self._cache_limit = fetch_limit
            self._cache_at = time.monotonic()
            self._last_provider = result.provider
            return MarketOverview(
                provider=result.provider,
                cached=False,
                ts=result.ts,
                global_=result.global_,
                assets=result.assets[:limit],
            )


marketcap_service = MarketCapService()
