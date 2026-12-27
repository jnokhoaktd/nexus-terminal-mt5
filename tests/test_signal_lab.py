"""Comprehensive verification suite for Event-Study Signal Lab & Anti-Overfitting Gate."""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import main as app_main
from ml_engine.api import create_signal_lab_router
from ml_engine.features import (
    FeatureConfig,
    MultiTimeframeFeaturePipeline,
    build_gated_feature_frame,
)
from ml_engine.inference_service import ml_router
from ml_engine.signal_lab import (
    CANONICAL_SIGNAL_NAMES,
    OHLCVData,
    SignalLab,
    SignalLabConfig,
    benjamini_hochberg_fdr,
    detect_all_signals,
    detect_signal,
    generate_mean_reverting_ohlcv,
    generate_random_walk_ohlcv,
)
from ml_engine.train import select_gated_signal_features


# ---------------------------------------------------------------------------
# 1. Zero Look-Ahead Bias (Prefix Truncation + Future-Bar Mutation)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("signal_name", CANONICAL_SIGNAL_NAMES)
def test_zero_lookahead_bias_all_signals(signal_name: str) -> None:
    """Signal values at t <= cut must be bit-for-bit invariant to future bars."""
    ohlcv = generate_random_walk_ohlcv(n_bars=900, seed=101, bar_minutes=15)
    full_sig = detect_signal(signal_name, ohlcv)
    assert full_sig.shape == (len(ohlcv),)
    assert set(np.unique(full_sig)).issubset({-1, 0, 1})

    for cut in (260, 480, 720):
        # Test A: strict prefix truncation
        truncated = ohlcv.slice(0, cut + 1)
        trunc_sig = detect_signal(signal_name, truncated)
        np.testing.assert_array_equal(
            full_sig[: cut + 1],
            trunc_sig,
            err_msg=f"Look-ahead detected via truncation in '{signal_name}' at cut={cut}",
        )

        # Test B: violent mutation of all bars strictly after cut
        mutated = OHLCVData(
            time=ohlcv.time.copy(),
            open=ohlcv.open.copy(),
            high=ohlcv.high.copy(),
            low=ohlcv.low.copy(),
            close=ohlcv.close.copy(),
            volume=ohlcv.volume.copy(),
            symbol=ohlcv.symbol,
            timeframe=ohlcv.timeframe,
        )
        mutated.open[cut + 1 :] *= 3.7
        mutated.high[cut + 1 :] *= 4.5
        mutated.low[cut + 1 :] *= 0.2
        mutated.close[cut + 1 :] *= 3.9
        mutated.volume[cut + 1 :] *= 12.0

        mut_sig = detect_signal(signal_name, mutated)
        np.testing.assert_array_equal(
            full_sig[: cut + 1],
            mut_sig[: cut + 1],
            err_msg=f"Look-ahead detected via future mutation in '{signal_name}' at cut={cut}",
        )


def _ohlcv_to_df(ohlcv: OHLCVData) -> pd.DataFrame:
    return pd.DataFrame(
        {
            "time": ohlcv.time,
            "open": ohlcv.open,
            "high": ohlcv.high,
            "low": ohlcv.low,
            "close": ohlcv.close,
            "volume": ohlcv.volume,
        }
    )


def test_zero_lookahead_pipeline_with_approved_signals() -> None:
    """MultiTimeframeFeaturePipeline with approved_signals must be strictly causal."""
    ohlcv = generate_random_walk_ohlcv(n_bars=600, seed=202, bar_minutes=15)
    df_full = _ohlcv_to_df(ohlcv)
    cfg = FeatureConfig(base_tf="M15", approved_signals=CANONICAL_SIGNAL_NAMES)
    pipe = MultiTimeframeFeaturePipeline(cfg)

    X_full = pipe.transform(df_full)
    for sig_name in CANONICAL_SIGNAL_NAMES:
        assert f"sig_{sig_name}" in X_full.columns
    assert np.all(np.isfinite(X_full.to_numpy()))

    cut = 350
    X_trunc = pipe.transform(df_full.iloc[: cut + 1].copy())
    np.testing.assert_allclose(
        X_full.iloc[: cut + 1].to_numpy(),
        X_trunc.to_numpy(),
        atol=1e-5,
        rtol=1e-5,
    )

    df_mut = df_full.copy()
    df_mut.loc[cut + 1 :, "close"] *= 5.0
    df_mut.loc[cut + 1 :, "high"] *= 5.5
    df_mut.loc[cut + 1 :, "low"] *= 0.1
    df_mut.loc[cut + 1 :, "volume"] *= 20.0
    X_mut = pipe.transform(df_mut)
    np.testing.assert_allclose(
        X_full.iloc[: cut + 1].to_numpy(),
        X_mut.iloc[: cut + 1].to_numpy(),
        atol=1e-5,
        rtol=1e-5,
    )


# ---------------------------------------------------------------------------
# 2. Benjamini-Hochberg Exact Math & Random-Walk FDR Rejection (>= 95%)
# ---------------------------------------------------------------------------


def test_benjamini_hochberg_fdr_exact_adjustment() -> None:
    """Marginal single p=0.03 across 8 signals must inflate to q=0.24 (>= 0.05)."""
    p_vals = [0.03, 0.40, 0.55, 0.62, 0.70, 0.81, 0.90, 0.98]
    q_vals = benjamini_hochberg_fdr(p_vals)
    assert q_vals.shape == (8,)
    assert np.isclose(q_vals[0], 0.24, atol=1e-9)
    assert q_vals[0] >= 0.05
    assert np.all((q_vals >= 0.0) & (q_vals <= 1.0))

    # Step-up monotonicity check on unsorted input
    raw = np.array([0.04, 0.01, 0.035, 0.20])
    q = benjamini_hochberg_fdr(raw)
    order = np.argsort(raw)
    assert np.all(np.diff(q[order]) >= -1e-12)


def test_random_walk_fdr_rejection_at_least_95_percent() -> None:
    """On pure random-walk noise across 20 seeds, Signal Lab must reject >= 95%."""
    lab = SignalLab(SignalLabConfig(n_permutations=1000, fdr_alpha=0.05))
    total_evals = 0
    total_rejected = 0

    for seed in range(20):
        rw = generate_random_walk_ohlcv(n_bars=2500, seed=1000 + seed * 13, bar_minutes=15)
        report = lab.evaluate(rw, data_source="SYNTH_RW")
        assert len(report.signals) == len(CANONICAL_SIGNAL_NAMES)
        for sig in report.signals:
            total_evals += 1
            assert 0.0 <= sig.q_value <= 1.0
            assert 0.0 <= sig.p_value <= 1.0
            if not sig.passed:
                total_rejected += 1
                assert sig.badge == "REJECT"

    rejection_rate = total_rejected / total_evals
    assert rejection_rate >= 0.95, (
        f"Expected >= 95% rejection on random walk, got {rejection_rate * 100:.2f}% "
        f"({total_rejected}/{total_evals})"
    )


# ---------------------------------------------------------------------------
# 3. Positive Control: Genuine Mean-Reverting Edge Passes
# ---------------------------------------------------------------------------


def test_positive_control_mean_reversion_passes_gate() -> None:
    """On strong OU mean-reverting bars, rsi_extreme must pass all anti-overfit gates."""
    mr = generate_mean_reverting_ohlcv(
        n_bars=4000,
        seed=7,
        bar_minutes=15,
        kappa=0.08,
        noise_vol=0.0040,
    )
    lab = SignalLab(
        SignalLabConfig(
            n_permutations=1000,
            fdr_alpha=0.05,
            spread_bps=1.0,
            slippage_bps=0.25,
        )
    )
    report = lab.evaluate(mr, data_source="SYNTH_MR")
    rsi_eval = report.get_signal("rsi_extreme")
    assert rsi_eval is not None
    assert rsi_eval.oos_event_count >= 20
    assert rsi_eval.q_value < 0.05, f"Expected rsi_extreme q<0.05, got {rsi_eval.q_value}"
    assert rsi_eval.net_expectancy_bps > 0.0
    assert rsi_eval.passed is True
    assert rsi_eval.badge == "PASS"
    assert "rsi_extreme" in report.approved_signals


# ---------------------------------------------------------------------------
# 4. No "Inverse-Flip" Overfitting Guard
# ---------------------------------------------------------------------------


def test_no_inverse_flip_policy_blocks_weak_signal() -> None:
    """Signals with < 50% OOS hit rate must NEVER be auto-inverted."""
    mr = generate_mean_reverting_ohlcv(
        n_bars=3200, seed=19, bar_minutes=15, kappa=0.08, noise_vol=0.0040
    )
    # Deliberately invert RSI extreme so the candidate signal is strongly anti-predictive
    inverted_rsi = (-detect_signal("rsi_extreme", mr)).astype(np.int8)

    lab = SignalLab(SignalLabConfig(n_permutations=1000, spread_bps=1.0, slippage_bps=0.25))
    report = lab.evaluate(
        mr,
        signal_names=["rsi_extreme"],
        signal_overrides={"rsi_extreme": inverted_rsi},
    )
    ev = report.get_signal("rsi_extreme")
    assert ev is not None
    assert ev.oos_hit_rate < 0.50
    assert ev.passed is False
    assert ev.badge == "REJECT"
    assert ev.inverse_flip_blocked is True
    assert ev.inverse_audit["allowed"] is False
    assert ev.inverse_audit["reason"] == "AUTO_INVERSE_FORBIDDEN_WITHOUT_INDEPENDENT_HOLDOUT"

    # Overlapping holdout must raise ValueError
    with pytest.raises(ValueError, match="disjoint"):
        lab.evaluate(
            mr,
            signal_names=["rsi_extreme"],
            evaluate_inverse_on_holdout=True,
            inverse_holdout_ohlcv=mr.slice(1000, 2000),
            signal_overrides={"rsi_extreme": inverted_rsi},
        )

    # Strictly disjoint future holdout run executes independent test cleanly
    future_start = int(mr.time[-1]) + 900
    future_holdout = generate_mean_reverting_ohlcv(
        n_bars=2500,
        seed=23,
        bar_minutes=15,
        kappa=0.08,
        noise_vol=0.0040,
        start_time=future_start,
    )
    rep_audit = lab.evaluate(
        mr,
        signal_names=["rsi_extreme"],
        evaluate_inverse_on_holdout=True,
        inverse_holdout_ohlcv=future_holdout,
        signal_overrides={"rsi_extreme": inverted_rsi},
    )
    ev_audit = rep_audit.get_signal("rsi_extreme")
    assert ev_audit is not None
    assert ev_audit.passed is False  # Original signal remains REJECT (never silently mutated)
    assert ev_audit.inverse_audit["attempted"] is True
    assert "holdout_p_value" in ev_audit.inverse_audit


# ---------------------------------------------------------------------------
# 5. Regime Stability Rejection (>= 40% Collapsed Regimes)
# ---------------------------------------------------------------------------


def test_regime_stability_rejects_collapsing_signal() -> None:
    """A signal with huge edge in early folds but collapsing in >= 40% must be rejected."""
    n = 2500
    base = generate_random_walk_ohlcv(n_bars=n, seed=31, bar_minutes=15, vol_per_bar=0.002)
    is_end = int(n * 0.35)
    oos_edges = np.linspace(is_end, n, 6, dtype=int)

    # Construct synthetic oracle signal:
    # Folds 1-2: always predicts right direction (massive positive expectancy)
    # Folds 3-5: always predicts wrong direction slightly (3/5 = 60% collapsed >= 40%)
    sig = np.zeros(n, dtype=np.int8)
    close = base.close
    h_bars = 4  # 1h on M15

    # Fold 1-2: huge winners
    for fold_idx in (0, 1):
        start, end = int(oos_edges[fold_idx]), int(oos_edges[fold_idx + 1]) - 20
        for t in range(start, end, 15):
            # Force large move in signal direction
            sig[t] = 1
            close[t + 1 : t + h_bars + 2] = close[t] * 1.015

    # Fold 3-5: slight losers so aggregate stays positive/significant while 3/5 folds collapse
    for fold_idx in (2, 3, 4):
        start, end = int(oos_edges[fold_idx]), int(oos_edges[fold_idx + 1]) - 20
        for t in range(start, end, 15):
            sig[t] = 1
            close[t + 1 : t + h_bars + 2] = close[t] * 0.999

    high = np.maximum(base.open, close) * 1.001
    low = np.minimum(base.open, close) * 0.999
    crafted = OHLCVData(
        time=base.time,
        open=base.open,
        high=high,
        low=low,
        close=close,
        volume=base.volume,
        symbol="CRAFTED",
        timeframe="M15",
    )

    lab = SignalLab(SignalLabConfig(n_permutations=1000, fdr_alpha=0.05))
    report = lab.evaluate(
        crafted,
        signal_names=["rsi_extreme"],
        signal_overrides={"rsi_extreme": sig},
    )
    ev = report.get_signal("rsi_extreme")
    assert ev is not None
    assert ev.collapsed_regime_ratio >= 0.40
    assert ev.passed is False
    assert any("REGIME_COLLAPSE" in r for r in ev.rejection_reasons)


# ---------------------------------------------------------------------------
# 6. Feature Selection Gate into features.py & train.py
# ---------------------------------------------------------------------------


def test_feature_gate_and_ensemble_trainer() -> None:
    """Rejected signals must NEVER be exported into PR #1 LightGBM/CatBoost features."""
    rw = generate_random_walk_ohlcv(n_bars=1800, seed=55, bar_minutes=15)
    df_rw = _ohlcv_to_df(rw)
    lab_cfg = SignalLabConfig(n_permutations=1000, fdr_alpha=0.05, seed=55)
    base_cfg = FeatureConfig(base_tf="M15")

    gated_cfg, report = select_gated_signal_features(
        df_rw.iloc[:1200],
        base_cfg,
        signal_lab_config=lab_cfg,
        symbol="SYNTH_RW",
    )
    assert set(gated_cfg.approved_signals) == set(report.approved_signals)
    assert set(report.approved_signals).isdisjoint(set(report.rejected_signals))

    feat_df, approved, rejected, _ = build_gated_feature_frame(
        df_rw,
        signal_lab_report=report,
        feature_config=base_cfg,
    )
    rejected_cols = {f"sig_{name}" for name in rejected}
    assert rejected_cols.isdisjoint(set(feat_df.columns))
    for sig_name in approved:
        assert f"sig_{sig_name}" in feat_df.columns

    # Positive control: approved signal IS exported into MultiTimeframeFeaturePipeline
    mr = generate_mean_reverting_ohlcv(
        n_bars=4000, seed=7, bar_minutes=15, kappa=0.08, noise_vol=0.0040
    )
    df_mr = _ohlcv_to_df(mr)
    mr_gated_cfg, mr_report = select_gated_signal_features(
        df_mr,
        base_cfg,
        signal_lab_config=SignalLabConfig(
            n_permutations=1000, fdr_alpha=0.05, spread_bps=1.0, slippage_bps=0.25
        ),
        symbol="SYNTH_MR",
    )
    assert "rsi_extreme" in mr_gated_cfg.approved_signals
    mr_df = MultiTimeframeFeaturePipeline(mr_gated_cfg).transform(df_mr)
    assert "sig_rsi_extreme" in mr_df.columns
    mr_rejected_cols = {f"sig_{name}" for name in mr_report.rejected_signals}
    assert mr_rejected_cols.isdisjoint(set(mr_df.columns))

    # Also verify ml_router exposes /api/ml/signal-lab/{symbol}
    router_app = FastAPI()
    router_app.include_router(ml_router)
    rc = TestClient(router_app)
    r = rc.get("/api/ml/signal-lab/XAUUSD?tf=M15&bars=800&demo_mode=random_walk")
    assert r.status_code == 200
    assert len(r.json()["signals"]) == len(CANONICAL_SIGNAL_NAMES)


# ---------------------------------------------------------------------------
# 7. API Contract (GET /api/ml/signal-lab/{symbol}), Path Cap & UI Serving
# ---------------------------------------------------------------------------


def test_signal_lab_api_contract_and_path_cap() -> None:
    """API must return all required UI fields and strictly cap paths at 300."""
    # Dense mean-reverting series generates > 300 events for frequent signals
    mr = generate_mean_reverting_ohlcv(n_bars=4500, seed=7, bar_minutes=15)
    test_app = FastAPI()
    test_app.include_router(
        create_signal_lab_router(ohlcv_provider=lambda sym, tf, bars: mr)
    )
    client = TestClient(test_app)

    resp = client.get(
        "/api/ml/signal-lab/XAUUSD?tf=M15&horizon=1h&n_permutations=1000&max_paths=300"
    )
    assert resp.status_code == 200
    data = resp.json()

    assert data["symbol"] == "SYNTH_MR"
    assert data["data_source"].startswith("REAL_MT5")
    assert len(data["signals"]) == len(CANONICAL_SIGNAL_NAMES)

    required_keys = {
        "name",
        "oos_hit_rate",
        "q_value",
        "net_expectancy",
        "regime_stability_score",
        "badge",
        "correct_paths",
        "wrong_paths",
        "in_sample",
        "out_of_sample",
    }
    for sig in data["signals"]:
        assert required_keys.issubset(sig.keys())
        assert sig["badge"] in ("PASS", "REJECT")
        assert len(sig["correct_paths"]) + len(sig["wrong_paths"]) <= 300
        assert (
            len(sig["in_sample"]["correct_paths"])
            + len(sig["in_sample"]["wrong_paths"])
            <= 300
        )


def test_main_app_endpoints_offline_and_demo_mode() -> None:
    """Main app must return 503 offline (no fake data) and serve Cosmic Obsidian UI."""
    client = TestClient(app_main.app)

    # Without demo_mode and MT5 offline, strictly returns 503
    r_offline = client.get("/api/ml/signal-lab/XAUUSD?tf=M15")
    assert r_offline.status_code == 503

    # With explicit demo_mode=random_walk, returns 200 and clearly labeled source
    r_demo = client.get("/api/ml/signal-lab/XAUUSD?tf=M15&bars=1200&demo_mode=random_walk")
    assert r_demo.status_code == 200
    payload = r_demo.json()
    assert payload["data_source"] == "SYNTHETIC_DEMO (RANDOM_WALK)"
    assert len(payload["signals"]) == 8

    # UI assets served cleanly (unified Cosmic Obsidian Spatial UI SPA)
    r_ui = client.get("/")
    assert r_ui.status_code == 200
    assert "Cosmic Obsidian Spatial UI" in r_ui.text
    assert '<div id="root"></div>' in r_ui.text

    import re

    m = re.search(r'src="\./(assets/index-[^"]+\.js)"', r_ui.text)
    assert m is not None, "Expected Vite JS bundle reference in index.html"
    r_js = client.get(f"/{m.group(1)}")
    assert r_js.status_code == 200
    assert "Anti-Overfitting Signal Lab" in r_js.text


def test_detect_all_signals_returns_all_canonical_keys() -> None:
    rw = generate_random_walk_ohlcv(n_bars=400, seed=1)
    all_sigs = detect_all_signals(rw)
    assert tuple(all_sigs.keys()) == CANONICAL_SIGNAL_NAMES
    for name, arr in all_sigs.items():
        assert arr.dtype == np.int8
        assert arr.shape == (400,)
