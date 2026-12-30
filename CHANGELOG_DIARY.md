# CHANGELOG DIARY — Nexus Terminal MT5

> Quy tắc bắt buộc (từ `AGENTS.md`): Mọi cập nhật code, skill, script hoặc cấu hình đều phải ghi **mới nhất lên đầu file** ngay sau khi hoàn tất.

---

## [2026-12-30 22:06 +07] Merge PR #1 `feat/ai-quant-model` vào `main` (`c951509`)
- `2026-12-30 22:06 +07` | Merge PR #1 `feat/ai-quant-model` vào `main` (`--no-ff`, merge commit `c951509`, xử lý 4 conflict nhỏ tại `.gitignore`, `main.py`, `requirements.txt`, `tests/test_signal_lab.py`) | **Module chính:** `ml_engine/{features,validation,train,backtest,inference_service,signal_lab,api,mt5_compat,data_generator,run_pipeline}.py`, `main.py` (thêm `/nexus_signal_lab.js`), `legacy_terminal.html`, `nexus_signal_lab.js`, `nexus_web_bridge.js`. **Thuật toán ML thực tế:** Causal `GaussianHMM` (`hmmlearn`) Regime Filter, `LightGBM` (`LGBMClassifier`) & `CatBoost` (`CatBoostClassifier`) Primary + `LightGBM` Meta-Labeler (Optuna tuning, Triple-Barrier Labeling, Purged 5-Fold CV & Purged Walk-Forward, Kelly sizing), `Benjamini-Hochberg FDR` Signal Lab, xuất & suy luận CPU `ONNX Runtime` | **pytest:** `36 passed` (`tests/test_ml_engine.py` + `tests/test_signal_lab.py`, 0 failed).

## [2026-12-29] Mở khóa Live 3D WebGL Studio cho 6 Lab & Sửa triệt để lỗi 404 SEO Hub trên GitHub Pages
- **Sửa lỗi 404 SEO Hub:** Sửa `resolveAppBase()` trong `frontend/src/workspaces/QuantLabWorkspace.tsx` (tự xử lý cả `/nexus-terminal-mt5` thiếu dấu `/` cuối) và đổi toàn bộ link trong `insights/index.html` từ `/` sang `../` để không bao giờ rớt về trang 404 gốc GitHub.
- **Mở Live 3D Studio trên Web Online:** Tạo [`QuantStudioCanvas3D.tsx`](frontend/src/workspaces/quantlab/QuantStudioCanvas3D.tsx) (Three.js Cosmic Obsidian `#05070D`, đọc dữ liệu thật Binance `PAXGUSDT × BTCUSDT`, nút xoay camera `Orbit`, chuyển khung `16:9` / `9:16`) hiển thị ngay cho đủ 6 Lab mà vẫn giữ nguyên cổng kiểm định `# TODO(KHOA)` & `ONNX Export: LOCKED` ở tab `#TODO(KHOA) & Gate`.
- **Build & Deploy:** Chạy `tsc --noEmit && npm run build` (0 lỗi), cập nhật `index.html`, `assets/`, `insights/`, đẩy lên `main`.

## [2026-12-29] Gộp lên `main` & Cập nhật trực tiếp Web Online GitHub Pages (`https://jnokhoaktd.github.io/nexus-terminal-mt5/`)
- **Tích hợp trên `main` (`63cd052`):** Giữ nguyên toàn bộ Cosmic Galaxy / AI Market Brain / Signal Lab / MCP Bridge trên `main`, bổ sung workspace thứ 7 **Quant 3D Studio (phím `7`)** vào `frontend/` (`QuantLabWorkspace.tsx`, `FloatingDock.tsx`, `CosmicGalaxyScene.tsx`, `App.tsx`, `types.ts`) cùng nút mở **SEO Hub (`insights/index.html`)**.
- **Gộp module:** Mang đầy đủ `AGENTS.md` (29 dòng), `.agents/`, `ops/`, `quant_labs/` (6 lab `# TODO(KHOA)` + `data_loader.py` dữ liệu thật), `scripts/verify_mt5_lab.py`, `scripts/render_quant_scene.py`, `state/mt5_lab_status.json`, `start_nexus_online_tunnel.ps1`, `DEPLOY_CLOUDFLARE_FREE.md` vào `main`.
- **Build GitHub Pages:** Chạy `cd frontend && npx tsc --noEmit && npm run build` (0 lỗi), xuất thẳng `index.html`, `assets/`, `insights/`, `quant_studio/` ra thư mục gốc và pass `6/6` `pytest ops/tests`.

## [2026-12-29] Tích hợp Quant Lab & 3D Studio lên Web Terminal Online (`Alt+7`)
- **Backend (`data_hub/main.py`):** Thêm endpoint chỉ đọc `GET /api/quant-lab/status` trả file nén `state/mt5_lab_status.json` (`< 500` tokens).
- **Frontend (`web_terminal/`):** Tạo workspace thứ 7 [`QuantLabWorkspace.tsx`](web_terminal/src/workspaces/QuantLabWorkspace.tsx) (`Alt+7` trên `FloatingDock.tsx`) gộp **Anti-Overfitting Signal Lab** & **3D Volatility Terrain**, hỗ trợ khung `16:9 Studio` / `9:16 Reels`, đọc live `/api/quant-lab/status` + fallback tĩnh `/quant_studio/manifest.json` cho Cloudflare Pages 24/7.
- **Kiểm thử & Đẩy Online:** Đã pass `12/12` `pytest`, `tsc --noEmit`, `npm run build` (0 lỗi) và push lên nhánh `feat/cosmic-obsidian-ui` (tự cập nhật PR #2 & Cloudflare Pages).

## [2026-12-29] Dựng Quant Research Lab & Visual 3D Studio (6 Lab `# TODO(KHOA)`)
- **Backup & Luật AI:** Tạo nhánh backup `backup/pre-mt5-quant-lab`; rút gọn `AGENTS.md` còn **29 dòng** (`<= 60`), khóa luật cấm AI viết hộ `# TODO(KHOA)`, bắt buộc Zero Look-Ahead Bias, Walk-Forward OOS và Defense Gate trước khi mở Lab mới / export ONNX.
- **Dữ liệu thật (`quant_labs/data_loader.py`):** Tải dữ liệu lịch sử/live thực theo chuỗi ưu tiên `MT5 (broker suffix) -> Binance REST (PAXGUSDT/BTCUSDT) -> Yahoo Finance (GC=F, NQ=F, DX-Y.NYB)` kèm `source_badge`, tuyệt đối không có mảng giá mock cứng.
- **6 Lab định lượng (`quant_labs/lab_01..06/`):** Dựng đủ khung `# TODO(KHOA)` + docstring công thức LaTeX cho cả 6 lab, kèm bộ starter README đầy đủ cho `lab_01_dom_voxels` và `lab_02_tail_copula`.
- **0-Token Verifier & 3D Studio (`scripts/`):** Tạo `scripts/verify_mt5_lab.py` (chấm toán + Zero Look-Ahead + OOS, xuất `state/mt5_lab_status.json` chỉ `168/500` tokens) và `scripts/render_quant_scene.py` (khóa cứng khi chưa `PASSED`, xuất WebGL/Plotly 3D Cosmic Obsidian `#05070D` có nút xoay camera mượt và chuyển khung `16:9` / `9:16`).
- **Kiểm thử:** `AGENTS.md` = 29 dòng, `verify_mt5_lab.py --all` = `168/500` tokens, render gate chặn đúng `TODO_KHOA`, `fetch_real_ohlcv("XAUUSD", "M1")` kéo thành công `BINANCE_SPOT:PAXGUSDT`, và `pytest ops/tests data_hub/tests` = `12/12 passed`.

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
