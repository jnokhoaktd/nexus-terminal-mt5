---
name: trade-closed-loop
description: >-
  Runs the weekly closed-loop attribution analysis comparing dispatched posts and SEO pages against
  new trader signups and IB link clicks, then ranks and writes the top 5 highest-converting topics and
  formats into ops/state/winning_patterns.json. Use for weekly growth reviews or updating content strategy.
---

# Trade Closed-Loop Attribution Skill

## Token Discipline
- **NEVER** read `ops/state/events.jsonl` raw lines directly.
- Run the 0-token Python aggregator first to compute compact attribution metrics:
  ```bash
  python -m ops.scripts.collect_trade_snapshot --update-attribution
  ```
- Then read **ONLY** `ops/state/trade_snapshot.json` and `ops/state/winning_patterns.json`.

## Workflow
1. **Review Attribution Scoreboard**:
   - Each content item / SEO slug is scored by the Python aggregator using weighted conversions:
     `score = (signups * 5.0) + (ib_clicks * 2.0) + (page_views * 0.1)`.
   - Inspect `top_patterns` in `ops/state/winning_patterns.json` (strictly capped at Top 5 patterns).
2. **Synthesize Actionable Adjustments**:
   - Identify which channel (`x_fb_telegram`, `reels_tiktok_shorts`, `email_ib`, `seo`), hook angle, and asset focus (`BTCUSDT`, `XAUUSD`, `Orderflow/Footprint`, `IB Guide`) produced the highest conversion per effort.
   - Refine `recommended_next_hooks` and `avoid_topics` inside `ops/state/winning_patterns.json` (preserving schema validity).
3. **Output & Approval**:
   - Draft next week's 3-topic content plan as a review item (`kind: "weekly_plan"`) inside `ops/queue/pending/`.
   - Prepend a concise summary entry to the top of `CHANGELOG_DIARY.md`.
