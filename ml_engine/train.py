"""Model training, causal Gaussian HMM regime filtering, Optuna tuning, and ONNX export.

Components:
1. ``GaussianHMMRegimeFilter``:
   - Wraps ``hmmlearn.hmm.GaussianHMM`` trained strictly on training-fold regime features.
   - Canonical state ordering so regime IDs carry identical semantics across folds.
   - Strictly CAUSAL log-space Forward Filtering (``filter_proba_causal`` and
     ``step_proba``) — NEVER calls forward-backward ``hmmlearn.predict_proba``
     (which would leak future observations t+1..T).
   - Pure NumPy JSON serialization for zero-overhead live CPU inference.
2. ``ModelTrainer``:
   - Compares ``GaussianHMM_Regime``, ``LightGBM_HMM``, and ``CatBoost_HMM``
     using identical Purged 5-Fold CV splits with embargo and sample uniqueness weights.
   - Tunes hyperparameters with Optuna (TPE sampler).
   - Trains a secondary LightGBM binary Meta-Labeler on Purged OOF primary signals.
3. ONNX Export & Latency Benchmark:
   - Exports both LightGBM (via ``onnxmltools``) and CatBoost (native
     ``save_model(..., format="onnx")`` with ``ZipMap`` stripped so output is a
     pure float32 ``[N, n_classes]`` tensor).
   - Verifies numerical parity against native ``predict_proba`` (target < 1e-4).
   - Benchmarks single-bar CPU inference latency with ``onnxruntime`` (target < 5ms).
"""

from __future__ import annotations

import json
import os
import time
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Literal, Optional

import lightgbm as lgb
import numpy as np
import onnx
import onnxruntime as ort
import optuna
import pandas as pd
from catboost import CatBoostClassifier
from hmmlearn.hmm import GaussianHMM
from onnx import helper as onnx_helper
from onnxmltools import convert_lightgbm
from onnxmltools.convert.common.data_types import FloatTensorType
from scipy.special import logsumexp
from sklearn.metrics import f1_score, log_loss, precision_score, roc_auc_score

from ml_engine.features import REGIME_FEATURE_COLUMNS, FeatureConfig, MultiTimeframeFeaturePipeline
from ml_engine.signal_lab import SignalLab, SignalLabConfig, SignalLabReport
from ml_engine.validation import (
    PurgedKFold,
    PurgedWalkForwardSplit,
    TripleBarrierConfig,
    apply_triple_barrier,
    build_meta_features,
    compute_meta_labels,
    kelly_position_fraction,
)

optuna.logging.set_verbosity(optuna.logging.WARNING)

# Canonical class mapping: -1 (SHORT) -> 0, 0 (NEUTRAL) -> 1, +1 (LONG) -> 2
CLASS_TO_SIDE = np.array([-1, 0, 1], dtype=np.int32)
SIDE_TO_CLASS = {-1: 0, 0: 1, 1: 2}
CLASS_NAMES = ["SHORT", "NEUTRAL", "LONG"]

_EPS = 1e-9
_LOG_2PI = float(np.log(2.0 * np.pi))


def _softmax_rows(logits: np.ndarray) -> np.ndarray:
    shifted = logits - np.max(logits, axis=-1, keepdims=True)
    ex = np.exp(np.clip(shifted, -60.0, 0.0))
    return ex / np.maximum(np.sum(ex, axis=-1, keepdims=True), _EPS)


def _strip_zipmap_and_normalize_io(onnx_path: str, input_name: str = "input") -> str:
    """Strip trailing ZipMap node so ONNX outputs a raw float32 probability tensor."""
    model = onnx.load(onnx_path)
    graph = model.graph

    # Rename single input to canonical name if needed (CatBoost uses 'features')
    if len(graph.input) >= 1 and graph.input[0].name != input_name:
        old_name = graph.input[0].name
        graph.input[0].name = input_name
        for node in graph.node:
            for i, inp in enumerate(node.input):
                if inp == old_name:
                    node.input[i] = input_name

    # Strip ZipMap node if present
    zipmap_nodes = [n for n in graph.node if n.op_type == "ZipMap"]
    if zipmap_nodes:
        zm = zipmap_nodes[0]
        raw_prob_name = zm.input[0]
        zm_out_name = zm.output[0]
        graph.node.remove(zm)

        # Find output shape from TreeEnsembleClassifier classlabels/n_classes or keep dynamic
        n_classes = None
        for node in graph.node:
            if node.op_type == "TreeEnsembleClassifier":
                for attr in node.attribute:
                    if attr.name in ("classlabels_int64s", "classlabels_strings"):
                        n_classes = max(len(attr.ints), len(attr.strings))
                        break

        new_outputs = []
        for out in graph.output:
            if out.name == zm_out_name:
                shape = [None, n_classes] if n_classes else [None, None]
                new_outputs.append(
                    onnx_helper.make_tensor_value_info(
                        "probabilities", onnx.TensorProto.FLOAT, shape
                    )
                )
            else:
                new_outputs.append(out)
        # Rewire producer node output to 'probabilities'
        for node in graph.node:
            for i, o_name in enumerate(node.output):
                if o_name == raw_prob_name:
                    node.output[i] = "probabilities"
        del graph.output[:]
        graph.output.extend(new_outputs)

    # Ensure second output (probabilities) is named 'probabilities'
    if len(graph.output) >= 2 and graph.output[1].name != "probabilities":
        old_prob = graph.output[1].name
        graph.output[1].name = "probabilities"
        for node in graph.node:
            for i, o_name in enumerate(node.output):
                if o_name == old_prob:
                    node.output[i] = "probabilities"

    # Make dynamic batch dimension symbolic to silence ORT shape warnings
    for out in graph.output:
        if out.type.HasField("tensor_type") and out.type.tensor_type.HasField("shape"):
            dims = out.type.tensor_type.shape.dim
            if len(dims) >= 1:
                dims[0].ClearField("dim_value")
                dims[0].dim_param = "batch"

    onnx.save(model, onnx_path)
    return onnx_path


def create_cpu_ort_session(onnx_path: str) -> ort.InferenceSession:
    """Create a low-latency single-threaded CPU ONNX Runtime session."""
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    opts.inter_op_num_threads = 1
    opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    return ort.InferenceSession(onnx_path, sess_options=opts, providers=["CPUExecutionProvider"])


def export_model_to_onnx(
    model: Any,
    model_type: Literal["lightgbm", "catboost"],
    n_features: int,
    output_path: str,
    n_classes: int = 3,
) -> str:
    """Export LightGBM or CatBoost classifier to ONNX returning float32 probabilities."""
    out_file = Path(output_path)
    out_file.parent.mkdir(parents=True, exist_ok=True)
    opset = min(15, onnx.defs.onnx_opset_version())

    if model_type == "lightgbm":
        booster = model.booster_ if hasattr(model, "booster_") else model
        onx = convert_lightgbm(
            booster,
            initial_types=[("input", FloatTensorType([None, n_features]))],
            target_opset=opset,
            zipmap=False,
        )
        onnx.save(onx, str(out_file))
        _strip_zipmap_and_normalize_io(str(out_file), input_name="input")
    elif model_type == "catboost":
        model.save_model(str(out_file), format="onnx")
        _strip_zipmap_and_normalize_io(str(out_file), input_name="input")
    else:
        raise ValueError(f"Unsupported model_type for ONNX export: {model_type}")

    # Validate graph integrity
    sess = create_cpu_ort_session(str(out_file))
    dummy = np.zeros((1, n_features), dtype=np.float32)
    probs = sess.run(["probabilities"], {"input": dummy})[0]
    if probs.shape != (1, n_classes):
        raise ValueError(
            f"Unexpected ONNX output shape {probs.shape}, expected (1, {n_classes})"
        )
    return str(out_file)


def verify_onnx_parity(
    native_model: Any,
    onnx_path: str,
    X_val: np.ndarray,
    atol: float = 1e-4,
) -> dict[str, float]:
    """Compare native ``predict_proba`` against ``onnxruntime`` CPU outputs."""
    x_f32 = np.asarray(X_val, dtype=np.float32)
    native_probs = np.asarray(native_model.predict_proba(x_f32), dtype=np.float32)
    sess = create_cpu_ort_session(onnx_path)
    onnx_probs = np.asarray(
        sess.run(["probabilities"], {"input": x_f32})[0], dtype=np.float32
    )
    abs_err = np.abs(native_probs - onnx_probs)
    max_err = float(np.max(abs_err))
    mean_err = float(np.mean(abs_err))
    row_sum_err = float(np.max(np.abs(onnx_probs.sum(axis=1) - 1.0)))
    if max_err > atol:
        raise AssertionError(
            f"ONNX parity failure: max_abs_err={max_err:.6e} > atol={atol:.6e}"
        )
    return {
        "max_abs_err": max_err,
        "mean_abs_err": mean_err,
        "max_row_sum_err": row_sum_err,
    }


# ---------------------------------------------------------------------------
# Strictly Causal Gaussian HMM Regime Filter
# ---------------------------------------------------------------------------

class GaussianHMMRegimeFilter:
    """Diagonal-covariance Gaussian HMM with strictly causal Forward Filtering.

    After fitting on training-fold regime features, hidden states are ordered
    canonically by volatility and return drift:
    - 3 states: ``[LOW_VOL_RANGE, BULL_TREND, BEAR_TREND]``
    - 4 states: ``[LOW_VOL_RANGE, BULL_TREND, BEAR_TREND, HIGH_VOL_STRESS]``

    Inference uses ONLY the causal Forward recursion (alpha_t = P(S_t | X_{1:t})),
    completely eliminating the look-ahead bias present in ``hmmlearn.predict_proba``
    (which performs Forward-Backward smoothing using X_{t+1:T}).
    """

    def __init__(
        self,
        n_components: int = 4,
        min_covar: float = 1e-2,
        n_iter: int = 100,
        temperature: float = 1.0,
        random_state: int = 42,
    ) -> None:
        self.n_components = int(n_components)
        self.min_covar = float(min_covar)
        self.n_iter = int(n_iter)
        self.temperature = float(max(0.25, temperature))
        self.random_state = int(random_state)

        self.scaler_mean_: np.ndarray = np.empty(0, dtype=np.float64)
        self.scaler_std_: np.ndarray = np.empty(0, dtype=np.float64)
        self.startprob_: np.ndarray = np.empty(0, dtype=np.float64)
        self.transmat_: np.ndarray = np.empty((0, 0), dtype=np.float64)
        self.means_: np.ndarray = np.empty((0, 0), dtype=np.float64)
        self.covars_: np.ndarray = np.empty((0, 0), dtype=np.float64)
        self.regime_names_: list[str] = []
        self.state_class_probs_: np.ndarray = np.empty((0, 3), dtype=np.float64)
        self.tradeable_regimes_: list[int] = []
        self.is_fitted_: bool = False

    def _standardize(self, X: np.ndarray) -> np.ndarray:
        x = np.asarray(X, dtype=np.float64)
        return np.clip((x - self.scaler_mean_) / self.scaler_std_, -8.0, 8.0)

    def fit(
        self,
        X_regime: np.ndarray,
        y_class: Optional[np.ndarray] = None,
        sample_weight: Optional[np.ndarray] = None,
    ) -> "GaussianHMMRegimeFilter":
        x = np.asarray(X_regime, dtype=np.float64)
        self.scaler_mean_ = np.mean(x, axis=0)
        std = np.std(x, axis=0)
        self.scaler_std_ = np.where(std > 1e-8, std, 1.0)
        xs = self._standardize(x)

        # Subsample evenly if huge so HMM EM runs fast & robustly on CPU
        max_fit = 12_000
        if len(xs) > max_fit:
            xs_fit = xs[-max_fit:]
        else:
            xs_fit = xs

        hmm = GaussianHMM(
            n_components=self.n_components,
            covariance_type="diag",
            min_covar=self.min_covar,
            n_iter=self.n_iter,
            tol=1e-3,
            random_state=self.random_state,
        )
        hmm.fit(xs_fit)

        raw_means = np.asarray(hmm.means_, dtype=np.float64)
        raw_covars = np.asarray(hmm._covars_, dtype=np.float64)
        if raw_covars.ndim == 3:
            raw_covars = np.diagonal(raw_covars, axis1=1, axis2=2)
        raw_covars = np.maximum(raw_covars, self.min_covar)
        raw_start = np.maximum(np.asarray(hmm.startprob_, dtype=np.float64), 1e-6)
        raw_start /= raw_start.sum()
        raw_trans = np.maximum(np.asarray(hmm.transmat_, dtype=np.float64), 1e-6)
        raw_trans /= raw_trans.sum(axis=1, keepdims=True)

        # Canonical state ordering using col 0 = drift/return, cols 1..2 = volatility
        vol_score = np.mean(raw_means[:, 1:min(3, raw_means.shape[1])], axis=1) if raw_means.shape[1] >= 2 else np.zeros(self.n_components)
        drift_score = raw_means[:, 0]

        remaining = list(range(self.n_components))
        order: list[int] = []
        if self.n_components == 4:
            # Lowest vol -> 0 (LOW_VOL_RANGE)
            low_vol = min(remaining, key=lambda s: vol_score[s])
            order.append(low_vol)
            remaining.remove(low_vol)
            # Highest vol -> save for 3 (HIGH_VOL_STRESS)
            high_vol = max(remaining, key=lambda s: vol_score[s])
            remaining.remove(high_vol)
            # Remaining two: higher drift -> BULL_TREND, lower drift -> BEAR_TREND
            remaining.sort(key=lambda s: drift_score[s], reverse=True)
            order.extend(remaining)
            order.append(high_vol)
            self.regime_names_ = ["LOW_VOL_RANGE", "BULL_TREND", "BEAR_TREND", "HIGH_VOL_STRESS"]
            self.tradeable_regimes_ = [1, 2, 0]
        else:
            low_vol = min(remaining, key=lambda s: vol_score[s])
            order.append(low_vol)
            remaining.remove(low_vol)
            remaining.sort(key=lambda s: drift_score[s], reverse=True)
            order.extend(remaining)
            self.regime_names_ = ["LOW_VOL_RANGE", "BULL_TREND", "BEAR_TREND"][: self.n_components]
            if len(self.regime_names_) < self.n_components:
                self.regime_names_.extend([f"REGIME_{i}" for i in range(len(self.regime_names_), self.n_components)])
            self.tradeable_regimes_ = list(range(self.n_components))

        perm = np.array(order, dtype=np.int64)
        self.startprob_ = raw_start[perm]
        self.transmat_ = raw_trans[np.ix_(perm, perm)]
        self.means_ = raw_means[perm]
        self.covars_ = raw_covars[perm]
        self.is_fitted_ = True

        # Learn empirical P(Y=c | S=k) strictly on training fold via causal filtering
        if y_class is not None:
            gamma = self.filter_proba_causal(x)
            y_arr = np.asarray(y_class, dtype=np.int32)
            w = np.ones(len(y_arr), dtype=np.float64) if sample_weight is None else np.asarray(sample_weight, dtype=np.float64)
            counts = np.full((self.n_components, 3), 1.0, dtype=np.float64)  # Laplace smoothing
            for c in (0, 1, 2):
                mask = (y_arr == c).astype(np.float64) * w
                counts[:, c] += gamma.T @ mask
            self.state_class_probs_ = counts / counts.sum(axis=1, keepdims=True)
        else:
            self.state_class_probs_ = np.full((self.n_components, 3), 1.0 / 3.0, dtype=np.float64)

        return self

    def _log_emission(self, xs: np.ndarray) -> np.ndarray:
        """Compute diagonal Gaussian log-likelihood log p(x_t | S_t = k)."""
        d = xs.shape[1]
        log_det = np.sum(np.log(self.covars_), axis=1)  # (K,)
        const = -0.5 * (d * _LOG_2PI + log_det)  # (K,)
        diff = xs[:, None, :] - self.means_[None, :, :]  # (T, K, D)
        quad = -0.5 * np.sum((diff * diff) / self.covars_[None, :, :], axis=2)  # (T, K)
        return (const[None, :] + quad) / self.temperature

    def filter_proba_causal(self, X_regime: np.ndarray) -> np.ndarray:
        """Strictly causal Forward Filter: returns ``P(S_t | X_{0:t})`` for each bar ``t``."""
        if not self.is_fitted_:
            raise RuntimeError("GaussianHMMRegimeFilter must be fitted before filtering.")
        xs = self._standardize(X_regime)
        t_len = xs.shape[0]
        if t_len == 0:
            return np.empty((0, self.n_components), dtype=np.float32)

        log_emit = self._log_emission(xs)
        log_start = np.log(np.maximum(self.startprob_, 1e-12))
        log_trans = np.log(np.maximum(self.transmat_, 1e-12))

        probs = np.empty((t_len, self.n_components), dtype=np.float64)
        log_alpha = log_start + log_emit[0]
        log_alpha -= logsumexp(log_alpha)
        probs[0] = np.exp(log_alpha)

        for t in range(1, t_len):
            pred = logsumexp(log_alpha[:, None] + log_trans, axis=0)
            log_alpha = pred + log_emit[t]
            log_alpha -= logsumexp(log_alpha)
            probs[t] = np.exp(log_alpha)

        return probs.astype(np.float32)

    def step_proba(
        self,
        x_t: np.ndarray,
        prev_alpha: Optional[np.ndarray] = None,
    ) -> np.ndarray:
        """Single-bar O(K^2 * D) causal Forward update for real-time CPU inference."""
        if not self.is_fitted_:
            raise RuntimeError("GaussianHMMRegimeFilter must be fitted before step_proba.")
        x1 = np.asarray(x_t, dtype=np.float64).reshape(1, -1)
        xs = self._standardize(x1)[0]
        log_det = np.sum(np.log(self.covars_), axis=1)
        diff = xs[None, :] - self.means_
        log_emit = (-0.5 * (xs.shape[0] * _LOG_2PI + log_det + np.sum(diff * diff / self.covars_, axis=1))) / self.temperature

        if prev_alpha is None:
            log_prior = np.log(np.maximum(self.startprob_, 1e-12))
        else:
            p = np.maximum(np.asarray(prev_alpha, dtype=np.float64), 1e-12)
            p /= p.sum()
            log_prior = np.log(np.maximum(p @ self.transmat_, 1e-12))

        log_alpha = log_prior + log_emit
        log_alpha -= logsumexp(log_alpha)
        return np.exp(log_alpha).astype(np.float32)

    def build_regime_features(self, X_regime: np.ndarray) -> np.ndarray:
        """Return causal ``[hmm_p0, ..., hmm_p{K-1}, hmm_entropy]`` in float32."""
        probs = self.filter_proba_causal(X_regime)
        p_clip = np.clip(probs, 1e-7, 1.0)
        ent = -np.sum(p_clip * np.log(p_clip), axis=1, keepdims=True) / np.float32(
            np.log(max(2, self.n_components))
        )
        return np.hstack([probs, ent.astype(np.float32)]).astype(np.float32)

    def predict_directional_proba(self, X_regime: np.ndarray) -> np.ndarray:
        """Predict 3-class probabilities ``[P(SHORT), P(NEUTRAL), P(LONG)]`` causally."""
        gamma = self.filter_proba_causal(X_regime).astype(np.float64)
        p = gamma @ self.state_class_probs_
        p = np.maximum(p, 1e-7)
        p /= p.sum(axis=1, keepdims=True)
        return p.astype(np.float32)

    def to_dict(self) -> dict[str, Any]:
        return {
            "n_components": self.n_components,
            "min_covar": self.min_covar,
            "temperature": self.temperature,
            "scaler_mean": self.scaler_mean_.tolist(),
            "scaler_std": self.scaler_std_.tolist(),
            "startprob": self.startprob_.tolist(),
            "transmat": self.transmat_.tolist(),
            "means": self.means_.tolist(),
            "covars": self.covars_.tolist(),
            "regime_names": self.regime_names_,
            "state_class_probs": self.state_class_probs_.tolist(),
            "tradeable_regimes": self.tradeable_regimes_,
        }

    def save_json(self, path: str) -> str:
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(self.to_dict(), f, indent=2)
        return path

    @classmethod
    def load_json(cls, path: str) -> "GaussianHMMRegimeFilter":
        with open(path, "r", encoding="utf-8") as f:
            d = json.load(f)
        obj = cls(
            n_components=d["n_components"],
            min_covar=d.get("min_covar", 1e-2),
            temperature=d.get("temperature", 1.0),
        )
        obj.scaler_mean_ = np.asarray(d["scaler_mean"], dtype=np.float64)
        obj.scaler_std_ = np.asarray(d["scaler_std"], dtype=np.float64)
        obj.startprob_ = np.asarray(d["startprob"], dtype=np.float64)
        obj.transmat_ = np.asarray(d["transmat"], dtype=np.float64)
        obj.means_ = np.asarray(d["means"], dtype=np.float64)
        obj.covars_ = np.asarray(d["covars"], dtype=np.float64)
        obj.regime_names_ = list(d["regime_names"])
        obj.state_class_probs_ = np.asarray(d["state_class_probs"], dtype=np.float64)
        obj.tradeable_regimes_ = list(d.get("tradeable_regimes", list(range(obj.n_components))))
        obj.is_fitted_ = True
        return obj


# ---------------------------------------------------------------------------
# Evaluation helpers
# ---------------------------------------------------------------------------

def evaluate_multiclass_predictions(
    y_true: np.ndarray,
    proba: np.ndarray,
    rr_ratio: float = 3.0,
    signal_thresh: float = 0.0,
) -> dict[str, float]:
    """Compute honest multi-class CV metrics including directional expected R."""
    p = np.clip(np.asarray(proba, dtype=np.float64), 1e-7, 1.0 - 1e-7)
    p /= p.sum(axis=1, keepdims=True)
    y = np.asarray(y_true, dtype=np.int32)
    preds = np.argmax(p, axis=1)

    ll = float(log_loss(y, p, labels=[0, 1, 2]))
    try:
        auc = float(roc_auc_score(y, p, multi_class="ovr", average="macro", labels=[0, 1, 2]))
    except ValueError:
        auc = 0.5
    macro_f1 = float(f1_score(y, preds, average="macro", zero_division=0))

    # Asymmetric directional precision & expected R-multiple on non-neutral signals
    if signal_thresh > 0.0:
        dir_prob = np.maximum(p[:, 0], p[:, 2])
        active = dir_prob >= signal_thresh
        dir_side = np.where(p[:, 2] >= p[:, 0], 2, 0)
    else:
        active = preds != 1
        dir_side = preds

    n_sig = int(np.sum(active))
    if n_sig > 0:
        hits = y[active] == dir_side[active]
        dir_prec = float(np.mean(hits))
        exp_r = float(np.mean(np.where(hits, rr_ratio, -1.0)))
    else:
        dir_prec = 0.0
        exp_r = 0.0

    # Break-even precision for 1:rr is 1 / (1 + rr)
    return {
        "log_loss": round(ll, 5),
        "roc_auc_ovr": round(auc, 5),
        "macro_f1": round(macro_f1, 5),
        "directional_signals": n_sig,
        "directional_precision": round(dir_prec, 5),
        "expected_r_per_signal": round(exp_r, 5),
        "accuracy": round(float(np.mean(preds == y)), 5),
    }


def benchmark_onnx_latency(
    primary_onnx_path: str,
    meta_onnx_path: Optional[str],
    hmm_filter: GaussianHMMRegimeFilter,
    n_base_features: int,
    n_regime_features: int,
    n_warmup: int = 200,
    n_iters: int = 2000,
    pipeline: Optional[MultiTimeframeFeaturePipeline] = None,
    tail_data: Optional[dict[str, pd.DataFrame]] = None,
) -> dict[str, Any]:
    """Benchmark single-bar CPU inference latency (HMM step + ONNX Primary + Meta)."""
    prim_sess = create_cpu_ort_session(primary_onnx_path)
    meta_sess = create_cpu_ort_session(meta_onnx_path) if meta_onnx_path else None

    rng = np.random.default_rng(7)
    x_reg = rng.normal(size=(n_regime_features,)).astype(np.float32)
    x_base = rng.normal(size=(1, n_base_features)).astype(np.float32)

    hmm_n = hmm_filter.n_components + 1
    prev_alpha = np.full(hmm_filter.n_components, 1.0 / hmm_filter.n_components, dtype=np.float32)

    def _run_model_once() -> None:
        alpha = hmm_filter.step_proba(x_reg, prev_alpha)
        p_clip = np.clip(alpha, 1e-7, 1.0)
        ent = -np.sum(p_clip * np.log(p_clip)) / np.float32(np.log(max(2, hmm_filter.n_components)))
        hmm_vec = np.append(alpha, np.float32(ent)).reshape(1, hmm_n)
        x_prim = np.hstack([x_base, hmm_vec]).astype(np.float32)
        p_prim = prim_sess.run(["probabilities"], {"input": x_prim})[0]
        if meta_sess is not None:
            x_meta = build_meta_features(x_base, p_prim, alpha.reshape(1, -1))
            _ = meta_sess.run(["probabilities"], {"input": x_meta})[0]

    for _ in range(n_warmup):
        _run_model_once()

    lat_ms = np.empty(n_iters, dtype=np.float64)
    for i in range(n_iters):
        t0 = time.perf_counter_ns()
        _run_model_once()
        lat_ms[i] = (time.perf_counter_ns() - t0) * 1e-6

    # Also measure standalone raw ONNX primary session latency
    x_prim_only = np.zeros((1, n_base_features + hmm_n), dtype=np.float32)
    for _ in range(n_warmup):
        prim_sess.run(["probabilities"], {"input": x_prim_only})
    raw_ms = np.empty(n_iters, dtype=np.float64)
    for i in range(n_iters):
        t0 = time.perf_counter_ns()
        prim_sess.run(["probabilities"], {"input": x_prim_only})
        raw_ms[i] = (time.perf_counter_ns() - t0) * 1e-6

    stats: dict[str, Any] = {
        "n_iters": n_iters,
        "onnx_only_mean_ms": round(float(np.mean(raw_ms)), 4),
        "onnx_only_p50_ms": round(float(np.percentile(raw_ms, 50)), 4),
        "onnx_only_p95_ms": round(float(np.percentile(raw_ms, 95)), 4),
        "onnx_only_p99_ms": round(float(np.percentile(raw_ms, 99)), 4),
        "stack_mean_ms": round(float(np.mean(lat_ms)), 4),
        "stack_p50_ms": round(float(np.percentile(lat_ms, 50)), 4),
        "stack_p95_ms": round(float(np.percentile(lat_ms, 95)), 4),
        "stack_p99_ms": round(float(np.percentile(lat_ms, 99)), 4),
        "under_5ms_target": bool(float(np.percentile(lat_ms, 99)) < 5.0),
    }

    if pipeline is not None and tail_data is not None:
        pipe_iters = 100
        for _ in range(10):
            pipeline.transform_last_bar(tail_data, tail_bars=180)
        e2e_ms = np.empty(pipe_iters, dtype=np.float64)
        for i in range(pipe_iters):
            t0 = time.perf_counter_ns()
            row, _, _ = pipeline.transform_last_bar(tail_data, tail_bars=180)
            alpha = hmm_filter.step_proba(x_reg, prev_alpha)
            p_clip = np.clip(alpha, 1e-7, 1.0)
            ent = -np.sum(p_clip * np.log(p_clip)) / np.float32(np.log(max(2, hmm_filter.n_components)))
            hmm_vec = np.append(alpha, np.float32(ent)).reshape(1, hmm_n)
            x_prim = np.hstack([row, hmm_vec]).astype(np.float32)
            p_prim = prim_sess.run(["probabilities"], {"input": x_prim})[0]
            if meta_sess is not None:
                x_meta = build_meta_features(row, p_prim, alpha.reshape(1, -1))
                _ = meta_sess.run(["probabilities"], {"input": x_meta})[0]
            e2e_ms[i] = (time.perf_counter_ns() - t0) * 1e-6
        stats["e2e_tail_mean_ms"] = round(float(np.mean(e2e_ms)), 4)
        stats["e2e_tail_p95_ms"] = round(float(np.percentile(e2e_ms, 95)), 4)

    return stats


# ---------------------------------------------------------------------------
# Optuna Model Trainer & Comparator
# ---------------------------------------------------------------------------

@dataclass
class TrainingConfig:
    symbol: str = "XAUUSD"
    train_frac: float = 0.78
    n_splits: int = 5
    pct_embargo: float = 0.015
    optuna_trials: int = 8
    warmup_bars: int = 180
    sample_stride: int = 3
    rr_ratio: float = 3.0
    sl_atr_mult: float = 1.0
    max_holding_bars: int = 45
    meta_prob_threshold: float = 0.27
    signal_prob_threshold: float = 0.26
    random_state: int = 42
    artifacts_dir: str = "ml_engine/artifacts"
    feature_config: FeatureConfig = field(default_factory=FeatureConfig)
    enable_signal_lab_gate: bool = True
    signal_lab_config: Optional[SignalLabConfig] = None


@dataclass
class TrainingResult:
    symbol: str
    winner_name: str
    winner_type: Literal["lightgbm", "catboost"]
    cv_comparison: dict[str, dict[str, Any]]
    walk_forward_metrics: dict[str, Any]
    meta_metrics: dict[str, Any]
    onnx_parity_primary: dict[str, float]
    onnx_parity_meta: dict[str, float]
    latency_benchmark: dict[str, Any]
    primary_onnx_path: str
    meta_onnx_path: str
    hmm_json_path: str
    metadata_path: str
    oos_start_idx: int
    oos_signals: pd.DataFrame
    hmm_filter: GaussianHMMRegimeFilter
    feature_names: list[str]
    regime_feature_names: list[str]
    approved_signals: list[str] = field(default_factory=list)
    rejected_signals: list[str] = field(default_factory=list)
    signal_lab_report: Optional[SignalLabReport] = None


def select_gated_signal_features(
    df_train: pd.DataFrame,
    feature_config: FeatureConfig,
    signal_lab_config: Optional[SignalLabConfig] = None,
    symbol: str = "UNKNOWN",
) -> tuple[FeatureConfig, SignalLabReport]:
    """Run Signal Lab strictly on the training slice and gate FeatureConfig.

    Only canonical signals passing OOS walk-forward, BH FDR (q < 0.05),
    net-of-cost expectancy > 0, and regime stability are appended to
    ``FeatureConfig.approved_signals``.
    """
    report = SignalLab(signal_lab_config).evaluate(
        df_train,
        symbol=symbol,
        timeframe=feature_config.base_tf,
        data_source="TRAIN_SLICE_GATE",
    )
    gated_cfg = replace(feature_config, approved_signals=tuple(report.approved_signals))
    return gated_cfg, report


class ModelTrainer:
    """End-to-end Purged CV trainer comparing HMM, LightGBM, and CatBoost."""

    def __init__(self, config: Optional[TrainingConfig] = None) -> None:
        self.config = config or TrainingConfig()

    def fit_and_export(
        self,
        mtf_data: dict[str, pd.DataFrame],
    ) -> TrainingResult:
        cfg = self.config
        df_m1 = mtf_data["M1"]
        n_bars = len(df_m1)
        oos_start_bar = int(n_bars * cfg.train_frac)

        # Run Signal Lab anti-overfitting gate strictly BEFORE oos_start_bar (zero leakage)
        gated_feature_cfg = cfg.feature_config
        signal_lab_report: Optional[SignalLabReport] = None
        approved_signals: list[str] = list(cfg.feature_config.approved_signals)
        rejected_signals: list[str] = []
        if cfg.enable_signal_lab_gate and oos_start_bar > 0:
            gated_feature_cfg, signal_lab_report = select_gated_signal_features(
                df_m1.iloc[:oos_start_bar],
                cfg.feature_config,
                signal_lab_config=cfg.signal_lab_config,
                symbol=cfg.symbol,
            )
            approved_signals = list(signal_lab_report.approved_signals)
            rejected_signals = list(signal_lab_report.rejected_signals)

        pipe = MultiTimeframeFeaturePipeline(gated_feature_cfg)
        feat_df, atr = pipe.transform(mtf_data, return_atr=True)
        feature_names = list(feat_df.columns)
        if rejected_signals:
            leaked = sorted(
                set(feature_names).intersection({f"sig_{s}" for s in rejected_signals})
            )
            if leaked:
                raise RuntimeError(
                    f"Signal Lab feature gate violation: rejected signals leaked into training: {leaked}"
                )
        regime_cols = [c for c in REGIME_FEATURE_COLUMNS if c in feat_df.columns]
        reg_idx = [feature_names.index(c) for c in regime_cols]

        tb_cfg = TripleBarrierConfig(
            rr_ratio=cfg.rr_ratio,
            sl_atr_mult=cfg.sl_atr_mult,
            max_holding_bars=cfg.max_holding_bars,
            entry_mode="next_open",
        )
        tb = apply_triple_barrier(df_m1, atr, config=tb_cfg)
        tb = tb[tb["t0_idx"] >= cfg.warmup_bars].reset_index(drop=True)

        # Chronological split into Train+CV window and strictly untouched OOS Holdout
        n_bars = len(df_m1)
        oos_start_bar = int(n_bars * cfg.train_frac)
        tb_train_full = tb[(tb["t0_idx"] < oos_start_bar) & (tb["t1_idx"] < oos_start_bar)].reset_index(drop=True)

        # Stride training samples slightly to reduce extreme serial redundancy while keeping full OOS resolution
        stride = max(1, cfg.sample_stride)
        tb_train = tb_train_full.iloc[::stride].reset_index(drop=True)

        X_all_f32 = feat_df.to_numpy(dtype=np.float32)
        X_reg_all = X_all_f32[:, reg_idx]

        tr_idx = tb_train["t0_idx"].to_numpy(dtype=np.int64)
        X_tr = X_all_f32[tr_idx]
        X_tr_reg = X_reg_all[tr_idx]
        y_tr = tb_train["label"].to_numpy(dtype=np.int32) + 1  # {-1,0,1} -> {0,1,2}
        t0_tr = tb_train["t0"].to_numpy(dtype=np.int64)
        t1_tr = tb_train["t1"].to_numpy(dtype=np.int64)
        w_tr = tb_train["sample_weight"].to_numpy(dtype=np.float32)

        pkf = PurgedKFold(
            n_splits=cfg.n_splits,
            t0=t0_tr,
            t1=t1_tr,
            pct_embargo=cfg.pct_embargo,
        )
        splits = list(pkf.split(X_tr, y_tr))

        # ------------------------------------------------------------------
        # 1. Tune Gaussian HMM Regime Filter (strictly fold-causal)
        # ------------------------------------------------------------------
        def _hmm_objective(trial: optuna.Trial) -> float:
            n_comp = trial.suggest_categorical("n_components", [3, 4])
            min_cov = trial.suggest_float("min_covar", 5e-3, 1e-1, log=True)
            temp = trial.suggest_float("temperature", 0.75, 2.0)
            oof = np.zeros((len(X_tr), 3), dtype=np.float32)
            valid_mask = np.zeros(len(X_tr), dtype=bool)
            for f_tr, f_va in splits:
                hmm = GaussianHMMRegimeFilter(
                    n_components=n_comp,
                    min_covar=min_cov,
                    n_iter=60,
                    temperature=temp,
                    random_state=cfg.random_state,
                )
                hmm.fit(X_tr_reg[f_tr], y_class=y_tr[f_tr], sample_weight=w_tr[f_tr])
                oof[f_va] = hmm.predict_directional_proba(X_tr_reg[f_va])
                valid_mask[f_va] = True
            return float(log_loss(y_tr[valid_mask], oof[valid_mask], labels=[0, 1, 2]))

        hmm_study = optuna.create_study(
            direction="minimize",
            sampler=optuna.samplers.TPESampler(seed=cfg.random_state),
        )
        hmm_study.optimize(_hmm_objective, n_trials=max(3, min(6, cfg.optuna_trials)))
        best_hmm_params = hmm_study.best_params

        # Precompute strictly fold-causal HMM regime features for GBDT CV folds
        hmm_oof_probs = np.zeros((len(X_tr), 3), dtype=np.float32)
        hmm_oof_states = np.zeros((len(X_tr), best_hmm_params["n_components"]), dtype=np.float32)
        fold_hmm_feats: list[tuple[np.ndarray, np.ndarray]] = []
        for f_tr, f_va in splits:
            hmm_f = GaussianHMMRegimeFilter(
                n_components=best_hmm_params["n_components"],
                min_covar=best_hmm_params["min_covar"],
                n_iter=80,
                temperature=best_hmm_params["temperature"],
                random_state=cfg.random_state,
            )
            hmm_f.fit(X_tr_reg[f_tr], y_class=y_tr[f_tr], sample_weight=w_tr[f_tr])
            tr_reg_feat = hmm_f.build_regime_features(X_tr_reg[f_tr])
            va_reg_feat = hmm_f.build_regime_features(X_tr_reg[f_va])
            fold_hmm_feats.append((tr_reg_feat, va_reg_feat))
            hmm_oof_probs[f_va] = hmm_f.predict_directional_proba(X_tr_reg[f_va])
            hmm_oof_states[f_va] = va_reg_feat[:, : best_hmm_params["n_components"]]

        hmm_cv_metrics = evaluate_multiclass_predictions(
            y_tr, hmm_oof_probs, rr_ratio=cfg.rr_ratio, signal_thresh=cfg.signal_prob_threshold
        )

        # ------------------------------------------------------------------
        # 2. Tune LightGBM + Causal HMM Regime Features
        # ------------------------------------------------------------------
        def _lgb_objective(trial: optuna.Trial) -> float:
            params = {
                "objective": "multiclass",
                "num_class": 3,
                "n_estimators": trial.suggest_int("n_estimators", 80, 220),
                "learning_rate": trial.suggest_float("learning_rate", 0.02, 0.12, log=True),
                "num_leaves": trial.suggest_int("num_leaves", 15, 47),
                "max_depth": trial.suggest_int("max_depth", 3, 7),
                "min_child_samples": trial.suggest_int("min_child_samples", 25, 100),
                "subsample": trial.suggest_float("subsample", 0.65, 1.0),
                "colsample_bytree": trial.suggest_float("colsample_bytree", 0.55, 1.0),
                "reg_alpha": trial.suggest_float("reg_alpha", 1e-3, 5.0, log=True),
                "reg_lambda": trial.suggest_float("reg_lambda", 1e-2, 10.0, log=True),
                "random_state": cfg.random_state,
                "n_jobs": -1,
                "verbosity": -1,
            }
            oof = np.zeros((len(X_tr), 3), dtype=np.float32)
            for fold_i, (f_tr, f_va) in enumerate(splits):
                h_tr, h_va = fold_hmm_feats[fold_i]
                xf_tr = np.hstack([X_tr[f_tr], h_tr]).astype(np.float32)
                xf_va = np.hstack([X_tr[f_va], h_va]).astype(np.float32)
                clf = lgb.LGBMClassifier(**params)
                clf.fit(xf_tr, y_tr[f_tr], sample_weight=w_tr[f_tr])
                oof[f_va] = clf.predict_proba(xf_va).astype(np.float32)
            return float(log_loss(y_tr, oof, labels=[0, 1, 2]))

        lgb_study = optuna.create_study(
            direction="minimize",
            sampler=optuna.samplers.TPESampler(seed=cfg.random_state),
        )
        lgb_study.optimize(_lgb_objective, n_trials=cfg.optuna_trials)
        best_lgb_params = {
            **lgb_study.best_params,
            "objective": "multiclass",
            "num_class": 3,
            "random_state": cfg.random_state,
            "n_jobs": -1,
            "verbosity": -1,
        }

        lgb_oof = np.zeros((len(X_tr), 3), dtype=np.float32)
        for fold_i, (f_tr, f_va) in enumerate(splits):
            h_tr, h_va = fold_hmm_feats[fold_i]
            xf_tr = np.hstack([X_tr[f_tr], h_tr]).astype(np.float32)
            xf_va = np.hstack([X_tr[f_va], h_va]).astype(np.float32)
            clf = lgb.LGBMClassifier(**best_lgb_params)
            clf.fit(xf_tr, y_tr[f_tr], sample_weight=w_tr[f_tr])
            lgb_oof[f_va] = clf.predict_proba(xf_va).astype(np.float32)
        lgb_cv_metrics = evaluate_multiclass_predictions(
            y_tr, lgb_oof, rr_ratio=cfg.rr_ratio, signal_thresh=cfg.signal_prob_threshold
        )

        # ------------------------------------------------------------------
        # 3. Tune CatBoost + Causal HMM Regime Features
        # ------------------------------------------------------------------
        def _cb_objective(trial: optuna.Trial) -> float:
            params = {
                "loss_function": "MultiClass",
                "iterations": trial.suggest_int("iterations", 90, 240),
                "learning_rate": trial.suggest_float("learning_rate", 0.025, 0.14, log=True),
                "depth": trial.suggest_int("depth", 4, 6),
                "l2_leaf_reg": trial.suggest_float("l2_leaf_reg", 1.0, 12.0, log=True),
                "random_seed": cfg.random_state,
                "thread_count": -1,
                "verbose": False,
                "allow_writing_files": False,
            }
            oof = np.zeros((len(X_tr), 3), dtype=np.float32)
            for fold_i, (f_tr, f_va) in enumerate(splits):
                h_tr, h_va = fold_hmm_feats[fold_i]
                xf_tr = np.hstack([X_tr[f_tr], h_tr]).astype(np.float32)
                xf_va = np.hstack([X_tr[f_va], h_va]).astype(np.float32)
                clf = CatBoostClassifier(**params)
                clf.fit(xf_tr, y_tr[f_tr], sample_weight=w_tr[f_tr])
                oof[f_va] = clf.predict_proba(xf_va).astype(np.float32)
            return float(log_loss(y_tr, oof, labels=[0, 1, 2]))

        cb_study = optuna.create_study(
            direction="minimize",
            sampler=optuna.samplers.TPESampler(seed=cfg.random_state),
        )
        cb_study.optimize(_cb_objective, n_trials=max(4, cfg.optuna_trials - 2))
        best_cb_params = {
            **cb_study.best_params,
            "loss_function": "MultiClass",
            "random_seed": cfg.random_state,
            "thread_count": -1,
            "verbose": False,
            "allow_writing_files": False,
        }

        cb_oof = np.zeros((len(X_tr), 3), dtype=np.float32)
        for fold_i, (f_tr, f_va) in enumerate(splits):
            h_tr, h_va = fold_hmm_feats[fold_i]
            xf_tr = np.hstack([X_tr[f_tr], h_tr]).astype(np.float32)
            xf_va = np.hstack([X_tr[f_va], h_va]).astype(np.float32)
            clf = CatBoostClassifier(**best_cb_params)
            clf.fit(xf_tr, y_tr[f_tr], sample_weight=w_tr[f_tr])
            cb_oof[f_va] = clf.predict_proba(xf_va).astype(np.float32)
        cb_cv_metrics = evaluate_multiclass_predictions(
            y_tr, cb_oof, rr_ratio=cfg.rr_ratio, signal_thresh=cfg.signal_prob_threshold
        )

        cv_comparison = {
            "GaussianHMM_Regime": {**hmm_cv_metrics, "best_params": best_hmm_params},
            "LightGBM_HMM": {**lgb_cv_metrics, "best_params": best_lgb_params},
            "CatBoost_HMM": {**cb_cv_metrics, "best_params": best_cb_params},
        }

        # Select winning GBDT model (lowest LogLoss, tie-broken by ROC-AUC OVR)
        lgb_score = (lgb_cv_metrics["log_loss"], -lgb_cv_metrics["roc_auc_ovr"])
        cb_score = (cb_cv_metrics["log_loss"], -cb_cv_metrics["roc_auc_ovr"])
        if cb_score < lgb_score:
            winner_name = "CatBoost_HMM"
            winner_type: Literal["lightgbm", "catboost"] = "catboost"
            winner_oof = cb_oof
        else:
            winner_name = "LightGBM_HMM"
            winner_type = "lightgbm"
            winner_oof = lgb_oof

        # ------------------------------------------------------------------
        # 4. Walk-Forward Validation check on winning model family
        # ------------------------------------------------------------------
        wf = PurgedWalkForwardSplit(
            n_splits=4,
            t0=t0_tr,
            t1=t1_tr,
            min_train_frac=0.40,
            pct_embargo=cfg.pct_embargo,
            mode="expanding",
        )
        wf_fold_losses: list[float] = []
        wf_fold_aucs: list[float] = []
        wf_preds_all: list[np.ndarray] = []
        wf_y_all: list[np.ndarray] = []
        for f_tr, f_va in wf.split(X_tr, y_tr):
            hmm_w = GaussianHMMRegimeFilter(
                n_components=best_hmm_params["n_components"],
                min_covar=best_hmm_params["min_covar"],
                n_iter=60,
                temperature=best_hmm_params["temperature"],
                random_state=cfg.random_state,
            )
            hmm_w.fit(X_tr_reg[f_tr], y_class=y_tr[f_tr], sample_weight=w_tr[f_tr])
            xf_tr = np.hstack([X_tr[f_tr], hmm_w.build_regime_features(X_tr_reg[f_tr])]).astype(np.float32)
            xf_va = np.hstack([X_tr[f_va], hmm_w.build_regime_features(X_tr_reg[f_va])]).astype(np.float32)
            if winner_type == "lightgbm":
                wf_clf: Any = lgb.LGBMClassifier(**best_lgb_params)
            else:
                wf_clf = CatBoostClassifier(**best_cb_params)
            wf_clf.fit(xf_tr, y_tr[f_tr], sample_weight=w_tr[f_tr])
            p_va = wf_clf.predict_proba(xf_va).astype(np.float32)
            m_va = evaluate_multiclass_predictions(y_tr[f_va], p_va, rr_ratio=cfg.rr_ratio)
            wf_fold_losses.append(m_va["log_loss"])
            wf_fold_aucs.append(m_va["roc_auc_ovr"])
            wf_preds_all.append(p_va)
            wf_y_all.append(y_tr[f_va])

        wf_concat_m = evaluate_multiclass_predictions(
            np.concatenate(wf_y_all),
            np.vstack(wf_preds_all),
            rr_ratio=cfg.rr_ratio,
            signal_thresh=cfg.signal_prob_threshold,
        )
        walk_forward_metrics = {
            **wf_concat_m,
            "n_folds": len(wf_fold_losses),
            "fold_log_losses": wf_fold_losses,
            "fold_roc_aucs": wf_fold_aucs,
        }

        # ------------------------------------------------------------------
        # 5. Train Meta-Labeler on Purged OOF primary signals
        # ------------------------------------------------------------------
        # Choose active directional side from winning OOF probabilities
        primary_side_full = np.zeros(n_bars, dtype=np.int32)
        dir_long = winner_oof[:, 2]
        dir_short = winner_oof[:, 0]
        max_dir = np.maximum(dir_long, dir_short)
        active_tr = max_dir >= cfg.signal_prob_threshold
        active_sides = np.where(dir_long >= dir_short, 1, -1).astype(np.int32)
        primary_side_full[tr_idx[active_tr]] = active_sides[active_tr]

        meta_tb = compute_meta_labels(df_m1, atr, primary_side=primary_side_full, config=tb_cfg)
        tr_idx_to_pos = {int(b): p for p, b in enumerate(tr_idx)}
        meta_pos = np.array([tr_idx_to_pos[int(b)] for b in meta_tb["t0_idx"].to_numpy()], dtype=np.int64)
        X_meta_tr = build_meta_features(X_tr[meta_pos], winner_oof[meta_pos], hmm_oof_states[meta_pos])
        y_meta_tr = meta_tb["meta_label"].to_numpy(dtype=np.int32)
        w_meta_tr = meta_tb["sample_weight"].to_numpy(dtype=np.float32)

        meta_params = {
            "objective": "binary",
            "n_estimators": 110,
            "learning_rate": 0.04,
            "num_leaves": 15,
            "max_depth": 4,
            "min_child_samples": 20,
            "subsample": 0.80,
            "colsample_bytree": 0.80,
            "reg_alpha": 0.2,
            "reg_lambda": 2.0,
            "random_state": cfg.random_state,
            "n_jobs": -1,
            "verbosity": -1,
        }

        meta_metrics: dict[str, Any] = {"samples": int(len(y_meta_tr))}
        if len(y_meta_tr) >= 60 and len(np.unique(y_meta_tr)) == 2:
            meta_pkf = PurgedKFold(
                n_splits=min(5, cfg.n_splits),
                t0=meta_tb["t0"].to_numpy(dtype=np.int64),
                t1=meta_tb["t1"].to_numpy(dtype=np.int64),
                pct_embargo=cfg.pct_embargo,
            )
            meta_oof = np.zeros(len(y_meta_tr), dtype=np.float32)
            for mf_tr, mf_va in meta_pkf.split(X_meta_tr, y_meta_tr):
                if len(np.unique(y_meta_tr[mf_tr])) < 2:
                    meta_oof[mf_va] = float(np.mean(y_meta_tr[mf_tr]))
                    continue
                m_clf = lgb.LGBMClassifier(**meta_params)
                m_clf.fit(X_meta_tr[mf_tr], y_meta_tr[mf_tr], sample_weight=w_meta_tr[mf_tr])
                meta_oof[mf_va] = m_clf.predict_proba(X_meta_tr[mf_va])[:, 1].astype(np.float32)
            meta_pred_bin = (meta_oof >= cfg.meta_prob_threshold).astype(np.int32)
            meta_metrics.update(
                {
                    "positive_rate": round(float(np.mean(y_meta_tr)), 4),
                    "log_loss": round(float(log_loss(y_meta_tr, np.clip(meta_oof, 1e-6, 1.0 - 1e-6), labels=[0, 1])), 5),
                    "roc_auc": round(float(roc_auc_score(y_meta_tr, meta_oof)), 5),
                    "precision_at_thresh": round(float(precision_score(y_meta_tr, meta_pred_bin, zero_division=0)), 5),
                    "approval_rate": round(float(np.mean(meta_pred_bin)), 4),
                }
            )
            final_meta_clf = lgb.LGBMClassifier(**meta_params)
            final_meta_clf.fit(X_meta_tr, y_meta_tr, sample_weight=w_meta_tr)
        else:
            # Degenerate fallback if too few active signals; guarantee binary classes
            y_fb = np.array([0, 1], dtype=np.int32)
            X_fb = np.vstack([X_meta_tr[:1], X_meta_tr[-1:]]) if len(X_meta_tr) >= 1 else np.zeros((2, X_tr.shape[1] + 6 + best_hmm_params["n_components"]), dtype=np.float32)
            meta_params_fb = {**meta_params, "min_child_samples": 1, "n_estimators": 20}
            final_meta_clf = lgb.LGBMClassifier(**meta_params_fb)
            final_meta_clf.fit(X_fb, y_fb)
            meta_metrics["warning"] = "Insufficient meta-label variance; trained minimal fallback."

        # ------------------------------------------------------------------
        # 6. Refit final HMM + Primary model on full training window
        # ------------------------------------------------------------------
        final_hmm = GaussianHMMRegimeFilter(
            n_components=best_hmm_params["n_components"],
            min_covar=best_hmm_params["min_covar"],
            n_iter=100,
            temperature=best_hmm_params["temperature"],
            random_state=cfg.random_state,
        )
        final_hmm.fit(X_tr_reg, y_class=y_tr, sample_weight=w_tr)
        hmm_tr_full = final_hmm.build_regime_features(X_tr_reg)
        X_prim_final = np.hstack([X_tr, hmm_tr_full]).astype(np.float32)

        if winner_type == "lightgbm":
            final_primary: Any = lgb.LGBMClassifier(**best_lgb_params)
        else:
            final_primary = CatBoostClassifier(**best_cb_params)
        final_primary.fit(X_prim_final, y_tr, sample_weight=w_tr)

        # ------------------------------------------------------------------
        # 7. Export to ONNX & verify numerical parity
        # ------------------------------------------------------------------
        art_dir = Path(cfg.artifacts_dir)
        art_dir.mkdir(parents=True, exist_ok=True)
        sym = cfg.symbol.upper()
        primary_onnx_path = str(art_dir / f"{sym}_primary.onnx")
        meta_onnx_path = str(art_dir / f"{sym}_meta.onnx")
        hmm_json_path = str(art_dir / f"{sym}_hmm.json")
        metadata_path = str(art_dir / f"{sym}_metadata.json")

        export_model_to_onnx(
            final_primary,
            model_type=winner_type,
            n_features=X_prim_final.shape[1],
            output_path=primary_onnx_path,
            n_classes=3,
        )
        export_model_to_onnx(
            final_meta_clf,
            model_type="lightgbm",
            n_features=X_meta_tr.shape[1],
            output_path=meta_onnx_path,
            n_classes=2,
        )
        final_hmm.save_json(hmm_json_path)

        parity_primary = verify_onnx_parity(
            final_primary, primary_onnx_path, X_prim_final[: min(512, len(X_prim_final))], atol=1e-4
        )
        parity_meta = verify_onnx_parity(
            final_meta_clf, meta_onnx_path, X_meta_tr[: min(512, len(X_meta_tr))], atol=1e-4
        )

        # ------------------------------------------------------------------
        # 8. Strictly causal OOS Holdout inference via ONNX Runtime
        # ------------------------------------------------------------------
        prim_sess = create_cpu_ort_session(primary_onnx_path)
        meta_sess = create_cpu_ort_session(meta_onnx_path)

        # Causal HMM forward filter from bar 0 through end of OOS (strictly forward-only)
        hmm_states_all = final_hmm.filter_proba_causal(X_reg_all)
        p_clip_all = np.clip(hmm_states_all, 1e-7, 1.0)
        ent_all = -np.sum(p_clip_all * np.log(p_clip_all), axis=1, keepdims=True) / np.float32(
            np.log(max(2, final_hmm.n_components))
        )
        hmm_feat_oos = np.hstack([hmm_states_all[oos_start_bar:], ent_all[oos_start_bar:].astype(np.float32)])
        X_base_oos = X_all_f32[oos_start_bar:]
        X_prim_oos = np.hstack([X_base_oos, hmm_feat_oos]).astype(np.float32)

        oos_prim_proba = np.asarray(
            prim_sess.run(["probabilities"], {"input": X_prim_oos})[0], dtype=np.float32
        )
        X_meta_oos = build_meta_features(X_base_oos, oos_prim_proba, hmm_states_all[oos_start_bar:])
        oos_meta_proba = np.asarray(
            meta_sess.run(["probabilities"], {"input": X_meta_oos})[0][:, 1], dtype=np.float32
        )

        oos_p_short = oos_prim_proba[:, 0]
        oos_p_neutral = oos_prim_proba[:, 1]
        oos_p_long = oos_prim_proba[:, 2]
        oos_max_dir = np.maximum(oos_p_short, oos_p_long)
        oos_raw_side = np.where(oos_p_long >= oos_p_short, 1, -1).astype(np.int32)
        oos_hmm_state = np.argmax(hmm_states_all[oos_start_bar:], axis=1).astype(np.int32)

        # Gate trade signals by directional edge + Meta-Label approval
        signal_side = np.where(
            (oos_max_dir >= cfg.signal_prob_threshold)
            & (oos_meta_proba >= cfg.meta_prob_threshold),
            oos_raw_side,
            0,
        ).astype(np.int32)

        # Position size scalar combines fractional Kelly with minimum active weight
        size_mult = np.array(
            [
                max(0.35, kelly_position_fraction(float(mp), cfg.rr_ratio, kelly_fraction=0.50, max_fraction=1.0))
                if s != 0
                else 0.0
                for s, mp in zip(signal_side, oos_meta_proba)
            ],
            dtype=np.float32,
        )

        oos_df = df_m1.iloc[oos_start_bar:].reset_index(drop=True)
        oos_signals = pd.DataFrame(
            {
                "time": oos_df["time"].to_numpy(dtype=np.int64),
                "open": oos_df["open"].to_numpy(dtype=np.float64),
                "high": oos_df["high"].to_numpy(dtype=np.float64),
                "low": oos_df["low"].to_numpy(dtype=np.float64),
                "close": oos_df["close"].to_numpy(dtype=np.float64),
                "atr": atr[oos_start_bar:],
                "p_short": oos_p_short,
                "p_neutral": oos_p_neutral,
                "p_long": oos_p_long,
                "meta_prob": oos_meta_proba,
                "signal": signal_side,
                "size_mult": size_mult,
                "hmm_regime": [final_hmm.regime_names_[s] for s in oos_hmm_state],
                "hmm_regime_id": oos_hmm_state,
                "true_regime": oos_df["true_regime"].to_numpy(dtype=np.int32)
                if "true_regime" in oos_df.columns
                else oos_hmm_state,
            }
        )

        # ------------------------------------------------------------------
        # 9. CPU Single-Bar Latency Benchmark
        # ------------------------------------------------------------------
        latency_stats = benchmark_onnx_latency(
            primary_onnx_path=primary_onnx_path,
            meta_onnx_path=meta_onnx_path,
            hmm_filter=final_hmm,
            n_base_features=len(feature_names),
            n_regime_features=len(regime_cols),
            n_warmup=200,
            n_iters=2000,
            pipeline=pipe,
            tail_data=mtf_data,
        )

        # Save metadata bundle consumed by inference_service.py
        metadata = {
            "symbol": sym,
            "winner_name": winner_name,
            "winner_type": winner_type,
            "feature_names": feature_names,
            "regime_feature_names": regime_cols,
            "n_base_features": len(feature_names),
            "n_hmm_features": final_hmm.n_components + 1,
            "n_primary_features": int(X_prim_final.shape[1]),
            "n_meta_features": int(X_meta_tr.shape[1]),
            "rr_ratio": cfg.rr_ratio,
            "sl_atr_mult": cfg.sl_atr_mult,
            "max_holding_bars": cfg.max_holding_bars,
            "signal_prob_threshold": cfg.signal_prob_threshold,
            "meta_prob_threshold": cfg.meta_prob_threshold,
            "feature_config": {
                "base_tf": cfg.feature_config.base_tf,
                "causal_shift": cfg.feature_config.causal_shift,
                "atr_period": cfg.feature_config.atr_period,
                "atr_z_window": cfg.feature_config.atr_z_window,
                "vol_short_window": cfg.feature_config.vol_short_window,
                "vol_long_window": cfg.feature_config.vol_long_window,
                "hurst_window": cfg.feature_config.hurst_window,
                "delta_z_window": cfg.feature_config.delta_z_window,
                "cvd_window": cfg.feature_config.cvd_window,
                "abs_vol_window": cfg.feature_config.abs_vol_window,
                "abs_z_window": cfg.feature_config.abs_z_window,
                "poc_window": cfg.feature_config.poc_window,
                "poc_bins": cfg.feature_config.poc_bins,
                "frac_d": cfg.feature_config.frac_d,
                "frac_max_lags": cfg.feature_config.frac_max_lags,
                "frac_z_window": gated_feature_cfg.frac_z_window,
                "z_clip": gated_feature_cfg.z_clip,
                "approved_signals": list(gated_feature_cfg.approved_signals),
            },
            "signal_lab_gate": {
                "enabled": cfg.enable_signal_lab_gate,
                "approved_signals": approved_signals,
                "rejected_signals": rejected_signals,
            },
            "cv_comparison": cv_comparison,
            "walk_forward_metrics": walk_forward_metrics,
            "meta_metrics": meta_metrics,
            "onnx_parity_primary": parity_primary,
            "onnx_parity_meta": parity_meta,
            "latency_benchmark": latency_stats,
            "oos_bars": int(len(oos_df)),
            "train_bars": int(oos_start_bar),
            "primary_onnx_file": os.path.basename(primary_onnx_path),
            "meta_onnx_file": os.path.basename(meta_onnx_path),
            "hmm_json_file": os.path.basename(hmm_json_path),
        }
        with open(metadata_path, "w", encoding="utf-8") as f:
            json.dump(metadata, f, indent=2)

        return TrainingResult(
            symbol=sym,
            winner_name=winner_name,
            winner_type=winner_type,
            cv_comparison=cv_comparison,
            walk_forward_metrics=walk_forward_metrics,
            meta_metrics=meta_metrics,
            onnx_parity_primary=parity_primary,
            onnx_parity_meta=parity_meta,
            latency_benchmark=latency_stats,
            primary_onnx_path=primary_onnx_path,
            meta_onnx_path=meta_onnx_path,
            hmm_json_path=hmm_json_path,
            metadata_path=metadata_path,
            oos_start_idx=oos_start_bar,
            oos_signals=oos_signals,
            hmm_filter=final_hmm,
            feature_names=feature_names,
            regime_feature_names=regime_cols,
            approved_signals=approved_signals,
            rejected_signals=rejected_signals,
            signal_lab_report=signal_lab_report,
        )
