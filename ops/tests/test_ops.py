"""Unit & integration tests for the Closed-Loop Ops & Growth OS."""

from __future__ import annotations

import asyncio
import json
from datetime import datetime, timezone
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from ops.telemetry import router as ops_router

_test_app = FastAPI()
_test_app.include_router(ops_router)
from ops.market_hours import is_tradfi_market_closed, is_tradfi_symbol
from ops.schemas import (
    MAX_DIGEST_LINES,
    MAX_SNAPSHOT_TOKENS,
    REPO_ROOT,
    STANDARD_DISCLAIMER_VI,
    FilterItem,
    OpsEvent,
    QueueItem,
    estimate_tokens,
)
from ops.scripts.approval_and_dispatch import approve_item, dispatch_approved, reject_item
from ops.scripts.collect_trade_snapshot import collect_snapshot, update_winning_patterns
from ops.scripts.local_filter import filter_items
from ops.scripts.morning_digest import render_morning_digest
from ops.telemetry import record_event


def test_agents_md_under_100_lines_and_skills_present() -> None:
    agents = (REPO_ROOT / "AGENTS.md").read_text(encoding="utf-8").splitlines()
    assert len(agents) < 100, f"AGENTS.md has {len(agents)} lines, must be < 100"

    for skill in ("trade-health-and-data", "trade-content-engine", "trade-seo-landing", "trade-closed-loop"):
        skill_file = REPO_ROOT / ".agents" / "skills" / skill / "SKILL.md"
        assert skill_file.is_file(), f"Missing skill {skill_file}"
        text = skill_file.read_text(encoding="utf-8")
        assert text.startswith("---\n") and f"name: {skill}" in text


def test_tradfi_weekend_market_closed_detection() -> None:
    assert is_tradfi_symbol("XAUUSD")
    assert is_tradfi_symbol("US100")
    assert not is_tradfi_symbol("BTCUSDT")

    # Saturday 10:00 UTC -> MARKET_CLOSED
    sat = datetime(2026, 12, 26, 10, 0, tzinfo=timezone.utc)
    assert is_tradfi_market_closed(sat) is True

    # Sunday 15:00 UTC -> MARKET_CLOSED
    sun_closed = datetime(2026, 12, 27, 15, 0, tzinfo=timezone.utc)
    assert is_tradfi_market_closed(sun_closed) is True

    # Tuesday 10:00 UTC -> OPEN
    tue_open = datetime(2026, 12, 29, 10, 0, tzinfo=timezone.utc)
    assert is_tradfi_market_closed(tue_open) is False


def test_collect_snapshot_weekend_no_false_alarm_and_token_budget(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def _mock_get(_self: httpx.AsyncClient, url: str, **_kwargs: object) -> httpx.Response:
        req = httpx.Request("GET", url)
        if "/api/health" in url:
            return httpx.Response(
                200,
                request=req,
                json={"status": "ok", "sources": {"mt5": {"state": "standby"}}},
            )
        if "/api/marketcap/overview" in url:
            return httpx.Response(
                200,
                request=req,
                json={"provider": "static", "assets": [{"symbol": "BTC", "price": 99999, "change_24h": 1.0}]},
            )
        if "binance.com" in url:
            return httpx.Response(
                200,
                request=req,
                json=[
                    {"symbol": "BTCUSDT", "lastPrice": "96420.50", "priceChangePercent": "2.45"},
                    {"symbol": "ETHUSDT", "lastPrice": "3410.20", "priceChangePercent": "-0.85"},
                ],
            )
        return httpx.Response(404, request=req)

    monkeypatch.setattr(httpx.AsyncClient, "get", _mock_get)

    events_file = tmp_path / "events.jsonl"
    record_event(OpsEvent(event_type="signup", user_id="u1", source="seo", campaign="orderflow-guide"), events_file)
    record_event(OpsEvent(event_type="ib_click", user_id="u1", source="seo", campaign="orderflow-guide"), events_file)
    record_event(OpsEvent(event_type="frontend_error", user_id="u2", detail="WS timeout on reconnect"), events_file)

    snap_file = tmp_path / "trade_snapshot.json"
    sat_utc = datetime(2026, 12, 26, 12, 0, tzinfo=timezone.utc)

    snap = asyncio.run(
        collect_snapshot(
            hub_url="http://127.0.0.1:8000",
            now_utc=sat_utc,
            events_path=events_file,
            queue_dir=tmp_path / "queue",
            output_path=snap_file,
        )
    )

    assert snap.tradfi_market_closed is True
    mt5_feed = next(f for f in snap.feeds if f.name == "mt5_xauusd_us100")
    assert mt5_feed.status == "MARKET_CLOSED"
    assert mt5_feed.live_publishable is False

    # Static MarketCap MUST NOT be marked LIVE
    mc_feed = next(f for f in snap.feeds if f.name == "marketcap")
    assert mc_feed.status == "STANDBY"
    assert mc_feed.live_publishable is False

    # Live Binance movers ARE included
    assert [m.symbol for m in snap.live_movers] == ["BTCUSDT", "ETHUSDT"]
    assert snap.metrics_24h.new_signups == 1
    assert snap.metrics_24h.ib_clicks == 1
    assert snap.metrics_24h.frontend_errors == 1

    # Strict <= 800 token budget enforced
    raw_text = snap_file.read_text(encoding="utf-8")
    assert estimate_tokens(raw_text) <= MAX_SNAPSHOT_TOKENS
    assert snap.token_est <= MAX_SNAPSHOT_TOKENS


def test_local_filter_rule_fallback_and_mock_ollama(monkeypatch: pytest.MonkeyPatch) -> None:
    news = [
        FilterItem(id="n1", text="US CPI inflation surges above forecast ahead of FOMC rate decision"),
        FilterItem(id="n2", text="DM me on WhatsApp for guaranteed profit 100x VIP airdrop!"),
        FilterItem(id="n3", text="Random celebrity mentions lunch menu"),
    ]
    decisions = filter_items(news, mode="news", use_ollama=False)
    by_id = {d.id: d for d in decisions}
    assert by_id["n1"].category == "macro_high_impact" and by_id["n1"].keep is True
    assert by_id["n2"].category == "spam" and by_id["n2"].keep is False
    assert by_id["n3"].category == "market_noise" and by_id["n3"].keep is False

    comments = [
        FilterItem(id="c1", text="Cho mình xin link sàn đăng ký IB hoàn rebate backcom nhé"),
        FilterItem(id="c2", text="Web bị lỗi ws disconnect trên biểu đồ footprint"),
    ]
    c_dec = filter_items(comments, mode="comments", use_ollama=False)
    assert c_dec[0].category == "ib_inquiry" and c_dec[0].priority == "high"
    assert c_dec[1].category == "bug_report" and c_dec[1].priority == "high"

    # Mock reachable Ollama
    def _mock_post(url: str, **_kwargs: object) -> httpx.Response:
        req = httpx.Request("POST", url)
        return httpx.Response(
            200,
            request=req,
            json={
                "response": json.dumps(
                    {"category": "ib_inquiry", "keep": True, "priority": "high", "reason": "IB question"}
                )
            },
        )

    monkeypatch.setattr(httpx, "post", _mock_post)
    ollama_res = filter_items([comments[0]], mode="comments", use_ollama=True)
    assert ollama_res[0].engine == "ollama"
    assert ollama_res[0].category == "ib_inquiry"


def test_approval_dispatch_gates_and_morning_digest_line_limit(tmp_path: Path) -> None:
    qdir = tmp_path / "queue"
    (qdir / "pending").mkdir(parents=True)

    # 1) Item missing disclaimer MUST fail approval
    bad = QueueItem(
        id="post-no-disc",
        created_utc="2026-12-29T00:00:00Z",
        kind="market_post",
        channel="x_fb_telegram",
        title="BTC Breakout",
        body="BTCUSDT live at 96500",
        symbols=["BTCUSDT"],
        data_sources=["binance_live"],
        has_disclaimer=False,
    )
    (qdir / "pending" / "post-no-disc.json").write_text(bad.model_dump_json(), encoding="utf-8")
    with pytest.raises(ValueError, match="disclaimer"):
        approve_item("post-no-disc", queue_dir=qdir)

    # 2) Valid item with disclaimer -> blocked while pending -> allowed after approve
    good = QueueItem(
        id="post-valid-1",
        created_utc="2026-12-29T00:00:00Z",
        kind="market_post",
        channel="x_fb_telegram",
        title="BTCUSDT Orderflow CVD Recap",
        body=f"BTCUSDT live 96,500 (+2.4%).\n\n{STANDARD_DISCLAIMER_VI}",
        symbols=["BTCUSDT"],
        data_sources=["binance_live"],
        has_disclaimer=True,
    )
    (qdir / "pending" / "post-valid-1.json").write_text(good.model_dump_json(), encoding="utf-8")

    with pytest.raises(PermissionError):
        dispatch_approved(item_id="post-valid-1", live=False, queue_dir=qdir)

    approved = approve_item("post-valid-1", queue_dir=qdir)
    assert approved.status == "approved"

    dry = dispatch_approved(item_id="post-valid-1", live=False, queue_dir=qdir)
    assert len(dry) == 1 and dry[0]["mode"] == "dry_run"

    rejected = reject_item("post-no-disc", reason="No disclaimer", queue_dir=qdir)
    assert rejected.status == "rejected"

    # 3) Morning digest <= 15 lines even with many pending items
    for i in range(10):
        extra = good.model_copy(update={"id": f"extra-{i}", "status": "pending", "title": f"Draft #{i}"})
        (qdir / "pending" / f"extra-{i}.json").write_text(extra.model_dump_json(), encoding="utf-8")

    snap_file = tmp_path / "trade_snapshot.json"
    asyncio.run(
        collect_snapshot(
            hub_url="http://127.0.0.1:9",
            now_utc=datetime(2026, 12, 26, 12, 0, tzinfo=timezone.utc),
            events_path=tmp_path / "events.jsonl",
            queue_dir=qdir,
            output_path=snap_file,
        )
    )
    wp_file = tmp_path / "winning_patterns.json"
    update_winning_patterns(events_path=tmp_path / "events.jsonl", patterns_path=wp_file)

    digest_file = tmp_path / "morning_digest.md"
    digest = render_morning_digest(
        snapshot_path=snap_file,
        patterns_path=wp_file,
        queue_dir=qdir,
        output_path=digest_file,
    )
    lines = digest.strip().splitlines()
    assert len(lines) <= MAX_DIGEST_LINES, f"Digest has {len(lines)} lines > {MAX_DIGEST_LINES}"


def test_ops_telemetry_router_in_data_hub(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import ops.telemetry as tel

    tmp_events = tmp_path / "hub_events.jsonl"
    orig_record = tel.record_event
    orig_agg = tel.aggregate_metrics
    monkeypatch.setattr(tel, "record_event", lambda ev, path=tmp_events: orig_record(ev, path=tmp_events))
    monkeypatch.setattr(tel, "aggregate_metrics", lambda hours=24, path=tmp_events: orig_agg(hours=hours, path=tmp_events))

    with TestClient(_test_app) as client:
        r_post = client.post(
            "/api/ops/event",
            json={"event_type": "ib_click", "user_id": "test-u", "source": "seo", "slug": "insights-index"},
        )
        assert r_post.status_code == 200
        assert r_post.json()["ok"] is True

        r_get = client.get("/api/ops/metrics?hours=24")
        assert r_get.status_code == 200
        assert r_get.json()["metrics"]["ib_clicks"] == 1
