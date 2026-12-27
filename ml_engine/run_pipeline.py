"""End-to-end training, Purged CV, ONNX export, latency benchmark & backtest runner.

Usage:
    python3 -m ml_engine.run_pipeline
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from ml_engine.backtest import BacktestConfig, EventDrivenBacktester
from ml_engine.data_generator import generate_multi_regime_dataset
from ml_engine.train import ModelTrainer, TrainingConfig

SYMBOLS = [
    ("XAUUSD", 42),
    ("US100", 108),
    ("BTCUSDT", 2026),
]


def run_full_pipeline(
    n_m1_bars: int = 24_000,
    optuna_trials: int = 8,
    rr_ratio: float = 3.0,
    artifacts_dir: str = "ml_engine/artifacts",
) -> dict[str, Any]:
    report: dict[str, Any] = {"symbols": {}}
    art_path = Path(artifacts_dir)
    art_path.mkdir(parents=True, exist_ok=True)

    print("=" * 88)
    print("NEXUS-TERMINAL-MT5 // AI QUANT ENGINE END-TO-END PIPELINE")
    print(f"Bars/symbol: {n_m1_bars:,} M1 | Asymmetric R:R = 1:{rr_ratio:.1f} | Optuna trials = {optuna_trials}")
    print("=" * 88)

    for symbol, seed in SYMBOLS:
        print(f"\n>>> [{symbol}] Generating multi-regime M1/H1/H4/D1 dataset (seed={seed})...")
        mtf = generate_multi_regime_dataset(symbol=symbol, n_m1_bars=n_m1_bars, seed=seed)

        t_cfg = TrainingConfig(
            symbol=symbol,
            optuna_trials=optuna_trials,
            rr_ratio=rr_ratio,
            sl_atr_mult=1.0,
            max_holding_bars=45,
            sample_stride=4,
            artifacts_dir=artifacts_dir,
        )
        trainer = ModelTrainer(t_cfg)
        print(f">>> [{symbol}] Running Purged 5-Fold CV + Optuna (HMM vs LightGBM vs CatBoost) + ONNX export...")
        res = trainer.fit_and_export(mtf)

        print(f"  Winner Model : {res.winner_name} ({res.winner_type})")
        print("  Purged CV Comparison:")
        for m_name, m_vals in res.cv_comparison.items():
            print(
                f"    - {m_name:<20} | LogLoss={m_vals['log_loss']:.4f} | "
                f"AUC={m_vals['roc_auc_ovr']:.4f} | F1={m_vals['macro_f1']:.4f} | "
                f"DirPrec={m_vals['directional_precision']*100:.1f}% | "
                f"ExpR={m_vals['expected_r_per_signal']:+.3f}R"
            )
        wf = res.walk_forward_metrics
        print(
            f"  Walk-Forward ({wf['n_folds']} folds) : LogLoss={wf['log_loss']:.4f} | "
            f"AUC={wf['roc_auc_ovr']:.4f} | DirPrec={wf['directional_precision']*100:.1f}%"
        )
        mm = res.meta_metrics
        print(
            f"  Meta-Labeler         : n={mm.get('samples', 0)} | "
            f"AUC={mm.get('roc_auc', 'n/a')} | Prec@thresh={mm.get('precision_at_thresh', 'n/a')}"
        )
        print(
            f"  ONNX Parity          : primary max_err={res.onnx_parity_primary['max_abs_err']:.2e} | "
            f"meta max_err={res.onnx_parity_meta['max_abs_err']:.2e}"
        )
        lb = res.latency_benchmark
        print(
            f"  CPU Latency (1-bar)  : ONNX p50={lb['onnx_only_p50_ms']:.3f}ms p99={lb['onnx_only_p99_ms']:.3f}ms | "
            f"Stack(HMM+P+M) p50={lb['stack_p50_ms']:.3f}ms p99={lb['stack_p99_ms']:.3f}ms | "
            f"<5ms={lb['under_5ms_target']}"
        )

        # Event-Driven Out-of-Sample Backtest
        bt_cfg = BacktestConfig(
            symbol=symbol,
            initial_capital=100_000.0,
            risk_per_trade_pct=0.50,
            max_daily_dd_pct=3.00,
            rr_ratio=rr_ratio,
            sl_atr_mult=1.0,
            max_holding_bars=45,
        )
        bt = EventDrivenBacktester(bt_cfg)
        tearsheet = bt.run(res.oos_signals)
        ts_dict = tearsheet.summary_dict()

        print(
            f"  OOS Backtest ({len(res.oos_signals):,} M1 bars): Trades={tearsheet.total_trades} | "
            f"WinRate={tearsheet.win_rate_pct:.1f}% | PF={tearsheet.profit_factor:.2f} | "
            f"Sharpe={tearsheet.sharpe_ratio:.2f} | Sortino={tearsheet.sortino_ratio:.2f} | "
            f"MaxDD={tearsheet.max_drawdown_pct:.2f}% | Net=${tearsheet.net_profit:,.2f} | "
            f"ExpR={tearsheet.expectancy_r:+.3f}R | KillSwitch={tearsheet.kill_switch_triggers}"
        )
        print(
            f"  Friction Breakdown   : Spread=${tearsheet.total_spread_cost_usd:,.2f} | "
            f"Slippage=${tearsheet.total_slippage_cost_usd:,.2f} | "
            f"Comm=${tearsheet.total_commission_usd:,.2f}"
        )
        if tearsheet.regime_breakdown:
            print("  Regime Expectancy:")
            for r_name, r_stats in tearsheet.regime_breakdown.items():
                print(
                    f"    - {r_name:<16}: n={r_stats['trades']:>3} | "
                    f"WR={r_stats['win_rate_pct']:5.1f}% | PF={r_stats['profit_factor']:5.2f} | "
                    f"Net=${r_stats['net_profit_usd']:>9,.2f} | ExpR={r_stats['expectancy_r']:+.3f}R"
                )

        report["symbols"][symbol] = {
            "winner_name": res.winner_name,
            "winner_type": res.winner_type,
            "cv_comparison": res.cv_comparison,
            "walk_forward_metrics": res.walk_forward_metrics,
            "meta_metrics": res.meta_metrics,
            "onnx_parity_primary": res.onnx_parity_primary,
            "onnx_parity_meta": res.onnx_parity_meta,
            "latency_benchmark": res.latency_benchmark,
            "backtest_tearsheet": ts_dict,
        }

    report_path = art_path / "benchmark_report.json"
    with open(report_path, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    print(f"\n[DONE] Saved benchmark report to {report_path}")
    return report


if __name__ == "__main__":
    run_full_pipeline()
