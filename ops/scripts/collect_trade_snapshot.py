"""Zero-token health, live feed, and telemetry collector -> ops/state/trade_snapshot.json (<= 800 tokens).

Strictly enforces Real-Time Price Integrity:
- Weekend TradFi closure (XAUUSD / US100) -> status ``MARKET_CLOSED`` (never false ERROR).
- Synthetic/standby/static fallbacks are NEVER flagged ``LIVE`` and NEVER placed in ``live_movers``.
- Output JSON is strictly bounded to ``<= 800`` estimated tokens.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx

from ops.market_hours import is_tradfi_market_closed
from ops.schemas import (
    EVENTS_PATH,
    MAX_SNAPSHOT_TOKENS,
    QUEUE_DIR,
    SNAPSHOT_PATH,
    WINNING_PATTERNS_PATH,
    FeedHealth,
    LiveMover,
    QueueCounts,
    TradeSnapshot,
    WinningPatternsState,
    estimate_tokens,
)
from ops.telemetry import aggregate_metrics, compute_weekly_attribution

VN_TZ = timezone(timedelta(hours=7))
BINANCE_SYMBOLS = ("BTCUSDT", "ETHUSDT", "SOLUSDT")


def _count_queue(queue_dir: Path = QUEUE_DIR) -> QueueCounts:
    def _cnt(sub: str) -> int:
        folder = queue_dir / sub
        if not folder.is_dir():
            return 0
        return sum(1 for p in folder.iterdir() if p.is_file() and p.suffix == ".json")

    return QueueCounts(
        pending=_cnt("pending"),
        approved=_cnt("approved"),
        dispatched=_cnt("dispatched"),
        rejected=_cnt("rejected"),
    )


async def _probe_hub(client: httpx.AsyncClient, hub_url: str) -> tuple[FeedHealth, dict[str, Any] | None]:
    t0 = time.perf_counter()
    try:
        resp = await client.get(f"{hub_url}/api/health")
        lat = int((time.perf_counter() - t0) * 1000)
        resp.raise_for_status()
        data = resp.json()
        return (
            FeedHealth(
                name="data_hub",
                status="LIVE",
                latency_ms=lat,
                live_publishable=True,
                detail="ok",
            ),
            data,
        )
    except Exception as exc:
        lat = int((time.perf_counter() - t0) * 1000)
        return (
            FeedHealth(
                name="data_hub",
                status="ERROR",
                latency_ms=lat,
                live_publishable=False,
                detail=f"unreachable: {str(exc)[:45]}",
            ),
            None,
        )


def _evaluate_mt5_feeds(
    hub_data: dict[str, Any] | None,
    tradfi_closed: bool,
) -> list[FeedHealth]:
    """Build explicit health entries for TradFi MT5 feeds (XAUUSD, US100)."""
    if tradfi_closed:
        return [
            FeedHealth(
                name="mt5_xauusd_us100",
                status="MARKET_CLOSED",
                latency_ms=None,
                live_publishable=False,
                detail="Weekend TradFi closure (XAUUSD/US100)",
            )
        ]

    if hub_data is None:
        return [
            FeedHealth(
                name="mt5_xauusd_us100",
                status="ERROR",
                latency_ms=None,
                live_publishable=False,
                detail="data_hub offline during market open",
            )
        ]

    mt5_src = (hub_data.get("sources") or {}).get("mt5") or {}
    state = str(mt5_src.get("state") or "").lower()
    if state == "live":
        return [
            FeedHealth(
                name="mt5_xauusd_us100",
                status="LIVE",
                latency_ms=None,
                live_publishable=True,
                detail="MT5 terminal live",
            )
        ]
    return [
        FeedHealth(
            name="mt5_xauusd_us100",
            status="STANDBY",
            latency_ms=None,
            live_publishable=False,
            detail="MT5 standby/closed (non-publishable)",
        )
    ]


async def _probe_binance_live(client: httpx.AsyncClient) -> tuple[FeedHealth, list[LiveMover]]:
    """Query live Binance public tickers directly; NEVER fabricate prices on failure."""
    sym_param = json.dumps(list(BINANCE_SYMBOLS), separators=(",", ":"))
    urls = [
        f"https://fapi.binance.com/fapi/v1/ticker/24hr?symbols={sym_param}",
        f"https://api.binance.com/api/v3/ticker/24hr?symbols={sym_param}",
        f"https://data-api.binance.vision/api/v3/ticker/24hr?symbols={sym_param}",
    ]
    last_err = ""
    for url in urls:
        t0 = time.perf_counter()
        try:
            resp = await client.get(url)
            lat = int((time.perf_counter() - t0) * 1000)
            if resp.status_code != 200:
                last_err = f"HTTP {resp.status_code}"
                continue
            rows = resp.json()
            if not isinstance(rows, list) or not rows:
                last_err = "empty response"
                continue
            movers: list[LiveMover] = []
            for r in rows:
                sym = str(r.get("symbol") or "").upper()
                px = float(r.get("lastPrice") or 0.0)
                chg = float(r.get("priceChangePercent") or 0.0)
                if sym in BINANCE_SYMBOLS and px > 0:
                    movers.append(
                        LiveMover(
                            symbol=sym,
                            price=round(px, 2 if px >= 10 else 4),
                            chg_24h=round(chg, 2),
                            source="binance_live",
                        )
                    )
            if movers:
                movers.sort(key=lambda m: abs(m.chg_24h), reverse=True)
                return (
                    FeedHealth(
                        name="binance_live",
                        status="LIVE",
                        latency_ms=lat,
                        live_publishable=True,
                        detail=f"{len(movers)} live pairs",
                    ),
                    movers,
                )
        except Exception as exc:
            last_err = str(exc)[:45]

    return (
        FeedHealth(
            name="binance_live",
            status="ERROR",
            latency_ms=None,
            live_publishable=False,
            detail=f"live feed error: {last_err or 'timeout'}",
        ),
        [],
    )


async def _probe_marketcap(
    client: httpx.AsyncClient, hub_url: str
) -> tuple[FeedHealth, list[LiveMover]]:
    """Verify CoinMarketCap/CoinGecko via local hub. Reject ``static`` fallback from publishable movers."""
    t0 = time.perf_counter()
    try:
        resp = await client.get(f"{hub_url}/api/marketcap/overview?limit=5")
        lat = int((time.perf_counter() - t0) * 1000)
        resp.raise_for_status()
        body = resp.json()
        provider = str(body.get("provider") or "static").lower()
        if provider in ("coinmarketcap", "coingecko"):
            movers: list[LiveMover] = []
            for asset in (body.get("assets") or [])[:3]:
                sym = str(asset.get("symbol") or "").upper()
                px = float(asset.get("price") or 0.0)
                chg = float(asset.get("change_24h") or 0.0)
                if sym and sym not in ("USDT", "USDC") and px > 0:
                    movers.append(
                        LiveMover(
                            symbol=f"{sym}USD",
                            price=round(px, 2 if px >= 10 else 4),
                            chg_24h=round(chg, 2),
                            source=provider,  # type: ignore[arg-type]
                        )
                    )
            return (
                FeedHealth(
                    name="marketcap",
                    status="LIVE",
                    latency_ms=lat,
                    live_publishable=True,
                    detail=provider,
                ),
                movers,
            )
        if provider == "binance":
            return (
                FeedHealth(
                    name="marketcap",
                    status="LIVE",
                    latency_ms=lat,
                    live_publishable=True,
                    detail="binance-proxy",
                ),
                [],
            )
        return (
            FeedHealth(
                name="marketcap",
                status="STANDBY",
                latency_ms=lat,
                live_publishable=False,
                detail="static offline fallback (non-publishable)",
            ),
            [],
        )
    except Exception as exc:
        return (
            FeedHealth(
                name="marketcap",
                status="ERROR",
                latency_ms=None,
                live_publishable=False,
                detail=f"hub error: {str(exc)[:40]}",
            ),
            [],
        )


def _enforce_token_cap(snapshot: TradeSnapshot, max_tokens: int = MAX_SNAPSHOT_TOKENS) -> tuple[TradeSnapshot, str]:
    """Serialize snapshot guaranteeing estimated tokens <= ``max_tokens``."""
    def _dump(snap: TradeSnapshot, compact: bool) -> str:
        if compact:
            return snap.model_dump_json()
        return json.dumps(snap.model_dump(), ensure_ascii=False, indent=2)

    snap = snapshot.model_copy(deep=True)
    text = _dump(snap, compact=False)
    est = estimate_tokens(text)
    if est <= max_tokens:
        snap.token_est = est
        text = _dump(snap, compact=False)
        if estimate_tokens(text) <= max_tokens:
            return snap, text

    # Step 1: switch to compact JSON
    text = _dump(snap, compact=True)
    if estimate_tokens(text) <= max_tokens:
        snap.token_est = estimate_tokens(text)
        return snap, _dump(snap, compact=True)

    # Step 2: trim verbose fields progressively
    for feed in snap.feeds:
        feed.detail = feed.detail[:28]
    snap.top_errors = [e[:45] for e in snap.top_errors[:2]]
    snap.live_movers = snap.live_movers[:3]
    text = _dump(snap, compact=True)
    if estimate_tokens(text) > max_tokens:
        snap.top_errors = snap.top_errors[:1]
        snap.live_movers = snap.live_movers[:2]
        for feed in snap.feeds:
            feed.detail = feed.detail[:14]
    snap.token_est = estimate_tokens(_dump(snap, compact=True))
    return snap, _dump(snap, compact=True)


async def collect_snapshot(
    hub_url: str = "http://127.0.0.1:8000",
    now_utc: datetime | None = None,
    events_path: Path = EVENTS_PATH,
    queue_dir: Path = QUEUE_DIR,
    output_path: Path | None = SNAPSHOT_PATH,
) -> TradeSnapshot:
    now = now_utc or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    tradfi_closed = is_tradfi_market_closed(now)

    async with httpx.AsyncClient(timeout=4.5, follow_redirects=True) as client:
        (hub_health, hub_data), (bn_health, bn_movers), (mc_health, mc_movers) = await asyncio.gather(
            _probe_hub(client, hub_url),
            _probe_binance_live(client),
            _probe_marketcap(client, hub_url),
        )

    mt5_feeds = _evaluate_mt5_feeds(hub_data, tradfi_closed=tradfi_closed)
    feeds = [hub_health, *mt5_feeds, bn_health, mc_health]

    # Prefer Binance live movers; fall back to verified live CMC/CoinGecko movers only (never static/mock).
    movers = bn_movers if bn_movers else mc_movers
    movers = movers[:3]

    metrics, top_errors = aggregate_metrics(hours=24, path=events_path)
    queue_counts = _count_queue(queue_dir=queue_dir)

    statuses = {f.status for f in feeds}
    if "ERROR" in statuses:
        overall = "ERROR" if hub_health.status == "ERROR" else "DEGRADED"
    elif "STANDBY" in statuses:
        overall = "DEGRADED"
    elif tradfi_closed:
        overall = "MARKET_CLOSED_OK"
    else:
        overall = "OK"

    raw_snap = TradeSnapshot(
        ts_utc=now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        vn_time=now.astimezone(VN_TZ).strftime("%Y-%m-%d %H:%M VN"),
        overall=overall,  # type: ignore[arg-type]
        tradfi_market_closed=tradfi_closed,
        feeds=feeds,
        live_movers=movers,
        metrics_24h=metrics,
        top_errors=top_errors,
        queue=queue_counts,
        token_est=0,
    )
    bounded_snap, serialized = _enforce_token_cap(raw_snap, max_tokens=MAX_SNAPSHOT_TOKENS)

    if output_path is not None:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(serialized + "\n", encoding="utf-8")

    return bounded_snap


def update_winning_patterns(
    days: int = 7,
    events_path: Path = EVENTS_PATH,
    patterns_path: Path = WINNING_PATTERNS_PATH,
) -> WinningPatternsState:
    existing: WinningPatternsState | None = None
    if patterns_path.is_file():
        try:
            existing = WinningPatternsState.model_validate_json(patterns_path.read_text(encoding="utf-8"))
        except Exception:
            existing = None
    updated = compute_weekly_attribution(days=days, path=events_path, existing=existing)
    patterns_path.parent.mkdir(parents=True, exist_ok=True)
    patterns_path.write_text(
        json.dumps(updated.model_dump(), ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return updated


def main() -> None:
    try:
        from data_hub.config import load_env_file

        load_env_file()
    except Exception:
        pass
    parser = argparse.ArgumentParser(description="Collect compact <=800-token trade_snapshot.json (0 LLM tokens).")
    parser.add_argument(
        "--hub-url",
        default=os.environ.get("OPS_HUB_URL", "http://127.0.0.1:8000"),
        help="Local Data Hub URL (default: http://127.0.0.1:8000)",
    )
    parser.add_argument(
        "--update-attribution",
        action="store_true",
        help="Also recompute weekly Top 5 winning_patterns.json from local telemetry.",
    )
    args = parser.parse_args()

    snap = asyncio.run(collect_snapshot(hub_url=args.hub_url))
    print(
        f"[OK] Snapshot saved -> {SNAPSHOT_PATH} "
        f"(overall={snap.overall}, tokens~{snap.token_est}/{MAX_SNAPSHOT_TOKENS}, "
        f"live_movers={len(snap.live_movers)}, pending={snap.queue.pending})"
    )
    if args.update_attribution:
        wp = update_winning_patterns()
        print(f"[OK] Attribution updated -> {WINNING_PATTERNS_PATH} ({len(wp.top_patterns)} patterns)")


if __name__ == "__main__":
    main()
