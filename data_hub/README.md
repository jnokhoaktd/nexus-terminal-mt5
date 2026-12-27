# NEXUS Unified 4-Source Data Hub (`data_hub/`)

FastAPI data gateway serving the **Cosmic Obsidian Spatial UI** (`web_terminal/`) across four data feeds with zero-crash fallbacks:

1. **Binance Futures (Direct Client Stream)** — `wss://fstream.binance.com/stream` (`@aggTrade`, `@depth20@100ms`, `@kline_1m`, `!miniTicker@arr`).
2. **MetaTrader 5 Bridge** — `ws://localhost:8000/ws/mt5/{symbol}` + `GET /api/mt5/journal`. Mirrors the repository's existing MT5 tick/CVD/position logic and automatically degrades to deterministic `standby`/`mock` mode when MetaTrader 5 is closed or running on Linux/macOS.
3. **TradingView Pine Webhooks + Signal Bus** — `POST /webhook/tradingview`, `GET /api/signals/levels`, `POST /api/signals/test`, and `ws://localhost:8000/ws/signals` for live `CALL_WALL`, `PUT_WALL`, `POC`, and `SETUP` overlays.
4. **CoinMarketCap & Macro Calendar** — `GET /api/marketcap/overview` (60s TTL cache; automatic `CoinMarketCap -> CoinGecko -> Binance -> Static` fallback chain) + `GET /api/calendar/economic` (15m cache; `ForexFactory -> Synthetic` fallback).

## Quick Start

```bash
pip install -r data_hub/requirements.txt
python -m uvicorn data_hub.main:app --host 127.0.0.1 --port 8000
```

## TradingView Pine Script v5 `alert()` Setup

1. Expose your local port `8000` with a public HTTPS tunnel (TradingView webhooks require HTTPS on port 80/443):
   ```bash
   cloudflared tunnel --url http://127.0.0.1:8000
   # or: ngrok http 8000
   ```
2. Set your TradingView Alert **Webhook URL** to:
   ```text
   https://<your-tunnel-domain>/webhook/tradingview
   ```
3. Example Pine Script `alert()` call:
   ```pine
   //@version=5
   indicator("NEXUS Cosmic Levels", overlay=true)
   secret = "optional-secret-matching-TV_WEBHOOK_SECRET"
   if barstate.isconfirmed
       payload = '{"secret":"' + secret + '","symbol":"' + syminfo.ticker + '","type":"POC","price":' + str.tostring(close) + ',"timeframe":"' + timeframe.period + '","note":"Session POC Shift"}'
       alert(payload, alert.freq_once_per_bar_close)
   ```
4. Test locally anytime without TradingView Pro using:
   ```bash
   curl -X POST "http://127.0.0.1:8000/api/signals/test?symbol=BTCUSDT"
   ```
