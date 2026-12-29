# Hướng dẫn Deploy Online Miễn Phí (Cách 1 — Cloudflare Pages + Cloudflare Tunnel)

Kiến trúc **0đ/tháng**, chạy đủ 100% tính năng của **Nexus Terminal MT5**:
- **Cloudflare Pages (Free 24/7):** Host toàn bộ **Cosmic Obsidian Web Terminal** (`web_terminal/`) + **SEO Hub** (`/insights/`) + **Binance Futures 60 FPS** trực tiếp từ trình duyệt.
- **Máy Windows của bạn + Cloudflare Tunnel (Free):** Chạy `data_hub/` kết nối **MT5 Live thật** (`XAUUSD`/`US100`), **TradingView Webhook**, **CoinMarketCap**, **Ollama Local** và **4 script Ops 0-token**.

---

## Phần A — Bật Backend MT5 Live + Cloudflare Tunnel trên máy Windows (~2 phút)

1. Cài `cloudflared` (nếu chưa có):
   ```powershell
   winget install --id Cloudflare.cloudflared
   ```
2. Mở file `.env` ở thư mục gốc repo và đặt bảo mật tối thiểu:
   ```env
   TV_WEBHOOK_SECRET=chon-mot-chuoi-bi-mat-bat-ky
   HUB_CORS_ORIGINS=https://<ten-project>.pages.dev,http://localhost:5173
   # (Tùy chọn) Dán CLOUDFLARE_TUNNEL_TOKEN nếu dùng Named Tunnel cố định domain
   CLOUDFLARE_TUNNEL_TOKEN=
   ```
3. Mở sẵn ứng dụng **MetaTrader 5** trên máy Windows, sau đó chạy:
   ```powershell
   .\start_nexus_online_tunnel.ps1
   ```
   - **Chế độ nhanh (Quick Tunnel — không cần domain):** Terminal sẽ in ra URL dạng `https://<random>.trycloudflare.com`.
   - **Chế độ cố định (Named Tunnel — miễn phí với domain trên Cloudflare Zero Trust → Networks → Tunnels):** Tạo tunnel trỏ `api.<domain-cua-ban>` → `http://127.0.0.1:8000`, dán token vào `CLOUDFLARE_TUNNEL_TOKEN` trong `.env`.

---

## Phần B — Deploy Frontend & SEO lên Cloudflare Pages Free (~3 phút)

1. Đăng nhập **Cloudflare Dashboard** → **Workers & Pages** → **Create** → **Pages** → **Connect to Git** → chọn repo `jnokhoaktd/nexus-terminal-mt5`.
2. Điền thông số Build:
   - **Production branch:** `main` (hoặc `feat/cosmic-obsidian-ui` khi test trước khi merge)
   - **Root directory (Path):** `web_terminal`
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
3. Thêm **Environment variable** (Production & Preview):
   - `VITE_HUB_URL` = `https://api.<domain-cua-ban>` *(hoặc URL `https://*.trycloudflare.com` ở Phần A)*
4. Bấm **Save and Deploy**.
   - Terminal online tại: `https://<ten-project>.pages.dev/`
   - Trang SEO Insights tại: `https://<ten-project>.pages.dev/insights/` (đã có sẵn `_redirects`, `_headers` và `runtime-config.js` tự nối vào `VITE_HUB_URL`).

---

## Phần C — Kết nối TradingView Webhook & Lịch Ops 07:30 sáng VN

1. **TradingView Alert Webhook URL:**
   ```text
   https://api.<domain-cua-ban>/webhook/tradingview
   ```
   *(Nhớ kèm `"secret"` khớp `TV_WEBHOOK_SECRET` trong JSON alert).*
2. **Bật lịch Ops 0-token 07:30 sáng VN mỗi ngày trên Windows (PowerShell):**
   ```powershell
   schtasks /Create /TN "NexusTerminal_MorningOps" /TR "powershell -NoProfile -WindowStyle Hidden -Command \"Set-Location '$PWD'; python -m ops.scripts.collect_trade_snapshot; python -m ops.scripts.morning_digest\"" /SC DAILY /ST 07:30 /F
   ```
3. **Lưu ý cuối tuần:** Thứ 7/Chủ nhật khi `XAUUSD`/`US100` đóng cửa, `collect_trade_snapshot.py` tự gắn `MARKET_CLOSED` (không báo lỗi giả), trong khi Crypto trên Binance vẫn chạy live 24/7.
