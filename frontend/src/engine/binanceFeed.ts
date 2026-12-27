import { marketBuffers } from './ringBuffer';
import { Candle, SymbolMeta } from './types';

export interface BinanceStatusUpdate {
  status: 'LIVE' | 'CONNECTING' | 'SIM' | 'OFFLINE';
  latencyMs: number;
  venue: string;
}

export interface TickerMiniUpdate {
  symbol: string;
  price: number;
  changePct24h: number;
  high24h: number;
  low24h: number;
  volume24h: number;
}

interface Callbacks {
  onStatus: (u: BinanceStatusUpdate) => void;
  onTicker: (t: TickerMiniUpdate) => void;
  onFallback: () => void;
}

const FUTURES_REST = 'https://fapi.binance.com/fapi/v1';
const SPOT_REST = 'https://api.binance.com/api/v3';
const FUTURES_WS = 'wss://fstream.binance.com/stream?streams=';
const SPOT_WS = 'wss://stream.binance.com:9443/stream?streams=';

export class BinanceFeedClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private openTimeout: number | null = null;
  private attempts = 0;
  private activeMeta: SymbolMeta | null = null;
  private useSpot = false;
  private intentionallyClosed = false;
  private callbacks: Callbacks;
  private lastGridRecompute = 0;

  constructor(callbacks: Callbacks) {
    this.callbacks = callbacks;
  }

  async connect(meta: SymbolMeta): Promise<void> {
    this.disconnect();
    if (!meta.binanceSymbol) return;
    this.activeMeta = meta;
    this.intentionallyClosed = false;
    this.attempts = 0;
    this.useSpot = false;

    this.callbacks.onStatus({ status: 'CONNECTING', latencyMs: 0, venue: 'FUTURES' });

    // Load historical 1m klines (best effort, falls back cleanly)
    await this.loadInitialKlines(meta.id);
    if (this.intentionallyClosed) return;

    this.openSocket(meta.binanceSymbol);
  }

  private async loadInitialKlines(symbol: string): Promise<void> {
    const endpoints = [
      `${FUTURES_REST}/klines?symbol=${symbol}&interval=1m&limit=150`,
      `${SPOT_REST}/klines?symbol=${symbol}&interval=1m&limit=150`,
    ];
    for (let i = 0; i < endpoints.length; i++) {
      try {
        const ctrl = new AbortController();
        const tid = window.setTimeout(() => ctrl.abort(), 3200);
        const res = await fetch(endpoints[i], { signal: ctrl.signal });
        window.clearTimeout(tid);
        if (!res.ok) continue;
        const rows = (await res.json()) as Array<Array<string | number>>;
        if (!Array.isArray(rows) || rows.length === 0) continue;
        const candles: Candle[] = rows.map((r) => ({
          time: Math.floor(Number(r[0]) / 1000),
          open: Number(r[1]),
          high: Number(r[2]),
          low: Number(r[3]),
          close: Number(r[4]),
          volume: Number(r[5]),
        }));
        marketBuffers.setCandles(candles);
        this.useSpot = i === 1;
        return;
      } catch {
        // Try next endpoint
      }
    }
  }

  private openSocket(binanceSym: string): void {
    const s = binanceSym.toLowerCase();
    const streams = [
      `${s}@aggTrade`,
      `${s}@depth20@100ms`,
      `${s}@kline_1m`,
      'btcusdt@miniTicker',
      'ethusdt@miniTicker',
      'solusdt@miniTicker',
      'xrpusdt@miniTicker',
      'bnbusdt@miniTicker',
    ].join('/');

    const base = this.useSpot ? SPOT_WS : FUTURES_WS;
    const venue = this.useSpot ? 'SPOT' : 'FUTURES';

    try {
      const ws = new WebSocket(`${base}${streams}`);
      this.ws = ws;

      this.openTimeout = window.setTimeout(() => {
        if (ws.readyState !== WebSocket.OPEN) {
          ws.close();
        }
      }, 3600);

      ws.onopen = () => {
        if (this.openTimeout !== null) {
          window.clearTimeout(this.openTimeout);
          this.openTimeout = null;
        }
        this.attempts = 0;
        this.callbacks.onStatus({ status: 'LIVE', latencyMs: 28, venue });
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data as string) as {
            stream?: string;
            data?: Record<string, unknown>;
          };
          if (!msg.stream || !msg.data) return;
          this.handleMessage(msg.stream, msg.data, venue);
        } catch {
          // ignore malformed frames
        }
      };

      ws.onerror = () => {
        if (this.openTimeout !== null) {
          window.clearTimeout(this.openTimeout);
          this.openTimeout = null;
        }
      };

      ws.onclose = () => {
        if (this.openTimeout !== null) {
          window.clearTimeout(this.openTimeout);
          this.openTimeout = null;
        }
        if (this.intentionallyClosed) return;

        // First failure on Futures -> try Spot immediately
        if (!this.useSpot && this.attempts === 0) {
          this.useSpot = true;
          this.attempts++;
          this.openSocket(binanceSym);
          return;
        }

        // Notify manager to activate smooth simulation fallback while retrying
        this.callbacks.onFallback();
        const delay = Math.min(15000, 1000 * Math.pow(2, Math.min(this.attempts, 4)));
        this.attempts++;
        this.reconnectTimer = window.setTimeout(() => {
          if (!this.intentionallyClosed && this.activeMeta?.binanceSymbol) {
            this.useSpot = !this.useSpot;
            this.openSocket(this.activeMeta.binanceSymbol);
          }
        }, delay);
      };
    } catch {
      this.callbacks.onFallback();
    }
  }

  private handleMessage(stream: string, d: Record<string, unknown>, venue: string): void {
    const now = Date.now();
    const evtTs = Number(d.E ?? d.T ?? 0);
    if (evtTs > 0 && evtTs <= now + 5000) {
      const lat = Math.max(4, Math.min(999, Math.abs(now - evtTs)));
      if (Math.random() < 0.08) {
        this.callbacks.onStatus({ status: 'LIVE', latencyMs: lat, venue });
      }
    }

    if (stream.endsWith('@miniTicker')) {
      const sym = String(d.s ?? '').toUpperCase();
      const close = Number(d.c ?? 0);
      const open = Number(d.o ?? close);
      const changePct24h = open > 0 ? ((close - open) / open) * 100 : 0;
      if (sym && close > 0) {
        this.callbacks.onTicker({
          symbol: sym,
          price: close,
          changePct24h,
          high24h: Number(d.h ?? close),
          low24h: Number(d.l ?? close),
          volume24h: Number(d.q ?? d.v ?? 0),
        });
      }
      return;
    }

    if (stream.endsWith('@aggTrade')) {
      const price = Number(d.p ?? 0);
      const qty = Number(d.q ?? 0);
      const isBuyerMaker = Boolean(d.m); // m=true => sell aggressor hit bid
      const tsMs = Number(d.T ?? now);
      if (price > 0 && qty > 0) {
        marketBuffers.pushTrade(price, qty, isBuyerMaker ? 'sell' : 'buy', tsMs);
      }
      return;
    }

    if (stream.includes('@depth20')) {
      const bArr = (d.b ?? d.bids ?? []) as Array<[string, string]>;
      const aArr = (d.a ?? d.asks ?? []) as Array<[string, string]>;
      const bids: Array<[number, number]> = bArr.map(([p, s]) => [Number(p), Number(s)]);
      const asks: Array<[number, number]> = aArr.map(([p, s]) => [Number(p), Number(s)]);
      if (bids.length > 0 && asks.length > 0) {
        marketBuffers.setOrderBook(bids, asks, true);
      }
      return;
    }

    if (stream.endsWith('@kline_1m')) {
      const k = d.k as Record<string, unknown> | undefined;
      if (!k) return;
      marketBuffers.upsertCandle({
        time: Math.floor(Number(k.t ?? now) / 1000),
        open: Number(k.o ?? 0),
        high: Number(k.h ?? 0),
        low: Number(k.l ?? 0),
        close: Number(k.c ?? 0),
        volume: Number(k.v ?? 0),
      });
      if (now - this.lastGridRecompute > 1500) {
        this.lastGridRecompute = now;
        marketBuffers.recomputeVolatilityGrid();
      }
    }
  }

  disconnect(): void {
    this.intentionallyClosed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.openTimeout !== null) {
      window.clearTimeout(this.openTimeout);
      this.openTimeout = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      this.ws.close();
      this.ws = null;
    }
  }
}
