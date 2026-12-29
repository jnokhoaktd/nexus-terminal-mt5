---
name: trade-health-and-data
description: >-
  Diagnoses Nexus Terminal MT5 backend uptime, live price feed latency/integrity (MT5, Binance, CoinMarketCap),
  WebSocket/API errors, and frontend console error rates from ops/state/trade_snapshot.json, then proposes
  targeted in-repo patches while ignoring MARKET_CLOSED weekend states. Use when checking system health,
  feed anomalies, or debugging production/local errors.
---

# Trade Health & Data Integrity Skill

## Token & Data Rules
- **NEVER** read raw logs (`ops/state/events.jsonl`, `*.log`).
- Read **ONLY** `ops/state/trade_snapshot.json` (`<= 800` tokens). If stale (> 30 min) or missing, refresh it first via 0-token Python:
  ```bash
  python -m ops.scripts.collect_trade_snapshot
  ```

## Workflow
1. **Inspect `feeds` in `ops/state/trade_snapshot.json`**:
   - For each feed (`data_hub`, `mt5_xauusd`, `mt5_us100`, `binance_futures`, `marketcap`):
     - `LIVE`: Healthy if latency `< 1500 ms` (local hub `< 300 ms`). Flag warning if latency exceeds threshold.
     - `MARKET_CLOSED`: **Expected on Sat/Sun (Fri 22:00 UTC → Sun 22:00 UTC)** for `XAUUSD` / `US100` / TradFi symbols. **DO NOT** raise an error or propose a bug fix.
     - `STANDBY`: MT5 terminal is closed or running off-Windows during market open, or MarketCap fell back to `static`. Mark as **NON-PUBLISHABLE** (blocks content engine from quoting prices) and note local MT5 terminal needs to be opened for live TradFi quotes.
     - `ERROR`: Real outage or timeout. Investigate the matching source module immediately.
2. **Inspect `metrics_24h` & `top_errors`**:
   - Check `api_errors` and `frontend_errors`. If `> 0`, inspect ONLY the specific offending file (e.g., `data_hub/sources/mt5_bridge.py`, `data_hub/sources/marketcap.py`, `web_terminal/src/feeds/binance.ts`, `web_terminal/src/feeds/hub.ts`).
3. **Propose Patch (Local-First + Human-in-the-Loop)**:
   - Draft the minimal code fix locally, run `pytest ops/tests data_hub/tests` and `cd web_terminal && npx tsc --noEmit`.
   - Write a patch/deploy summary item (`kind: "deploy_patch"`) into `ops/queue/pending/` so the founder can review before any `git push` or online deploy.
   - Prepend the completed fix/audit entry to the top of `CHANGELOG_DIARY.md`.
