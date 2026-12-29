"""Market hours awareness for Real-Time Integrity (prevents weekend false alarms)."""

from __future__ import annotations

from datetime import datetime, timezone

TRADFI_PREFIXES: tuple[str, ...] = (
    "XAU",
    "XAG",
    "US100",
    "NAS100",
    "US30",
    "SPX500",
    "US500",
    "EURUSD",
    "GBPUSD",
    "USDJPY",
    "AUDUSD",
    "USDCAD",
    "USDCHF",
    "USOIL",
)


def is_tradfi_symbol(symbol: str) -> bool:
    """Return True for FX / Metals / Equity Index instruments that close on weekends."""
    sym = symbol.strip().upper()
    return any(sym.startswith(prefix) for prefix in TRADFI_PREFIXES)


def is_tradfi_market_closed(now_utc: datetime | None = None) -> bool:
    """Return True during the standard MT5 FX/Gold/US100 weekend market closure.

    Standard window: Friday 22:00 UTC through Sunday 22:00 UTC
    (Saturday 05:00 through Monday 05:00 Asia/Ho_Chi_Minh).
    """
    dt = now_utc or datetime.now(timezone.utc)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    else:
        dt = dt.astimezone(timezone.utc)

    wd = dt.weekday()  # Mon=0 .. Fri=4, Sat=5, Sun=6
    if wd == 5:  # Saturday all day UTC
        return True
    if wd == 6 and dt.hour < 22:  # Sunday before 22:00 UTC reopen
        return True
    if wd == 4 and dt.hour >= 22:  # Friday after 22:00 UTC close
        return True
    return False
