import { marketBuffers } from './ringBuffer';
import { Candle, SymbolMeta } from './types';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSymbol(sym: string): number {
  let h = 2166136261;
  for (let i = 0; i < sym.length; i++) {
    h ^= sym.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export class MarketSimulator {
  private timer: number | null = null;
  private activeMeta: SymbolMeta | null = null;
  private midPrice = 0;
  private rng = Math.random;
  private stepCount = 0;
  private wallBidIdx = 6;
  private wallAskIdx = 7;

  seedSymbol(meta: SymbolMeta, priceOverride?: number): Candle[] {
    this.activeMeta = meta;
    this.rng = mulberry32(hashSymbol(meta.id) + Math.floor(Date.now() / 600_000));
    const startBase = priceOverride ?? meta.basePrice;
    const count = 150;
    const nowMin = Math.floor(Date.now() / 60_000) * 60;
    const volStep = startBase * 0.00095 * meta.volatilityScale;

    let price = startBase * (1 + (this.rng() - 0.5) * 0.015);
    const candles: Candle[] = [];

    for (let i = count - 1; i >= 0; i--) {
      const time = nowMin - i * 60;
      const drift = (startBase - price) * 0.02 + Math.sin(i * 0.14) * volStep * 0.35;
      const delta = (this.rng() - 0.495) * volStep * 2.2 + drift;
      const open = price;
      const close = Math.max(meta.tickSize * 10, open + delta);
      const wickUp = Math.abs(this.rng() * volStep * 1.45);
      const wickDn = Math.abs(this.rng() * volStep * 1.45);
      const high = Math.max(open, close) + wickUp;
      const low = Math.max(meta.tickSize * 5, Math.min(open, close) - wickDn);
      const baseVol = Math.max(4, meta.defaultQty * (18 + this.rng() * 55));
      const rangeBoost = 1 + (Math.abs(close - open) / Math.max(volStep, 1e-9)) * 0.8;
      candles.push({
        time,
        open: Number(open.toFixed(meta.priceDecimals)),
        high: Number(high.toFixed(meta.priceDecimals)),
        low: Number(low.toFixed(meta.priceDecimals)),
        close: Number(close.toFixed(meta.priceDecimals)),
        volume: Number((baseVol * rangeBoost).toFixed(2)),
      });
      price = close;
    }

    this.midPrice = candles[candles.length - 1].close;
    marketBuffers.setCandles(candles);

    // Seed rich depth history for 3D Liquidity Map & 2D Bookmap
    const saved = marketBuffers.depthHistory;
    saved.length = 0;
    const recent = candles.slice(-90);
    for (let i = 0; i < recent.length; i++) {
      const c = recent[i];
      if (i % 15 === 0) {
        this.wallBidIdx = 3 + Math.floor(this.rng() * 10);
        this.wallAskIdx = 4 + Math.floor(this.rng() * 10);
      }
      const { bids, asks } = this.buildOrderBook(c.close, meta, i);
      const ts = c.time * 1000;
      const minPrice = bids[bids.length - 1]?.[0] ?? c.close * 0.998;
      const maxPrice = asks[asks.length - 1]?.[0] ?? c.close * 1.002;
      const trades: Array<{ price: number; qty: number; side: 'buy' | 'sell' }> = [];
      const burstCount = this.rng() > 0.45 ? 1 + Math.floor(this.rng() * 2) : 0;
      for (let t = 0; t < burstCount; t++) {
        trades.push({
          price: c.close + (this.rng() - 0.5) * (c.high - c.low) * 0.4,
          qty: Math.max(meta.defaultQty * 0.25, c.volume * (0.04 + this.rng() * 0.08)),
          side: this.rng() > 0.48 ? 'buy' : 'sell',
        });
      }
      saved.push({
        ts,
        midPrice: c.close,
        minPrice,
        maxPrice,
        bids: bids.map(([price, size]) => ({ price, size })),
        asks: asks.map(([price, size]) => ({ price, size })),
        trades,
      });
    }

    const latestBook = this.buildOrderBook(this.midPrice, meta, 99);
    marketBuffers.setOrderBook(latestBook.bids, latestBook.asks, false);

    // Seed recent trades for Time & Sales tape
    for (let i = 0; i < 42; i++) {
      const side = this.rng() > 0.49 ? 'buy' : 'sell';
      const spread = meta.tickSize * (1 + Math.floor(this.rng() * 4));
      const p = Number((this.midPrice + (side === 'buy' ? spread : -spread)).toFixed(meta.priceDecimals));
      const big = this.rng() > 0.86 ? 4.2 : 1;
      const q = Number((meta.defaultQty * (0.15 + this.rng() * 1.4) * big).toFixed(meta.qtyDecimals));
      marketBuffers.pushTrade(p, Math.max(meta.tickSize, q), side, Date.now() - (42 - i) * 450);
    }

    return candles;
  }

  private buildOrderBook(
    mid: number,
    meta: SymbolMeta,
    phase: number,
  ): { bids: Array<[number, number]>; asks: Array<[number, number]> } {
    const bids: Array<[number, number]> = [];
    const asks: Array<[number, number]> = [];
    const step = Math.max(meta.tickSize * 2, meta.footprintStep * 0.55);
    const baseSize = Math.max(0.5, meta.defaultQty * 8);

    for (let lvl = 0; lvl < 20; lvl++) {
      const bp = Number((mid - step * (lvl + 0.5)).toFixed(meta.priceDecimals));
      const ap = Number((mid + step * (lvl + 0.5)).toFixed(meta.priceDecimals));

      const bidWave = 0.7 + 0.6 * Math.abs(Math.sin(phase * 0.17 + lvl * 0.65));
      const askWave = 0.7 + 0.6 * Math.abs(Math.cos(phase * 0.15 + lvl * 0.58));

      const bidWall = lvl === this.wallBidIdx ? 3.8 : lvl === (this.wallBidIdx + 5) % 18 ? 2.1 : 1.0;
      const askWall = lvl === this.wallAskIdx ? 3.5 : lvl === (this.wallAskIdx + 6) % 18 ? 2.0 : 1.0;

      const bs = Number((baseSize * bidWave * bidWall * (0.8 + Math.random() * 0.45)).toFixed(meta.qtyDecimals + 1));
      const as = Number((baseSize * askWave * askWall * (0.8 + Math.random() * 0.45)).toFixed(meta.qtyDecimals + 1));
      bids.push([Math.max(meta.tickSize, bp), Math.max(0.1, bs)]);
      asks.push([ap, Math.max(0.1, as)]);
    }
    return { bids, asks };
  }

  startTicking(meta: SymbolMeta, onPrice?: (price: number) => void): void {
    this.stop();
    this.activeMeta = meta;
    this.midPrice = marketBuffers.lastTradePrice || meta.basePrice;
    this.stepCount = 0;

    this.timer = window.setInterval(() => {
      if (!this.activeMeta) return;
      this.stepCount++;
      const m = this.activeMeta;
      const vol = m.basePrice * 0.00018 * m.volatilityScale;
      const shock = Math.random() > 0.94 ? (Math.random() - 0.5) * vol * 5.2 : 0;
      const reversion = (m.basePrice - this.midPrice) * 0.0008;
      this.midPrice = Math.max(
        m.tickSize * 10,
        this.midPrice + (Math.random() - 0.5) * vol * 2.1 + reversion + shock,
      );

      const side: 'buy' | 'sell' = Math.random() + (shock > 0 ? 0.25 : shock < 0 ? -0.25 : 0) > 0.5 ? 'buy' : 'sell';
      const tradePrice = Number(this.midPrice.toFixed(m.priceDecimals));
      const isWhale = Math.random() > 0.9;
      const qtyRaw = m.defaultQty * (0.12 + Math.random() * 1.15) * (isWhale ? 4.8 : 1);
      const qty = Number(Math.max(m.qtyDecimals === 0 ? 1 : 0.001, qtyRaw).toFixed(m.qtyDecimals));

      marketBuffers.pushTrade(tradePrice, qty, side, Date.now());

      if (this.stepCount % 25 === 0) {
        this.wallBidIdx = 2 + Math.floor(Math.random() * 12);
        this.wallAskIdx = 3 + Math.floor(Math.random() * 12);
      }

      if (this.stepCount % 3 === 0) {
        const book = this.buildOrderBook(this.midPrice, m, this.stepCount);
        marketBuffers.setOrderBook(book.bids, book.asks, true);
      }

      if (this.stepCount % 10 === 0) {
        marketBuffers.recomputeSessionStats();
        marketBuffers.recomputeVolatilityGrid();
      }

      if (onPrice) onPrice(tradePrice);
    }, 110);
  }

  stop(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }
}
