"""Signal Lab API helpers and FastAPI router for ``GET /api/ml/signal-lab/{symbol}``."""

from __future__ import annotations

from typing import Any, Callable, Optional

import numpy as np
from fastapi import APIRouter, HTTPException, Query

from ml_engine.mt5_compat import canonicalize_symbol, mt5
from ml_engine.signal_lab import (
    DEFAULT_HORIZONS_MINUTES,
    OHLCVData,
    SignalLab,
    SignalLabConfig,
    generate_mean_reverting_ohlcv,
    generate_random_walk_ohlcv,
    normalize_ohlcv,
)

OHLCVProvider = Callable[[str, str, int], Optional[OHLCVData]]

_TF_MINUTES = {
    "M1": 1,
    "M5": 5,
    "M15": 15,
    "M30": 30,
    "H1": 60,
    "H4": 240,
    "D1": 1440,
}


def mt5_signal_lab_provider(symbol: str, tf: str, bars: int) -> Optional[OHLCVData]:
    """Fetch live historical OHLCV bars from MetaTrader 5 (returns None offline)."""
    if mt5.terminal_info() is None:
        try:
            mt5.initialize()
        except Exception:
            return None
    if mt5.terminal_info() is None:
        return None

    candidates: list[str] = []
    req = symbol.strip().upper()
    canon = canonicalize_symbol(req)
    for c in (req, canon, f"{canon}m"):
        if c and c not in candidates:
            candidates.append(c)

    tf_map = {
        "M1": mt5.TIMEFRAME_M1,
        "M5": mt5.TIMEFRAME_M5,
        "M15": mt5.TIMEFRAME_M15,
        "M30": mt5.TIMEFRAME_M30,
        "H1": mt5.TIMEFRAME_H1,
        "H4": mt5.TIMEFRAME_H4,
        "D1": mt5.TIMEFRAME_D1,
    }
    mt5_tf = tf_map.get(tf.upper(), mt5.TIMEFRAME_M15)

    for cand in candidates:
        try:
            mt5.symbol_select(cand, True)
            rates = mt5.copy_rates_from_pos(cand, mt5_tf, 0, bars)
            if rates is not None and len(rates) >= 400:
                return OHLCVData(
                    time=np.array([int(r["time"]) for r in rates], dtype=np.int64),
                    open=np.array([float(r["open"]) for r in rates], dtype=np.float64),
                    high=np.array([float(r["high"]) for r in rates], dtype=np.float64),
                    low=np.array([float(r["low"]) for r in rates], dtype=np.float64),
                    close=np.array([float(r["close"]) for r in rates], dtype=np.float64),
                    volume=np.array([float(r["tick_volume"]) for r in rates], dtype=np.float64),
                    symbol=cand,
                    timeframe=tf.upper(),
                )
        except Exception:
            continue
    return None


def evaluate_signal_lab_request(
    symbol: str,
    tf: str = "M15",
    bars: int = 2500,
    horizon: str = "1h",
    n_permutations: int = 1000,
    spread_bps: float = 1.5,
    slippage_bps: float = 0.5,
    max_paths: int = 300,
    demo_mode: Optional[str] = None,
    ohlcv_provider: Optional[OHLCVProvider] = None,
) -> dict[str, Any]:
    """Execute one Signal Lab API evaluation with strict no-silent-fake-data checks."""
    tf_norm = tf.strip().upper()
    if tf_norm not in _TF_MINUTES:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported timeframe '{tf}'. Valid options: {sorted(_TF_MINUTES)}.",
        )
    if horizon not in DEFAULT_HORIZONS_MINUTES:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Unsupported horizon '{horizon}'. "
                f"Valid options: {list(DEFAULT_HORIZONS_MINUTES)}."
            ),
        )

    sym_clean = symbol.strip().upper() or "XAUUSD"
    bar_min = _TF_MINUTES[tf_norm]

    if demo_mode is not None:
        mode = demo_mode.strip().lower()
        if mode == "random_walk":
            ohlcv = generate_random_walk_ohlcv(
                n_bars=bars,
                seed=42,
                bar_minutes=bar_min,
                symbol=sym_clean,
            )
        elif mode == "mean_reversion":
            ohlcv = generate_mean_reverting_ohlcv(
                n_bars=bars,
                seed=7,
                bar_minutes=bar_min,
                symbol=sym_clean,
            )
        else:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Unsupported demo_mode '{demo_mode}'. "
                    "Use 'random_walk' or 'mean_reversion'."
                ),
            )
        data_source = f"SYNTHETIC_DEMO ({mode.upper()})"
    else:
        if ohlcv_provider is None:
            raise HTTPException(
                status_code=503,
                detail=(
                    "Live MT5 data provider is unavailable. Connect MT5 or pass "
                    "?demo_mode=random_walk / ?demo_mode=mean_reversion for explicit offline testing."
                ),
            )
        provided = ohlcv_provider(sym_clean, tf_norm, bars)
        if provided is None:
            raise HTTPException(
                status_code=503,
                detail=(
                    f"MT5 disconnected or insufficient real data for {sym_clean} [{tf_norm}]. "
                    "Connect MT5 or pass ?demo_mode=random_walk / ?demo_mode=mean_reversion."
                ),
            )
        ohlcv = normalize_ohlcv(provided, symbol=sym_clean, timeframe=tf_norm)
        if len(ohlcv) < 400:
            raise HTTPException(
                status_code=503,
                detail=(
                    f"Insufficient real bars ({len(ohlcv)} < 400) for {sym_clean} [{tf_norm}]."
                ),
            )
        data_source = f"REAL_MT5 ({len(ohlcv)} BARS)"

    cfg = SignalLabConfig(
        primary_horizon=horizon,
        n_permutations=n_permutations,
        spread_bps=spread_bps,
        slippage_bps=slippage_bps,
        max_fan_paths=max_paths,
    )
    report = SignalLab(cfg).evaluate(
        ohlcv,
        symbol=ohlcv.symbol,
        timeframe=tf_norm,
        data_source=data_source,
    )
    return report.to_api_payload()


def create_signal_lab_router(ohlcv_provider: OHLCVProvider | None = None) -> APIRouter:
    """Create a standalone FastAPI router serving ``GET /api/ml/signal-lab/{symbol}``."""
    router = APIRouter(tags=["ml-signal-lab"])

    @router.get("/api/ml/signal-lab/{symbol}")
    def get_signal_lab(
        symbol: str,
        tf: str = Query("M15", description="Timeframe: M1, M5, M15, M30, H1, H4, D1"),
        bars: int = Query(2500, ge=400, le=10000, description="Historical bars to analyze"),
        horizon: str = Query("1h", description="Primary evaluation horizon: 30m, 1h, 2h, 4h"),
        n_permutations: int = Query(
            1000, ge=1000, le=5000, description="Block-bootstrap permutations per signal"
        ),
        spread_bps: float = Query(1.5, ge=0.0, le=100.0, description="Round-trip spread in bps"),
        slippage_bps: float = Query(0.5, ge=0.0, le=50.0, description="One-way slippage in bps"),
        max_paths: int = Query(
            300, ge=10, le=300, description="Max trajectories per signal for Canvas rendering"
        ),
        demo_mode: Optional[str] = Query(
            None,
            description=(
                "Explicit offline synthetic stress test mode ('random_walk' or 'mean_reversion'). "
                "When omitted, requires real MT5 data."
            ),
        ),
    ) -> dict[str, Any]:
        return evaluate_signal_lab_request(
            symbol=symbol,
            tf=tf,
            bars=bars,
            horizon=horizon,
            n_permutations=n_permutations,
            spread_bps=spread_bps,
            slippage_bps=slippage_bps,
            max_paths=max_paths,
            demo_mode=demo_mode,
            ohlcv_provider=ohlcv_provider,
        )

    return router
