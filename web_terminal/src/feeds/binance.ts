import { useTerminal, WATCHLIST } from '../store/useTerminal';
import { market, niceStep } from './market';
import { hashString, mulberry32 } from '../lib/format';
import type { MiniTicker } from '../types';

const WS_URL = 'wss://fstream.binance.com/stream';
const REST_URL = 'https://fapi.binance.com';

/** Seed prices for the offline simulator (only used when Binance is unreachable). */
const SIM_SEED: Record<string, number> = {
  BTCUSDT: 97000, ETHUSDT: 3400, SOLUSDT: 190, BNBUSDT: 690, XRPUSDT: 2.2, DOGEUSDT: 0.32,
  ADAUSDT: 0.9, AVAXUSDT: 38, LINKUSDT: 22, SUIUSDT: 4.2, TONUSDT: 5.6, LTCUSDT: 105,
};

const streamsFor = (s: string) => {
  const l = s.toLowerCase();
  return [`${l}@aggTrade`, `${l}@depth20@100ms`, `${l}@kline_1m`];
};

/**
 * Direct Binance USDⓈ-M Futures combined-stream client.
 * - One socket: `<sym>@aggTrade`, `<sym>@depth20@100ms`, `<sym>@kline_1m` + `!miniTicker@arr` (watchlist).
 * - Symbol switches use SUBSCRIBE / UNSUBSCRIBE frames on the live socket (no reconnect).
 * - Exponential back-off reconnect; after repeated failures a local simulator keeps the UI alive.
 */
class BinanceFeed {
  private ws: WebSocket | null = null;
  private symbol = 'BTCUSDT';
  private retries = 0;
  private reqId = 1;
  private reconnectTimer: number | undefined;
  private uiTimer: number | undefined;
  private simTimer: number | undefined;
  private lastMsg = 0;
  private started = false;
  private simulated = false;
  private uiTick = 0;

  start(symbol: string): void {
    this.symbol = symbol;
    if (this.started) return;
    this.started = true;
    market.reset(symbol);
    void this.loadHistory(symbol);
    this.connect();
    // Throttled bridge from mutable market state -> React store (4 Hz).
    window.clearInterval(this.uiTimer);
    this.uiTimer = window.setInterval(() => this.pushUi(), 250);
  }

  switchSymbol(symbol: string): void {
    if (symbol === this.symbol) return;
    const prev = this.symbol;
    this.symbol = symbol;
    market.reset(symbol);
    const seed = market.minis.get(symbol)?.price;
    if (seed) market.step = niceStep(seed);
    void this.loadHistory(symbol);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ method: 'UNSUBSCRIBE', params: streamsFor(prev), id: this.reqId++ }));
      this.ws.send(JSON.stringify({ method: 'SUBSCRIBE', params: streamsFor(symbol), id: this.reqId++ }));
    }
    if (this.simulated) this.seedSimulator();
  }

  private async loadHistory(symbol: string): Promise<void> {
    try {
      const r = await fetch(`${REST_URL}/fapi/v1/klines?symbol=${symbol}&interval=1m&limit=500`);
      if (!r.ok) throw new Error(String(r.status));
      const rows = (await r.json()) as Array<Array<string | number>>;
      if (symbol !== this.symbol) return;
      market.seedKlines(rows.map((k) => [+k[0], +k[1], +k[2], +k[3], +k[4], +k[5], +k[9]]));
    } catch {
      if (symbol === this.symbol && !market.candles.length) this.seedSyntheticHistory(symbol);
    }
  }

  private connect(): void {
    window.clearTimeout(this.reconnectTimer);
    useTerminal.getState().setBinance(this.simulated ? 'simulated' : 'connecting');
    const url = `${WS_URL}?streams=${[...streamsFor(this.symbol), '!miniTicker@arr'].join('/')}`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.retries = 0;
      this.lastMsg = Date.now();
    };
    ws.onmessage = (ev) => {
      this.lastMsg = Date.now();
      if (this.simulated) this.stopSimulator();
      if (useTerminal.getState().binance !== 'live') useTerminal.getState().setBinance('live');
      this.handle(ev.data as string);
    };
    ws.onerror = () => ws.close();
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    this.retries++;
    if (this.retries >= 2 && !this.simulated) this.startSimulator();
    const delay = Math.min(30000, 1000 * 2 ** Math.min(this.retries, 5));
    useTerminal.getState().setBinance(this.simulated ? 'simulated' : 'down');
    this.reconnectTimer = window.setTimeout(() => this.connect(), delay);
  }

  private handle(raw: string): void {
    const msg = JSON.parse(raw) as { stream?: string; data?: unknown };
    if (!msg.stream || !msg.data) return;
    const stream = msg.stream;
    if (stream === '!miniTicker@arr') {
      for (const m of msg.data as Array<Record<string, string | number>>) {
        const s = String(m.s);
        const c = +m.c;
        const o = +m.o;
        market.minis.set(s, {
          symbol: s, price: c, open: o, high: +m.h, low: +m.l, volume: +m.v, quoteVolume: +m.q,
          change: o ? ((c - o) / o) * 100 : 0, ts: +m.E,
        });
      }
      return;
    }
    const sym = stream.split('@')[0].toUpperCase();
    if (sym !== this.symbol) return; // late frame from an unsubscribed symbol
    const d = msg.data as Record<string, unknown>;
    if (stream.endsWith('@aggTrade')) {
      market.onTrade(+(d.T as number), +(d.p as string), +(d.q as string), Boolean(d.m));
    } else if (stream.includes('@depth')) {
      market.onDepth(+(d.E as number), d.b as Array<[string, string]>, d.a as Array<[string, string]>);
    } else if (stream.includes('@kline')) {
      const k = d.k as Record<string, string | number | boolean>;
      market.onKline(+k.t, +k.o, +k.h, +k.l, +k.c, +k.v, +k.V, Boolean(k.x));
    }
  }

  private pushUi(): void {
    const st = useTerminal.getState();
    const mini = market.minis.get(this.symbol);
    st.setTicker({
      price: market.lastPrice,
      change: mini?.change ?? 0,
      high: mini?.high ?? NaN,
      low: mini?.low ?? NaN,
      quoteVolume: mini?.quoteVolume ?? 0,
      cvd: market.cvd,
      buyVol: market.buyVol,
      sellVol: market.sellVol,
      tradesPerSec: market.tradesPerSec,
    });
    // Watchlist refresh at 1 Hz is plenty.
    if (this.uiTick++ % 4 === 0) {
      const minis: Record<string, MiniTicker> = {};
      for (const s of WATCHLIST) {
        const m = market.minis.get(s);
        if (m) minis[s] = m;
      }
      st.setMinis(minis);
    }
    // Stale socket watchdog (Binance pings every few minutes but data flows constantly).
    if (!this.simulated && this.ws && Date.now() - this.lastMsg > 15000) this.ws.close();
  }

  // ---------------------------------------------------------------- offline simulator

  private simPrice = 0;
  private simRand = mulberry32(1);

  private startSimulator(): void {
    this.simulated = true;
    useTerminal.getState().setBinance('simulated');
    this.seedSimulator();
    this.simTimer = window.setInterval(() => this.simTick(), 100);
  }

  private stopSimulator(): void {
    this.simulated = false;
    window.clearInterval(this.simTimer);
    market.reset(this.symbol);
    void this.loadHistory(this.symbol);
  }

  private seedSimulator(): void {
    this.simRand = mulberry32(hashString(this.symbol));
    if (!market.candles.length) this.seedSyntheticHistory(this.symbol);
    this.simPrice = market.lastPrice || SIM_SEED[this.symbol] || 100;
    for (const s of WATCHLIST) {
      if (market.minis.has(s)) continue;
      const p = SIM_SEED[s] ?? 10;
      const r = mulberry32(hashString(s));
      const ch = (r() - 0.45) * 8;
      market.minis.set(s, {
        symbol: s, price: p, open: p / (1 + ch / 100), high: p * 1.03, low: p * 0.97,
        volume: 1e6 * r(), quoteVolume: p * 1e6 * (0.5 + r()), change: ch, ts: Date.now(),
      });
    }
  }

  private seedSyntheticHistory(symbol: string): void {
    const r = mulberry32(hashString(symbol) ^ 0x9e37);
    let p = SIM_SEED[symbol] ?? 100;
    const now = Math.floor(Date.now() / 60000) * 60000;
    const rows: Array<[number, number, number, number, number, number, number]> = [];
    for (let i = 300; i >= 0; i--) {
      const o = p;
      const c = o * (1 + (r() - 0.5) * 0.004);
      const h = Math.max(o, c) * (1 + r() * 0.0015);
      const l = Math.min(o, c) * (1 - r() * 0.0015);
      const v = 50 + r() * 400;
      rows.push([now - i * 60000, o, h, l, c, v, v * (c >= o ? 0.58 : 0.42)]);
      p = c;
    }
    market.seedKlines(rows);
  }

  private simTick(): void {
    const r = this.simRand;
    const now = Date.now();
    const vol = this.simPrice * 0.00012;
    const n = 1 + Math.floor(r() * 6);
    for (let i = 0; i < n; i++) {
      this.simPrice += (r() - 0.5) * vol;
      const big = r() > 0.97;
      market.onTrade(now - (n - i), this.simPrice, (big ? 8 : 0.4) * (r() + 0.05) * (1000 / Math.max(1, this.simPrice / 100)), r() > 0.5);
    }
    // Synthetic depth: 20 levels per side with a couple of persistent "walls".
    const step = market.step;
    const b = new Float64Array(40);
    const a = new Float64Array(40);
    const best = Math.floor(this.simPrice / step) * step;
    for (let i = 0; i < 20; i++) {
      const wallB = (Math.round(best / step) - i) % 13 === 0 ? 6 : 1;
      const wallA = (Math.round(best / step) + i) % 11 === 0 ? 6 : 1;
      b[i * 2] = best - i * step;
      b[i * 2 + 1] = (0.5 + r() * 3) * wallB * (1 + i * 0.08);
      a[i * 2] = best + (i + 1) * step;
      a[i * 2 + 1] = (0.5 + r() * 3) * wallA * (1 + i * 0.08);
    }
    market.setDepth(now, b, a);
    const m = market.minis.get(this.symbol);
    if (m) {
      m.price = this.simPrice;
      m.change = ((this.simPrice - m.open) / m.open) * 100;
    }
  }
}

export const binanceFeed = new BinanceFeed();
