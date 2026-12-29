"""Lab 05 — 3D Evolving Return/Volatility Density Slices + Session State Cloud (Asian/London/NY).

Rules (AGENTS.md):
- Implement ONLY inside `# TODO(KHOA)` blocks using NumPy/SciPy (`gaussian_kde`).
- Strictly causal rolling density slices (never peek past slice end!).
"""

from __future__ import annotations

import numpy as np


def compute_evolving_density_slices(
    log_returns: np.ndarray,
    timestamps: np.ndarray,
    n_slices: int = 12,
    grid_points: int = 48,
) -> dict[str, np.ndarray]:
    r"""Build causal rolling KDE return density slices and session regime state cloud.

    Mathematical Specification:
    ---------------------------
    For each slice $k \in \{0, \dots, S-1\}$ ending at time $t_k$, estimate the causal
    Gaussian Kernel Density $\hat{f}_k(r)$ using ONLY returns up to $t_k$:
    $$
    \hat{f}_k(r) = \frac{1}{n_k h_k \sqrt{2\pi}} \sum_{i=1}^{n_k} \exp\!\left(-\frac{(r - r_i)^2}{2 h_k^2}\right)
    $$
    Classify session regime by UTC hour:
    - `0`: Asian (00:00–07:59 UTC)
    - `1`: London (08:00–12:59 UTC)
    - `2`: New York (13:00–23:59 UTC)

    Returns
    -------
    dict with:
      - `r_grid`: shape `(grid_points,)`
      - `densities`: shape `(n_slices, grid_points)` (>= 0)
      - `session_ids`: shape `(T,)` in `{0, 1, 2}`
      - `rolling_vol`: shape `(T,)` strictly causal rolling realized volatility
    """
    # TODO(KHOA): Implement causal rolling KDE slices, session_ids, and causal rolling_vol.
    raise NotImplementedError("TODO(KHOA): Implement compute_evolving_density_slices in lab_05_regime_slices/core.py")
