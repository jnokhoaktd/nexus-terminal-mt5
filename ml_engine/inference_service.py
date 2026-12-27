"""FastAPI & WebSocket ONNX inference bridge for nexus-terminal-mt5.

Exposes:
- Pydantic v2 contracts (``OHLCVBar``, ``MultiTimeframeBars``, ``MLPredictRequest``,
  ``RegimeState``, ``MLPredictResponse``, ``MLHealthResponse``).
- ``ONNXQuantInferenceService`` loading per-symbol ONNX Runtime CPU sessions
  (``XAUUSD``, ``US100``/``NQ``, ``BTCUSDT``) and causal HMM parameters.
- REST routes: ``POST /api/ml/predict`` and ``GET /api/ml/health``.
- WebSocket route: ``/ws/ml/signals/{symbol}/{tf}``.
- Direct hook ``websocket_ml_signal_hook`` for ``main.py:/ws/stream/{symbol}/{tf}``.
"""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from typing import Any, Literal, Optional

import numpy as np
import pandas as pd
from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from pydantic import AliasChoices, BaseModel, ConfigDict, Field, field_validator, model_validator

from ml_engine.backtest import get_instrument_spec
from ml_engine.features import FeatureConfig, MultiTimeframeFeaturePipeline
from ml_engine.mt5_compat import canonicalize_symbol, mt5
from ml_engine.train import GaussianHMMRegimeFilter, create_cpu_ort_session
from ml_engine.validation import build_meta_features, kelly_position_fraction

DEFAULT_ARTIFACTS_DIR = Path(__file__).resolve().parent / "artifacts"


# ---------------------------------------------------------------------------
# Pydantic v2 Contracts
# ---------------------------------------------------------------------------

class OHLCVBar(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    time: int = Field(..., ge=0, description="Bar open timestamp in UTC epoch seconds")
    open: float = Field(..., gt=0.0)
    high: float = Field(..., gt=0.0)
    low: float = Field(..., gt=0.0)
    close: float = Field(..., gt=0.0)
    volume: float = Field(
        default=1.0,
        ge=0.0,
        validation_alias=AliasChoices("volume", "tick_volume"),
    )
    ask_vol: Optional[float] = Field(default=None, ge=0.0)
    bid_vol: Optional[float] = Field(default=None, ge=0.0)

    @model_validator(mode="after")
    def _validate_ohlc_bounds(self) -> "OHLCVBar":
        if self.high < self.low:
            raise ValueError(f"Invalid OHLC bar: high ({self.high}) < low ({self.low})")
        if self.high < max(self.open, self.close) - 1e-9:
            raise ValueError("Invalid OHLC bar: high must be >= max(open, close)")
        if self.low > min(self.open, self.close) + 1e-9:
            raise ValueError("Invalid OHLC bar: low must be <= min(open, close)")
        return self


class MultiTimeframeBars(BaseModel):
    model_config = ConfigDict(extra="ignore")

    M1: Optional[list[OHLCVBar]] = None
    H1: Optional[list[OHLCVBar]] = None
    H4: Optional[list[OHLCVBar]] = None
    D1: Optional[list[OHLCVBar]] = None


class MLPredictRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    symbol: str = Field(default="XAUUSD", min_length=1, max_length=32)
    tf: str = Field(default="M1", min_length=2, max_length=8)
    candles: Optional[list[OHLCVBar]] = None
    mtf_bars: Optional[MultiTimeframeBars] = None
    cvd: float = Field(default=0.0)
    account_equity: float = Field(default=100_000.0, gt=0.0)
    risk_pct: float = Field(default=0.5, gt=0.0, le=5.0)

    @field_validator("symbol", "tf")
    @classmethod
    def _strip_upper(cls, v: str) -> str:
        return v.strip().upper()


class RegimeState(BaseModel):
    regime_id: int
    regime_name: str
    probabilities: dict[str, float]
    entropy: float


class MLPredictResponse(BaseModel):
    status: Literal["OK", "NO_DATA", "MODEL_NOT_FOUND"]
    symbol: str
    canonical_symbol: str
    tf: str
    model_source: str = "ONNX_CPU"
    model_name: str = ""
    bar_time: int = 0
    action: Literal["BUY", "SELL", "HOLD"] = "HOLD"
    signal: int = 0
    prob_short: float = 0.0
    prob_neutral: float = 0.0
    prob_long: float = 0.0
    meta_prob: float = 0.0
    kelly_fraction: float = 0.0
    entry_price: float = 0.0
    sl_price: float = 0.0
    tp_price: float = 0.0
    sl_points: int = 0
    tp_points: int = 0
    rr_ratio: float = 0.0
    recommended_lot: float = 0.0
    atr: float = 0.0
    regime: Optional[RegimeState] = None
    inference_latency_ms: float = 0.0
    mt5_bridge_payload: dict[str, Any] = Field(default_factory=dict)
    detail: Optional[str] = None


class MLHealthResponse(BaseModel):
    status: Literal["ONLINE", "DEGRADED"]
    mt5_connected: bool
    loaded_models: list[str]
    artifacts_dir: str
    model_details: dict[str, dict[str, Any]]


# ---------------------------------------------------------------------------
# Loaded model bundle
# ---------------------------------------------------------------------------

class _LoadedSymbolBundle:
    def __init__(self, metadata_path: Path) -> None:
        with open(metadata_path, "r", encoding="utf-8") as f:
            meta = json.load(f)
        self.meta: dict[str, Any] = meta
        art_dir = metadata_path.parent
        self.symbol: str = meta["symbol"]
        self.primary_sess = create_cpu_ort_session(str(art_dir / meta["primary_onnx_file"]))
        self.meta_sess = create_cpu_ort_session(str(art_dir / meta["meta_onnx_file"]))
        self.hmm = GaussianHMMRegimeFilter.load_json(str(art_dir / meta["hmm_json_file"]))
        self.feature_names: list[str] = list(meta["feature_names"])
        self.regime_cols: list[str] = list(meta["regime_feature_names"])
        self.regime_indices: list[int] = [self.feature_names.index(c) for c in self.regime_cols]
        fcfg = meta.get("feature_config", {})
        self.pipeline = MultiTimeframeFeaturePipeline(FeatureConfig(**fcfg))
        self.rr_ratio = float(meta.get("rr_ratio", 3.0))
        self.sl_atr_mult = float(meta.get("sl_atr_mult", 1.0))
        self.signal_thresh = float(meta.get("signal_prob_threshold", 0.26))
        self.meta_thresh = float(meta.get("meta_prob_threshold", 0.27))
        self.last_hmm_alpha: Optional[np.ndarray] = None
        self.last_bar_time: int = -1


class ONNXQuantInferenceService:
    """Thread-safe local CPU inference service for nexus-terminal-mt5."""

    def __init__(self, artifacts_dir: Path | str = DEFAULT_ARTIFACTS_DIR) -> None:
        self.artifacts_dir = Path(artifacts_dir)
        self.bundles: dict[str, _LoadedSymbolBundle] = {}
        self._ws_cache: dict[str, tuple[int, dict[str, Any]]] = {}
        self.load_all()

    def load_all(self) -> None:
        self.bundles.clear()
        if not self.artifacts_dir.exists():
            return
        for meta_file in sorted(self.artifacts_dir.glob("*_metadata.json")):
            try:
                bundle = _LoadedSymbolBundle(meta_file)
                self.bundles[bundle.symbol.upper()] = bundle
            except Exception:
                continue

    def get_bundle(self, symbol: str) -> Optional[_LoadedSymbolBundle]:
        canon = canonicalize_symbol(symbol)
        if canon in self.bundles:
            return self.bundles[canon]
        # Lazy attempt in case artifacts were generated after import
        meta_path = self.artifacts_dir / f"{canon}_metadata.json"
        if meta_path.exists():
            try:
                bundle = _LoadedSymbolBundle(meta_path)
                self.bundles[bundle.symbol.upper()] = bundle
                return bundle
            except Exception:
                return None
        return None

    def health(self) -> MLHealthResponse:
        details: dict[str, dict[str, Any]] = {}
        for sym, b in self.bundles.items():
            details[sym] = {
                "winner_name": b.meta.get("winner_name", ""),
                "winner_type": b.meta.get("winner_type", ""),
                "n_features": b.meta.get("n_primary_features", 0),
                "rr_ratio": b.rr_ratio,
                "latency_p99_ms": b.meta.get("latency_benchmark", {}).get("stack_p99_ms"),
                "onnx_parity_max_err": b.meta.get("onnx_parity_primary", {}).get("max_abs_err"),
            }
        return MLHealthResponse(
            status="ONLINE" if self.bundles else "DEGRADED",
            mt5_connected=bool(mt5.terminal_info() is not None),
            loaded_models=sorted(self.bundles.keys()),
            artifacts_dir=str(self.artifacts_dir),
            model_details=details,
        )

    @staticmethod
    def _bars_to_df(bars: list[OHLCVBar] | list[dict[str, Any]]) -> pd.DataFrame:
        rows = [
            b.model_dump() if isinstance(b, OHLCVBar) else dict(b)
            for b in bars
        ]
        return pd.DataFrame(rows)

    def _fetch_mt5_mtf(self, symbol: str, tf: str) -> Optional[dict[str, pd.DataFrame]]:
        if mt5.terminal_info() is None:
            return None
        tf_map = {
            "M1": (mt5.TIMEFRAME_M1, 240),
            "M5": (mt5.TIMEFRAME_M5, 240),
            "M15": (mt5.TIMEFRAME_M15, 240),
            "H1": (mt5.TIMEFRAME_H1, 80),
            "H4": (mt5.TIMEFRAME_H4, 60),
            "D1": (mt5.TIMEFRAME_D1, 40),
        }
        out: dict[str, pd.DataFrame] = {}
        for label, (mt5_tf, cnt) in (("M1", tf_map["M1"]), ("H1", tf_map["H1"]), ("H4", tf_map["H4"]), ("D1", tf_map["D1"])):
            rates = mt5.copy_rates_from_pos(symbol, mt5_tf, 0, cnt)
            if rates is not None and len(rates) > 0:
                out[label] = pd.DataFrame(
                    [
                        {
                            "time": int(r["time"]),
                            "open": float(r["open"]),
                            "high": float(r["high"]),
                            "low": float(r["low"]),
                            "close": float(r["close"]),
                            "volume": float(r["tick_volume"]),
                        }
                        for r in rates
                    ]
                )
        return out if "M1" in out and len(out["M1"]) >= 20 else None

    def predict(self, req: MLPredictRequest) -> MLPredictResponse:
        t0_ns = time.perf_counter_ns()
        canon = canonicalize_symbol(req.symbol)
        bundle = self.get_bundle(canon)
        if bundle is None:
            return MLPredictResponse(
                status="MODEL_NOT_FOUND",
                symbol=req.symbol,
                canonical_symbol=canon,
                tf=req.tf,
                detail=f"No ONNX artifact found for {canon} in {self.artifacts_dir}",
            )

        data_input: Optional[dict[str, pd.DataFrame] | pd.DataFrame] = None
        last_close = 0.0
        if req.mtf_bars is not None and req.mtf_bars.M1:
            d: dict[str, pd.DataFrame] = {"M1": self._bars_to_df(req.mtf_bars.M1)}
            if req.mtf_bars.H1:
                d["H1"] = self._bars_to_df(req.mtf_bars.H1)
            if req.mtf_bars.H4:
                d["H4"] = self._bars_to_df(req.mtf_bars.H4)
            if req.mtf_bars.D1:
                d["D1"] = self._bars_to_df(req.mtf_bars.D1)
            last_close = float(d["M1"]["close"].iloc[-1])
            data_input = d
        elif req.candles:
            df = self._bars_to_df(req.candles)
            last_close = float(df["close"].iloc[-1])
            data_input = df
        else:
            fetched = self._fetch_mt5_mtf(req.symbol, req.tf)
            if fetched is not None:
                last_close = float(fetched["M1"]["close"].iloc[-1])
                data_input = fetched

        if data_input is None:
            return MLPredictResponse(
                status="NO_DATA",
                symbol=req.symbol,
                canonical_symbol=canon,
                tf=req.tf,
                model_name=bundle.meta.get("winner_name", ""),
                detail="No candles supplied and MT5 terminal is disconnected.",
            )

        # Fast tail-window causal feature extraction
        row_base, atr_val, bar_time = bundle.pipeline.transform_last_bar(data_input, tail_bars=220)
        x_reg = row_base[0, bundle.regime_indices]

        # Single-bar causal HMM forward update
        prev_alpha = bundle.last_hmm_alpha if bar_time >= bundle.last_bar_time else None
        alpha = bundle.hmm.step_proba(x_reg, prev_alpha=prev_alpha)
        bundle.last_hmm_alpha = alpha
        bundle.last_bar_time = bar_time

        p_clip = np.clip(alpha, 1e-7, 1.0)
        ent = float(-np.sum(p_clip * np.log(p_clip)) / np.log(max(2, bundle.hmm.n_components)))
        hmm_vec = np.append(alpha, np.float32(ent)).reshape(1, -1).astype(np.float32)

        x_prim = np.hstack([row_base, hmm_vec]).astype(np.float32)
        p_prim = np.asarray(
            bundle.primary_sess.run(["probabilities"], {"input": x_prim})[0][0], dtype=np.float32
        )
        p_short = float(p_prim[0])
        p_neutral = float(p_prim[1])
        p_long = float(p_prim[2])

        x_meta = build_meta_features(row_base, p_prim.reshape(1, -1), alpha.reshape(1, -1))
        meta_prob = float(
            bundle.meta_sess.run(["probabilities"], {"input": x_meta})[0][0, 1]
        )

        # Action gating & Kelly sizing
        max_dir = max(p_short, p_long)
        if max_dir >= bundle.signal_thresh and meta_prob >= bundle.meta_thresh:
            if p_long >= p_short:
                action: Literal["BUY", "SELL", "HOLD"] = "BUY"
                signal = 1
            else:
                action = "SELL"
                signal = -1
        else:
            action = "HOLD"
            signal = 0

        spec = get_instrument_spec(canon)
        sl_dist = max(atr_val * bundle.sl_atr_mult, spec.point * 10.0)
        tp_dist = sl_dist * bundle.rr_ratio
        k_frac = kelly_position_fraction(meta_prob, bundle.rr_ratio, kelly_fraction=0.25, max_fraction=1.0) if signal != 0 else 0.0

        if signal == 1:
            sl_price = round(last_close - sl_dist, spec.digits)
            tp_price = round(last_close + tp_dist, spec.digits)
        elif signal == -1:
            sl_price = round(last_close + sl_dist, spec.digits)
            tp_price = round(last_close - tp_dist, spec.digits)
        else:
            sl_price = 0.0
            tp_price = 0.0

        sl_points = int(round(sl_dist / spec.point))
        tp_points = int(round(tp_dist / spec.point))
        if signal != 0 and sl_dist > 0:
            risk_usd = req.account_equity * (req.risk_pct / 100.0) * max(0.35, k_frac)
            raw_lot = risk_usd / (sl_dist * spec.contract_size)
            lot = round(max(spec.min_lot, min(spec.max_lot, int(raw_lot / spec.lot_step) * spec.lot_step)), 4)
        else:
            lot = 0.0

        reg_id = int(np.argmax(alpha))
        reg_name = bundle.hmm.regime_names_[reg_id]
        reg_state = RegimeState(
            regime_id=reg_id,
            regime_name=reg_name,
            probabilities={
                bundle.hmm.regime_names_[i]: round(float(alpha[i]), 4)
                for i in range(len(alpha))
            },
            entropy=round(ent, 4),
        )

        # Compatibility payload matching nexus-terminal-mt5 AutonomousQuantTrader/colab_bridge
        dir_sum = max(p_long + p_short, 1e-6)
        prob_up_pct = round(p_long / dir_sum * 100.0, 1)
        prob_down_pct = round(100.0 - prob_up_pct, 1)
        bridge_payload = {
            "source": "LOCAL_ONNX_CPU",
            "model_name": bundle.meta.get("winner_name", ""),
            "action": action,
            "signal": signal,
            "prob_up": prob_up_pct,
            "prob_down": prob_down_pct,
            "meta_prob": round(meta_prob, 4),
            "regime": reg_name,
            "expected_move_pts": round(tp_dist, spec.digits),
            "sl_points": sl_points,
            "tp_points": tp_points,
            "recommended_lot": lot,
            "trained": True,
            "train_acc": round(float(bundle.meta.get("walk_forward_metrics", {}).get("accuracy", 0.0)) * 100.0, 2),
        }

        elapsed_ms = (time.perf_counter_ns() - t0_ns) * 1e-6
        return MLPredictResponse(
            status="OK",
            symbol=req.symbol,
            canonical_symbol=canon,
            tf=req.tf,
            model_source="ONNX_CPU",
            model_name=bundle.meta.get("winner_name", ""),
            bar_time=bar_time,
            action=action,
            signal=signal,
            prob_short=round(p_short, 5),
            prob_neutral=round(p_neutral, 5),
            prob_long=round(p_long, 5),
            meta_prob=round(meta_prob, 5),
            kelly_fraction=round(k_frac, 4),
            entry_price=round(last_close, spec.digits),
            sl_price=sl_price,
            tp_price=tp_price,
            sl_points=sl_points,
            tp_points=tp_points,
            rr_ratio=round(bundle.rr_ratio, 2),
            recommended_lot=lot,
            atr=round(atr_val, spec.digits + 2),
            regime=reg_state,
            inference_latency_ms=round(elapsed_ms, 3),
            mt5_bridge_payload=bridge_payload,
        )

    def predict_cached_for_bar(
        self,
        symbol: str,
        tf: str,
        bar_time: int,
        candles: Optional[list[dict[str, Any]]] = None,
        cvd: float = 0.0,
    ) -> dict[str, Any]:
        """Cache inference per ``(symbol, tf, bar_time)`` to keep 20Hz WS streams zero-overhead."""
        key = f"{canonicalize_symbol(symbol)}:{tf.upper()}"
        cached = self._ws_cache.get(key)
        if cached is not None and cached[0] == bar_time and bar_time > 0:
            return cached[1]
        req = MLPredictRequest(
            symbol=symbol,
            tf=tf,
            candles=[OHLCVBar(**c) for c in candles] if candles else None,
            cvd=cvd,
        )
        res = self.predict(req).model_dump()
        if bar_time > 0 and res["status"] == "OK":
            self._ws_cache[key] = (bar_time, res)
        return res


# Global singleton service & FastAPI routers
inference_service = ONNXQuantInferenceService()

ml_router = APIRouter(prefix="/api/ml", tags=["ml_engine"])
ml_ws_router = APIRouter(tags=["ml_engine_ws"])


@ml_router.get("/health", response_model=MLHealthResponse)
def ml_health() -> MLHealthResponse:
    return inference_service.health()


@ml_router.post("/predict", response_model=MLPredictResponse)
def ml_predict(req: MLPredictRequest) -> MLPredictResponse:
    return inference_service.predict(req)


from fastapi import Query as _Query

from ml_engine.api import (
    evaluate_signal_lab_request as _evaluate_signal_lab_request,
    mt5_signal_lab_provider as _mt5_signal_lab_provider,
)


@ml_router.get("/signal-lab/{symbol}")
def ml_signal_lab(
    symbol: str,
    tf: str = _Query("M15", description="Timeframe: M1, M5, M15, M30, H1, H4, D1"),
    bars: int = _Query(2500, ge=400, le=10000, description="Historical bars to analyze"),
    horizon: str = _Query("1h", description="Primary evaluation horizon: 30m, 1h, 2h, 4h"),
    n_permutations: int = _Query(
        1000, ge=1000, le=5000, description="Block-bootstrap permutations per signal"
    ),
    spread_bps: float = _Query(1.5, ge=0.0, le=100.0, description="Round-trip spread in bps"),
    slippage_bps: float = _Query(0.5, ge=0.0, le=50.0, description="One-way slippage in bps"),
    max_paths: int = _Query(
        300, ge=10, le=300, description="Max trajectories per signal for Canvas rendering"
    ),
    demo_mode: Optional[str] = _Query(
        None,
        description=(
            "Explicit offline synthetic stress test mode ('random_walk' or 'mean_reversion'). "
            "When omitted, requires real MT5 data."
        ),
    ),
) -> dict[str, Any]:
    return _evaluate_signal_lab_request(
        symbol=symbol,
        tf=tf,
        bars=bars,
        horizon=horizon,
        n_permutations=n_permutations,
        spread_bps=spread_bps,
        slippage_bps=slippage_bps,
        max_paths=max_paths,
        demo_mode=demo_mode,
        ohlcv_provider=_mt5_signal_lab_provider,
    )


async def websocket_ml_signal_hook(
    symbol: str,
    tf: str,
    candles: Optional[list[dict[str, Any]]] = None,
    cvd: float = 0.0,
    bar_time: int = 0,
) -> dict[str, Any]:
    """Lightweight hook invoked by ``main.py:/ws/stream/{symbol}/{tf}``."""
    return inference_service.predict_cached_for_bar(
        symbol=symbol,
        tf=tf,
        bar_time=bar_time,
        candles=candles,
        cvd=cvd,
    )


@ml_ws_router.websocket("/ws/ml/signals/{symbol}/{tf}")
async def websocket_ml_signals(websocket: WebSocket, symbol: str, tf: str) -> None:
    """Dedicated WebSocket endpoint accepting bar payloads or streaming live MT5 ML signals."""
    await websocket.accept()
    try:
        while True:
            try:
                raw_msg = await asyncio.wait_for(websocket.receive_text(), timeout=1.0)
                payload = json.loads(raw_msg)
                payload.setdefault("symbol", symbol)
                payload.setdefault("tf", tf)
                req = MLPredictRequest(**payload)
                res = inference_service.predict(req)
                await websocket.send_text(res.model_dump_json())
            except asyncio.TimeoutError:
                req = MLPredictRequest(symbol=symbol, tf=tf)
                res = inference_service.predict(req)
                await websocket.send_text(res.model_dump_json())
    except WebSocketDisconnect:
        return
