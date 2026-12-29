---
name: trade-content-engine
description: >-
  Generates a trader/IB growth bundle (1 short X/Facebook/Telegram market insight post, 1 short-form 45-60s
  video script, and 1 trader/IB newsletter email) strictly from verified LIVE market movers in
  ops/state/trade_snapshot.json combined with top-converting formats in ops/state/winning_patterns.json,
  including a mandatory financial disclaimer and saving all drafts to ops/queue/pending/. Use when creating
  daily or event-driven trading content.
---

# Trade Content Engine Skill

## Hard Real-Time Integrity Gate (STOP if Violated)
1. Read `ops/state/trade_snapshot.json` and `ops/state/winning_patterns.json`.
2. Inspect `live_movers` in `ops/state/trade_snapshot.json`:
   - **ONLY** use symbols whose `status == "LIVE"` and `source` is a live real feed (`binance_live`, `mt5_live`, `coinmarketcap`, `coingecko`).
   - If `live_movers` is empty (e.g. offline/standby only), **STOP immediately** and tell the user no live feed data is available. **NEVER** invent prices or quote `standby`/`mock`/`static` numbers.
   - If `XAUUSD` / `US100` is `MARKET_CLOSED` (weekend), explicitly state the TradFi market is closed and focus live price commentary on `LIVE` 24/7 feeds (e.g. `BTCUSDT`, `ETHUSDT`, `SOLUSDT`) or weekly educational orderflow structure.
3. Optional 0-token pre-filter: If filtering raw macro news or trader questions first, run `python -m ops.scripts.local_filter` before drafting.

## Output Bundle (All Saved to `ops/queue/pending/`)
Select the highest-performing topic angle & hook style from `ops/state/winning_patterns.json` (`top_patterns`), then generate **3 separate queue JSON files** matching `ops.schemas.QueueItem`:
1. **Short Social Post (`kind: "market_post"`, channel: `"x_fb_telegram"`)**:
   - Crisp Vietnamese + trader terminology (Order Flow, CVD, Liquidity Wall, Footprint), referencing exact `LIVE` price & 24h % change with UTC/VN timestamp.
   - Soft CTA linking to local/future terminal & IB onboarding tag (`?utm_source=social&utm_campaign=<id>`).
2. **Short Video Script 45–60s (`kind: "video_script"`, channel: `"reels_tiktok_shorts"`)**:
   - Structured `[0-5s Hook]`, `[5-35s Live Chart/Orderflow Breakdown]`, `[35-50s Key Level & Risk]`, `[50-60s CTA]`.
3. **Trader / IB Email Newsletter (`kind: "newsletter"`, channel: `"email_ib"`)**:
   - Clear `subject`, concise 3-bullet live market brief, 1 actionable Nexus Terminal feature tip, and tracked IB CTA.

## Mandatory Financial Disclaimer (Required in Every Item)
Append verbatim to `body` (and set `has_disclaimer: true`):
> *Miễn trừ trách nhiệm tài chính: Nội dung trên dựa trên dữ liệu thị trường theo thời gian thực chỉ nhằm mục đích thông tin và phân tích kỹ thuật, không phải lời khuyên đầu tư tài chính. Giao dịch CFD/Futures/Crypto tiềm ẩn rủi ro thua lỗ cao.*

## Human-in-the-Loop Gate
- Write drafts to `ops/queue/pending/<YYYYMMDD>_<kind>_<slug>.json` ONLY.
- **STOP** and instruct the user to review & approve via:
  ```bash
  python -m ops.scripts.approval_and_dispatch list
  python -m ops.scripts.approval_and_dispatch approve <item_id>
  ```
- Prepend a log entry to `CHANGELOG_DIARY.md` if templates or workflow config changed.
