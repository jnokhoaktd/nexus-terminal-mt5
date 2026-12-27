"""Modular CPU-optimized AI Quantitative Trading Engine for nexus-terminal-mt5."""

from ml_engine.mt5_compat import HAS_NATIVE_MT5, canonicalize_symbol, mt5

__all__ = [
    "HAS_NATIVE_MT5",
    "canonicalize_symbol",
    "mt5",
]
