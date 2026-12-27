"""Strictly causal multi-timeframe feature pipeline (M1/H1/H4/D1).

Key guarantees:
1. ZERO look-ahead bias: every rolling window, EMA, Wilder RSI, ATR,
   fractional differentiation, Kalman innovation, Hurst proxy, and POC
   volume profile uses ONLY data at indices <= t.
2. Strict HTF close-time alignment: an H1/H4/D1 bar with open timestamp
   ``t_open`` becomes observable ONLY when ``decision_time >= t_open + tf_sec``.
   Unclosed higher-timeframe bars are strictly excluded via
   ``np.searchsorted(htf_close_times, decision_times, side='right') - 1`` with
   explicit masking for ``idx < 0``.
3. Consistent ``float32`` clipped output suitable for fast CPU ONNX inference.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping, Optional, Sequence, Union

import numpy as np
import pandas as pd

from ml_engine.data_generator import resample_ohlcv

TF_SECONDS: dict[str, int] = {
    "M1": 60,
    "M5": 300,
    "M15": 900,
    "M30": 1800,
    "H1": 3600,
    "H4": 14400,
    "D1": 86400,
}

REGIME_FEATURE_COLUMNS: list[str] = [
    "m1_ret_5",
    "realized_vol_20",
    "atr_zscore",
    "hurst_proxy",
    "bar_delta_z",
    "absorption_z",
]

_EPS = 1e-9


@dataclass(frozen=True)
class FeatureConfig:
    base_tf: str = "M1"
    causal_shift: int = 0
    atr_period: int = 14
    atr_z_window: int = 120
    vol_short_window: int = 20
    vol_long_window: int = 60
    hurst_window: int = 64
    delta_z_window: int = 48
    cvd_window: int = 20
    abs_vol_window: int = 20
    abs_z_window: int = 48
    poc_window: int = 48
    poc_bins: int = 12
    frac_d: float = 0.40
    frac_max_lags: int = 32
    frac_z_window: int = 60
    z_clip: float = 10.0
    approved_signals: tuple[str, ...] = ()


# ---------------------------------------------------------------------------
# Strictly causal NumPy primitives (zero future padding / zero bfill)
# ---------------------------------------------------------------------------

def _causal_ema(arr: np.ndarray, span: int) -> np.ndarray:
    n = len(arr)
    out = np.empty(n, dtype=np.float64)
    if n == 0:
        return out
    alpha = 2.0 / (span + 1.0)
    cur = float(arr[0])
    out[0] = cur
    for i in range(1, n):
        cur = alpha * float(arr[i]) + (1.0 - alpha) * cur
        out[i] = cur
    return out


def _causal_wilder_smooth(arr: np.ndarray, period: int) -> np.ndarray:
    n = len(arr)
    out = np.empty(n, dtype=np.float64)
    if n == 0:
        return out
    alpha = 1.0 / max(1, period)
    cur = float(arr[0])
    out[0] = cur
    for i in range(1, n):
        cur = alpha * float(arr[i]) + (1.0 - alpha) * cur
        out[i] = cur
    return out


def _causal_atr(high: np.ndarray, low: np.ndarray, close: np.ndarray, period: int = 14) -> np.ndarray:
    n = len(close)
    if n == 0:
        return np.empty(0, dtype=np.float64)
    prev_close = np.empty(n, dtype=np.float64)
    prev_close[0] = close[0]
    if n > 1:
        prev_close[1:] = close[:-1]
    tr = np.maximum(
        high - low,
        np.maximum(np.abs(high - prev_close), np.abs(low - prev_close)),
    )
    return _causal_wilder_smooth(tr, period)


def _causal_rsi_scaled(close: np.ndarray, period: int = 14) -> np.ndarray:
    """Wilder RSI-14 scaled strictly to [-1, 1] with zero look-ahead."""
    n = len(close)
    if n < 2:
        return np.zeros(n, dtype=np.float64)
    delta = np.zeros(n, dtype=np.float64)
    delta[1:] = np.diff(close)
    gain = np.maximum(delta, 0.0)
    loss = np.maximum(-delta, 0.0)
    avg_gain = _causal_wilder_smooth(gain, period)
    avg_loss = _causal_wilder_smooth(loss, period)
    rs = avg_gain / (avg_loss + _EPS)
    rsi = 100.0 - (100.0 / (1.0 + rs))
    return (rsi - 50.0) / 50.0


def _causal_log_return(close: np.ndarray, lag: int) -> np.ndarray:
    n = len(close)
    out = np.zeros(n, dtype=np.float64)
    if n <= lag:
        return out
    safe_c = np.maximum(close, _EPS)
    log_c = np.log(safe_c)
    out[lag:] = log_c[lag:] - log_c[:-lag]
    return out


def _causal_rolling_mean(arr: np.ndarray, window: int) -> np.ndarray:
    s = pd.Series(arr, dtype=np.float64)
    return s.rolling(window=window, min_periods=1).mean().to_numpy(dtype=np.float64)


def _causal_rolling_std(arr: np.ndarray, window: int, min_periods: int = 5) -> np.ndarray:
    s = pd.Series(arr, dtype=np.float64)
    out = s.rolling(window=window, min_periods=min_periods).std(ddof=0).to_numpy(dtype=np.float64)
    return np.nan_to_num(out, nan=0.0, posinf=0.0, neginf=0.0)


def _causal_rolling_zscore(
    arr: np.ndarray,
    window: int,
    min_periods: int = 8,
    clip: float = 10.0,
) -> np.ndarray:
    s = pd.Series(arr, dtype=np.float64)
    mu = s.rolling(window=window, min_periods=min_periods).mean().to_numpy(dtype=np.float64)
    sd = s.rolling(window=window, min_periods=min_periods).std(ddof=0).to_numpy(dtype=np.float64)
    valid = np.isfinite(mu) & np.isfinite(sd) & (sd > 1e-12)
    z = np.zeros(len(arr), dtype=np.float64)
    z[valid] = (arr[valid] - mu[valid]) / sd[valid]
    return np.clip(z, -clip, clip)


def _causal_frac_diff_weights(d: float = 0.40, thresh: float = 1e-3, max_lags: int = 32) -> np.ndarray:
    weights = [1.0]
    k = 1
    while k < max_lags:
        w = -weights[-1] * (d - k + 1.0) / k
        if abs(w) < thresh:
            break
        weights.append(w)
        k += 1
    return np.array(weights, dtype=np.float64)  # w[0]=1 (current bar), w[k] multiplies x[t-k]


def _causal_frac_diff(series: np.ndarray, d: float = 0.40, max_lags: int = 32) -> np.ndarray:
    """Strict causal fixed-window fractional differentiation (no future leak)."""
    n = len(series)
    if n == 0:
        return np.empty(0, dtype=np.float64)
    w = _causal_frac_diff_weights(d=d, max_lags=max_lags)
    width = len(w)
    out = np.zeros(n, dtype=np.float64)
    if n < width:
        return out
    # Sum_{k=0}^{width-1} w[k] * series[t-k] strictly over past bars
    conv = np.convolve(series, w, mode="full")[:n]
    out[width - 1 :] = conv[width - 1 :]
    return out


def _causal_kalman_zscore(close: np.ndarray, window: int = 60, clip: float = 10.0) -> np.ndarray:
    """Causal 1D Kalman filter innovation standardized by rolling past std."""
    n = len(close)
    if n == 0:
        return np.empty(0, dtype=np.float64)
    x_est = np.empty(n, dtype=np.float64)
    # Adaptive scale relative to initial price level for cross-asset consistency
    scale = max(abs(float(close[0])) * 1e-4, 1e-6)
    process_var = (scale * 0.65) ** 2
    measure_var = (scale * 6.50) ** 2
    cur_x = float(close[0])
    cur_p = measure_var
    x_est[0] = cur_x
    for k in range(1, n):
        p_pred = cur_p + process_var
        gain = p_pred / (p_pred + measure_var)
        cur_x = cur_x + gain * (float(close[k]) - cur_x)
        cur_p = (1.0 - gain) * p_pred
        x_est[k] = cur_x
    residuals = close - x_est
    return _causal_rolling_zscore(residuals, window=window, min_periods=10, clip=clip)


def _causal_hurst_proxy(log_close: np.ndarray, window: int = 64) -> np.ndarray:
    """Fast vectorized causal multi-scale diffusion Hurst exponent proxy.

    Regresses log2(rolling_std(diff_tau(log C))) on log2(tau) across lags
    tau in {1, 2, 4, 8, 16} using ONLY past bars in [t - window + 1, t].
    Values > 0.5 indicate persistent trending; < 0.5 mean-reversion.
    """
    n = len(log_close)
    out = np.full(n, 0.50, dtype=np.float64)
    lags = np.array([1, 2, 4, 8, 16], dtype=np.int64)
    if n < window + int(lags[-1]):
        return out

    x = np.log2(lags.astype(np.float64))
    xc = x - x.mean()
    denom = float(np.sum(xc * xc))

    log_vols = np.empty((len(lags), n), dtype=np.float64)
    for idx, tau in enumerate(lags):
        diff = np.zeros(n, dtype=np.float64)
        diff[tau:] = log_close[tau:] - log_close[:-tau]
        rstd = (
            pd.Series(diff, dtype=np.float64)
            .rolling(window=window, min_periods=window)
            .std(ddof=0)
            .to_numpy(dtype=np.float64)
        )
        log_vols[idx] = np.log2(np.maximum(np.nan_to_num(rstd, nan=0.0), 1e-12))

    # OLS slope across lags for every bar t independently
    slopes = (xc[:, None] * log_vols).sum(axis=0) / denom
    valid_start = window + int(lags[-1]) - 1
    out[valid_start:] = np.clip(slopes[valid_start:], 0.05, 0.95)
    return out


def _causal_rolling_poc(
    high: np.ndarray,
    low: np.ndarray,
    close: np.ndarray,
    volume: np.ndarray,
    window: int = 48,
    bins: int = 12,
    chunk_size: int = 1024,
) -> np.ndarray:
    """Strictly causal rolling volume-weighted Point of Control (POC).

    Uses chunked sliding windows over typical prices ``(H+L+C)/3`` weighted by
    ``volume``. Zero future bars are ever accessed.
    """
    n = len(close)
    if n == 0:
        return np.empty(0, dtype=np.float64)
    typical = (high + low + close) / 3.0
    poc = typical.copy()
    if n <= 1:
        return poc

    # Prefix rows (< window) computed directly over [0, t+1)
    prefix_end = min(n, window - 1)
    for t in range(1, prefix_end):
        tp_w = typical[: t + 1]
        v_w = volume[: t + 1]
        pmin = float(tp_w.min())
        pmax = float(tp_w.max())
        if pmax - pmin <= _EPS:
            poc[t] = pmin
            continue
        scaled = np.clip(((tp_w - pmin) / (pmax - pmin) * bins).astype(np.int64), 0, bins - 1)
        hist = np.bincount(scaled, weights=v_w, minlength=bins)
        best = int(np.argmax(hist))
        poc[t] = pmin + (best + 0.5) / bins * (pmax - pmin)

    if n < window:
        return poc

    # Vectorized chunked computation for t >= window - 1
    tp_win = np.lib.stride_tricks.sliding_window_view(typical, window)
    vol_win = np.lib.stride_tricks.sliding_window_view(volume, window)
    m = tp_win.shape[0]
    bin_offsets = np.arange(bins, dtype=np.float64)

    for start in range(0, m, chunk_size):
        end = min(m, start + chunk_size)
        tp_c = tp_win[start:end]  # (C, W)
        v_c = vol_win[start:end]  # (C, W)
        c_len = tp_c.shape[0]

        pmin = tp_c.min(axis=1, keepdims=True)
        pmax = tp_c.max(axis=1, keepdims=True)
        prng = pmax - pmin
        safe_rng = np.where(prng > _EPS, prng, 1.0)
        b_idx = np.clip(((tp_c - pmin) / safe_rng * bins).astype(np.int64), 0, bins - 1)

        hist = np.zeros((c_len, bins), dtype=np.float64)
        rows = np.repeat(np.arange(c_len, dtype=np.int64), window)
        np.add.at(hist, (rows, b_idx.ravel()), v_c.ravel())

        best_bin = np.argmax(hist, axis=1)
        centers = pmin[:, 0] + (bin_offsets[best_bin] + 0.5) / bins * prng[:, 0]
        poc[window - 1 + start : window - 1 + end] = np.where(
            prng[:, 0] > _EPS, centers, pmin[:, 0]
        )
    return poc


def normalize_ohlcv_df(data: Union[pd.DataFrame, Sequence[Mapping[str, Any]]]) -> pd.DataFrame:
    """Normalize DataFrame or list of MT5 candle dicts to canonical columns."""
    if isinstance(data, pd.DataFrame):
        df = data.copy()
    else:
        df = pd.DataFrame(list(data))
    if df.empty:
        raise ValueError("Empty OHLCV data supplied to feature pipeline.")

    if "volume" not in df.columns:
        if "tick_volume" in df.columns:
            df["volume"] = df["tick_volume"]
        else:
            df["volume"] = 1.0

    required = ("time", "open", "high", "low", "close")
    missing = [col for col in required if col not in df.columns]
    if missing:
        raise ValueError(f"Missing required OHLCV columns: {missing}")

    df = df.sort_values("time", kind="mergesort").reset_index(drop=True)
    df["time"] = df["time"].astype(np.int64)
    for col in ("open", "high", "low", "close", "volume"):
        df[col] = df[col].astype(np.float64)
    if "ask_vol" in df.columns:
        df["ask_vol"] = df["ask_vol"].astype(np.float64)
    if "bid_vol" in df.columns:
        df["bid_vol"] = df["bid_vol"].astype(np.float64)
    return df


def _compute_htf_features(df_htf: pd.DataFrame, tf_seconds: int) -> dict[str, np.ndarray]:
    """Compute strictly causal features on a single higher-timeframe OHLCV table."""
    times = df_htf["time"].to_numpy(dtype=np.int64)
    high = df_htf["high"].to_numpy(dtype=np.float64)
    low = df_htf["low"].to_numpy(dtype=np.float64)
    close = df_htf["close"].to_numpy(dtype=np.float64)

    close_times = times + tf_seconds
    atr = _causal_atr(high, low, close, period=14)
    ema20 = _causal_ema(close, span=20)
    ret_1 = _causal_log_return(close, 1)
    ret_3 = _causal_log_return(close, 3)
    ema20_dist_atr = np.clip((close - ema20) / (atr + _EPS), -10.0, 10.0)
    rsi = _causal_rsi_scaled(close, period=14)
    atr_pct = atr / (np.maximum(close, _EPS))

    return {
        "close_times": close_times,
        "close": close,
        "high": high,
        "low": low,
        "atr": atr,
        "ret_1": ret_1,
        "ret_3": ret_3,
        "ema20_dist_atr": ema20_dist_atr,
        "rsi_14": rsi,
        "atr_pct": atr_pct,
    }


def _align_htf_strictly_causal(
    htf_feats: dict[str, np.ndarray],
    base_decision_times: np.ndarray,
    base_close: np.ndarray,
    prefix: str,
) -> dict[str, np.ndarray]:
    """Align finalized HTF bars onto base bars using close_time <= decision_time."""
    htf_close_times = htf_feats["close_times"]
    idx = np.searchsorted(htf_close_times, base_decision_times, side="right") - 1
    valid = idx >= 0
    safe_idx = np.maximum(idx, 0)

    def _pick(arr: np.ndarray, default: float = 0.0) -> np.ndarray:
        return np.where(valid, arr[safe_idx], default)

    last_close = _pick(htf_feats["close"], default=0.0)
    last_high = _pick(htf_feats["high"], default=0.0)
    last_low = _pick(htf_feats["low"], default=0.0)
    last_atr = _pick(htf_feats["atr"], default=0.0)

    live_disp = np.where(
        valid & (last_atr > _EPS),
        np.clip((base_close - last_close) / (last_atr + _EPS), -10.0, 10.0),
        0.0,
    )
    hl_rng = last_high - last_low
    prior_rng_pos = np.where(
        valid & (hl_rng > _EPS),
        np.clip((base_close - last_low) / (hl_rng + _EPS) - 0.5, -5.0, 5.0),
        0.0,
    )

    p = prefix.lower()
    return {
        f"{p}_ret_1": _pick(htf_feats["ret_1"], 0.0),
        f"{p}_ret_3": _pick(htf_feats["ret_3"], 0.0),
        f"{p}_ema20_dist_atr": _pick(htf_feats["ema20_dist_atr"], 0.0),
        f"{p}_rsi_14": _pick(htf_feats["rsi_14"], 0.0),
        f"{p}_atr_pct": _pick(htf_feats["atr_pct"], 0.0),
        f"{p}_live_disp_atr": live_disp,
        f"{p}_prior_range_pos": prior_rng_pos,
    }


class MultiTimeframeFeaturePipeline:
    """Computes aligned, strictly causal M1/H1/H4/D1 features in float32."""

    def __init__(self, config: Optional[FeatureConfig] = None) -> None:
        self.config = config or FeatureConfig()
        self.feature_names_: list[str] = []

    def transform(
        self,
        data: Union[pd.DataFrame, Sequence[Mapping[str, Any]], Mapping[str, pd.DataFrame]],
        return_atr: bool = False,
    ) -> Union[pd.DataFrame, tuple[pd.DataFrame, np.ndarray]]:
        """Transform OHLCV input into a strictly causal float32 feature DataFrame.

        Parameters
        ----------
        data:
            Either a single base OHLCV table (auto-resampled into H1/H4/D1) or
            a mapping containing ``"M1"`` (or ``config.base_tf``) and optional
            ``"H1"``, ``"H4"``, ``"D1"`` tables.
        return_atr:
            If True, returns ``(features_df, atr_14_array)`` aligned to base bars.
        """
        cfg = self.config
        base_tf = cfg.base_tf.upper()
        base_tf_sec = TF_SECONDS.get(base_tf, 60)

        htf_tables: dict[str, pd.DataFrame] = {}
        if isinstance(data, Mapping) and not isinstance(data, pd.DataFrame):
            if base_tf in data:
                df_base = normalize_ohlcv_df(data[base_tf])
            elif "M1" in data:
                df_base = normalize_ohlcv_df(data["M1"])
            else:
                first_key = next(iter(data.keys()))
                df_base = normalize_ohlcv_df(data[first_key])
            for htf in ("H1", "H4", "D1"):
                if htf in data and data[htf] is not None and len(data[htf]) > 0:
                    htf_tables[htf] = normalize_ohlcv_df(data[htf])
                else:
                    htf_tables[htf] = resample_ohlcv(df_base, TF_SECONDS[htf])
        else:
            df_base = normalize_ohlcv_df(data)
            for htf in ("H1", "H4", "D1"):
                htf_tables[htf] = resample_ohlcv(df_base, TF_SECONDS[htf])

        times = df_base["time"].to_numpy(dtype=np.int64)
        o = df_base["open"].to_numpy(dtype=np.float64)
        h = df_base["high"].to_numpy(dtype=np.float64)
        l = df_base["low"].to_numpy(dtype=np.float64)
        c = df_base["close"].to_numpy(dtype=np.float64)
        v = np.maximum(df_base["volume"].to_numpy(dtype=np.float64), 0.0)
        n = len(c)

        safe_c = np.maximum(c, _EPS)
        log_c = np.log(safe_c)
        bar_rng = h - l
        safe_rng = bar_rng + _EPS

        # ------------------------------------------------------------------
        # 1. Base timeframe momentum, fractional diff & Kalman innovation
        # ------------------------------------------------------------------
        ret_1 = _causal_log_return(c, 1)
        ret_5 = _causal_log_return(c, 5)
        ret_15 = _causal_log_return(c, 15)
        ret_60 = _causal_log_return(c, 60)

        atr_14 = _causal_atr(h, l, c, period=cfg.atr_period)
        ema_12 = _causal_ema(c, span=12)
        ema_48 = _causal_ema(c, span=48)
        ema_fast_dist_atr = np.clip((c - ema_12) / (atr_14 + _EPS), -cfg.z_clip, cfg.z_clip)
        ema_spread_atr = np.clip((ema_12 - ema_48) / (atr_14 + _EPS), -cfg.z_clip, cfg.z_clip)
        rsi_14 = _causal_rsi_scaled(c, period=14)
        frac_diff_raw = _causal_frac_diff(log_c, d=cfg.frac_d, max_lags=cfg.frac_max_lags)
        frac_diff_z = _causal_rolling_zscore(
            frac_diff_raw, window=cfg.frac_z_window, min_periods=12, clip=cfg.z_clip
        )
        kalman_z = _causal_kalman_zscore(c, window=cfg.frac_z_window, clip=cfg.z_clip)

        # ------------------------------------------------------------------
        # 2. Volatility regime metrics
        # ------------------------------------------------------------------
        atr_14_pct = atr_14 / safe_c
        atr_zscore = _causal_rolling_zscore(
            atr_14, window=cfg.atr_z_window, min_periods=16, clip=cfg.z_clip
        )
        realized_vol_20 = _causal_rolling_std(ret_1, window=cfg.vol_short_window, min_periods=5)
        realized_vol_60 = _causal_rolling_std(ret_1, window=cfg.vol_long_window, min_periods=10)
        vol_ratio_20_60 = np.clip(
            realized_vol_20 / (realized_vol_60 + 1e-8), 0.0, 5.0
        )

        safe_o = np.maximum(o, _EPS)
        safe_h = np.maximum(h, _EPS)
        safe_l = np.maximum(l, _EPS)
        gk_var = 0.5 * (np.log(safe_h / safe_l) ** 2) - (2.0 * np.log(2.0) - 1.0) * (
            np.log(safe_c / safe_o) ** 2
        )
        gk_vol = np.sqrt(np.maximum(gk_var, 1e-12))
        gk_vol_z = _causal_rolling_zscore(
            gk_vol, window=cfg.vol_long_window, min_periods=12, clip=cfg.z_clip
        )
        hurst_proxy = _causal_hurst_proxy(log_c, window=cfg.hurst_window)

        # ------------------------------------------------------------------
        # 3. Order-flow / microstructure proxies
        # ------------------------------------------------------------------
        if "ask_vol" in df_base.columns and "bid_vol" in df_base.columns:
            ask_v = df_base["ask_vol"].to_numpy(dtype=np.float64)
            bid_v = df_base["bid_vol"].to_numpy(dtype=np.float64)
            bar_delta = ask_v - bid_v
            bar_delta_ratio = np.clip(bar_delta / (ask_v + bid_v + _EPS), -1.0, 1.0)
        else:
            clv = ((2.0 * c - h - l) / safe_rng)
            bar_delta_ratio = np.clip(clv, -1.0, 1.0)
            bar_delta = bar_delta_ratio * v

        bar_delta_z = _causal_rolling_zscore(
            bar_delta, window=cfg.delta_z_window, min_periods=10, clip=cfg.z_clip
        )
        cvd_20 = (
            pd.Series(bar_delta, dtype=np.float64)
            .rolling(window=cfg.cvd_window, min_periods=1)
            .sum()
            .to_numpy(dtype=np.float64)
        )
        cvd_20_z = _causal_rolling_zscore(
            cvd_20, window=cfg.delta_z_window, min_periods=10, clip=cfg.z_clip
        )

        # Absorption: high volume effort relative to body expansion
        vol_mean_20 = _causal_rolling_mean(v, window=cfg.abs_vol_window)
        vol_rel = v / (vol_mean_20 + _EPS)
        body_atr = np.abs(c - o) / (atr_14 + _EPS)
        absorption_score = np.log1p(np.maximum(vol_rel, 0.0)) / (body_atr + 0.15)
        absorption_z = _causal_rolling_zscore(
            absorption_score, window=cfg.abs_z_window, min_periods=10, clip=cfg.z_clip
        )

        upper_wick = h - np.maximum(o, c)
        lower_wick = np.minimum(o, c) - l
        upper_wick_ratio = np.clip(upper_wick / safe_rng, 0.0, 1.0)
        lower_wick_ratio = np.clip(lower_wick / safe_rng, 0.0, 1.0)
        wick_imbalance = np.clip((lower_wick - upper_wick) / safe_rng, -1.0, 1.0)

        rolling_poc = _causal_rolling_poc(
            h, l, c, v, window=cfg.poc_window, bins=cfg.poc_bins
        )
        poc_distance_atr = np.clip((c - rolling_poc) / (atr_14 + _EPS), -cfg.z_clip, cfg.z_clip)

        # ------------------------------------------------------------------
        # 4. Session encodings (UTC decision time)
        # ------------------------------------------------------------------
        decision_times = times + base_tf_sec
        utc_hours = ((decision_times % 86400) / 3600.0).astype(np.float64)
        # Epoch 0 (1970-01-01) was Thursday (dow=3)
        utc_dow = (((decision_times // 86400) + 3) % 7).astype(np.float64)

        hour_sin = np.sin(2.0 * np.pi * utc_hours / 24.0)
        hour_cos = np.cos(2.0 * np.pi * utc_hours / 24.0)
        dow_sin = np.sin(2.0 * np.pi * utc_dow / 7.0)
        dow_cos = np.cos(2.0 * np.pi * utc_dow / 7.0)

        session_asia = ((utc_hours >= 0.0) & (utc_hours < 8.0)).astype(np.float64)
        session_london = ((utc_hours >= 7.0) & (utc_hours < 16.0)).astype(np.float64)
        session_ny = ((utc_hours >= 12.0) & (utc_hours < 21.0)).astype(np.float64)
        session_overlap = ((utc_hours >= 12.0) & (utc_hours < 16.0)).astype(np.float64)

        # ------------------------------------------------------------------
        # Assemble base features + strictly aligned H1/H4/D1 features
        # ------------------------------------------------------------------
        feats: dict[str, np.ndarray] = {
            "m1_ret_1": ret_1,
            "m1_ret_5": ret_5,
            "m1_ret_15": ret_15,
            "m1_ret_60": ret_60,
            "m1_frac_diff_z": frac_diff_z,
            "m1_ema_fast_dist_atr": ema_fast_dist_atr,
            "m1_ema_spread_atr": ema_spread_atr,
            "m1_rsi_14": rsi_14,
            "m1_kalman_z": kalman_z,
            "atr_14_pct": atr_14_pct,
            "atr_zscore": atr_zscore,
            "realized_vol_20": realized_vol_20,
            "realized_vol_60": realized_vol_60,
            "vol_ratio_20_60": vol_ratio_20_60,
            "garman_klass_vol_z": gk_vol_z,
            "hurst_proxy": hurst_proxy,
            "bar_delta_ratio": bar_delta_ratio,
            "bar_delta_z": bar_delta_z,
            "cvd_20_z": cvd_20_z,
            "absorption_score": absorption_score,
            "absorption_z": absorption_z,
            "wick_imbalance": wick_imbalance,
            "upper_wick_ratio": upper_wick_ratio,
            "lower_wick_ratio": lower_wick_ratio,
            "poc_distance_atr": poc_distance_atr,
            "hour_sin": hour_sin,
            "hour_cos": hour_cos,
            "dow_sin": dow_sin,
            "dow_cos": dow_cos,
            "session_asia": session_asia,
            "session_london": session_london,
            "session_ny": session_ny,
            "session_overlap": session_overlap,
        }

        for htf in ("H1", "H4", "D1"):
            htf_data = _compute_htf_features(htf_tables[htf], TF_SECONDS[htf])
            aligned = _align_htf_strictly_causal(htf_data, decision_times, c, prefix=htf)
            feats.update(aligned)

        # Export ONLY Signal Lab-approved canonical candidate signals (strictly causal)
        if cfg.approved_signals:
            from ml_engine.signal_lab import CANONICAL_SIGNAL_NAMES, detect_signal

            unknown = [s for s in cfg.approved_signals if s not in CANONICAL_SIGNAL_NAMES]
            if unknown:
                raise ValueError(
                    f"Unknown canonical signal(s) in FeatureConfig.approved_signals: {unknown}. "
                    f"Expected subset of {CANONICAL_SIGNAL_NAMES}."
                )
            for sig_name in dict.fromkeys(cfg.approved_signals):
                feats[f"sig_{sig_name}"] = detect_signal(sig_name, df_base).astype(np.float64)

        feat_df = pd.DataFrame(feats, index=df_base.index)
        feat_df = feat_df.replace([np.inf, -np.inf], 0.0).fillna(0.0).astype(np.float32)

        if cfg.causal_shift > 0:
            feat_df = feat_df.shift(cfg.causal_shift, fill_value=0.0).astype(np.float32)
            atr_out = np.zeros(n, dtype=np.float64)
            if n > cfg.causal_shift:
                atr_out[cfg.causal_shift :] = atr_14[: -cfg.causal_shift]
        else:
            atr_out = atr_14

        self.feature_names_ = list(feat_df.columns)
        if return_atr:
            return feat_df, atr_out
        return feat_df

    def transform_last_bar(
        self,
        data: Union[pd.DataFrame, Sequence[Mapping[str, Any]], Mapping[str, pd.DataFrame]],
        tail_bars: int = 240,
    ) -> tuple[np.ndarray, float, int]:
        """Fast causal tail extraction for low-latency single-bar CPU inference.

        Returns ``(feature_row_float32_1xF, current_atr, last_bar_time)``.
        """
        base_tf = self.config.base_tf.upper()
        if isinstance(data, Mapping) and not isinstance(data, pd.DataFrame):
            sliced: dict[str, pd.DataFrame] = {}
            base_key = base_tf if base_tf in data else ("M1" if "M1" in data else next(iter(data.keys())))
            base_df = normalize_ohlcv_df(data[base_key])
            sliced[base_key] = base_df.iloc[-tail_bars:].reset_index(drop=True)
            for htf, max_htf in (("H1", 80), ("H4", 60), ("D1", 40)):
                if htf in data and data[htf] is not None and len(data[htf]) > 0:
                    hdf = normalize_ohlcv_df(data[htf])
                    sliced[htf] = hdf.iloc[-max_htf:].reset_index(drop=True)
            last_time = int(sliced[base_key]["time"].iloc[-1])
            feats, atr = self.transform(sliced, return_atr=True)
        else:
            base_df = normalize_ohlcv_df(data)
            sliced_df = base_df.iloc[-tail_bars:].reset_index(drop=True)
            last_time = int(sliced_df["time"].iloc[-1])
            feats, atr = self.transform(sliced_df, return_atr=True)

        row = feats.iloc[[-1]].to_numpy(dtype=np.float32, copy=True)
        return row, float(atr[-1]), last_time


def build_gated_feature_frame(
    data: Union[pd.DataFrame, Sequence[Mapping[str, Any]], Mapping[str, pd.DataFrame]],
    signal_lab_report: Any = None,
    approved_signals: Optional[Sequence[str]] = None,
    run_signal_lab: bool = False,
    signal_lab_config: Any = None,
    feature_config: Optional[FeatureConfig] = None,
) -> tuple[pd.DataFrame, list[str], list[str], Any]:
    """Build multi-timeframe causal feature frame exporting ONLY approved signals.

    Returns ``(feat_df, approved_signals, rejected_signals, signal_lab_report)``.
    Rejected signals from the anti-overfitting gate are never exported.
    """
    from dataclasses import replace

    from ml_engine.signal_lab import CANONICAL_SIGNAL_NAMES, SignalLab

    base_cfg = feature_config or FeatureConfig()
    report = signal_lab_report

    if report is None and run_signal_lab:
        if isinstance(data, Mapping) and not isinstance(data, pd.DataFrame):
            base_key = (
                base_cfg.base_tf.upper()
                if base_cfg.base_tf.upper() in data
                else ("M1" if "M1" in data else next(iter(data.keys())))
            )
            lab_df = normalize_ohlcv_df(data[base_key])
        else:
            lab_df = normalize_ohlcv_df(data)
        report = SignalLab(signal_lab_config).evaluate(lab_df)

    if report is not None:
        selected = [s for s in report.approved_signals if s in CANONICAL_SIGNAL_NAMES]
        rejected = list(report.rejected_signals)
    elif approved_signals is not None:
        unknown = [s for s in approved_signals if s not in CANONICAL_SIGNAL_NAMES]
        if unknown:
            raise ValueError(
                f"Unknown canonical signal(s) in approved_signals: {unknown}. "
                f"Expected subset of {CANONICAL_SIGNAL_NAMES}."
            )
        selected = list(dict.fromkeys(approved_signals))
        rejected = [s for s in CANONICAL_SIGNAL_NAMES if s not in selected]
    else:
        selected = []
        rejected = list(CANONICAL_SIGNAL_NAMES)

    gated_cfg = replace(base_cfg, approved_signals=tuple(selected))
    pipe = MultiTimeframeFeaturePipeline(gated_cfg)
    feat_df = pipe.transform(data)
    return feat_df, selected, rejected, report

