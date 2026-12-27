"""Cross-platform MetaTrader 5 compatibility layer and symbol canonicalization.

On Windows with the official ``MetaTrader5`` wheel installed, this module
re-exports the native module verbatim. On Linux/macOS/CI environments where
``MetaTrader5`` has no wheel on PyPI, a safe disconnected stub is provided so
the FastAPI app, backtester, ML pipeline, and test suite import cleanly.
"""

from __future__ import annotations

from typing import Any, Optional

try:
    import MetaTrader5 as _native_mt5  # type: ignore[import-not-found]

    mt5: Any = _native_mt5
    HAS_NATIVE_MT5: bool = True
except ImportError:
    HAS_NATIVE_MT5 = False

    class _MT5Stub:
        """Safe disconnected stub matching MetaTrader5 constants and methods."""

        TIMEFRAME_M1 = 1
        TIMEFRAME_M5 = 5
        TIMEFRAME_M15 = 15
        TIMEFRAME_M30 = 30
        TIMEFRAME_H1 = 16385
        TIMEFRAME_H4 = 16388
        TIMEFRAME_D1 = 16408

        TICK_FLAG_BUY = 32
        TICK_FLAG_SELL = 64
        COPY_TICKS_ALL = 3

        POSITION_TYPE_BUY = 0
        POSITION_TYPE_SELL = 1

        ORDER_TYPE_BUY = 0
        ORDER_TYPE_SELL = 1

        TRADE_ACTION_DEAL = 1
        TRADE_ACTION_SLTP = 6

        ORDER_TIME_GTC = 0
        ORDER_FILLING_IOC = 1
        ORDER_FILLING_FOK = 0

        TRADE_RETCODE_DONE = 10009

        def terminal_info(self) -> None:
            return None

        def initialize(self, *args: Any, **kwargs: Any) -> bool:
            return False

        def shutdown(self) -> None:
            return None

        def symbols_get(self, *args: Any, **kwargs: Any) -> None:
            return None

        def symbol_select(self, *args: Any, **kwargs: Any) -> bool:
            return False

        def symbol_info(self, *args: Any, **kwargs: Any) -> None:
            return None

        def symbol_info_tick(self, *args: Any, **kwargs: Any) -> None:
            return None

        def copy_rates_from_pos(self, *args: Any, **kwargs: Any) -> None:
            return None

        def copy_ticks_from(self, *args: Any, **kwargs: Any) -> None:
            return None

        def positions_get(self, *args: Any, **kwargs: Any) -> None:
            return None

        def account_info(self) -> None:
            return None

        def order_send(self, *args: Any, **kwargs: Any) -> None:
            return None

    mt5 = _MT5Stub()


_SYMBOL_ALIASES: dict[str, str] = {
    # Gold
    "XAUUSD": "XAUUSD",
    "XAUUSDM": "XAUUSD",
    "XAUUSD.PRO": "XAUUSD",
    "XAUUSD.RAW": "XAUUSD",
    "GOLD": "XAUUSD",
    "GOLD.PRO": "XAUUSD",
    # Nasdaq-100 / NQ
    "US100": "US100",
    "US100M": "US100",
    "US100.CASH": "US100",
    "US100CASH": "US100",
    "NQ": "US100",
    "NQ100": "US100",
    "NQ1!": "US100",
    "NAS100": "US100",
    "NAS100.CASH": "US100",
    "USTEC": "US100",
    "USTECM": "US100",
    "NDX": "US100",
    # Bitcoin
    "BTCUSDT": "BTCUSDT",
    "BTCUSD": "BTCUSDT",
    "BTCUSDM": "BTCUSDT",
    "BTCUSD.PRO": "BTCUSDT",
    "XBTUSD": "BTCUSDT",
    "XBTUSDT": "BTCUSDT",
}


def canonicalize_symbol(symbol: Optional[str]) -> str:
    """Map broker-specific symbol names to canonical model symbols.

    Returns ``XAUUSD``, ``US100``, ``BTCUSDT`` when matched, otherwise the
    normalized uppercase ticker.
    """
    if not symbol:
        return "XAUUSD"
    cleaned = symbol.strip().upper()
    if cleaned in _SYMBOL_ALIASES:
        return _SYMBOL_ALIASES[cleaned]
    for prefix, canonical in (
        ("XAUUSD", "XAUUSD"),
        ("GOLD", "XAUUSD"),
        ("US100", "US100"),
        ("NAS100", "US100"),
        ("USTEC", "US100"),
        ("NQ", "US100"),
        ("BTCUSDT", "BTCUSDT"),
        ("BTCUSD", "BTCUSDT"),
        ("XBTUSD", "BTCUSDT"),
    ):
        if cleaned.startswith(prefix):
            return canonical
    return cleaned
