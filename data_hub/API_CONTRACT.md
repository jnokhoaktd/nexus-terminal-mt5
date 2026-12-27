# NEXUS Data Hub — API Contract (v1)

Base: `http://localhost:8000` (configurable via `HUB_PORT`). All JSON. CORS open for local dev.
Every payload carries `ts` (epoch ms) where relevant. Every source degrades gracefully: the hub
never 500s because an upstream (MT5 / CMC / CoinGecko / Binance) is offline.

## Health
`GET /api/health` →
```json
{ "status": "ok", "version": "1.0.0", "ts": 0,
  "sources": {
    "mt5":         { "state": "live|standby", "detail": "..." },
    "tradingview": { "state": "live", "detail": "N levels cached", "secret_required": false },
    "marketcap":   { "state": "live|fallback|offline", "provider": "coinmarketcap|coingecko|binance|static" },
    "binance":     { "state": "client-direct", "detail": "wss://fstream.binance.com/stream" }
  } }
```

## MT5 bridge
`WS /ws/mt5/{symbol}` — pushes ~5–20 Hz:
```json
{ "type": "mt5_tick", "mode": "live|standby", "connected": true, "symbol": "XAUUSD", "ts": 0,
  "bid": 0.0, "ask": 0.0, "spread": 0.0,
  "account": { "login": 0, "balance": 0.0, "equity": 0.0, "profit": 0.0 },
  "candle": { "time": 0, "open": 0, "high": 0, "low": 0, "close": 0, "volume": 0 },
  "tape": { "time": "HH:MM:SS", "price": 0.0, "vol": 0.0, "side": "ASK|BID|MID" },
  "orderflow": { "cvd": 0.0, "buy_vol": 0.0, "sell_vol": 0.0 },
  "positions": [ { "ticket": 0, "symbol": "", "type": "BUY|SELL", "volume": 0, "open": 0, "sl": 0, "tp": 0, "profit": 0, "source": "AI_BOT|MANUAL" } ] }
```
In `standby` mode (MT5 not installed / terminal closed) the hub streams a deterministic synthetic
random-walk so the UI stays alive; `connected=false`, `mode="standby"`.

`GET /api/mt5/journal?days=120` →
```json
{ "mode": "live|mock", "ts": 0, "starting_balance": 10000.0,
  "trades": [ { "id": "", "symbol": "", "side": "BUY|SELL", "volume": 0.0,
                "open_time": 0, "close_time": 0, "open_price": 0.0, "close_price": 0.0,
                "pnl": 0.0, "r_multiple": 0.0, "setup": "" } ],
  "summary": { "net_pnl": 0, "win_rate": 0, "profit_factor": 0, "max_drawdown": 0,
               "expectancy": 0, "avg_win": 0, "avg_loss": 0, "trades": 0 } }
```
Times are epoch **seconds**. Trades sorted ascending by `close_time`.

## TradingView
`POST /webhook/tradingview` — accepts JSON (or plain text containing JSON) from Pine `alert()`:
```json
{ "secret": "optional, must equal TV_WEBHOOK_SECRET if set",
  "symbol": "BTCUSDT", "type": "CALL_WALL|PUT_WALL|POC|SETUP", "price": 0.0,
  "side": "LONG|SHORT (optional, SETUP)", "note": "optional", "timeframe": "optional" }
```
Also accepts aliases `kind`/`level` for `type`, `ticker` for `symbol`, `close` for `price`.
Returns `{ "ok": true, "level": Level }`; 401 on bad secret, 422 on bad payload.

`Level` = `{ "id": "", "symbol": "BTCUSDT", "kind": "CALL_WALL|PUT_WALL|POC|SETUP", "price": 0.0,
"side": "LONG|SHORT|null", "note": "", "timeframe": "", "source": "tradingview|test", "ts": 0 }`
Symbols normalised: uppercase, strip exchange prefix (`BINANCE:BTCUSDT.P` → `BTCUSDT`).
Latest level per (symbol, kind) is retained (SETUP keeps last 20).

`GET /api/signals/levels?symbol=BTCUSDT` → `{ "levels": [Level] }` (all symbols if omitted)
`POST /api/signals/test?symbol=BTCUSDT&price=` → fabricates a realistic set of 4 levels around
`price` (or around the last Binance price fetched by REST, fallback 100000) and broadcasts them.
`WS /ws/signals` → on connect `{ "type": "snapshot", "levels": [Level] }`, then
`{ "type": "level", "level": Level }` per alert; `{ "type": "ping", "ts": 0 }` every 15s.

## CoinMarketCap macro
`GET /api/marketcap/overview?limit=30` (60 s cache) →
```json
{ "provider": "coinmarketcap|coingecko|binance|static", "cached": false, "ts": 0,
  "global": { "total_market_cap": 0, "total_volume_24h": 0, "btc_dominance": 0,
              "eth_dominance": 0, "market_cap_change_24h": 0, "active_cryptocurrencies": 0 },
  "assets": [ { "rank": 1, "symbol": "BTC", "name": "Bitcoin", "price": 0, "market_cap": 0,
                "volume_24h": 0, "change_1h": 0, "change_24h": 0, "change_7d": 0 } ] }
```
Chain: CMC (if `CMC_API_KEY`) → CoinGecko public → Binance 24h tickers (market cap estimated
from static circulating supply table) → static snapshot.

## Economic calendar
`GET /api/calendar/economic` (15 min cache) →
`{ "provider": "forexfactory|synthetic", "ts": 0, "events": [ { "id": "", "time": 0 (epoch s),
"country": "USD", "title": "", "impact": "high|medium|low|holiday", "forecast": "", "previous": "", "actual": "" } ] }`
