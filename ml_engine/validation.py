"""Triple-Barrier Labeling, Meta-Labeling, and López de Prado Purged Validation.

Implements:
- Asymmetric Triple-Barrier Labeling (configurable 1:3 to 1:5+ R:R + vertical
  time barrier) with conservative intra-bar stop-first execution.
- Average Sample Uniqueness weighting (López de Prado Ch. 4).
- Meta-Labeling targets, meta-feature construction, and fractional Kelly sizing.
- ``PurgedKFold`` (sklearn ``BaseCrossValidator``) with overlap purging & embargo.
- ``PurgedWalkForwardSplit`` supporting expanding and rolling causal windows.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterator, Literal, Optional

import numpy as np
import pandas as pd
from sklearn.model_selection import BaseCrossValidator

_EPS = 1e-9


@dataclass(frozen=True)
class TripleBarrierConfig:
    rr_ratio: float = 3.0
    sl_atr_mult: float = 1.0
    max_holding_bars: int = 45
    entry_mode: Literal["next_open", "close"] = "next_open"
    cost_buffer_r: float = 0.0
    min_atr: float = 1e-8


def compute_sample_uniqueness_weights(
    t0_idx: np.ndarray,
    t1_idx: np.ndarray,
    n_bars: int,
) -> np.ndarray:
    """Compute López de Prado average uniqueness weights normalized to mean 1.0."""
    m = len(t0_idx)
    if m == 0:
        return np.empty(0, dtype=np.float32)

    concurrency = np.zeros(n_bars + 1, dtype=np.float64)
    starts = np.clip(t0_idx.astype(np.int64), 0, n_bars - 1)
    ends = np.clip(t1_idx.astype(np.int64), starts, n_bars - 1)

    # Difference array computes exact concurrency in O(M + N)
    np.add.at(concurrency, starts, 1.0)
    np.add.at(concurrency, ends + 1, -1.0)
    c_arr = np.cumsum(concurrency[:-1])
    inv_c = np.where(c_arr > 0.0, 1.0 / np.maximum(c_arr, 1.0), 0.0)
    prefix_inv = np.concatenate(([0.0], np.cumsum(inv_c)))

    span = np.maximum(ends - starts + 1, 1)
    avg_uniq = (prefix_inv[ends + 1] - prefix_inv[starts]) / span
    avg_uniq = np.maximum(avg_uniq, 1e-6)
    mean_u = float(np.mean(avg_uniq))
    return (avg_uniq / mean_u).astype(np.float32)


def apply_triple_barrier(
    df: pd.DataFrame,
    atr: np.ndarray,
    config: Optional[TripleBarrierConfig] = None,
    side: Optional[np.ndarray] = None,
) -> pd.DataFrame:
    """Apply asymmetric Triple-Barrier labeling with conservative stop-first order.

    When ``side is None`` (primary labeling):
    - Evaluates Long (``TP = entry + rr*SL``, ``SL = entry - SL``) and Short
      (``TP = entry - rr*SL``, ``SL = entry + SL``) simultaneously.
    - ``label = +1`` if Long reaches asymmetric TP before its SL (and before time barrier).
    - ``label = -1`` if Short reaches asymmetric TP before its SL (and before time barrier).
    - ``label = 0`` if neither hits asymmetric TP (both stopped out or vertical timeout).
    - For ``rr_ratio >= 1.0``, Long TP-before-SL and Short TP-before-SL are strictly
      mutually exclusive. If both somehow trigger on the same bar in pathological
      data, label falls back to ``0``.

    When ``side`` is supplied (values in ``{-1, 0, +1}``):
    - Evaluates directional Triple-Barrier along ``side[i]``.
    - ``label = +1`` if TP hit first, ``-1`` if SL hit first, ``0`` on vertical expiry.
    - ``realized_r`` stores exact R-multiple (``+rr_ratio``, ``-1.0``, or marked-to-market R).
    """
    cfg = config or TripleBarrierConfig()
    if cfg.rr_ratio < 1.0:
        raise ValueError(f"rr_ratio must be >= 1.0 for asymmetric labeling, got {cfg.rr_ratio}")

    times = df["time"].to_numpy(dtype=np.int64)
    opens = df["open"].to_numpy(dtype=np.float64)
    highs = df["high"].to_numpy(dtype=np.float64)
    lows = df["low"].to_numpy(dtype=np.float64)
    closes = df["close"].to_numpy(dtype=np.float64)
    atr_arr = np.asarray(atr, dtype=np.float64)
    n = len(closes)

    max_entry_idx = n - 2 if cfg.entry_mode == "next_open" else n - 2
    records_idx: list[int] = []
    t0_list: list[int] = []
    t1_list: list[int] = []
    t1_idx_list: list[int] = []
    labels: list[int] = []
    realized_r_list: list[float] = []
    barrier_list: list[str] = []
    entry_list: list[float] = []
    sl_dist_list: list[float] = []

    if side is not None:
        side_arr = np.asarray(side, dtype=np.int32)
        if len(side_arr) != n:
            raise ValueError(f"side length ({len(side_arr)}) must match df length ({n})")
    else:
        side_arr = None

    for i in range(max(0, max_entry_idx + 1)):
        cur_atr = atr_arr[i]
        if not np.isfinite(cur_atr) or cur_atr <= cfg.min_atr:
            continue

        if side_arr is not None and side_arr[i] == 0:
            continue

        entry = opens[i + 1] if cfg.entry_mode == "next_open" else closes[i]
        sl_dist = cfg.sl_atr_mult * cur_atr
        tp_dist = cfg.rr_ratio * sl_dist
        end_j = min(i + cfg.max_holding_bars, n - 1)

        if side_arr is None:
            long_tp = entry + tp_dist
            long_sl = entry - sl_dist
            short_tp = entry - tp_dist
            short_sl = entry + sl_dist

            long_alive = True
            short_alive = True
            long_win_j: Optional[int] = None
            short_win_j: Optional[int] = None
            long_sl_j: Optional[int] = None
            short_sl_j: Optional[int] = None

            for j in range(i + 1, end_j + 1):
                hj = highs[j]
                lj = lows[j]

                # Conservative intra-bar order: check SL BEFORE TP
                if long_alive:
                    if lj <= long_sl:
                        long_alive = False
                        long_sl_j = j
                    elif hj >= long_tp:
                        long_alive = False
                        long_win_j = j

                if short_alive:
                    if hj >= short_sl:
                        short_alive = False
                        short_sl_j = j
                    elif lj <= short_tp:
                        short_alive = False
                        short_win_j = j

                if not long_alive and not short_alive:
                    break

            if long_win_j is not None and short_win_j is None:
                lbl = 1
                res_j = long_win_j
                r_val = float(cfg.rr_ratio - cfg.cost_buffer_r)
                b_type = "tp_long"
            elif short_win_j is not None and long_win_j is None:
                lbl = -1
                res_j = short_win_j
                r_val = float(cfg.rr_ratio - cfg.cost_buffer_r)
                b_type = "tp_short"
            elif long_win_j is not None and short_win_j is not None:
                # Pathological ambiguity -> neutral
                lbl = 0
                res_j = min(long_win_j, short_win_j)
                r_val = 0.0
                b_type = "ambiguous"
            elif long_sl_j is not None and short_sl_j is not None:
                lbl = 0
                res_j = max(long_sl_j, short_sl_j)
                r_val = -1.0
                b_type = "sl"
            else:
                lbl = 0
                res_j = end_j
                r_val = 0.0
                b_type = "vertical"
        else:
            d = 1 if side_arr[i] > 0 else -1
            tp_price = entry + d * tp_dist
            sl_price = entry - d * sl_dist
            lbl = 0
            res_j = end_j
            b_type = "vertical"
            r_val = d * (closes[end_j] - entry) / (sl_dist + _EPS) - cfg.cost_buffer_r

            for j in range(i + 1, end_j + 1):
                hj = highs[j]
                lj = lows[j]
                if d == 1:
                    if lj <= sl_price:
                        lbl = -1
                        res_j = j
                        r_val = -1.0 - cfg.cost_buffer_r
                        b_type = "sl"
                        break
                    if hj >= tp_price:
                        lbl = 1
                        res_j = j
                        r_val = float(cfg.rr_ratio - cfg.cost_buffer_r)
                        b_type = "tp"
                        break
                else:
                    if hj >= sl_price:
                        lbl = -1
                        res_j = j
                        r_val = -1.0 - cfg.cost_buffer_r
                        b_type = "sl"
                        break
                    if lj <= tp_price:
                        lbl = 1
                        res_j = j
                        r_val = float(cfg.rr_ratio - cfg.cost_buffer_r)
                        b_type = "tp"
                        break

        records_idx.append(i)
        t0_list.append(int(times[i]))
        t1_list.append(int(times[res_j]))
        t1_idx_list.append(res_j)
        labels.append(lbl)
        realized_r_list.append(float(r_val))
        barrier_list.append(b_type)
        entry_list.append(float(entry))
        sl_dist_list.append(float(sl_dist))

    idx_arr = np.array(records_idx, dtype=np.int64)
    t1_idx_arr = np.array(t1_idx_list, dtype=np.int64)
    weights = compute_sample_uniqueness_weights(idx_arr, t1_idx_arr, n_bars=n)

    return pd.DataFrame(
        {
            "t0_idx": idx_arr,
            "t1_idx": t1_idx_arr,
            "t0": np.array(t0_list, dtype=np.int64),
            "t1": np.array(t1_list, dtype=np.int64),
            "label": np.array(labels, dtype=np.int32),
            "realized_r": np.array(realized_r_list, dtype=np.float32),
            "barrier": barrier_list,
            "entry_price": np.array(entry_list, dtype=np.float64),
            "sl_dist": np.array(sl_dist_list, dtype=np.float64),
            "sample_weight": weights,
        }
    )


def compute_meta_labels(
    df: pd.DataFrame,
    atr: np.ndarray,
    primary_side: np.ndarray,
    config: Optional[TripleBarrierConfig] = None,
    min_positive_r: float = 0.0,
) -> pd.DataFrame:
    """Compute binary Meta-Labels (1 = primary signal profitable, 0 = skip)."""
    tb = apply_triple_barrier(df, atr, config=config, side=primary_side)
    if tb.empty:
        tb["meta_label"] = np.empty(0, dtype=np.int32)
        return tb
    # Hit asymmetric TP strictly (label == 1) or positive vertical R above threshold
    meta_y = np.where(
        (tb["label"].to_numpy() == 1)
        | (
            (tb["label"].to_numpy() == 0)
            & (tb["realized_r"].to_numpy() > min_positive_r)
        ),
        1,
        0,
    ).astype(np.int32)
    tb["meta_label"] = meta_y
    return tb


def build_meta_features(
    X_base: np.ndarray,
    primary_proba: np.ndarray,
    hmm_proba: Optional[np.ndarray] = None,
) -> np.ndarray:
    """Construct Meta-Model input matrix from base features, primary probs & HMM probs.

    Assumes ``primary_proba`` columns follow canonical order ``[p_short, p_neutral, p_long]``.
    """
    x_f32 = np.asarray(X_base, dtype=np.float32)
    p = np.clip(np.asarray(primary_proba, dtype=np.float32), 1e-6, 1.0 - 1e-6)
    p_short = p[:, 0:1]
    p_neutral = p[:, 1:2]
    p_long = p[:, 2:3]
    max_dir = np.maximum(p_short, p_long)
    margin = np.abs(p_long - p_short)
    entropy = -np.sum(p * np.log(p), axis=1, keepdims=True)
    entropy_norm = entropy / np.float32(np.log(3.0))

    parts = [x_f32, p_short, p_neutral, p_long, max_dir, margin, entropy_norm]
    if hmm_proba is not None:
        parts.append(np.asarray(hmm_proba, dtype=np.float32))
    return np.hstack(parts).astype(np.float32)


def kelly_position_fraction(
    win_prob: float,
    rr_ratio: float,
    kelly_fraction: float = 0.25,
    max_fraction: float = 1.0,
) -> float:
    """Compute clipped fractional Kelly sizing multiplier for asymmetric payoff ``b = rr_ratio``."""
    p = float(np.clip(win_prob, 0.0, 1.0))
    b = max(float(rr_ratio), _EPS)
    raw_kelly = (p * b - (1.0 - p)) / b
    return float(np.clip(raw_kelly * kelly_fraction, 0.0, max_fraction))


class PurgedKFold(BaseCrossValidator):
    """López de Prado Purged K-Fold Cross-Validator with Embargo.

    Prevents label-horizon leakage by:
    1. Partitioning samples into ``n_splits`` contiguous chronological test folds.
    2. Purging pre-test training samples whose barrier resolution ``t1`` overlaps
       the earliest test start ``min(t0[test])``.
    3. Purging post-test training samples whose start ``t0`` precedes
       ``max(t1[test])`` OR falls within the trailing embargo zone.
    """

    def __init__(
        self,
        n_splits: int = 5,
        t0: Optional[np.ndarray] = None,
        t1: Optional[np.ndarray] = None,
        pct_embargo: float = 0.01,
    ) -> None:
        if n_splits < 2:
            raise ValueError(f"n_splits must be >= 2, got {n_splits}")
        self.n_splits = n_splits
        self.t0 = t0
        self.t1 = t1
        self.pct_embargo = pct_embargo

    def get_n_splits(self, X=None, y=None, groups=None) -> int:
        return self.n_splits

    def split(self, X, y=None, groups=None) -> Iterator[tuple[np.ndarray, np.ndarray]]:
        n_samples = len(X)
        if self.t0 is None or self.t1 is None:
            raise ValueError("PurgedKFold requires t0 and t1 arrays.")
        t0 = np.asarray(self.t0)
        t1 = np.asarray(self.t1)
        if len(t0) != n_samples or len(t1) != n_samples:
            raise ValueError("t0, t1, and X must have identical lengths.")

        indices = np.arange(n_samples, dtype=np.int64)
        embargo = int(np.ceil(n_samples * max(0.0, self.pct_embargo)))
        fold_sizes = np.full(self.n_splits, n_samples // self.n_splits, dtype=np.int64)
        fold_sizes[: n_samples % self.n_splits] += 1

        bounds: list[tuple[int, int]] = []
        cursor = 0
        for sz in fold_sizes:
            bounds.append((cursor, cursor + int(sz)))
            cursor += int(sz)

        for start, stop in bounds:
            test_idx = indices[start:stop]
            test_t0_min = t0[test_idx].min()
            test_t1_max = t1[test_idx].max()

            keep = np.ones(n_samples, dtype=bool)
            keep[start:stop] = False

            # Purge pre-test samples overlapping test start
            if start > 0:
                keep[:start] &= t1[:start] < test_t0_min

            # Purge post-test overlapping samples + embargo zone
            if stop < n_samples:
                embargo_end_idx = min(n_samples - 1, stop - 1 + embargo)
                embargo_time_end = max(test_t1_max, t0[embargo_end_idx])
                post_mask = (indices[stop:] > stop - 1 + embargo) & (t0[stop:] > embargo_time_end)
                keep[stop:] &= post_mask

            train_idx = indices[keep]
            yield train_idx, test_idx


class PurgedWalkForwardSplit(BaseCrossValidator):
    """Causal expanding or rolling Walk-Forward splitter with overlap purging."""

    def __init__(
        self,
        n_splits: int = 5,
        t0: Optional[np.ndarray] = None,
        t1: Optional[np.ndarray] = None,
        min_train_frac: float = 0.35,
        pct_embargo: float = 0.01,
        mode: Literal["expanding", "rolling"] = "expanding",
    ) -> None:
        if n_splits < 1:
            raise ValueError(f"n_splits must be >= 1, got {n_splits}")
        if not (0.05 < min_train_frac < 0.95):
            raise ValueError(f"min_train_frac must be in (0.05, 0.95), got {min_train_frac}")
        self.n_splits = n_splits
        self.t0 = t0
        self.t1 = t1
        self.min_train_frac = min_train_frac
        self.pct_embargo = pct_embargo
        self.mode = mode

    def get_n_splits(self, X=None, y=None, groups=None) -> int:
        return self.n_splits

    def split(self, X, y=None, groups=None) -> Iterator[tuple[np.ndarray, np.ndarray]]:
        n_samples = len(X)
        if self.t0 is None or self.t1 is None:
            raise ValueError("PurgedWalkForwardSplit requires t0 and t1 arrays.")
        t0 = np.asarray(self.t0)
        t1 = np.asarray(self.t1)
        if len(t0) != n_samples or len(t1) != n_samples:
            raise ValueError("t0, t1, and X must have identical lengths.")

        indices = np.arange(n_samples, dtype=np.int64)
        first_test = int(np.floor(n_samples * self.min_train_frac))
        remaining = n_samples - first_test
        if remaining < self.n_splits:
            raise ValueError("Not enough samples for requested walk-forward splits.")
        test_size = remaining // self.n_splits
        embargo = int(np.ceil(n_samples * max(0.0, self.pct_embargo)))

        for k in range(self.n_splits):
            test_start = first_test + k * test_size
            test_end = test_start + test_size if k < self.n_splits - 1 else n_samples
            test_idx = indices[test_start:test_end]
            test_t0_min = t0[test_idx].min()

            train_end_limit = max(0, test_start - embargo)
            if self.mode == "rolling":
                train_start = max(0, train_end_limit - first_test)
            else:
                train_start = 0

            cand = indices[train_start:train_end_limit]
            train_idx = cand[t1[cand] < test_t0_min]
            yield train_idx, test_idx
