"""Lab 01 — 3D Orderbook / Liquidity Voxels (Price x Time x Volume, M1).

Rules (AGENTS.md):
- Implement ONLY inside `# TODO(KHOA)` blocks using pure NumPy/SciPy.
- Strictly causal: value at bar `t` may ONLY depend on bars `0..t` (zero look-ahead bias!).
- Run `python -m scripts.verify_mt5_lab --lab lab_01_dom_voxels` to test your math.
"""

from __future__ import annotations

import numpy as np


def build_liquidity_voxel_grid(
    opens: np.ndarray,
    highs: np.ndarray,
    lows: np.ndarray,
    closes: np.ndarray,
    volumes: np.ndarray,
    taker_buy_vol: np.ndarray | None = None,
    n_price_bins: int = 24,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    r"""Project M1 OHLCV bars into a causal 3D Liquidity Voxel Grid `(Time x Price)`.

    Mathematical Specification:
    ---------------------------
    Given $T$ M1 bars with $(O_t, H_t, L_t, C_t, V_t)$ and optional taker-buy volume $V_t^{\text{buy}}$:
    1. Partition the price domain $[\min L, \max H]$ into $P = \text{n\_price\_bins}$ uniform bins
       with centers $p_0, \dots, p_{P-1}$ and bin width $\Delta p$.
    2. For each bar $t \in \{0, \dots, T-1\}$ independently (strictly causal — no future bars!):
       - Determine aggressive Buy (Ask lift / orange-copper absorption) vs Sell (Bid hit / cyan-violet)
         volume split:
         $$
         V_t^{+} = \begin{cases}
           V_t^{\text{buy}} & \text{if } V_t^{\text{buy}} \text{ provided} \\
           V_t \cdot \text{clip}\!\left(\frac{C_t - L_t}{\max(H_t - L_t, \varepsilon)},\ 0.1,\ 0.9\right) & \text{otherwise}
         \end{cases}
         \qquad V_t^{-} = \max(0,\ V_t - V_t^{+})
         $$
       - Distribute $V_t^{+}$ and $V_t^{-}$ across price bins $p_j \in [L_t, H_t]$ using normalized
         weights (e.g. uniform or triangular/Gaussian kernel centered at $(O_t + C_t)/2$) such that
         $\sum_j \text{bid\_grid}[t, j] \approx V_t^{+}$ and $\sum_j \text{ask\_grid}[t, j] \approx V_t^{-}$.

    Parameters
    ----------
    opens, highs, lows, closes, volumes : np.ndarray, shape (T,)
    taker_buy_vol : np.ndarray | None, shape (T,)
    n_price_bins : int

    Returns
    -------
    price_centers : np.ndarray, shape (P,)
        Monotonically increasing bin center prices.
    bid_absorption : np.ndarray, shape (T, P)
        Non-negative Buy/Bid absorption voxel volume (rendered orange-copper).
    ask_supply : np.ndarray, shape (T, P)
        Non-negative Sell/Ask pressure voxel volume (rendered cyan-violet).
    """
    # TODO(KHOA): Implement causal 3D liquidity voxel projection using NumPy.
    # Hints:
    # - Keep each bar t strictly independent of bars > t (remember the global grid bounds
    #   or expanding bounds: for zero look-ahead bias on bar t, verify_mt5_lab checks
    #   `compute_causal_absorption_signal` below!).
    # - Ensure np.all(bid_absorption >= 0) and np.all(ask_supply >= 0).
    # - Ensure for every bar t with volume > 0:
    #     abs(bid_absorption[t].sum() + ask_supply[t].sum() - volumes[t]) <= 1e-4 * volumes[t]
    raise NotImplementedError("TODO(KHOA): Implement build_liquidity_voxel_grid in lab_01_dom_voxels/core.py")


def compute_causal_absorption_signal(
    opens: np.ndarray,
    highs: np.ndarray,
    lows: np.ndarray,
    closes: np.ndarray,
    volumes: np.ndarray,
    window: int = 20,
) -> np.ndarray:
    r"""Compute a strictly causal Liquidity Absorption Z-Score signal at each bar $t$.

    Mathematical Specification:
    ---------------------------
    1. Signed order-flow delta proxy per bar:
       $$
       \delta_t = V_t \cdot \frac{2 C_t - H_t - L_t}{\max(H_t - L_t,\ \varepsilon)}
       $$
    2. Causal rolling mean $\mu_t$ and std $\sigma_t$ over the past $W = \text{window}$ bars
       $\{\delta_{\max(0, t-W+1)}, \dots, \delta_t\}$ (NEVER include $t+1$!):
       $$
       z_t = \frac{\delta_t - \mu_t}{\max(\sigma_t,\ \varepsilon)}
       $$
    3. Return bounded signal $s_t = \tanh(z_t / 2.0) \in (-1, 1)$ of shape `(T,)`,
       with finite values (`np.nan_to_num` = 0.0 for warm-up bars).

    Returns
    -------
    signal : np.ndarray, shape (T,)
        Strictly causal absorption signal in `[-1, 1]`.
    """
    # TODO(KHOA): Implement strictly causal rolling absorption Z-score + tanh squash.
    # Zero Look-Ahead Check: perturbing closes[t+1] MUST NOT change signal[t] by even 1e-12!
    raise NotImplementedError("TODO(KHOA): Implement compute_causal_absorption_signal in lab_01_dom_voxels/core.py")
