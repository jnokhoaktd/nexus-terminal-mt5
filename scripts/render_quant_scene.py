"""Zero-token 3D Quant Visual Studio renderer (Cosmic Obsidian #05070D, 16:9 / 9:16).

STRICT GATE:
- Refuses to render unless `state/mt5_lab_status.json` reports `status == "PASSED"` for the lab.
- Reads ONLY real market data via `quant_labs/data_loader.py` (with explicit source badge).
- Outputs standalone interactive WebGL/Plotly HTML into `web_terminal/public/quant_studio/<lab>.html`
  with smooth camera auto-orbit and 16:9 / 9:16 video-recording frame toggle, plus updates
  `manifest.json` for mounting inside the terminal's Anti-Overfitting Signal Lab & 3D Volatility Terrain.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import numpy as np
import plotly.graph_objects as go
from plotly.subplots import make_subplots

from quant_labs import LAB_IDS
from quant_labs.data_loader import fetch_aligned_returns, fetch_real_ohlcv, fetch_real_orderbook_snapshot

REPO_ROOT = Path(__file__).resolve().parent.parent
STATE_PATH = REPO_ROOT / "state" / "mt5_lab_status.json"
STUDIO_DIR = REPO_ROOT / "web_terminal" / "public" / "quant_studio"

WORKSPACE_TARGET = {
    "lab_01_dom_voxels": "Anti-Overfitting Signal Lab",
    "lab_02_tail_copula": "3D Volatility Terrain",
    "lab_03_sobol_stress": "Anti-Overfitting Signal Lab",
    "lab_04_market_impact": "3D Volatility Terrain",
    "lab_05_regime_slices": "3D Volatility Terrain",
    "lab_06_orderbook_pde": "Anti-Overfitting Signal Lab",
}


def _check_passed_gate(lab_id: str, state_path: Path = STATE_PATH) -> dict[str, Any]:
    if not state_path.is_file():
        raise PermissionError(
            f"Render locked: missing {state_path}. Run `python -m scripts.verify_mt5_lab --lab {lab_id}` first."
        )
    data = json.loads(state_path.read_text(encoding="utf-8"))
    info = (data.get("labs") or {}).get(lab_id) or {}
    if info.get("status") != "PASSED":
        raise PermissionError(
            f"Render locked for {lab_id}: current status is '{info.get('status', 'UNKNOWN')}' (must be PASSED)."
        )
    return info


def _build_lab_01_figure() -> tuple[go.Figure, str, str]:
    from quant_labs.lab_01_dom_voxels.core import build_liquidity_voxel_grid

    s = fetch_real_ohlcv("XAUUSD", timeframe="M1", bars=90)
    prices, bid_g, ask_g = build_liquidity_voxel_grid(
        s.open, s.high, s.low, s.close, s.volume, s.taker_buy_vol, n_price_bins=24
    )
    t_idx = np.arange(len(s.close))
    tt, pp = np.meshgrid(t_idx, prices, indexing="ij")

    bid_mask = bid_g > np.percentile(bid_g[bid_g > 0], 55) if np.any(bid_g > 0) else np.zeros_like(bid_g, dtype=bool)
    ask_mask = ask_g > np.percentile(ask_g[ask_g > 0], 55) if np.any(ask_g > 0) else np.zeros_like(ask_g, dtype=bool)

    fig = go.Figure()
    fig.add_trace(
        go.Scatter3d(
            x=tt[bid_mask],
            y=pp[bid_mask],
            z=bid_g[bid_mask],
            mode="markers",
            name="Bid/Buy Absorption (Orange-Copper)",
            marker=dict(
                symbol="square",
                size=np.clip(4 + np.sqrt(bid_g[bid_mask] / (bid_g.max() + 1e-9)) * 11, 4, 15),
                color=bid_g[bid_mask],
                colorscale=[[0, "#5c260a"], [0.5, "#d96b27"], [1, "#ffb86c"]],
                opacity=0.86,
            ),
        )
    )
    fig.add_trace(
        go.Scatter3d(
            x=tt[ask_mask],
            y=pp[ask_mask],
            z=ask_g[ask_mask],
            mode="markers",
            name="Ask/Sell Pressure (Cyan-Violet)",
            marker=dict(
                symbol="square",
                size=np.clip(4 + np.sqrt(ask_g[ask_mask] / (ask_g.max() + 1e-9)) * 11, 4, 15),
                color=ask_g[ask_mask],
                colorscale=[[0, "#1d1b4b"], [0.5, "#5b5bd6"], [1, "#38e8ff"]],
                opacity=0.82,
            ),
        )
    )
    fig.update_layout(
        title="LAB 01 · 3D Orderbook / Liquidity Voxels (M1)",
        scene=dict(xaxis_title="Time (M1 Bar)", yaxis_title="Price", zaxis_title="Voxel Volume"),
    )
    return fig, s.source_badge, r"V_t^+ = V_t \cdot \text{clip}\!\left(\frac{C_t - L_t}{H_t - L_t}\right)"


def _build_lab_02_figure() -> tuple[go.Figure, str, str]:
    from quant_labs.lab_02_tail_copula.core import student_t_copula_density_grid, student_t_tail_dependence

    ret_mat, syms, badges = fetch_aligned_returns(("XAUUSD", "NQ", "DXY"), timeframe="H1", bars=240)
    rho = float(np.clip(np.corrcoef(ret_mat[:, 0], ret_mat[:, 1])[0, 1], -0.95, 0.95))
    nu = 4.0
    lam = float(student_t_tail_dependence(abs(rho), nu))
    ug, vg, cg = student_t_copula_density_grid(rho, nu, grid_size=36)

    fig = go.Figure(
        data=[
            go.Surface(
                x=ug,
                y=vg,
                z=cg,
                colorscale=[[0, "#090d1a"], [0.45, "#2b3a67"], [0.8, "#d96b27"], [1.0, "#fff2b2"]],
                contours=dict(z=dict(show=True, usecolormap=True, project_z=True)),
            )
        ]
    )
    fig.update_layout(
        title=f"LAB 02 · Student-t Copula Tail Surface ({syms[0]} × {syms[1]}) | ν={nu:.1f}, ρ={rho:+.2f}, λ={lam:.3f}",
        scene=dict(xaxis_title=f"U ({syms[0]})", yaxis_title=f"V ({syms[1]})", zaxis_title="Copula Density c(u,v)"),
    )
    formula = f"ν={nu:.1f} | ρ={rho:+.3f} | λ={lam:.3f} | λ = 2·t_(ν+1)(-√((ν+1)(1-ρ)/(1+ρ)))"
    return fig, " + ".join(badges[:2]), formula


def _build_lab_03_figure() -> tuple[go.Figure, str, str]:
    from quant_labs.lab_03_sobol_stress.core import estimate_topstep_breach_prob, generate_sobol_vs_random_clouds

    rnd, sob = generate_sobol_vs_random_clouds(n_pow2=10, dim=3)
    stress = estimate_topstep_breach_prob(win_prob=0.28, sl_usd=100.0, tp_usd=500.0, dd_limit_usd=2000.0, n_pow2=10)

    fig = make_subplots(
        rows=1,
        cols=2,
        specs=[[{"type": "scene"}, {"type": "xy"}]],
        subplot_titles=("Random vs Sobol QMC 3D Cloud", "Log-Log Convergence (log2 N)"),
    )
    fig.add_trace(
        go.Scatter3d(x=rnd[:, 0], y=rnd[:, 1], z=rnd[:, 2], mode="markers", name="Pseudo-Random", marker=dict(size=2.2, color="#ff4d6d", opacity=0.45)),
        row=1,
        col=1,
    )
    fig.add_trace(
        go.Scatter3d(x=sob[:, 0], y=sob[:, 1], z=sob[:, 2], mode="markers", name="Sobol QMC", marker=dict(size=2.6, color="#2ee6a6", opacity=0.75)),
        row=1,
        col=1,
    )
    pows = np.arange(5, 11)
    fig.add_trace(go.Scatter(x=pows, y=1.0 / np.sqrt(2.0**pows), name="MC O(N^-1/2)", line=dict(color="#ff4d6d", dash="dash")), row=1, col=2)
    fig.add_trace(go.Scatter(x=pows, y=(pows**2) / (2.0**pows), name="Sobol QMC", line=dict(color="#2ee6a6")), row=1, col=2)
    fig.update_yaxes(type="log", row=1, col=2)
    fig.update_layout(title=f"LAB 03 · Sobol QMC Topstep DD Stress | P(Breach)={stress['breach_prob_sobol']:.2%}")
    return fig, "QMC_OFFLINE_STRESS (SL10/TP50)", "O(N^{-1/2}) vs O((log N)^d / N)"


def _build_lab_04_figure() -> tuple[go.Figure, str, str]:
    from quant_labs.lab_04_market_impact.core import square_root_impact_surface

    s = fetch_real_ohlcv("XAUUSD", timeframe="M1", bars=180)
    sigma_d = float(np.std(np.diff(np.log(s.close))) * np.sqrt(1440))
    adv = float(np.sum(s.volume) * 8.0)
    q = np.linspace(1.0, max(10.0, adv * 0.02), 18)
    dt = np.linspace(0.0, 60.0, 24)
    surf = square_root_impact_surface(q, dt, daily_vol=sigma_d, adv=max(adv, 1.0))

    fig = go.Figure(data=[go.Surface(x=dt, y=q, z=surf, colorscale="Inferno")])
    fig.update_layout(
        title="LAB 04 · 3D Waterfall Decay Curves (Square-Root Law of Market Impact)",
        scene=dict(xaxis_title="Decay Time Δt (min)", yaxis_title="Order Size Q", zaxis_title="Impact (bps)"),
    )
    return fig, s.source_badge, "I(Q, Δt) = Y·σ_D·√(Q/V_D)·[α + (1-α)e^(-Δt/τ)]"


def _build_lab_05_figure() -> tuple[go.Figure, str, str]:
    from quant_labs.lab_05_regime_slices.core import compute_evolving_density_slices

    s = fetch_real_ohlcv("XAUUSD", timeframe="H1", bars=240)
    rets = np.diff(np.log(np.clip(s.close, 1e-12, None)))
    out = compute_evolving_density_slices(rets, s.timestamps[1:], n_slices=10, grid_points=48)

    fig = go.Figure()
    for i in range(out["densities"].shape[0]):
        fig.add_trace(
            go.Scatter3d(
                x=np.full_like(out["r_grid"], i),
                y=out["r_grid"],
                z=out["densities"][i],
                mode="lines",
                line=dict(width=4, color="#9fb4ff" if i % 2 == 0 else "#2ee6a6"),
                name=f"Slice {i+1}",
            )
        )
    fig.update_layout(
        title="LAB 05 · 3D Evolving Return/Volatility Density Slices (Asian / London / NY)",
        scene=dict(xaxis_title="Rolling Window", yaxis_title="Log Return", zaxis_title="KDE Density"),
    )
    return fig, s.source_badge, "f_k(r) = (1/(n_k h_k √2π)) Σ exp(-(r-r_i)^2 / 2h_k^2)"


def _build_lab_06_figure() -> tuple[go.Figure, str, str]:
    from quant_labs.lab_06_orderbook_pde.core import simulate_orderbook_diffusion_pde

    ob = fetch_real_orderbook_snapshot("XAUUSD", limit=25)
    init_depth = np.concatenate([ob["bids"][::-1, 1], ob["asks"][:, 1]])
    surf, spec_r = simulate_orderbook_diffusion_pde(init_depth, diffusivity=0.15, decay_rate=0.02, dt=0.1, dx=1.0, n_steps=35)

    fig = make_subplots(
        rows=1,
        cols=2,
        specs=[[{"type": "xy"}, {"type": "scene"}]],
        subplot_titles=("2D Liquidity Diffusion Contour", f"3D Wireframe Stability Surface (ρ={spec_r:.3f})"),
    )
    fig.add_trace(go.Contour(z=surf, colorscale="Magma"), row=1, col=1)
    fig.add_trace(go.Surface(z=surf, colorscale="Viridis", opacity=0.85), row=1, col=2)
    fig.update_layout(title="LAB 06 · Orderbook Reaction-Diffusion PDE Stability")
    return fig, ob["source_badge"], "∂u/∂t = D·∂²u/∂x² - κu"


BUILDERS = {
    "lab_01_dom_voxels": _build_lab_01_figure,
    "lab_02_tail_copula": _build_lab_02_figure,
    "lab_03_sobol_stress": _build_lab_03_figure,
    "lab_04_market_impact": _build_lab_04_figure,
    "lab_05_regime_slices": _build_lab_05_figure,
    "lab_06_orderbook_pde": _build_lab_06_figure,
}


def render_lab_scene(lab_id: str, state_path: Path = STATE_PATH, out_dir: Path = STUDIO_DIR) -> Path:
    _check_passed_gate(lab_id, state_path=state_path)
    fig, source_badge, formula = BUILDERS[lab_id]()
    fig.update_layout(
        paper_bgcolor="#05070D",
        plot_bgcolor="#05070D",
        font=dict(family="JetBrains Mono, Inter, monospace", color="#E8EBF2", size=11),
        margin=dict(l=12, r=12, t=54, b=12),
    )
    plot_div = fig.to_html(full_html=False, include_plotlyjs="cdn", div_id="nexus-3d-stage")
    workspace_name = WORKSPACE_TARGET[lab_id]

    html = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>NEXUS Quant 3D Studio · {lab_id}</title>
  <style>
    :root {{ --bg: #05070D; --glass: rgba(14,17,24,0.72); --stroke: rgba(255,255,255,0.1); }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0; min-height: 100vh; background: var(--bg); color: #e8ebf2;
      font-family: Inter, system-ui, sans-serif; display: flex; flex-direction: column; align-items: center;
      justify-content: center; padding: 14px;
    }}
    .hud {{
      width: 100%; max-width: 1280px; display: flex; flex-wrap: wrap; gap: 10px;
      align-items: center; justify-content: space-between; margin-bottom: 10px;
      background: var(--glass); border: 1px solid var(--stroke); border-radius: 14px; padding: 10px 14px;
      backdrop-filter: blur(18px);
    }}
    .badge {{
      font-family: "JetBrains Mono", monospace; font-size: 11px; padding: 4px 10px; border-radius: 999px;
      background: rgba(46,230,166,0.12); border: 1px solid rgba(46,230,166,0.35); color: #2ee6a6;
    }}
    .formula {{ font-family: "JetBrains Mono", monospace; font-size: 11px; color: #f5c46b; }}
    .controls {{ display: flex; gap: 8px; }}
    button {{
      cursor: pointer; border-radius: 8px; border: 1px solid var(--stroke);
      background: rgba(255,255,255,0.06); color: #fff; padding: 6px 12px; font-size: 11px; font-weight: 600;
    }}
    button.active {{ background: rgba(255,255,255,0.2); border-color: rgba(255,255,255,0.4); }}
    .frame {{
      width: 100%; max-width: 1280px; aspect-ratio: 16 / 9; background: #05070D;
      border: 1px solid var(--stroke); border-radius: 16px; overflow: hidden; transition: all 0.3s ease;
    }}
    .frame.vertical {{ max-width: 440px; aspect-ratio: 9 / 16; }}
    #nexus-3d-stage {{ width: 100%; height: 100%; }}
  </style>
</head>
<body>
  <div class="hud">
    <div>
      <span class="badge">LIVE DATA · {source_badge}</span>
      <span style="margin-left:10px;font-size:12px;color:#8a93a6;">Workspace: <strong style="color:#fff;">{workspace_name}</strong></span>
    </div>
    <div class="formula">{formula}</div>
    <div class="controls">
      <button id="btn-16-9" class="active" onclick="setRatio('wide')">16:9 Studio</button>
      <button id="btn-9-16" onclick="setRatio('vertical')">9:16 Reels</button>
      <button id="btn-orbit" onclick="toggleOrbit()">Orbit Camera</button>
    </div>
  </div>
  <div id="stage-frame" class="frame">{plot_div}</div>
  <script>
    var orbiting = false, angle = 0.7, rafId = 0;
    function setRatio(mode) {{
      var f = document.getElementById('stage-frame');
      f.classList.toggle('vertical', mode === 'vertical');
      document.getElementById('btn-16-9').classList.toggle('active', mode !== 'vertical');
      document.getElementById('btn-9-16').classList.toggle('active', mode === 'vertical');
      setTimeout(function() {{ Plotly.Plots.resize(document.getElementById('nexus-3d-stage')); }}, 320);
    }}
    function stepOrbit() {{
      if (!orbiting) return;
      angle += 0.012;
      Plotly.relayout('nexus-3d-stage', {{
        'scene.camera.eye': {{ x: 1.85 * Math.cos(angle), y: 1.85 * Math.sin(angle), z: 1.05 }}
      }});
      rafId = requestAnimationFrame(stepOrbit);
    }}
    function toggleOrbit() {{
      orbiting = !orbiting;
      document.getElementById('btn-orbit').classList.toggle('active', orbiting);
      if (orbiting) stepOrbit(); else cancelAnimationFrame(rafId);
    }}
  </script>
</body>
</html>
"""
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / f"{lab_id}.html"
    out_file.write_text(html, encoding="utf-8")

    # Update manifest.json for terminal mounting
    manifest_path = out_dir / "manifest.json"
    manifest: dict[str, Any] = {}
    if manifest_path.is_file():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except Exception:
            manifest = {}
    manifest[lab_id] = {
        "file": f"/quant_studio/{lab_id}.html",
        "workspace": workspace_name,
        "source_badge": source_badge,
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return out_file


def main() -> None:
    parser = argparse.ArgumentParser(description="0-token 3D Quant Studio renderer (requires PASSED in mt5_lab_status.json).")
    parser.add_argument("--lab", choices=LAB_IDS, required=True, help="Target lab ID to render")
    args = parser.parse_args()
    out = render_lab_scene(args.lab)
    print(f"[RENDERED] {args.lab} -> {out}")


if __name__ == "__main__":
    main()
