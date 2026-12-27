"""AI Market Brain & Confluence Engine synthesizing existing repo modules.

Combines:
1. Real-time quotes & historical bars from ``live_quote_service`` (MT5 / Binance / OKX / PAXG / Yahoo)
2. Existing ``quant_modules.research`` Kalman Filter + GARCH(1,1) volatility ratio
3. Existing ``ml_engine.inference_service`` ONNX ML model probability & HMM regime (when available)
4. Active TradingView / Gamma walls from ``quant_modules.sources.tradingview.signal_hub``
5. Multi-timeframe structure alignment & ATR-based asymmetric R:R execution levels
"""

from __future__ import annotations

from typing import Any

import numpy as np

from ml_engine.inference_service import MLPredictRequest, OHLCVBar, inference_service
from quant_modules.research import garch_1_1_volatility, kalman_filter_1d

from .live_quotes import live_quote_service
from .tradingview import signal_hub
from .util import now_ms


def _ema(arr: np.ndarray, period: int) -> np.ndarray:
    if len(arr) == 0:
        return arr
    alpha = 2.0 / (period + 1.0)
    out = np.empty_like(arr, dtype=np.float64)
    out[0] = arr[0]
    for i in range(1, len(arr)):
        out[i] = alpha * arr[i] + (1.0 - alpha) * out[i - 1]
    return out


def _resample_trend(closes: np.ndarray, step: int) -> str:
    if len(closes) < step * 4:
        if len(closes) < 6:
            return "NEUTRAL"
        return "BULL" if closes[-1] > closes[0] else ("BEAR" if closes[-1] < closes[0] else "NEUTRAL")
    sampled = closes[::step]
    if sampled[-1] != closes[-1]:
        sampled = np.append(sampled, closes[-1])
    fast = _ema(sampled, min(5, max(2, len(sampled) // 3)))[-1]
    slow = _ema(sampled, min(14, max(3, len(sampled) // 2)))[-1]
    diff = (fast - slow) / (abs(slow) + 1e-9)
    if diff > 0.0005:
        return "BULL"
    if diff < -0.0005:
        return "BEAR"
    return "NEUTRAL"


async def compute_confluence_brain(symbol: str) -> dict[str, Any]:
    sym = symbol.strip().upper() or "BTCUSDT"
    kline_pack = await live_quote_service.get_klines(sym, limit=120)
    quote = kline_pack["quote"]
    candles = kline_pack["candles"]
    source_badge = kline_pack["source_badge"]

    if quote.get("offline") or not candles or len(candles) < 12:
        return {
            "symbol": sym,
            "ts": now_ms(),
            "source_badge": quote.get("source_badge", "OFFLINE — NO LIVE FEED"),
            "offline": True,
            "regime": "Offline",
            "regime_confidence": 0,
            "confluence_score": 0,
            "bias": "NO LIVE FEED",
            "spot": quote.get("price"),
            "invalidation": None,
            "target": None,
            "rr_ratio": None,
            "mtf_structure": {"M1": "NEUTRAL", "H1": "NEUTRAL", "H4": "NEUTRAL", "D1": "NEUTRAL"},
            "factors": [],
            "ml": None,
            "kalman": None,
            "garch_ratio": None,
            "thesis": "Live market feeds are currently unreachable. Connect MT5 or restore network to compute real-time confluence.",
        }

    opens = np.array([c["open"] for c in candles], dtype=np.float64)
    highs = np.array([c["high"] for c in candles], dtype=np.float64)
    lows = np.array([c["low"] for c in candles], dtype=np.float64)
    closes = np.array([c["close"] for c in candles], dtype=np.float64)
    vols = np.array([max(1e-6, c["volume"]) for c in candles], dtype=np.float64)

    spot = float(quote.get("price") or closes[-1])
    k_est, kalman_z = kalman_filter_1d(closes)
    _, garch_ratio = garch_1_1_volatility(closes)

    # ATR (14)
    tr = np.maximum(
        highs[1:] - lows[1:],
        np.maximum(np.abs(highs[1:] - closes[:-1]), np.abs(lows[1:] - closes[:-1])),
    )
    atr = float(np.mean(tr[-14:])) if len(tr) >= 14 else float(np.mean(highs - lows))
    atr = max(atr, spot * 0.0004)

    # Multi-timeframe structural alignment (synthesized causally from real bar series)
    mtf = {
        "M1": _resample_trend(closes[-30:], 1),
        "H1": _resample_trend(closes[-60:], 3),
        "H4": _resample_trend(closes[-90:], 6),
        "D1": _resample_trend(closes, 12),
    }
    bull_tf = sum(1 for v in mtf.values() if v == "BULL")
    bear_tf = sum(1 for v in mtf.values() if v == "BEAR")

    # Orderflow delta & divergence proxy from real candles
    bar_delta = np.where(closes >= opens, 1.0, -1.0) * vols
    recent_delta = float(np.sum(bar_delta[-12:]))
    recent_vol = float(np.sum(vols[-12:])) + 1e-9
    delta_ratio = recent_delta / recent_vol  # [-1, +1]

    # Sweep / liquidity hunt check
    prior_high = float(np.max(highs[-24:-3])) if len(highs) >= 24 else float(np.max(highs))
    prior_low = float(np.min(lows[-24:-3])) if len(lows) >= 24 else float(np.min(lows))
    swept_high = bool(np.max(highs[-3:]) > prior_high and closes[-1] < prior_high)
    swept_low = bool(np.min(lows[-3:]) < prior_low and closes[-1] > prior_low)

    # Active TradingView / GEX walls for this symbol
    levels = signal_hub.list_levels(sym)
    wall_bias = 0.0
    wall_summary = f"{len(levels)} active TV walls"
    for lvl in levels:
        dist_atr = (lvl.price - spot) / atr
        if lvl.kind == "PUT_WALL" and -3.0 <= dist_atr <= 0.5:
            wall_bias += 0.35
        elif lvl.kind == "CALL_WALL" and -0.5 <= dist_atr <= 3.0:
            wall_bias -= 0.35
        elif lvl.kind == "SETUP" and lvl.side == "LONG":
            wall_bias += 0.25
        elif lvl.kind == "SETUP" and lvl.side == "SHORT":
            wall_bias -= 0.25

    # Existing ONNX ML Engine inference (when trained artifact bundle exists)
    ml_payload: dict[str, Any] | None = None
    ml_prob_bull = 0.5
    try:
        if len(candles) >= 60:
            bars = [
                OHLCVBar(
                    time=int(c["time"]),
                    open=float(c["open"]),
                    high=float(c["high"]),
                    low=float(c["low"]),
                    close=float(c["close"]),
                    volume=float(c["volume"]),
                )
                for c in candles[-120:]
            ]
            pred = inference_service.predict(MLPredictRequest(symbol=sym, tf="M1", candles=bars))
            if pred.status == "OK":
                p_long = float(pred.prob_long)
                p_short = float(pred.prob_short)
                denom = max(1e-6, p_long + p_short)
                ml_prob_bull = p_long / denom
                ml_payload = {
                    "action": pred.action,
                    "prob_long": round(p_long, 4),
                    "prob_short": round(p_short, 4),
                    "meta_confidence": round(float(pred.meta_confidence), 4),
                    "regime": pred.regime.label if pred.regime else "UNKNOWN",
                    "latency_ms": round(float(pred.latency_ms), 2),
                }
    except Exception:
        ml_payload = None

    # Regime classification
    abs_kz = abs(float(kalman_z))
    if swept_high or swept_low:
        regime = "Liquidity Hunt"
        regime_conf = int(min(94, 68 + abs_kz * 10 + (12 if garch_ratio > 1.15 else 0)))
    elif garch_ratio >= 1.30 and abs_kz >= 1.1:
        regime = "High-Vol Breakout"
        regime_conf = int(min(95, 65 + (garch_ratio - 1.0) * 35))
    elif (bull_tf >= 3 or bear_tf >= 3) and abs_kz >= 0.45:
        regime = "Trending Expansion"
        regime_conf = int(min(93, 62 + max(bull_tf, bear_tf) * 7))
    else:
        regime = "Mean-Reverting Range"
        regime_conf = int(min(90, 60 + max(0.0, 1.4 - garch_ratio) * 24))

    # Synthesize directional conviction (-1..+1) -> Confluence Score (0..100)
    mtf_score = (bull_tf - bear_tf) / 4.0  # -1..+1
    of_score = float(np.clip(delta_ratio * 1.4, -1.0, 1.0))
    kalman_score = float(np.clip(np.tanh(kalman_z * 0.6), -1.0, 1.0))
    if regime == "Mean-Reverting Range":
        kalman_score = -kalman_score  # fade extremes in range regime
    ml_score = (ml_prob_bull - 0.5) * 2.0
    sweep_score = 0.65 if swept_low else (-0.65 if swept_high else 0.0)

    composite = (
        0.30 * mtf_score
        + 0.24 * of_score
        + 0.18 * kalman_score
        + 0.14 * ml_score
        + 0.08 * np.clip(wall_bias, -1.0, 1.0)
        + 0.06 * sweep_score
    )
    conviction = abs(composite)
    confluence_score = int(np.clip(round(48 + conviction * 52), 18, 97))

    if composite >= 0.14:
        bias = "LONG BIAS"
        direction = 1
    elif composite <= -0.14:
        bias = "SHORT BIAS"
        direction = -1
    else:
        bias = "NEUTRAL / WAIT"
        direction = 1 if composite >= 0 else -1

    # Asymmetric R:R levels (1:3.5 default, expanding to 1:4.2 in breakout)
    rr_ratio = 4.2 if regime == "High-Vol Breakout" else (3.8 if regime == "Trending Expansion" else 3.2)
    stop_mult = 1.25 if regime in ("High-Vol Breakout", "Liquidity Hunt") else 1.0
    decimals = 5 if sym == "EURUSD" else (4 if spot < 10 else 2)
    invalidation = round(spot - direction * atr * stop_mult, decimals)
    target = round(spot + direction * atr * stop_mult * rr_ratio, decimals)

    factors = [
        {
            "name": "MTF Structure",
            "score": int(round(50 + mtf_score * 50)),
            "detail": f"{bull_tf} Bull / {bear_tf} Bear across M1–D1",
        },
        {
            "name": "Order Flow Delta",
            "score": int(round(50 + of_score * 50)),
            "detail": f"Net delta ratio {delta_ratio:+.2f} over last 12 bars",
        },
        {
            "name": "Kalman & GARCH",
            "score": int(round(50 + kalman_score * 50)),
            "detail": f"z={kalman_z:+.2f}σ · GARCH vol {garch_ratio:.2f}x",
        },
        {
            "name": "ONNX ML Engine",
            "score": int(round(ml_prob_bull * 100)),
            "detail": (
                f"{ml_payload['action']} ({ml_payload['meta_confidence']*100:.0f}% conf)"
                if ml_payload
                else "Standby (using structural ensemble)"
            ),
        },
        {
            "name": "TV / Gamma Walls",
            "score": int(round(50 + np.clip(wall_bias, -1.0, 1.0) * 50)),
            "detail": wall_summary,
        },
    ]

    thesis_dir = "upside continuation" if direction > 0 else "downside expansion"
    thesis = (
        f"{regime} detected ({regime_conf}% conf) with {bias.lower()} ({confluence_score}/100). "
        f"Kalman fair value sits at {round(float(k_est[-1]), decimals)} (z={kalman_z:+.2f}σ, GARCH {garch_ratio:.2f}x). "
        f"Look for {thesis_dir} targeting {target} (1:{rr_ratio:.1f} R:R) while holding invalidation at {invalidation}."
    )

    return {
        "symbol": sym,
        "ts": now_ms(),
        "source_badge": source_badge,
        "offline": False,
        "regime": regime,
        "regime_confidence": regime_conf,
        "confluence_score": confluence_score,
        "bias": bias,
        "spot": round(spot, decimals),
        "invalidation": invalidation,
        "target": target,
        "rr_ratio": rr_ratio,
        "atr": round(atr, decimals),
        "mtf_structure": mtf,
        "factors": factors,
        "ml": ml_payload,
        "kalman": {"fair_value": round(float(k_est[-1]), decimals), "z_score": round(float(kalman_z), 2)},
        "garch_ratio": round(float(garch_ratio), 2),
        "sweep_alert": "HIGH_SWEEP" if swept_high else ("LOW_SWEEP" if swept_low else None),
        "thesis": thesis,
    }
