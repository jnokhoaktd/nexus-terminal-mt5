"""Lab 04 — 3D Waterfall Decay Curves (Square-Root Law of Market Impact, M1).

Rules (AGENTS.md):
- Implement ONLY inside `# TODO(KHOA)` blocks using NumPy/SciPy.
"""

from __future__ import annotations

import numpy as np


def square_root_impact_surface(
    order_sizes: np.ndarray,
    decay_times: np.ndarray,
    daily_vol: float,
    adv: float,
    y_coeff: float = 0.6,
    tau_decay: float = 12.0,
    perm_ratio: float = 0.35,
) -> np.ndarray:
    r"""Evaluate transient + permanent market impact waterfall surface $I(Q, \Delta t)$.

    Mathematical Specification (Square-Root Law + Exponential/Power-Law Propagator):
    ----------------------------------------------------------------------------------
    $$
    I_0(Q) = Y \cdot \sigma_D \cdot \sqrt{\frac{Q}{V_D}}
    $$
    $$
    I(Q, \Delta t) = I_0(Q) \cdot \left[\alpha_{\text{perm}} + (1 - \alpha_{\text{perm}}) \exp\!\left(-\frac{\Delta t}{\tau}\right)\right]
    $$

    Parameters
    ----------
    order_sizes : np.ndarray, shape `(M,)` (positive lot/contract sizes $Q$)
    decay_times : np.ndarray, shape `(K,)` (elapsed minutes $\Delta t \ge 0$)

    Returns
    -------
    impact_bps : np.ndarray, shape `(M, K)`
        Non-negative impact surface decaying monotonically along axis 1 ($\Delta t$).
    """
    # TODO(KHOA): Implement Square-Root Law + transient decay surface in basis points.
    raise NotImplementedError("TODO(KHOA): Implement square_root_impact_surface in lab_04_market_impact/core.py")
