"""Realistic multi-regime synthetic market data generator for XAUUSD, US100/NQ, BTCUSDT.

Simulates forward-only Markov-switching M1 OHLCV + Bid/Ask order-flow series
with:
- 4 persistent hidden market regimes:
    0 = LOW_VOL_RANGE  (mean-reverting, compressed volatility)
    1 = BULL_TREND     (persistent positive drift + positive order-flow pressure)
    2 = BEAR_TREND     (persistent negative drift + negative order-flow pressure)
    3 = HIGH_VOL_CHOP  (fat-tailed whipsaw, expanded volatility, weak drift)
- Asset-specific session liquidity/volatility profiles (Asia/London/NY/Overlap).
- Causal AR(1) latent order-flow pressure that drives intra-bar ask/bid splits,
  wick rejections, and absorption signatures.
- Exact integer-epoch resampling into aligned H1, H4, and D1 OHLCV DataFrames.

The ``true_regime`` column is emitted strictly for post-hoc diagnostics and
backtest regime attribution; it is NEVER consumed by the feature pipeline.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd

from ml_engine.mt5_compat import canonicalize_symbol

REGIME_LABELS: dict[int, str] = {
    0: "LOW_VOL_RANGE",
    1: "BULL_TREND",
    2: "BEAR_TREND",
    3: "HIGH_VOL_CHOP",
}


@dataclass(frozen=True)
class AssetSimProfile:
    symbol: str
    start_price: float
    digits: int
    point: float
    base_sigma_m1: float
    base_spread_points: float
    base_volume: float
    trend_drift_bps: float
    mean_rev_strength: float
    flow_alpha: float
    flow_price_beta: float
    asia_vol_mult: float
    london_vol_mult: float
    ny_vol_mult: float
    overlap_vol_mult: float
    fat_tail_df: float
    regime_stay_prob: float


ASSET_PROFILES: dict[str, AssetSimProfile] = {
    "XAUUSD": AssetSimProfile(
        symbol="XAUUSD",
        start_price=2650.00,
        digits=2,
        point=0.01,
        base_sigma_m1=0.00024,
        base_spread_points=16.0,
        base_volume=180.0,
        trend_drift_bps=0.38,
        mean_rev_strength=0.08,
        flow_alpha=0.68,
        flow_price_beta=0.34,
        asia_vol_mult=0.70,
        london_vol_mult=1.25,
        ny_vol_mult=1.35,
        overlap_vol_mult=1.65,
        fat_tail_df=6.5,
        regime_stay_prob=0.994,
    ),
    "US100": AssetSimProfile(
        symbol="US100",
        start_price=20500.00,
        digits=2,
        point=0.01,
        base_sigma_m1=0.00032,
        base_spread_points=120.0,
        base_volume=320.0,
        trend_drift_bps=0.50,
        mean_rev_strength=0.09,
        flow_alpha=0.70,
        flow_price_beta=0.38,
        asia_vol_mult=0.55,
        london_vol_mult=1.00,
        ny_vol_mult=1.75,
        overlap_vol_mult=1.85,
        fat_tail_df=5.5,
        regime_stay_prob=0.993,
    ),
    "BTCUSDT": AssetSimProfile(
        symbol="BTCUSDT",
        start_price=92000.00,
        digits=2,
        point=0.01,
        base_sigma_m1=0.00058,
        base_spread_points=250.0,
        base_volume=450.0,
        trend_drift_bps=0.82,
        mean_rev_strength=0.07,
        flow_alpha=0.72,
        flow_price_beta=0.40,
        asia_vol_mult=0.95,
        london_vol_mult=1.10,
        ny_vol_mult=1.30,
        overlap_vol_mult=1.40,
        fat_tail_df=4.5,
        regime_stay_prob=0.992,
    ),
}


def _build_transition_matrix(stay_prob: float) -> np.ndarray:
    """Build a 4x4 Markov regime transition matrix with realistic switching."""
    off = 1.0 - stay_prob
    return np.array(
        [
            # LOW_VOL_RANGE -> tends to break into trends or chop
            [stay_prob, off * 0.40, off * 0.40, off * 0.20],
            # BULL_TREND -> transitions to range or chop before reversing
            [off * 0.45, stay_prob, off * 0.15, off * 0.40],
            # BEAR_TREND -> transitions to range or chop before reversing
            [off * 0.45, off * 0.15, stay_prob, off * 0.40],
            # HIGH_VOL_CHOP -> decays back into range or launches trend
            [off * 0.40, off * 0.30, off * 0.30, stay_prob - 0.002],
        ],
        dtype=np.float64,
    )


def _session_multipliers(hours: np.ndarray, profile: AssetSimProfile) -> np.ndarray:
    mult = np.full(len(hours), profile.asia_vol_mult, dtype=np.float64)
    in_london = (hours >= 7.0) & (hours < 16.0)
    in_ny = (hours >= 12.0) & (hours < 21.0)
    in_overlap = in_london & in_ny
    mult = np.where(in_london, profile.london_vol_mult, mult)
    mult = np.where(in_ny, profile.ny_vol_mult, mult)
    mult = np.where(in_overlap, profile.overlap_vol_mult, mult)
    return mult


def resample_ohlcv(df_m1: pd.DataFrame, tf_seconds: int) -> pd.DataFrame:
    """Deterministically resample M1 OHLCV bars into higher integer-epoch buckets."""
    bucket = (df_m1["time"].to_numpy(dtype=np.int64) // tf_seconds) * tf_seconds
    work = df_m1.copy()
    work["_bucket"] = bucket
    agg_spec: dict[str, Any] = {
        "open": "first",
        "high": "max",
        "low": "min",
        "close": "last",
        "volume": "sum",
    }
    if "spread" in work.columns:
        agg_spec["spread"] = "mean"
    if "ask_vol" in work.columns:
        agg_spec["ask_vol"] = "sum"
    if "bid_vol" in work.columns:
        agg_spec["bid_vol"] = "sum"
    if "true_regime" in work.columns:
        agg_spec["true_regime"] = "last"
    out = work.groupby("_bucket", sort=True, as_index=False).agg(agg_spec)
    out = out.rename(columns={"_bucket": "time"})
    out["time"] = out["time"].astype(np.int64)
    return out


def generate_multi_regime_dataset(
    symbol: str = "XAUUSD",
    n_m1_bars: int = 36_000,
    seed: int = 42,
    start_time: int = 1_735_689_600,  # 2025-01-01 00:00:00 UTC
) -> dict[str, pd.DataFrame]:
    """Generate aligned M1/H1/H4/D1 synthetic OHLCV + order-flow DataFrames.

    Parameters
    ----------
    symbol:
        Instrument ticker or alias (``XAUUSD``, ``US100``/``NQ``, ``BTCUSDT``).
    n_m1_bars:
        Number of 1-minute base bars (36,000 ~= 25 full UTC days).
    seed:
        Deterministic RNG seed.
    start_time:
        Opening epoch timestamp (UTC seconds) aligned to minute boundary.

    Returns
    -------
    dict[str, pd.DataFrame]
        Keys: ``"M1"``, ``"H1"``, ``"H4"``, ``"D1"``.
    """
    canon = canonicalize_symbol(symbol)
    profile = ASSET_PROFILES.get(canon, ASSET_PROFILES["XAUUSD"])
    rng = np.random.default_rng(seed)

    times = start_time + np.arange(n_m1_bars, dtype=np.int64) * 60
    hours = ((times % 86400) / 3600.0).astype(np.float64)
    sess_mult = _session_multipliers(hours, profile)

    # Normalize transition matrix rows strictly to 1.0
    trans = _build_transition_matrix(profile.regime_stay_prob)
    trans = np.maximum(trans, 1e-6)
    trans = trans / trans.sum(axis=1, keepdims=True)
    cdf_trans = np.cumsum(trans, axis=1)

    # Regime-specific parameters: volatility mult, drift mult, mean-rev mult, vol mult
    reg_vol_mult = np.array([0.58, 1.05, 1.15, 1.85], dtype=np.float64)
    reg_drift_dir = np.array([0.0, 1.0, -1.0, 0.0], dtype=np.float64)
    reg_mr_mult = np.array([1.25, 0.05, 0.05, 0.85], dtype=np.float64)
    reg_flow_bias = np.array([0.0, 0.55, -0.55, 0.0], dtype=np.float64)
    reg_liq_mult = np.array([0.75, 1.25, 1.30, 1.65], dtype=np.float64)

    # Pre-draw Student-t standardized shocks and uniform regime draws
    t_scale = np.sqrt((profile.fat_tail_df - 2.0) / profile.fat_tail_df)
    price_shocks = rng.standard_t(df=profile.fat_tail_df, size=n_m1_bars) * t_scale
    flow_shocks = rng.normal(0.0, 1.0, size=n_m1_bars)
    wick_up_raw = np.abs(rng.normal(0.0, 1.0, size=n_m1_bars))
    wick_dn_raw = np.abs(rng.normal(0.0, 1.0, size=n_m1_bars))
    vol_noise = rng.lognormal(mean=0.0, sigma=0.35, size=n_m1_bars)
    reg_u = rng.random(n_m1_bars)

    regimes = np.empty(n_m1_bars, dtype=np.int32)
    opens = np.empty(n_m1_bars, dtype=np.float64)
    highs = np.empty(n_m1_bars, dtype=np.float64)
    lows = np.empty(n_m1_bars, dtype=np.float64)
    closes = np.empty(n_m1_bars, dtype=np.float64)
    volumes = np.empty(n_m1_bars, dtype=np.float64)
    ask_vols = np.empty(n_m1_bars, dtype=np.float64)
    bid_vols = np.empty(n_m1_bars, dtype=np.float64)
    spreads = np.empty(n_m1_bars, dtype=np.float64)

    state = int(rng.integers(0, 4))
    log_price = float(np.log(profile.start_price))
    anchor_log_price = log_price
    flow_state = 0.0
    cond_var = profile.base_sigma_m1 ** 2
    base_var = profile.base_sigma_m1 ** 2
    trend_drift = profile.trend_drift_bps * 1e-4

    # Slight symbol-specific GARCH volatility clustering
    g_omega = 0.06 * base_var
    g_alpha = 0.10
    g_beta = 0.84

    for i in range(n_m1_bars):
        if i > 0:
            state = int(np.searchsorted(cdf_trans[state], reg_u[i]))
            if state > 3:
                state = 3
        regimes[i] = state

        # Slowly track anchor price for mean-reversion regimes
        anchor_log_price = 0.992 * anchor_log_price + 0.008 * log_price

        # Causal AR(1) order-flow pressure coupled to regime drift
        alpha = profile.flow_alpha
        flow_state = (
            alpha * flow_state
            + (1.0 - alpha) * reg_flow_bias[state]
            + 0.42 * flow_shocks[i]
        )
        flow_norm = float(np.tanh(flow_state))

        # Conditional GARCH(1,1) * regime * session volatility
        garch_sigma = float(np.sqrt(max(cond_var, 0.25 * base_var)))
        eff_sigma = (
            garch_sigma
            * reg_vol_mult[state]
            * sess_mult[i]
        )

        # Log-return with regime drift, causal order-flow impact, and mean-reversion
        mr_pull = -profile.mean_rev_strength * reg_mr_mult[state] * (log_price - anchor_log_price)
        drift = reg_drift_dir[state] * trend_drift * sess_mult[i]
        flow_impact = profile.flow_price_beta * eff_sigma * flow_norm
        shock = eff_sigma * price_shocks[i]
        ret = float(np.clip(drift + mr_pull + flow_impact + shock, -0.025, 0.025))

        # Update GARCH variance strictly causally from realized shock
        cond_var = g_omega + g_alpha * ((ret / max(sess_mult[i], 0.5)) ** 2) + g_beta * cond_var

        o_price = float(np.exp(log_price))
        log_price += ret
        c_price = float(np.exp(log_price))

        # Realistic intra-bar wicks with subtle rejection when flow contradicts body
        body_hi = max(o_price, c_price)
        body_lo = min(o_price, c_price)
        wick_scale = o_price * eff_sigma * 0.65

        # Stronger lower wick when bullish flow absorbs selling; stronger upper wick when bearish
        up_wick_mult = 1.0 + max(0.0, -flow_norm) * 0.55
        dn_wick_mult = 1.0 + max(0.0, flow_norm) * 0.55

        h_price = body_hi + wick_scale * wick_up_raw[i] * up_wick_mult
        l_price = max(profile.point, body_lo - wick_scale * wick_dn_raw[i] * dn_wick_mult)

        # Volume surges with session, regime volatility, and absolute return
        abs_ret_ratio = abs(ret) / max(eff_sigma, 1e-8)
        vol = profile.base_volume * sess_mult[i] * reg_liq_mult[state] * vol_noise[i] * (0.65 + 0.35 * min(abs_ret_ratio, 4.0))

        # Aggressive ask/bid split reflecting order-flow pressure & bar direction
        dir_signal = np.tanh((c_price - o_price) / max(h_price - l_price, profile.point) * 1.4 + flow_norm * 1.1)
        buy_frac = float(np.clip(0.5 + 0.34 * dir_signal, 0.08, 0.92))
        a_vol = vol * buy_frac
        b_vol = vol - a_vol

        # Spread widens during high-vol chop and thin Asia liquidity
        sp = profile.base_spread_points * (1.0 + 0.45 * (state == 3) + 0.25 * max(0.0, 1.0 - sess_mult[i]))

        opens[i] = round(o_price, profile.digits)
        highs[i] = round(max(h_price, opens[i], round(c_price, profile.digits)), profile.digits)
        lows[i] = round(min(l_price, opens[i], round(c_price, profile.digits)), profile.digits)
        closes[i] = round(c_price, profile.digits)
        volumes[i] = round(vol, 2)
        ask_vols[i] = round(a_vol, 2)
        bid_vols[i] = round(b_vol, 2)
        spreads[i] = round(sp, 2)

    df_m1 = pd.DataFrame(
        {
            "time": times,
            "open": opens,
            "high": highs,
            "low": lows,
            "close": closes,
            "volume": volumes,
            "spread": spreads,
            "ask_vol": ask_vols,
            "bid_vol": bid_vols,
            "true_regime": regimes,
        }
    )

    return {
        "M1": df_m1,
        "H1": resample_ohlcv(df_m1, 3600),
        "H4": resample_ohlcv(df_m1, 14400),
        "D1": resample_ohlcv(df_m1, 86400),
    }
