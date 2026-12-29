# CHANGELOG DIARY — Nexus Terminal MT5

> Quy tắc bắt buộc (từ `AGENTS.md`): Mọi cập nhật code, skill, script hoặc cấu hình đều phải ghi **mới nhất lên đầu file** ngay sau khi hoàn tất.

---

## [2026-12-29] Cấu hình Deploy Free Cách 1 (Cloudflare Pages + Cloudflare Tunnel)
- **Mục tiêu:** Chuẩn bị sẵn bộ cấu hình triển khai miễn phí 0đ/tháng (Frontend + SEO tĩnh 24/7 trên Cloudflare Pages, Backend `data_hub/` + MT5 Live + Ollama + Ops 0-token chạy trên Windows qua Cloudflare Tunnel).
- **Backend (`data_hub/`):** Thêm `HUB_CORS_ORIGINS` trong `data_hub/config.py` và nối vào `CORSMiddleware` của `data_hub/main.py` để siết domain khi public online.
- **Frontend (`web_terminal/`):** Thêm `public/_redirects`, `public/_headers`, plugin `runtime-config.js` trong `vite.config.ts` (tự nhúng `VITE_HUB_URL` cho trang SEO tĩnh), và cập nhật `public/insights/index.html` đọc `window.__NEXUS_HUB_URL__`.
- **Launcher & Hướng dẫn:** Tạo `start_nexus_online_tunnel.ps1` (hỗ trợ cả Quick Tunnel và Named Tunnel qua `CLOUDFLARE_TUNNEL_TOKEN`), `DEPLOY_CLOUDFLARE_FREE.md`, và bổ sung biến mới vào `.env.example`.
- **Trạng thái kiểm thử:** Đã pass `12/12` `pytest` (`ops/tests` + `data_hub/tests`), `tsc --noEmit` + `npm run build` (0 lỗi, sinh sạch `dist/runtime-config.js`, `dist/_redirects`, `dist/_headers`, `dist/insights/index.html`) và kiểm tra hiển thị trực quan trên trình duyệt. Đã đẩy lên nhánh `feat/cosmic-obsidian-ui` (PR #2) theo xác nhận của founder.

## [2026-12-29] Khởi tạo Hệ thống Vận hành Khép kín (Closed-Loop Solo-Founder OS — Local-First)
- **Mục tiêu:** Tích hợp in-place hạ tầng Ops + Growth 0-token, toàn vẹn giá real-time và duyệt tay Human-in-the-Loop vào `nexus-terminal-mt5` (chạy & kiểm thử local trước khi deploy online).
- **Cấu hình AI & Luật:** Tạo `AGENTS.md` (<100 dòng), `.agents/rules/ops-permissions.md`, `ops/config/permissions.json`, `ops/config/schedule.json` (cron `30 7 * * *` `Asia/Ho_Chi_Minh`).
- **4 On-Demand Skills (`.agents/skills/`):** `trade-health-and-data`, `trade-content-engine`, `trade-seo-landing`, `trade-closed-loop`.
- **Bộ 4 Script 0-Token (`ops/scripts/`, Python + Pydantic v2):** `collect_trade_snapshot.py` (nén `<= 800` token + phân biệt `LIVE`/`MARKET_CLOSED`/`ERROR`), `local_filter.py` (Ollama local + rule-based fallback), `approval_and_dispatch.py` (duyệt queue `pending` → `approved` → `dispatch` dry-run mặc định), `morning_digest.py` (`<= 15` dòng).
- **Tích hợp Local Telemetry & SEO:** Gắn local JSONL router `/api/ops/event` & `/api/ops/metrics` vào `data_hub/main.py`, hook telemetry nhẹ `web_terminal/src/lib/opsTelemetry.ts`, và trang mục lục SEO local `web_terminal/public/insights/index.html`.
- **Trạng thái kiểm thử local:** Đã pass `12/12` `pytest` (`ops/tests` + `data_hub/tests`), `tsc --noEmit` + `npm run build` (0 lỗi, build sạch `dist/insights/index.html` & `dist/sitemap.xml`), `AGENTS.md` = `35` dòng (<100), `trade_snapshot.json` <= `800` tokens, `morning_digest.md` <= `15` dòng. Chưa push/deploy online (chờ duyệt).
