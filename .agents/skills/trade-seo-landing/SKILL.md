---
name: trade-seo-landing
description: >-
  Creates or updates keyword-targeted Vietnamese/English trader SEO landing pages and market analysis
  articles inside web_terminal/public/insights/ so they preview locally on Vite (localhost:5173/insights/)
  before online deployment, with structured JSON-LD, IB conversion tracking, and mandatory disclaimer.
  Use when targeting trader search keywords or expanding organic acquisition pages.
---

# Trade SEO Landing Skill (Local-First)

## Architecture Alignment
- The Cosmic Obsidian frontend (`web_terminal/`) is a Vite 5 + React 18 SPA.
- Static SEO landing pages live in **`web_terminal/public/insights/<slug>.html`**, indexed by **`web_terminal/public/insights/index.html`** and **`web_terminal/public/sitemap.xml`**.
- This ensures 100% static crawlability (zero SSR runtime overhead, zero extra npm packages) and instant local preview at `http://localhost:5173/insights/<slug>.html`.

## Workflow
1. **Inputs**: Read `ops/state/winning_patterns.json` (high-converting topics) and `ops/state/trade_snapshot.json` (if citing live market metrics, ONLY cite `status == "LIVE"` values; otherwise write evergreen technical/orderflow guides).
2. **Generate or Update SEO Page (`web_terminal/public/insights/<slug>.html`)**:
   - Match the Cosmic Obsidian aesthetic (`#040507` void background, obsidian glass cards, `Inter` + `JetBrains Mono`, responsive layout).
   - Include complete `<title>`, `<meta name="description">`, OpenGraph tags, `<script type="application/ld+json">` (`Article` / `FAQPage`), semantic `<h1>`–`<h3>` matching target trader search intent, and a link back to the interactive terminal (`/`).
   - Add IB / Signup CTA links carrying `data-ib-cta="<slug>"` and a tiny inline beacon posting `{event_type: "ib_click", slug: "<slug>", source: "seo"}` to `http://127.0.0.1:8000/api/ops/event` (graceful no-op when hub is offline).
   - **Mandatory Disclaimer**: Include the financial risk disclaimer block in the article footer.
3. **Update Index & Sitemap**:
   - Add the new article card to `web_terminal/public/insights/index.html` and add its `<url>` entry to `web_terminal/public/sitemap.xml`.
4. **Verify Locally & Queue for Deploy Approval**:
   - Run `cd web_terminal && npm run build` to confirm `dist/insights/<slug>.html` emits cleanly.
   - Create a release review item (`kind: "seo_release"`) in `ops/queue/pending/` so the founder checks the page locally (`http://localhost:5173/insights/<slug>.html`) before approving any online deployment.
   - Prepend an entry to the top of `CHANGELOG_DIARY.md`.
