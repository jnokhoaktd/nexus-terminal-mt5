"""Comprehensive pytest suite for nexus-terminal-mt5 ml_engine.

Verifies:
1. Zero data leakage & strict causal M1/H1/H4/D1 alignment + causal HMM Forward filter.
2. Purged K-Fold with Embargo & Purged Walk-Forward Validation boundaries.
3. Triple-Barrier Labeling accuracy (1:3, 1:4, 1:5 R:R, stop-first, vertical barrier)
   and Meta-Labeling / Sample Uniqueness / Fractional Kelly math.
4. ONNX export numerical parity & < 5ms single-bar CPU latency for both LightGBM and CatBoost.
5. Event-driven backtester accounting identity, friction math, regime breakdown,
   and Daily Max-Drawdown Kill-Switch liquidation + next-UTC-day recovery.
6. Pydantic v2 schemas, FastAPI `/api/ml/health` & `/api/ml/predict`, WebSocket
   `/ws/ml/signals/{symbol}/{tf}`, and `websocket_ml_signal_hook` integration.
"""

from __future__ import annotations

import asyncio
import math
import tempfile
from pathlib import Path

import lightgbm as lgb
import numpy as np
import pandas as pd
import pytest
from catboost import CatBoostClassifier
from fastapi.testclient import TestClient
from pydantic import ValidationError

from ml_engine.backtest import (
    BacktestConfig,
    EventDrivenBacktester,
    get_instrument_spec,
)
from ml_engine.data_generator import generate_multi_regime_dataset, resample_ohlcv
from ml_engine.features import (
    REGIME_FEATURE_COLUMNS,
    FeatureConfig,
    MultiTimeframeFeaturePipeline,
)
from ml_engine.inference_service import (
    OHLCVBar,
    inference_service,
    websocket_ml_signal_hook,
)
from ml_engine.train import (
    GaussianHMMRegimeFilter,
    benchmark_onnx_latency,
    export_model_to_onnx,
    verify_onnx_parity,
)
from ml_engine.validation import (
    PurgedKFold,
    PurgedWalkForwardSplit,
    TripleBarrierConfig,
    apply_triple_barrier,
    build_meta_features,
    compute_meta_labels,
    compute_sample_uniqueness_weights,
    kelly_position_fraction,
)


def _make_bars(
    prices: list[tuple[float, float, float, float]],
    start_time: int = 1_735_689_600,
    step_sec: int = 60,
    volume: float = 100.0,
) -> pd.DataFrame:
    rows = []
    for i, (o, h, l, c) in enumerate(prices):
        rows.append(
            {
                "time": start_time + i * step_sec,
                "open": o,
                "high": h,
                "low": l,
                "close": c,
                "volume": volume,
                "ask_vol": volume * 0.55,
                "bid_vol": volume * 0.45,
            }
        )
    return pd.DataFrame(rows)


# ---------------------------------------------------------------------------
# 1. Zero Data Leakage & Strict Multi-Timeframe Causal Alignment
# ---------------------------------------------------------------------------

class TestZeroDataLeakage:
    def test_feature_prefix_truncation_invariance(self):
        mtf = generate_multi_regime_dataset("XAUUSD", n_m1_bars=1200, seed=7)
        df_full = mtf["M1"].drop(columns=["true_regime"])
        pipe = MultiTimeframeFeaturePipeline(FeatureConfig(base_tf="M1"))

        full_feats = pipe.transform(df_full)
        cutoff = 720
        trunc_feats = pipe.transform(df_full.iloc[:cutoff].copy())

        np.testing.assert_allclose(
            full_feats.iloc[:cutoff].to_numpy(),
            trunc_feats.to_numpy(),
            rtol=1e-5,
            atol=1e-5,
            err_msg="Prefix truncation changed historical features (look-ahead leak detected!)",
        )

    def test_adversarial_future_shock_invariance(self):
        mtf = generate_multi_regime_dataset("US100", n_m1_bars=1000, seed=13)
        df_base = mtf["M1"].drop(columns=["true_regime"]).copy()
        df_shock = df_base.copy()
        cutoff = 600
        # Inject massive 100x future spike and 1000x volume burst after cutoff
        for col in ("open", "high", "low", "close"):
            df_shock.loc[cutoff:, col] = df_shock.loc[cutoff:, col] * 100.0
        df_shock.loc[cutoff:, "volume"] = df_shock.loc[cutoff:, "volume"] * 1000.0
        df_shock.loc[cutoff:, "ask_vol"] = df_shock.loc[cutoff:, "ask_vol"] * 1000.0

        pipe = MultiTimeframeFeaturePipeline(FeatureConfig(base_tf="M1"))
        f_base = pipe.transform(df_base)
        f_shock = pipe.transform(df_shock)

        np.testing.assert_allclose(
            f_base.iloc[:cutoff].to_numpy(),
            f_shock.iloc[:cutoff].to_numpy(),
            rtol=0.0,
            atol=1e-11,
            err_msg="Future 100x price shock leaked into causal prefix features!",
        )

    def test_unclosed_htf_bars_strictly_excluded(self):
        mtf = generate_multi_regime_dataset("XAUUSD", n_m1_bars=600, seed=21)
        df_m1 = mtf["M1"].drop(columns=["true_regime"]).copy()
        pipe = MultiTimeframeFeaturePipeline(FeatureConfig(base_tf="M1"))

        # Test at bar 179 (time = start + 179*60 -> decision_time = start + 180*60 = exact 3rd H1 close)
        # Bar 178 closes at start + 179*60 -> only first 2 H1 bars closed, NOT the 3rd H1 bar!
        f_clean = pipe.transform(mtf)
        mtf_shock = {k: v.copy() for k, v in mtf.items()}
        # Corrupt the 3rd H1 bar (index 2, covers minutes 120..179, closes at min 180)
        for col in ("open", "high", "low", "close"):
            mtf_shock["H1"].loc[2, col] = mtf_shock["H1"].loc[2, col] * 50.0
        # Corrupt the 1st H4 bar (index 0, closes at min 240)
        for col in ("open", "high", "low", "close"):
            mtf_shock["H4"].loc[0, col] = mtf_shock["H4"].loc[0, col] * 50.0

        f_shock = pipe.transform(mtf_shock)
        h1_cols = [c for c in f_clean.columns if c.startswith("h1_")]
        h4_cols = [c for c in f_clean.columns if c.startswith("h4_")]

        # Before H1 bar 2 closes (bar indices 0..178), H1 features MUST be identical
        np.testing.assert_allclose(
            f_clean.loc[:178, h1_cols].to_numpy(),
            f_shock.loc[:178, h1_cols].to_numpy(),
            atol=1e-12,
        )
        # At bar 179 (decision_time == H1 bar 2 close), H1 bar 2 IS now observable
        assert not np.allclose(
            f_clean.loc[179, h1_cols].to_numpy(),
            f_shock.loc[179, h1_cols].to_numpy(),
        )
        # Before H4 bar 0 closes (bar indices 0..238), H4 features MUST be identical
        np.testing.assert_allclose(
            f_clean.loc[:238, h4_cols].to_numpy(),
            f_shock.loc[:238, h4_cols].to_numpy(),
            atol=1e-12,
        )

    def test_causal_shift_delays_features_by_exact_bar(self):
        mtf = generate_multi_regime_dataset("BTCUSDT", n_m1_bars=300, seed=5)
        f0 = MultiTimeframeFeaturePipeline(FeatureConfig(causal_shift=0)).transform(mtf)
        f1 = MultiTimeframeFeaturePipeline(FeatureConfig(causal_shift=1)).transform(mtf)
        np.testing.assert_allclose(f1.iloc[1:].to_numpy(), f0.iloc[:-1].to_numpy(), atol=1e-12)
        assert np.all(f1.iloc[0].to_numpy() == 0.0)

    def test_causal_hmm_forward_filter_prefix_invariance(self):
        mtf = generate_multi_regime_dataset("XAUUSD", n_m1_bars=900, seed=3)
        feats = MultiTimeframeFeaturePipeline().transform(mtf)
        x_reg = feats[REGIME_FEATURE_COLUMNS].to_numpy(dtype=np.float32)

        hmm = GaussianHMMRegimeFilter(n_components=4, min_covar=1e-2, n_iter=30, random_state=42)
        hmm.fit(x_reg[:400])

        full_p = hmm.filter_proba_causal(x_reg)
        cutoff = 650
        trunc_p = hmm.filter_proba_causal(x_reg[:cutoff])
        np.testing.assert_allclose(full_p[:cutoff], trunc_p, atol=1e-6)

        # Online step_proba must match batch forward recursion
        alpha = None
        for t in range(30):
            alpha = hmm.step_proba(x_reg[t], prev_alpha=alpha)
            np.testing.assert_allclose(alpha, full_p[t], atol=1e-5)


# ---------------------------------------------------------------------------
# 2. Triple-Barrier, Meta-Labeling & Purged Validation
# ---------------------------------------------------------------------------

class TestLabelingAndPurgedValidation:
    @pytest.mark.parametrize("rr", [3.0, 4.0, 5.0])
    def test_triple_barrier_asymmetric_long_and_short_wins(self, rr: float):
        # ATR = 1.0, sl_atr_mult = 1.0 -> entry=100, Long TP=100+rr, SL=99
        prices_long = [
            (100.0, 100.5, 99.5, 100.0),  # bar 0 signal
            (100.0, 100.8, 99.6, 100.5),  # bar 1 entry=100.0
            (100.5, 100.0 + rr + 0.1, 100.1, 100.0 + rr),  # bar 2 hits TP
            (100.0 + rr, 100.0 + rr + 1.0, 99.0, 100.0),
        ]
        df_long = _make_bars(prices_long)
        atr = np.full(len(df_long), 1.0)
        tb_l = apply_triple_barrier(df_long, atr, TripleBarrierConfig(rr_ratio=rr, sl_atr_mult=1.0, max_holding_bars=5))
        row0 = tb_l[tb_l["t0_idx"] == 0].iloc[0]
        assert row0["label"] == 1
        assert row0["barrier"] == "tp_long"
        assert row0["t1_idx"] == 2
        assert row0["realized_r"] == pytest.approx(rr)

        # Mirror Short win
        prices_short = [
            (100.0, 100.5, 99.5, 100.0),
            (100.0, 100.4, 99.2, 99.5),
            (99.5, 99.9, 100.0 - rr - 0.1, 100.0 - rr),
            (100.0 - rr, 101.0, 100.0 - rr - 1.0, 100.0),
        ]
        df_short = _make_bars(prices_short)
        tb_s = apply_triple_barrier(df_short, atr, TripleBarrierConfig(rr_ratio=rr, sl_atr_mult=1.0, max_holding_bars=5))
        row0_s = tb_s[tb_s["t0_idx"] == 0].iloc[0]
        assert row0_s["label"] == -1
        assert row0_s["barrier"] == "tp_short"
        assert row0_s["t1_idx"] == 2
        assert row0_s["realized_r"] == pytest.approx(rr)

    def test_triple_barrier_stop_first_conservative_and_vertical(self):
        # Single bar hits BOTH SL (99.0) and TP (103.0) -> conservative SL-first stops out Long AND Short!
        prices_whipsaw = [
            (100.0, 100.2, 99.8, 100.0),
            (100.0, 105.0, 95.0, 100.0),  # violates both SLs
            (100.0, 100.2, 99.8, 100.0),
        ]
        df_w = _make_bars(prices_whipsaw)
        atr = np.full(len(df_w), 1.0)
        tb_w = apply_triple_barrier(df_w, atr, TripleBarrierConfig(rr_ratio=3.0, sl_atr_mult=1.0, max_holding_bars=5))
        r0 = tb_w[tb_w["t0_idx"] == 0].iloc[0]
        assert r0["label"] == 0
        assert r0["barrier"] == "sl"

        # Directional check: Long stop-first returns -1.0 R
        tb_dir = apply_triple_barrier(
            df_w, atr, TripleBarrierConfig(rr_ratio=3.0, sl_atr_mult=1.0, max_holding_bars=5), side=np.array([1, 0, 0])
        )
        assert tb_dir.iloc[0]["label"] == -1
        assert tb_dir.iloc[0]["realized_r"] == pytest.approx(-1.0)

        # Flat market hits vertical time barrier
        prices_flat = [(100.0, 100.4, 99.6, 100.0) for _ in range(8)]
        df_f = _make_bars(prices_flat)
        atr_f = np.full(len(df_f), 1.0)
        tb_f = apply_triple_barrier(df_f, atr_f, TripleBarrierConfig(rr_ratio=3.0, sl_atr_mult=1.0, max_holding_bars=4))
        rf = tb_f[tb_f["t0_idx"] == 0].iloc[0]
        assert rf["label"] == 0
        assert rf["barrier"] == "vertical"
        assert rf["t1_idx"] == 4

    def test_sample_uniqueness_and_meta_labeling_and_kelly(self):
        # Overlapping intervals should get lower weight than isolated intervals
        t0 = np.array([0, 1, 2, 10])
        t1 = np.array([4, 4, 4, 12])
        w = compute_sample_uniqueness_weights(t0, t1, n_bars=15)
        assert np.mean(w) == pytest.approx(1.0, rel=1e-5)
        assert w[3] > w[1]  # isolated sample has strictly higher uniqueness

        # Kelly math for 1:3 R:R (break-even p* = 0.25)
        assert kelly_position_fraction(0.25, rr_ratio=3.0, kelly_fraction=1.0) == pytest.approx(0.0, abs=1e-9)
        assert kelly_position_fraction(0.15, rr_ratio=3.0, kelly_fraction=1.0) == 0.0
        assert kelly_position_fraction(0.50, rr_ratio=3.0, kelly_fraction=0.25) == pytest.approx(0.25 * (0.5 * 3 - 0.5) / 3)

        # Meta-labels
        prices = [
            (100.0, 100.5, 99.5, 100.0),
            (100.0, 104.0, 99.5, 103.5),  # Long TP wins
            (103.5, 104.0, 99.0, 99.5),   # Long SL loses
            (99.5, 100.0, 99.0, 99.5),
            (99.5, 100.0, 99.0, 99.5),
        ]
        df = _make_bars(prices)
        atr = np.full(len(df), 1.0)
        sides = np.array([1, 1, 0, 0, 0])
        meta_tb = compute_meta_labels(df, atr, primary_side=sides, config=TripleBarrierConfig(rr_ratio=3.0, max_holding_bars=3))
        assert list(meta_tb["meta_label"]) == [1, 0]

        x_meta = build_meta_features(
            np.ones((2, 4), dtype=np.float32),
            np.array([[0.2, 0.3, 0.5], [0.6, 0.2, 0.2]], dtype=np.float32),
            np.array([[0.7, 0.3], [0.1, 0.9]], dtype=np.float32),
        )
        assert x_meta.shape == (2, 4 + 6 + 2)
        assert x_meta.dtype == np.float32

    def test_purged_kfold_and_walk_forward_zero_overlap(self):
        n = 300
        t0 = np.arange(n, dtype=np.int64) * 60
        t1 = t0 + 15 * 60  # 15-bar overlapping label horizon
        X = np.zeros((n, 3), dtype=np.float32)

        pkf = PurgedKFold(n_splits=5, t0=t0, t1=t1, pct_embargo=0.02)
        embargo_bars = int(math.ceil(n * 0.02))
        seen_test = []
        for tr, te in pkf.split(X):
            assert len(np.intersect1d(tr, te)) == 0
            te_t0_min = t0[te].min()
            te_t1_max = t1[te].max()
            te_end = te.max()
            for idx in tr:
                if idx < te.min():
                    assert t1[idx] < te_t0_min, f"Pre-test leak: t1[{idx}]={t1[idx]} >= {te_t0_min}"
                else:
                    assert t0[idx] > te_t1_max, f"Post-test leak: t0[{idx}]={t0[idx]} <= {te_t1_max}"
                    assert idx > te_end + embargo_bars, f"Embargo violated: {idx} <= {te_end + embargo_bars}"
            seen_test.extend(te.tolist())
        assert sorted(seen_test) == list(range(n))

        wf = PurgedWalkForwardSplit(n_splits=4, t0=t0, t1=t1, min_train_frac=0.40, pct_embargo=0.02)
        for tr, te in wf.split(X):
            assert tr.max() < te.min()
            assert t1[tr].max() < t0[te].min()


# ---------------------------------------------------------------------------
# 3. ONNX Export Parity & CPU Latency Benchmark (LightGBM + CatBoost)
# ---------------------------------------------------------------------------

class TestONNXExportAndLatency:
    @pytest.mark.parametrize("model_type", ["lightgbm", "catboost"])
    def test_onnx_parity_and_sub_5ms_cpu_latency(self, model_type: str):
        rng = np.random.default_rng(42)
        X = rng.normal(size=(400, 24)).astype(np.float32)
        y = rng.integers(0, 3, size=400).astype(np.int32)

        if model_type == "lightgbm":
            clf = lgb.LGBMClassifier(
                objective="multiclass", num_class=3, n_estimators=40, num_leaves=15, verbosity=-1, random_state=42
            )
            clf.fit(X, y)
        else:
            clf = CatBoostClassifier(
                loss_function="MultiClass", iterations=40, depth=4, verbose=False, allow_writing_files=False, random_seed=42
            )
            clf.fit(X, y)

        with tempfile.TemporaryDirectory() as tmp:
            out_path = str(Path(tmp) / f"{model_type}.onnx")
            export_model_to_onnx(clf, model_type=model_type, n_features=24, output_path=out_path, n_classes=3)
            parity = verify_onnx_parity(clf, out_path, X[:128], atol=1e-4)
            assert parity["max_abs_err"] < 1e-4
            assert parity["max_row_sum_err"] < 1e-4

            hmm = GaussianHMMRegimeFilter(n_components=4, random_state=42).fit(X[:, :6], y_class=y)
            lat = benchmark_onnx_latency(
                primary_onnx_path=out_path,
                meta_onnx_path=None,
                hmm_filter=hmm,
                n_base_features=19,
                n_regime_features=6,
                n_warmup=50,
                n_iters=500,
            )
            assert lat["onnx_only_p99_ms"] < 5.0
            assert lat["stack_p99_ms"] < 5.0


# ---------------------------------------------------------------------------
# 4. Event-Driven Backtester Math & Daily Max-DD Kill-Switch
# ---------------------------------------------------------------------------

class TestEventDrivenBacktester:
    def test_exact_accounting_identity_and_friction_math(self):
        # Single Long TP trade on XAUUSD with known exact parameters
        start = 1_735_689_600
        rows = [
            {"time": start, "open": 2650.0, "high": 2650.5, "low": 2649.5, "close": 2650.0, "atr": 2.0, "signal": 1, "size_mult": 1.0, "hmm_regime": "BULL_TREND"},
            {"time": start + 60, "open": 2650.0, "high": 2657.0, "low": 2649.5, "close": 2656.5, "atr": 2.0, "signal": 0, "size_mult": 0.0, "hmm_regime": "BULL_TREND"},
            {"time": start + 120, "open": 2656.5, "high": 2657.0, "low": 2656.0, "close": 2656.5, "atr": 2.0, "signal": 0, "size_mult": 0.0, "hmm_regime": "BULL_TREND"},
        ]
        df = pd.DataFrame(rows)
        cfg = BacktestConfig(
            symbol="XAUUSD",
            initial_capital=100_000.0,
            risk_per_trade_pct=1.0,
            max_daily_dd_pct=10.0,
            rr_ratio=3.0,
            sl_atr_mult=1.0,
            max_holding_bars=10,
        )
        bt = EventDrivenBacktester(cfg)
        ts = bt.run(df)
        assert ts.total_trades == 1
        tr = ts.trades[0]
        assert tr.exit_reason == "TP"

        # Exact manual check: risk = $1000, sl_dist = 2.0, contract = 100 -> 5.0 lots
        spec = get_instrument_spec("XAUUSD")
        expected_lots = 5.0
        half_sp = 0.5 * spec.spread_points * spec.point
        slip = spec.slippage_points * spec.point
        expected_entry = 2650.0 + half_sp + slip
        expected_tp = expected_entry + 6.0
        expected_comm = spec.commission_per_lot_rt * expected_lots
        expected_net = (expected_tp - expected_entry) * expected_lots * spec.contract_size - expected_comm

        assert tr.lots == pytest.approx(expected_lots)
        assert tr.entry_price == pytest.approx(expected_entry)
        assert tr.exit_price == pytest.approx(expected_tp)
        assert tr.net_pnl == pytest.approx(expected_net, abs=1e-6)
        assert ts.final_equity - ts.initial_capital == pytest.approx(sum(t.net_pnl for t in ts.trades), abs=1e-2)
        assert "BULL_TREND" in ts.regime_breakdown
        assert ts.regime_breakdown["BULL_TREND"]["trades"] == 1

    def test_friction_monotonicity(self):
        mtf = generate_multi_regime_dataset("US100", n_m1_bars=1200, seed=9)
        df = mtf["M1"].copy()
        df["atr"] = 20.0
        df["signal"] = 0
        df.loc[df.index % 60 == 0, "signal"] = 1
        df["size_mult"] = 1.0
        df["hmm_regime"] = "BULL_TREND"

        ts_zero = EventDrivenBacktester(
            BacktestConfig(
                symbol="US100", spread_points_override=0.0, slippage_points_override=0.0, commission_per_lot_rt_override=0.0
            )
        ).run(df)
        ts_real = EventDrivenBacktester(BacktestConfig(symbol="US100")).run(df)
        assert ts_real.net_profit < ts_zero.net_profit
        assert ts_real.total_spread_cost_usd > 0.0
        assert ts_real.total_commission_usd > 0.0

    def test_daily_max_dd_kill_switch_halts_same_day_and_resumes_next_day(self):
        day0 = 1_735_689_600  # exact UTC midnight
        rows = [
            # Bar 0 triggers Long entry at bar 1 open
            {"time": day0, "open": 2650.0, "high": 2650.5, "low": 2649.5, "close": 2650.0, "atr": 1.0, "signal": 1, "size_mult": 1.0, "hmm_regime": "BULL_TREND"},
            # Bar 1 crashes steeply -> triggers Daily Max-DD Kill-Switch (1.5% limit)
            {"time": day0 + 60, "open": 2650.0, "high": 2650.1, "low": 2640.0, "close": 2641.0, "atr": 1.0, "signal": 1, "size_mult": 1.0, "hmm_regime": "HIGH_VOL_STRESS"},
            # Same day bar 2 -> MUST remain halted (no new entry even though signal == 1)
            {"time": day0 + 120, "open": 2641.0, "high": 2645.0, "low": 2640.5, "close": 2644.0, "atr": 1.0, "signal": 1, "size_mult": 1.0, "hmm_regime": "BULL_TREND"},
            # Next UTC day -> kill-switch resets and resumes trading!
            {"time": day0 + 86400, "open": 2644.0, "high": 2644.5, "low": 2643.5, "close": 2644.0, "atr": 1.0, "signal": 1, "size_mult": 1.0, "hmm_regime": "BULL_TREND"},
            {"time": day0 + 86460, "open": 2644.0, "high": 2648.0, "low": 2643.8, "close": 2647.5, "atr": 1.0, "signal": 0, "size_mult": 0.0, "hmm_regime": "BULL_TREND"},
        ]
        df = pd.DataFrame(rows)
        cfg = BacktestConfig(
            symbol="XAUUSD",
            initial_capital=100_000.0,
            risk_per_trade_pct=1.0,
            max_daily_dd_pct=1.5,
            rr_ratio=3.0,
            sl_atr_mult=1.0,
            max_holding_bars=10,
        )
        ts = EventDrivenBacktester(cfg).run(df)
        assert ts.kill_switch_triggers >= 1
        assert ts.halted_days == 1
        assert ts.trades[0].exit_reason == "DAILY_DD_KILL_SWITCH"
        # No trade opened at bar 2 (day0 + 120); second trade opens on next UTC day (day0 + 86460)
        assert all(tr.entry_time != day0 + 120 for tr in ts.trades)
        assert len(ts.trades) == 2


# ---------------------------------------------------------------------------
# 5. FastAPI & WebSocket Bridge Integration (`main.app`)
# ---------------------------------------------------------------------------

class TestFastAPIAndWebSocketBridge:
    def test_pydantic_ohlcv_validation(self):
        bar = OHLCVBar(time=100, open=10.0, high=11.0, low=9.0, close=10.5, tick_volume=55.0)
        assert bar.volume == 55.0
        with pytest.raises(ValidationError):
            OHLCVBar(time=100, open=10.0, high=8.0, low=9.0, close=9.5)

    def test_api_health_predict_and_websocket_endpoints(self):
        # Ensure artifacts produced by run_pipeline are loaded
        inference_service.load_all()
        import main

        client = TestClient(main.app)
        h_resp = client.get("/api/ml/health")
        assert h_resp.status_code == 200
        h_data = h_resp.json()
        assert h_data["status"] == "ONLINE"
        assert set(["XAUUSD", "US100", "BTCUSDT"]).issubset(set(h_data["loaded_models"]))

        for req_sym, expected_canon in [("XAUUSD", "XAUUSD"), ("NQ", "US100"), ("BTCUSDT", "BTCUSDT")]:
            mtf = generate_multi_regime_dataset(req_sym, n_m1_bars=260, seed=11)
            candles = mtf["M1"].drop(columns=["true_regime"]).tail(200).to_dict(orient="records")
            resp = client.post(
                "/api/ml/predict",
                json={"symbol": req_sym, "tf": "M1", "candles": candles, "cvd": 12.5},
            )
            assert resp.status_code == 200
            body = resp.json()
            assert body["status"] == "OK"
            assert body["canonical_symbol"] == expected_canon
            assert body["action"] in ("BUY", "SELL", "HOLD")
            assert abs((body["prob_short"] + body["prob_neutral"] + body["prob_long"]) - 1.0) < 1e-2
            assert body["regime"] is not None
            assert body["mt5_bridge_payload"]["source"] == "LOCAL_ONNX_CPU"

        # Dedicated WebSocket endpoint test
        mtf_xau = generate_multi_regime_dataset("XAUUSD", n_m1_bars=240, seed=15)
        ws_candles = mtf_xau["M1"].drop(columns=["true_regime"]).tail(180).to_dict(orient="records")
        with client.websocket_connect("/ws/ml/signals/XAUUSD/M1") as ws:
            ws.send_json({"candles": ws_candles, "cvd": 5.0})
            ws_msg = ws.receive_json()
            assert ws_msg["status"] == "OK"
            assert ws_msg["canonical_symbol"] == "XAUUSD"

        # Hook test (used inside main.py /ws/stream/{symbol}/{tf})
        hook_res = asyncio.run(
            websocket_ml_signal_hook(
                symbol="XAUUSD",
                tf="M1",
                candles=ws_candles,
                bar_time=int(ws_candles[-1]["time"]),
            )
        )
        assert hook_res["status"] == "OK"
        assert "mt5_bridge_payload" in hook_res
