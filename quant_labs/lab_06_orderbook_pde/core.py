"""Lab 06 — 2D Contour Heatmap + 3D Wireframe Stability Surface (Orderbook PDE).

Rules (AGENTS.md):
- Implement ONLY inside `# TODO(KHOA)` blocks using NumPy/SciPy.
"""

from __future__ import annotations

import numpy as np


def simulate_orderbook_diffusion_pde(
    initial_depth: np.ndarray,
    diffusivity: float = 0.15,
    decay_rate: float = 0.02,
    dt: float = 0.1,
    dx: float = 1.0,
    n_steps: int = 40,
) -> tuple[np.ndarray, float]:
    r"""Simulate 1D Reaction-Diffusion PDE of resting orderbook liquidity $u(x, t)$.

    Mathematical Specification:
    ---------------------------
    $$
    \frac{\partial u}{\partial t} = D \frac{\partial^2 u}{\partial x^2} - \kappa u + S(x)
    $$
    Discretized via explicit FTCS finite differences (CFL stability requires
    $r = D \Delta t / \Delta x^2 \le 0.5$):
    $$
    u_j^{n+1} = u_j^n + \frac{D \Delta t}{\Delta x^2}(u_{j+1}^n - 2 u_j^n + u_{j-1}^n) - \kappa \Delta t\, u_j^n
    $$
    Also compute the dominant discrete operator stability eigenvalue $\lambda_{\max}$
    (spectral radius of the update matrix; stable iff $|\lambda_{\max}| \le 1$).

    Returns
    -------
    surface : np.ndarray, shape `(n_steps + 1, len(initial_depth))`
    spectral_radius : float
    """
    # TODO(KHOA): Implement FTCS Reaction-Diffusion PDE evolution and spectral radius check.
    raise NotImplementedError("TODO(KHOA): Implement simulate_orderbook_diffusion_pde in lab_06_orderbook_pde/core.py")
