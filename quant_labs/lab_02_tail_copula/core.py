"""Lab 02 — Student-t Copula Tail Dependence Surface (XAUUSD x NQ x DXY, H1/H4).

Rules (AGENTS.md):
- Implement ONLY inside `# TODO(KHOA)` blocks using NumPy / SciPy (`scipy.stats.t`).
- Run `python -m scripts.verify_mt5_lab --lab lab_02_tail_copula` to verify your math.
"""

from __future__ import annotations

import numpy as np


def pseudo_observations(returns: np.ndarray) -> np.ndarray:
    r"""Transform raw return matrix $R \in \mathbb{R}^{T \times d}$ into uniform pseudo-observations $U \in (0, 1)^{T \times d}$.

    Mathematical Specification:
    ---------------------------
    For each asset column $j \in \{0, \dots, d-1\}$:
    $$
    u_{t,j} = \frac{\operatorname{rank}(r_{t,j})}{T + 1} \in \left(\frac{1}{T+1},\ \frac{T}{T+1}\right)
    $$
    where $\operatorname{rank}(r_{t,j}) \in \{1, \dots, T\}$ (e.g. via `scipy.stats.rankdata`).
    """
    # TODO(KHOA): Convert each column of returns into empirical CDF pseudo-observations U in (0, 1).
    raise NotImplementedError("TODO(KHOA): Implement pseudo_observations in lab_02_tail_copula/core.py")


def student_t_tail_dependence(rho: float, nu: float) -> float:
    r"""Compute analytical upper/lower tail dependence coefficient $\lambda$ of a bivariate Student-t Copula.

    Mathematical Specification:
    ---------------------------
    For correlation $\rho \in (-1, 1)$ and degrees of freedom $\nu > 0$:
    $$
    \lambda_U = \lambda_L = 2 \, t_{\nu + 1}\!\left(-\sqrt{\frac{(\nu + 1)(1 - \rho)}{1 + \rho}}\right)
    $$
    where $t_{\nu + 1}(\cdot)$ is the univariate Student-t CDF with $\nu + 1$ degrees of freedom.
    """
    # TODO(KHOA): Implement exact bivariate Student-t tail dependence lambda in [0, 1] using scipy.stats.t.cdf.
    raise NotImplementedError("TODO(KHOA): Implement student_t_tail_dependence in lab_02_tail_copula/core.py")


def student_t_copula_density_grid(
    rho: float,
    nu: float,
    grid_size: int = 35,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    r"""Evaluate bivariate Student-t Copula density $c_{\nu,\rho}(u, v)$ on $[0.03, 0.97]^2$.

    Mathematical Specification:
    ---------------------------
    Let $x = t_\nu^{-1}(u)$ and $y = t_\nu^{-1}(v)$ be univariate Student-t quantiles. Then:
    $$
    c_{\nu,\rho}(u, v) =
    \frac{\Gamma\!\left(\frac{\nu+2}{2}\right)\Gamma\!\left(\frac{\nu}{2}\right)}
         {\Gamma\!\left(\frac{\nu+1}{2}\right)^2 \sqrt{1 - \rho^2}}
    \cdot
    \frac{\left(1 + \frac{x^2 + y^2 - 2\rho x y}{\nu(1 - \rho^2)}\right)^{-(\nu+2)/2}}
         {\left(1 + \frac{x^2}{\nu}\right)^{-(\nu+1)/2}\left(1 + \frac{y^2}{\nu}\right)^{-(\nu+1)/2}}
    $$

    Returns
    -------
    U, V, C : np.ndarray, each shape (grid_size, grid_size)
        Meshgrid coordinates and strictly positive copula density values (showing glowing tail peaks!).
    """
    # TODO(KHOA): Implement bivariate Student-t copula density surface using scipy.special.gammaln & scipy.stats.t.ppf.
    raise NotImplementedError("TODO(KHOA): Implement student_t_copula_density_grid in lab_02_tail_copula/core.py")


def causal_tail_risk_score(
    returns_a: np.ndarray,
    returns_b: np.ndarray,
    window: int = 48,
    nu: float = 4.0,
) -> np.ndarray:
    r"""Compute strictly causal rolling tail-dependence risk score $\lambda_t \in [0, 1]$ between two assets.

    At bar $t$, compute Pearson/Spearman correlation $\rho_t$ using ONLY bars $[t - W + 1, t]$
    (NEVER bar $t+1$!), then map $\rho_t$ via `student_t_tail_dependence(abs(rho_t), nu)`.
    """
    # TODO(KHOA): Implement strictly causal rolling tail-dependence score (zero look-ahead bias!).
    raise NotImplementedError("TODO(KHOA): Implement causal_tail_risk_score in lab_02_tail_copula/core.py")
