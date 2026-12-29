---
trigger: always_on
---
# Ops & Growth Permission Rules (Human-in-the-Loop)

Follow `ops/config/permissions.json` strictly on every turn:

## ALLOW (Local, Read-Only, or Draft-Only)
- Read `ops/state/trade_snapshot.json`, `ops/state/winning_patterns.json`, `ops/reports/morning_digest.md`.
- Run 0-token local scripts:
  - `python -m ops.scripts.collect_trade_snapshot`
  - `python -m ops.scripts.local_filter`
  - `python -m ops.scripts.morning_digest`
  - `python -m ops.scripts.approval_and_dispatch list|show`
  - `python -m ops.scripts.approval_and_dispatch dispatch` (default `--dry-run` ONLY)
- Write new content/patch drafts into `ops/queue/pending/`.
- Run local test suites & builds (`pytest`, `npx tsc --noEmit`, `npm run build`) and preview locally on `localhost`.

## ASK (Mandatory User Confirmation Before Execution)
- Publishing any social post, Telegram/Discord alert, or webhook (`approval_and_dispatch.py dispatch --live`).
- Sending any email / newsletter via SMTP or third-party email API.
- Approving items in `ops/queue/pending/` on the user's behalf (`approve` belongs to the human founder unless explicitly instructed).
- Deploying `web_terminal/` or `data_hub/` to any online server, cloud host, or public domain.
- Running `git push`, opening/merging PRs, or editing `.env` credentials/secrets.

## DENY (Never Execute)
- Publishing market analysis or alerts containing `standby`, `mock`, `static`, `simulated`, or stale prices.
- Publishing market-facing content without the mandatory financial risk disclaimer.
- Raising critical error alerts for `XAUUSD` / `US100` / TradFi feeds during `MARKET_CLOSED` weekend hours.
- Dumping raw logs (`ops/state/events.jsonl`, `*.log`) directly into LLM context.
