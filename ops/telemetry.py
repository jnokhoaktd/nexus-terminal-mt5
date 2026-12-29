"""Local-first zero-cost telemetry store (ops/state/events.jsonl) + FastAPI router."""

from __future__ import annotations

import json
import threading
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Query

from .schemas import EVENTS_PATH, Metrics24h, OpsEvent, WinningPattern, WinningPatternsState

_WRITE_LOCK = threading.Lock()


def record_event(event: OpsEvent, path: Path = EVENTS_PATH) -> OpsEvent:
    """Append one compact telemetry event to the local JSONL log."""
    if event.ts <= 0:
        event = event.model_copy(update={"ts": int(time.time())})
    # Keep detail short so local file never bloats
    if len(event.detail) > 200:
        event = event.model_copy(update={"detail": event.detail[:197] + "..."})
    path.parent.mkdir(parents=True, exist_ok=True)
    line = event.model_dump_json() + "\n"
    with _WRITE_LOCK:
        with path.open("a", encoding="utf-8") as fh:
            fh.write(line)
    return event


def _read_events_since(cutoff_s: int, path: Path = EVENTS_PATH) -> list[OpsEvent]:
    if not path.is_file():
        return []
    out: list[OpsEvent] = []
    try:
        with path.open("r", encoding="utf-8") as fh:
            for raw in fh:
                raw = raw.strip()
                if not raw:
                    continue
                try:
                    ev = OpsEvent.model_validate_json(raw)
                except Exception:
                    continue
                if ev.ts >= cutoff_s:
                    out.append(ev)
    except OSError:
        return []
    return out


def aggregate_metrics(hours: int = 24, path: Path = EVENTS_PATH) -> tuple[Metrics24h, list[str]]:
    """Aggregate recent events into compact counts + top 3 unique error messages."""
    cutoff = int(time.time()) - max(1, hours) * 3600
    events = _read_events_since(cutoff, path=path)
    users: set[str] = set()
    counts = Counter[str]()
    err_counts = Counter[str]()

    for ev in events:
        if ev.user_id and ev.user_id != "anon":
            users.add(ev.user_id)
        elif ev.event_type in ("page_view", "signup", "ib_click"):
            users.add(f"anon:{ev.source or 'local'}")
        counts[ev.event_type] += 1
        if ev.event_type in ("frontend_error", "api_error"):
            msg = (ev.detail or ev.slug or ev.event_type).strip()[:80]
            err_counts[f"{ev.event_type}: {msg}"] += 1

    metrics = Metrics24h(
        active_users=len(users),
        new_signups=counts["signup"],
        ib_clicks=counts["ib_click"],
        page_views=counts["page_view"],
        frontend_errors=counts["frontend_error"],
        api_errors=counts["api_error"],
    )
    top_errors = [f"{msg} (x{cnt})" for msg, cnt in err_counts.most_common(3)]
    return metrics, top_errors


def compute_weekly_attribution(
    days: int = 7,
    path: Path = EVENTS_PATH,
    existing: WinningPatternsState | None = None,
) -> WinningPatternsState:
    """Rank top 5 converting topics/campaigns/slugs from signups & IB clicks."""
    from datetime import datetime, timezone

    cutoff = int(time.time()) - max(1, days) * 86400
    events = _read_events_since(cutoff, path=path)
    buckets: dict[tuple[str, str], dict[str, int]] = defaultdict(
        lambda: {"signup": 0, "ib_click": 0, "page_view": 0}
    )

    for ev in events:
        if ev.event_type not in ("signup", "ib_click", "page_view"):
            continue
        topic = (ev.campaign or ev.slug or "").strip()
        if not topic:
            continue
        channel = (ev.source or "seo").strip()
        buckets[(topic, channel)][ev.event_type] += 1

    ranked: list[WinningPattern] = []
    for (topic, channel), c in buckets.items():
        score = round(c["signup"] * 5.0 + c["ib_click"] * 2.0 + c["page_view"] * 0.1, 2)
        fmt = "seo_article" if channel == "seo" else ("email_ib" if "email" in channel else "short_post")
        ranked.append(
            WinningPattern(
                rank=0,
                topic=topic,
                format=fmt,
                channel=channel,
                signups=c["signup"],
                ib_clicks=c["ib_click"],
                page_views=c["page_view"],
                score=score,
                sample_hook=f"High-intent {topic} ({channel})",
            )
        )

    ranked.sort(key=lambda p: (p.score, p.signups, p.ib_clicks), reverse=True)
    top5 = ranked[:5]
    for idx, pat in enumerate(top5, start=1):
        pat.rank = idx

    # Keep seeded baseline patterns if no real local attribution events recorded yet
    if not top5 and existing and existing.top_patterns:
        top5 = existing.top_patterns[:5]

    return WinningPatternsState(
        updated_utc=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        window_days=days,
        top_patterns=top5,
        recommended_next_hooks=(
            existing.recommended_next_hooks
            if existing and existing.recommended_next_hooks
            else [
                "Live Orderflow CVD divergence breakdown on BTCUSDT / XAUUSD",
                "Bookmap Liquidity Wall sweep recap with risk management rules",
                "MT5 Execution latency + auto lot-sizing workflow for prop/IB traders",
            ]
        ),
        avoid_topics=existing.avoid_topics if existing else ["unverified price predictions", "hype signals"],
    )


router = APIRouter(prefix="/api/ops", tags=["ops"])


@router.post("/event")
async def post_ops_event(event: OpsEvent) -> dict[str, Any]:
    saved = record_event(event)
    return {"ok": True, "ts": saved.ts, "event_type": saved.event_type}


@router.get("/metrics")
async def get_ops_metrics(hours: int = Query(default=24, ge=1, le=720)) -> dict[str, Any]:
    metrics, top_errors = aggregate_metrics(hours=hours)
    return {
        "hours": hours,
        "metrics": metrics.model_dump(),
        "top_errors": top_errors,
    }
