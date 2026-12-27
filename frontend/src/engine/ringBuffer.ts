import {
  Candle,
  DepthHistoryFrame,
  FootprintCandle,
  FootprintLevel,
  OrderBookSnapshot,
  SessionStats,
  SurfaceMode,
  TradeTick,
} from './types';

export const VOL_GRID_SIZE = 32;
const MAX_CANDLES = 220;
const MAX_TRADES = 260;
const MAX_DEPTH_HISTORY = 120;

export class MarketDataBuffers {
  symbol = 'BTCUSDT';
  footprintStep = 20;
  priceDecimals = 1;
  candles: Candle[] = [];
  footprintMap: Map<number, Map<number, { bidVol: number; askVol: number }>> = new Map();
  footprintCandles: FootprintCandle[] = [];
  trades: TradeTick[] = [];
  orderBook: OrderBookSnapshot = {
    bids: [],
    asks: [],
    midPrice: 0,
    spread: 0,
    ts: 0,
  };
  depthHistory: DepthHistoryFrame[] = [];
  volatilityGrid = new Float32Array(VOL_GRID_SIZE * VOL_GRID_SIZE);
  surfaceMode: SurfaceMode = 'volatility';
  sessionStats: SessionStats = {
    boughtVol: 0,
    soldVol: 0,
    delta: 0,
    cvd: 0,
    high: 0,
    low: 0,
    vwap: 0,
    realizedVolPct: 0,
    atr: 0,
    skew: 0,
  };
  lastTradePrice = 0;
  prevPrice = 0;
  private tradeSeq = 1;
  private listeners = new Set<() => void>();
  private lastEmit = 0;
  private pendingFrameTrades: Array<{ price: number; qty: number; side: 'buy' | 'sell' }> = [];

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(force = false): void {
    const now = performance.now();
    if (!force && now - this.lastEmit < 16) return;
    this.lastEmit = now;
    this.listeners.forEach((fn) => fn());
  }

  reset(symbol: string, footprintStep: number, priceDecimals: number): void {
    this.symbol = symbol;
    this.footprintStep = footprintStep;
    this.priceDecimals = priceDecimals;
    this.candles = [];
    this.footprintMap.clear();
    this.footprintCandles = [];
    this.trades = [];
    this.depthHistory = [];
    this.pendingFrameTrades = [];
    this.orderBook = { bids: [], asks: [], midPrice: 0, spread: 0, ts: 0 };
    this.sessionStats = {
      boughtVol: 0,
      soldVol: 0,
      delta: 0,
      cvd: 0,
      high: 0,
      low: 0,
      vwap: 0,
      realizedVolPct: 0,
      atr: 0,
      skew: 0,
    };
    this.lastTradePrice = 0;
    this.prevPrice = 0;
  }

  bucketPrice(price: number): number {
    const step = this.footprintStep || 1;
    const rounded = Math.round(price / step) * step;
    return Number(rounded.toFixed(Math.max(0, this.priceDecimals)));
  }

  setCandles(candles: Candle[]): void {
    this.candles = candles.slice(-MAX_CANDLES);
    this.footprintMap.clear();
    // Seed realistic footprint cluster distributions for historical candles
    for (const c of this.candles) {
      this.seedCandleFootprint(c);
    }
    this.rebuildFootprintArray();
    this.recomputeSessionStats();
    this.recomputeVolatilityGrid();
    if (this.candles.length > 0) {
      this.lastTradePrice = this.candles[this.candles.length - 1].close;
      this.prevPrice = this.lastTradePrice;
    }
    this.emit(true);
  }

  private seedCandleFootprint(c: Candle): void {
    const step = this.footprintStep || 1;
    const lowB = this.bucketPrice(c.low);
    const highB = this.bucketPrice(c.high);
    const levels = new Map<number, { bidVol: number; askVol: number }>();

    const spanSteps = Math.max(1, Math.min(20, Math.round((highB - lowB) / step) + 1));
    const effectiveStep = (c.high - c.low) / Math.max(1, spanSteps - 1) || step;
    const bullish = c.close >= c.open;
    const totalVol = Math.max(1, c.volume);
    let weightSum = 0;
    const weights: Array<{ price: number; w: number; bias: number }> = [];

    for (let i = 0; i < spanSteps; i++) {
      const rawPrice = c.low + i * effectiveStep;
      const p = this.bucketPrice(rawPrice);
      const distFromClose = Math.abs(p - c.close) / Math.max(step, c.high - c.low);
      const w = Math.exp(-2.2 * distFromClose * distFromClose) + 0.15;
      const biasBase = bullish ? 0.57 : 0.43;
      const posBias = (i / Math.max(1, spanSteps - 1) - 0.5) * 0.18;
      weights.push({ price: p, w, bias: Math.min(0.82, Math.max(0.18, biasBase + posBias)) });
      weightSum += w;
    }

    for (const item of weights) {
      const lvlVol = (totalVol * item.w) / weightSum;
      const askVol = lvlVol * item.bias;
      const bidVol = lvlVol * (1 - item.bias);
      const existing = levels.get(item.price) ?? { bidVol: 0, askVol: 0 };
      existing.bidVol += bidVol;
      existing.askVol += askVol;
      levels.set(item.price, existing);
    }

    this.footprintMap.set(c.time, levels);
  }

  upsertCandle(candle: Candle): void {
    const last = this.candles[this.candles.length - 1];
    if (last && last.time === candle.time) {
      last.high = Math.max(last.high, candle.high);
      last.low = Math.min(last.low, candle.low);
      last.close = candle.close;
      last.volume = Math.max(last.volume, candle.volume);
    } else if (!last || candle.time > last.time) {
      this.candles.push({ ...candle });
      if (this.candles.length > MAX_CANDLES) {
        const dropped = this.candles.shift();
        if (dropped) this.footprintMap.delete(dropped.time);
      }
      if (!this.footprintMap.has(candle.time)) {
        this.footprintMap.set(candle.time, new Map());
      }
    }
    this.rebuildFootprintArray();
    this.recomputeSessionStats();
    this.emit();
  }

  pushTrade(price: number, qty: number, side: 'buy' | 'sell', tsMs = Date.now()): void {
    this.prevPrice = this.lastTradePrice || price;
    this.lastTradePrice = price;

    const tick: TradeTick = {
      id: this.tradeSeq++,
      time: tsMs,
      price,
      qty,
      side,
    };
    this.trades.unshift(tick);
    if (this.trades.length > MAX_TRADES) this.trades.length = MAX_TRADES;
    this.pendingFrameTrades.push({ price, qty, side });
    if (this.pendingFrameTrades.length > 18) this.pendingFrameTrades.shift();

    if (side === 'buy') {
      this.sessionStats.boughtVol += qty;
      this.sessionStats.cvd += qty;
    } else {
      this.sessionStats.soldVol += qty;
      this.sessionStats.cvd -= qty;
    }
    this.sessionStats.delta = this.sessionStats.boughtVol - this.sessionStats.soldVol;

    // Update current candle & footprint bucket
    const barTime = Math.floor(tsMs / 60_000) * 60;
    let last = this.candles[this.candles.length - 1];
    if (!last || barTime > last.time) {
      const open = last ? last.close : price;
      last = {
        time: barTime,
        open,
        high: Math.max(open, price),
        low: Math.min(open, price),
        close: price,
        volume: qty,
      };
      this.candles.push(last);
      if (this.candles.length > MAX_CANDLES) {
        const dropped = this.candles.shift();
        if (dropped) this.footprintMap.delete(dropped.time);
      }
    } else {
      last.high = Math.max(last.high, price);
      last.low = Math.min(last.low, price);
      last.close = price;
      last.volume += qty;
    }

    const activeTime = last.time;
    let levels = this.footprintMap.get(activeTime);
    if (!levels) {
      levels = new Map();
      this.footprintMap.set(activeTime, levels);
    }
    const bPrice = this.bucketPrice(price);
    const cell = levels.get(bPrice) ?? { bidVol: 0, askVol: 0 };
    if (side === 'buy') cell.askVol += qty;
    else cell.bidVol += qty;
    levels.set(bPrice, cell);

    this.updateLastFootprintCandle(last, levels);
    this.emit();
  }

  private updateLastFootprintCandle(
    c: Candle,
    levelsMap: Map<number, { bidVol: number; askVol: number }>,
  ): void {
    const levels: FootprintLevel[] = [];
    let pocPrice = c.close;
    let maxTotal = -1;
    let barDelta = 0;

    levelsMap.forEach((v, price) => {
      const totalVol = v.bidVol + v.askVol;
      const delta = v.askVol - v.bidVol;
      barDelta += delta;
      if (totalVol > maxTotal) {
        maxTotal = totalVol;
        pocPrice = price;
      }
      levels.push({ price, bidVol: v.bidVol, askVol: v.askVol, delta, totalVol });
    });
    levels.sort((a, b) => b.price - a.price);

    const fp: FootprintCandle = {
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      delta: barDelta,
      pocPrice,
      levels,
    };

    const existing = this.footprintCandles[this.footprintCandles.length - 1];
    if (existing && existing.time === c.time) {
      this.footprintCandles[this.footprintCandles.length - 1] = fp;
    } else {
      this.footprintCandles.push(fp);
      if (this.footprintCandles.length > MAX_CANDLES) {
        this.footprintCandles.shift();
      }
    }
  }

  private rebuildFootprintArray(): void {
    const out: FootprintCandle[] = [];
    for (const c of this.candles) {
      const m = this.footprintMap.get(c.time);
      const levels: FootprintLevel[] = [];
      let pocPrice = c.close;
      let maxTotal = -1;
      let barDelta = 0;
      if (m) {
        m.forEach((v, price) => {
          const totalVol = v.bidVol + v.askVol;
          const delta = v.askVol - v.bidVol;
          barDelta += delta;
          if (totalVol > maxTotal) {
            maxTotal = totalVol;
            pocPrice = price;
          }
          levels.push({ price, bidVol: v.bidVol, askVol: v.askVol, delta, totalVol });
        });
        levels.sort((a, b) => b.price - a.price);
      }
      out.push({
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        delta: barDelta,
        pocPrice,
        levels,
      });
    }
    this.footprintCandles = out;
  }

  setOrderBook(
    bidsRaw: Array<[number, number]>,
    asksRaw: Array<[number, number]>,
    recordHistory = true,
  ): void {
    const bidsSorted = bidsRaw
      .filter((x) => x[1] > 0)
      .sort((a, b) => b[0] - a[0])
      .slice(0, 20);
    const asksSorted = asksRaw
      .filter((x) => x[1] > 0)
      .sort((a, b) => a[0] - b[0])
      .slice(0, 20);

    let bTot = 0;
    const bids = bidsSorted.map(([price, size]) => {
      bTot += size;
      return { price, size, total: bTot };
    });
    let aTot = 0;
    const asks = asksSorted.map(([price, size]) => {
      aTot += size;
      return { price, size, total: aTot };
    });

    const bestBid = bids[0]?.price ?? 0;
    const bestAsk = asks[0]?.price ?? bestBid;
    const midPrice = bestBid && bestAsk ? (bestBid + bestAsk) * 0.5 : bestBid || bestAsk;
    const spread = Math.max(0, bestAsk - bestBid);
    const ts = Date.now();

    this.orderBook = { bids, asks, midPrice, spread, ts };

    if (recordHistory && midPrice > 0) {
      const minPrice = bids[bids.length - 1]?.price ?? midPrice * 0.998;
      const maxPrice = asks[asks.length - 1]?.price ?? midPrice * 1.002;
      const frame: DepthHistoryFrame = {
        ts,
        midPrice,
        minPrice,
        maxPrice,
        bids: bids.map((b) => ({ price: b.price, size: b.size })),
        asks: asks.map((a) => ({ price: a.price, size: a.size })),
        trades: this.pendingFrameTrades.splice(0),
      };
      this.depthHistory.push(frame);
      if (this.depthHistory.length > MAX_DEPTH_HISTORY) {
        this.depthHistory.shift();
      }
    }
    this.emit();
  }

  recomputeSessionStats(): void {
    const cs = this.candles;
    if (cs.length === 0) return;

    let high = -Infinity;
    let low = Infinity;
    let pvSum = 0;
    let vSum = 0;
    let atrSum = 0;
    const returns: number[] = [];

    const recent = cs.slice(-60);
    for (let i = 0; i < recent.length; i++) {
      const c = recent[i];
      if (c.high > high) high = c.high;
      if (c.low < low) low = c.low;
      const tp = (c.high + c.low + c.close) / 3;
      pvSum += tp * c.volume;
      vSum += c.volume;
      if (i > 0) {
        const prev = recent[i - 1];
        const tr = Math.max(
          c.high - c.low,
          Math.abs(c.high - prev.close),
          Math.abs(c.low - prev.close),
        );
        atrSum += tr;
        if (prev.close > 0) returns.push(Math.log(c.close / prev.close));
      }
    }

    const meanR =
      returns.length > 0 ? returns.reduce((a, b) => a + b, 0) / returns.length : 0;
    const varR =
      returns.length > 1
        ? returns.reduce((a, b) => a + (b - meanR) ** 2, 0) / (returns.length - 1)
        : 0;
    const stdR = Math.sqrt(varR);
    // Annualize from 1m log returns
    const realizedVolPct = Math.min(240, stdR * Math.sqrt(525_600) * 100);
    const skew =
      stdR > 1e-9 && returns.length > 2
        ? returns.reduce((a, b) => a + ((b - meanR) / stdR) ** 3, 0) / returns.length
        : 0;

    this.sessionStats.high = high === -Infinity ? 0 : high;
    this.sessionStats.low = low === Infinity ? 0 : low;
    this.sessionStats.vwap = vSum > 0 ? pvSum / vSum : recent[recent.length - 1].close;
    this.sessionStats.atr = recent.length > 1 ? atrSum / (recent.length - 1) : 0;
    this.sessionStats.realizedVolPct = realizedVolPct;
    this.sessionStats.skew = Math.max(-3, Math.min(3, skew));
  }

  setSurfaceMode(mode: SurfaceMode): void {
    this.surfaceMode = mode;
    this.recomputeVolatilityGrid();
    this.emit(true);
  }

  recomputeVolatilityGrid(): void {
    const N = VOL_GRID_SIZE;
    const cs = this.candles.slice(-N);
    if (cs.length < 4) return;

    const maxVol = Math.max(...cs.map((c) => c.volume), 1);
    const ranges = cs.map((c) => Math.abs(c.high - c.low) / Math.max(1e-9, c.close));
    const maxRange = Math.max(...ranges, 1e-6);

    const closes = cs.map((c) => c.close);
    const meanC = closes.reduce((a, b) => a + b, 0) / closes.length;
    const stdC = Math.sqrt(
      closes.reduce((a, b) => a + (b - meanC) ** 2, 0) / Math.max(1, closes.length - 1),
    ) || meanC * 0.002;

    const out = this.volatilityGrid;
    for (let i = 0; i < N; i++) {
      const idx = Math.min(cs.length - 1, Math.floor((i / (N - 1)) * (cs.length - 1)));
      const c = cs[idx];
      const u = (i / (N - 1)) * 2 - 1;
      const volNorm = c.volume / maxVol;
      const rangeNorm = ranges[idx] / maxRange;
      const dir = c.close >= c.open ? 1 : -1;
      const z = (c.close - meanC) / stdC;

      for (let j = 0; j < N; j++) {
        const v = (j / (N - 1)) * 2 - 1;
        let h = 0;

        if (this.surfaceMode === 'orderflow') {
          const pocket = Math.exp(-2.6 * v * v);
          const ridge = dir * volNorm * 1.9 * pocket;
          const ripple = Math.sin(j * 0.42 + i * 0.28) * 0.28 + Math.cos(u * 3.1 - v * 2.2) * 0.2;
          h = ridge + rangeNorm * 1.15 * pocket + ripple;
        } else if (this.surfaceMode === 'garch') {
          const smile = v * v * (0.95 + rangeNorm * 2.15);
          const termDecay = 1 - u * 0.25;
          const trough = -Math.exp(-4.5 * v * v) * 0.85;
          const wave = Math.sin(i * 0.35 + v * 1.8) * 0.18;
          h = (smile + trough) * termDecay + wave + volNorm * 0.45;
        } else {
          // Realized volatility terrain across strike (v) and timeframe horizon (u)
          const mainPeak =
            Math.exp(-2.2 * (v * v + (u - Math.tanh(z * 0.35)) ** 2 * 0.35)) *
            (0.6 + rangeNorm * 1.85);
          const secondaryRidge =
            Math.exp(-3.4 * (v - Math.sin(i * 0.25) * 0.45) ** 2) * (volNorm * 1.1);
          const wings = v * v * (0.35 + rangeNorm * 0.9);
          const texture = Math.sin(u * 4.2 + v * 2.6) * 0.12 + Math.cos(v * 5.0 - i * 0.22) * 0.08;
          h = mainPeak + secondaryRidge + wings + texture - 0.55;
        }

        out[i * N + j] = Math.max(-1.6, Math.min(2.6, h));
      }
    }
  }
}

export const marketBuffers = new MarketDataBuffers();
