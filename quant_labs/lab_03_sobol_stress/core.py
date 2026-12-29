"""Lab 03 — Random vs Sobol Quasi-Monte Carlo 3D Cloud + Log-Log Convergence (Topstep DD Stress).

Rules (AGENTS.md):
- Implement ONLY inside `# TODO(KHOA)` blocks using NumPy / `scipy.stats.qmc.Sobol`.
"""

from __future__ import annotations

import numpy as np


def generate_sobol_vs_random_clouds(
    n_pow2: int = 10,
    dim: int = 3,
    seed: int = 42,
) -> tuple[np.ndarray, np.ndarray]:
    r"""Generate $N = 2^{\text{n\_pow2}}$ points in $[0, 1)^d$ via PRNG vs scrambled Sobol QMC.

    Mathematical Specification:
    ---------------------------
    Compare convergence error $O(N^{-1/2})$ (Monte Carlo) against
    $O((\log N)^d / N)$ (Quasi-Monte Carlo Sobol low-discrepancy sequence).

    Returns
    -------
    random_pts, sobol_pts : np.ndarray, each shape `(2**n_pow2, dim)` in `[0, 1)`.
    """
    # TODO(KHOA): Generate uniform random points and scipy.stats.qmc.Sobol(d=dim, scramble=True) points.
    raise NotImplementedError("TODO(KHOA): Implement generate_sobol_vs_random_clouds in lab_03_sobol_stress/core.py")


def estimate_topstep_breach_prob(
    win_prob: float,
    sl_usd: float = 100.0,
    tp_usd: float = 500.0,
    dd_limit_usd: float = 2000.0,
    n_trades: int = 60,
    n_pow2: int = 10,
) -> dict[str, float]:
    r"""Stress-test probability of breaching a Prop Firm Drawdown Limit (e.g. Topstep)
    under asymmetric R:R (e.g. SL 10 / TP 50 on XAUUSD) using Sobol QMC paths.

    Mathematical Specification:
    ---------------------------
    For each simulated equity path $E_k = \sum_{i=1}^{k} \Delta E_i$, with
    $\Delta E_i \in \{+\text{TP}, -\text{SL}\}$ drawn via inverse-CDF mapping of Sobol uniforms:
    $$
    P(\text{breach}) = \mathbb{P}\!\left(\max_{1 \le k \le M} \left(\max_{0 \le j \le k} E_j - E_k\right) \ge D_{\max}\right)
    $$

    Returns
    -------
    dict with keys: `breach_prob_sobol`, `breach_prob_mc`, `expected_final_pnl`, `log2_n`.
    """
    # TODO(KHOA): Simulate asymmetric R:R paths via Sobol vs MC and return breach probabilities.
    raise NotImplementedError("TODO(KHOA): Implement estimate_topstep_breach_prob in lab_03_sobol_stress/core.py")
