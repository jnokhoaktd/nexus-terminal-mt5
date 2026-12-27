"""Macro economic calendar with 15-minute cache and synthetic week fallback."""

from __future__ import annotations

import asyncio
import hashlib
import time
from datetime import datetime, timedelta, timezone
from typing import Literal

import httpx

from ..models import CalendarResponse, EconomicEvent
from ..util import now_ms

CACHE_TTL_S = 900.0
FF_CALENDAR_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json"

ImpactLevel = Literal["high", "medium", "low", "holiday"]

# (weekday_offset_from_monday, hour_utc, minute_utc, country, title, impact, forecast, previous, actual_if_past)
_SYNTHETIC_WEEK: list[tuple[int, int, int, str, str, ImpactLevel, str, str, str]] = [
    (0, 1, 30, "CNY", "Caixin Manufacturing PMI", "medium", "50.6", "50.3", "50.8"),
    (0, 8, 55, "EUR", "German Manufacturing PMI Final", "medium", "43.2", "43.0", "43.1"),
    (0, 14, 45, "USD", "S&P Global Manufacturing PMI", "medium", "49.8", "49.7", "50.1"),
    (0, 15, 0, "USD", "ISM Manufacturing PMI", "high", "48.6", "48.4", "49.2"),
    (1, 0, 30, "JPY", "Tokyo Core CPI y/y", "high", "2.5%", "2.2%", "2.6%"),
    (1, 10, 0, "EUR", "Core CPI Flash Estimate y/y", "high", "2.7%", "2.7%", "2.7%"),
    (1, 15, 0, "USD", "JOLTS Job Openings", "high", "7.75M", "7.74M", "7.84M"),
    (2, 7, 0, "GBP", "CPI y/y", "high", "2.6%", "2.3%", "2.5%"),
    (2, 13, 15, "USD", "ADP Non-Farm Employment Change", "medium", "142K", "146K", "151K"),
    (2, 13, 30, "USD", "Core CPI m/m", "high", "0.3%", "0.3%", "0.2%"),
    (2, 13, 30, "USD", "CPI y/y", "high", "2.7%", "2.6%", "2.7%"),
    (2, 19, 0, "USD", "FOMC Rate Decision & Statement", "high", "4.50%", "4.50%", "4.50%"),
    (2, 19, 30, "USD", "FOMC Press Conference", "high", "", "", ""),
    (3, 13, 15, "EUR", "ECB Main Refinancing Rate", "high", "3.15%", "3.15%", "3.15%"),
    (3, 13, 30, "USD", "Initial Jobless Claims", "high", "221K", "217K", "219K"),
    (3, 13, 30, "USD", "Core Retail Sales m/m", "high", "0.4%", "0.2%", "0.4%"),
    (3, 13, 30, "USD", "GDP Prelim q/q", "high", "2.8%", "2.8%", "2.9%"),
    (3, 23, 50, "JPY", "BOJ Tankan Large Manufacturers Index", "medium", "13", "13", "14"),
    (4, 2, 0, "CNY", "Industrial Production y/y", "medium", "5.4%", "5.3%", "5.4%"),
    (4, 7, 0, "GBP", "Retail Sales m/m", "medium", "0.5%", "-0.7%", "0.3%"),
    (4, 13, 30, "USD", "Non-Farm Payrolls", "high", "185K", "227K", "198K"),
    (4, 13, 30, "USD", "Unemployment Rate", "high", "4.2%", "4.2%", "4.1%"),
    (4, 13, 30, "USD", "Average Hourly Earnings m/m", "high", "0.3%", "0.4%", "0.3%"),
    (4, 15, 0, "USD", "Prelim UoM Consumer Sentiment", "medium", "74.2", "74.0", "74.5"),
]


def _map_impact(raw: str) -> ImpactLevel:
    val = (raw or "").strip().lower()
    if "high" in val:
        return "high"
    if "med" in val:
        return "medium"
    if "hol" in val or "bank" in val:
        return "holiday"
    return "low"


def build_synthetic_calendar(anchor: datetime | None = None) -> CalendarResponse:
    now_dt = anchor or datetime.now(timezone.utc)
    monday = (now_dt - timedelta(days=now_dt.weekday())).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    now_epoch = int(now_dt.timestamp())
    events: list[EconomicEvent] = []
    for idx, (day_off, hh, mm, country, title, impact, forecast, prev, actual) in enumerate(
        _SYNTHETIC_WEEK, start=1
    ):
        ev_dt = monday + timedelta(days=day_off, hours=hh, minutes=mm)
        ev_ts = int(ev_dt.timestamp())
        events.append(
            EconomicEvent(
                id=f"SYN-{idx:03d}",
                time=ev_ts,
                country=country,
                title=title,
                impact=impact,
                forecast=forecast,
                previous=prev,
                actual=actual if ev_ts <= now_epoch else "",
            )
        )
    events.sort(key=lambda e: e.time)
    return CalendarResponse(provider="synthetic", ts=now_ms(), events=events)


class CalendarService:
    """Fetches ForexFactory weekly JSON calendar with synthetic fallback."""

    def __init__(self, ttl_s: float = CACHE_TTL_S) -> None:
        self.ttl_s = ttl_s
        self._cache: CalendarResponse | None = None
        self._cache_at: float = 0.0
        self._lock = asyncio.Lock()

    def invalidate(self) -> None:
        self._cache = None
        self._cache_at = 0.0

    async def _fetch_ff(self) -> CalendarResponse:
        async with httpx.AsyncClient(timeout=5.5, follow_redirects=True) as client:
            resp = await client.get(FF_CALENDAR_URL)
            resp.raise_for_status()
            rows = resp.json()
        if not isinstance(rows, list) or not rows:
            raise RuntimeError("Empty ForexFactory response")

        events: list[EconomicEvent] = []
        for idx, item in enumerate(rows):
            if not isinstance(item, dict):
                continue
            raw_date = str(item.get("date") or "").strip()
            if not raw_date:
                continue
            try:
                dt = datetime.fromisoformat(raw_date.replace("Z", "+00:00"))
                ev_ts = int(dt.timestamp())
            except ValueError:
                continue
            title = str(item.get("title") or "").strip()
            country = str(item.get("country") or "USD").strip().upper()
            digest = hashlib.sha1(f"{ev_ts}:{country}:{title}:{idx}".encode("utf-8")).hexdigest()[:10]
            events.append(
                EconomicEvent(
                    id=f"FF-{digest}",
                    time=ev_ts,
                    country=country,
                    title=title,
                    impact=_map_impact(str(item.get("impact") or "")),
                    forecast=str(item.get("forecast") or "").strip(),
                    previous=str(item.get("previous") or "").strip(),
                    actual=str(item.get("actual") or "").strip(),
                )
            )
        if not events:
            raise RuntimeError("No parseable events in ForexFactory feed")
        events.sort(key=lambda e: e.time)
        return CalendarResponse(provider="forexfactory", ts=now_ms(), events=events)

    async def get_calendar(self) -> CalendarResponse:
        now = time.monotonic()
        if self._cache is not None and (now - self._cache_at) < self.ttl_s:
            return self._cache
        async with self._lock:
            now = time.monotonic()
            if self._cache is not None and (now - self._cache_at) < self.ttl_s:
                return self._cache
            try:
                cal = await self._fetch_ff()
            except Exception:
                cal = build_synthetic_calendar()
            self._cache = cal
            self._cache_at = time.monotonic()
            return cal


calendar_service = CalendarService()
