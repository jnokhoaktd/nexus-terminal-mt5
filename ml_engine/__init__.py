"""Modular CPU-optimized AI Quantitative Trading Engine for nexus-terminal-mt5."""

from ml_engine.mt5_compat import HAS_NATIVE_MT5, canonicalize_symbol, mt5
from ml_engine.signal_lab import (
    CANONICAL_SIGNAL_NAMES,
    SignalLab,
    SignalLabConfig,
    SignalLabReport,
    detect_all_signals,
    detect_signal,
)

__all__ = [
    "CANONICAL_SIGNAL_NAMES",
    "HAS_NATIVE_MT5",
    "SignalLab",
    "SignalLabConfig",
    "SignalLabReport",
    "canonicalize_symbol",
    "detect_all_signals",
    "detect_signal",
    "mt5",
]
