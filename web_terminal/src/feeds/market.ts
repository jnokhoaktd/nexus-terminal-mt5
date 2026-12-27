import { ColumnRing } from '../lib/ringbuffer';
import type { Candle, DepthSnapshot, MiniTicker } from '../types';

/** Pick a "nice" footprint price bucket (~1 bp of price, snapped to 1/2/2.5/5 x 10^n). */
export function niceStep(price: number): number {
  if (!isFinite(price) || price <= 0) return 1;
  const raw = price * 0.0001;
  const exp = Math.floor(Math.log10(raw));
  const base = Math.pow(10, exp);
  const m = raw / base;
  const nice = m < 1.5 ? 1 : m < 2.25 ? 2 : m < 3.5 ? 2.5 : m < 7.5 ? 5 : 10;
  return nice * base;
}

export const MAX_CANDLES = 720;
export const DEPTH_HISTORY = 360; // ~36 s at 100 ms, plenty for the heatmap + 3D map
export const TRADE_CAPACITY = 30000;

/**
 * Mutable, non-React market state for the active symbol.
 * Canvas/Three render loops read it directly every frame; the WebSocket feed mutates it.
 */
class MarketState {
  symbol = 'BTCUSDT';
  step = 1;
  /** bumped on symbol switch so renderers can reset caches */
  epoch = 0;

  trades = new ColumnRing(TRADE_CAPACITY, ['t', 'p', 'q', 's'] as const);
  candles: Candle[] = [];
  candleVersion = 0;

  bids = new Float64Array(0);
  asks = new Float64Array(0);
  depthVersion = 0;
  depthHistory: DepthSnapshot[] = [];

  lastPrice = NaN;
  cvd = 0;
  buyVol = 0;
  sellVol = 0;
  /** per-second trade counter */
  private secBucket = 0;
  private secCount = 0;
  tradesPerSec = 0;

  minis = new Map<string, MiniTicker>();

  reset(symbol: string): void {
    this.symbol = symbol;
    this.epoch++;
    this.trades.clear();
    this.candles = [];
    this.candleVersion++;
    this.bids = new Float64Array(0);
    this.asks = new Float64Array(0);
    this.depthHistory = [];
    this.depthVersion++;
    this.lastPrice = NaN;
    this.cvd = 0;
    this.buyVol = 0;
    this.sellVol = 0;
    this.tradesPerSec = 0;
  }

  bucket(p: number): number {
    return Math.floor(p / this.step) * this.step;
  }

  /** Seed history from REST klines and reconstruct an *estimated* footprint from taker volumes. */
  seedKlines(rows: Array<[number, number, number, number, number, number, number]>): void {
    // row: [openTime, o, h, l, c, v, takerBuyBase]
    if (!rows.length) return;
    this.step = niceStep(rows[rows.length - 1][4]);
    const out: Candle[] = [];
    for (const [t, o, h, l, c, v, tb] of rows) {
      const cd: Candle = { t, o, h, l, c, v, buyV: tb, sellV: Math.max(0, v - tb), fp: new Map(), fpEstimated: true, closed: true };
      this.estimateFootprint(cd);
      out.push(cd);
    }
    out[out.length - 1].closed = false;
    // Keep any live candles that arrived before the REST response.
    const lastT = out[out.length - 1].t;
    const live = this.candles.filter((x) => x.t > lastT);
    const cur = this.candles.find((x) => x.t === lastT);
    if (cur && !cur.fpEstimated) out[out.length - 1] = cur;
    this.candles = [...out, ...live].slice(-MAX_CANDLES);
    if (!isFinite(this.lastPrice)) this.lastPrice = this.candles[this.candles.length - 1].c;
    this.candleVersion++;
  }

  private estimateFootprint(cd: Candle): void {
    const lo = this.bucket(cd.l);
    const hi = this.bucket(cd.h);
    const n = Math.max(1, Math.round((hi - lo) / this.step) + 1);
    if (n > 400) return; // degenerate range, skip
    // Gaussian volume profile centred between open & close, buy-skewed toward the close.
    const centre = (cd.o + cd.c) / 2;
    const sigma = Math.max(this.step, (cd.h - cd.l) / 3);
    let wsum = 0;
    const ws: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = lo + i * this.step + this.step / 2;
      const w = Math.exp(-((p - centre) ** 2) / (2 * sigma * sigma)) + 0.05;
      ws.push(w);
      wsum += w;
    }
    for (let i = 0; i < n; i++) {
      const p = lo + i * this.step;
      const share = ws[i] / wsum;
      const tilt = cd.c >= cd.o ? (i / Math.max(1, n - 1)) : 1 - i / Math.max(1, n - 1);
      const buyShare = 0.35 + 0.3 * tilt;
      const vol = cd.v * share;
      const ratio = cd.v > 0 ? cd.buyV / cd.v : 0.5;
      const ask = vol * (buyShare * 0.5 + ratio * 0.5);
      cd.fp.set(+p.toFixed(10), { ask, bid: Math.max(0, vol - ask) });
    }
  }

  onKline(t: number, o: number, h: number, l: number, c: number, v: number, tb: number, closed: boolean): void {
    if (this.step === 1 && c > 0 && !this.candles.length) this.step = niceStep(c);
    const last = this.candles[this.candles.length - 1];
    if (last && last.t === t) {
      last.o = o;
      last.h = Math.max(last.h, h);
      last.l = Math.min(last.l, l);
      last.c = c;
      last.v = v;
      if (last.fpEstimated) {
        last.buyV = tb;
        last.sellV = Math.max(0, v - tb);
      }
      last.closed = closed;
    } else if (!last || t > last.t) {
      if (last) last.closed = true;
      this.candles.push({ t, o, h, l, c, v, buyV: 0, sellV: 0, fp: new Map(), fpEstimated: false, closed });
      if (this.candles.length > MAX_CANDLES) this.candles.shift();
    }
    this.candleVersion++;
  }

  onTrade(t: number, p: number, q: number, buyerIsMaker: boolean): void {
    const side = buyerIsMaker ? -1 : 1; // buyer maker => seller was the aggressor
    this.trades.push({ t, p, q, s: side });
    this.lastPrice = p;
    if (side > 0) {
      this.buyVol += q;
      this.cvd += q;
    } else {
      this.sellVol += q;
      this.cvd -= q;
    }
    const sec = Math.floor(t / 1000);
    if (sec !== this.secBucket) {
      this.tradesPerSec = this.secCount;
      this.secCount = 0;
      this.secBucket = sec;
    }
    this.secCount++;

    // Live footprint: route the trade into its 1m candle.
    const minute = Math.floor(t / 60000) * 60000;
    let cd = this.candles[this.candles.length - 1];
    if (!cd || cd.t < minute) {
      if (cd) cd.closed = true;
      cd = { t: minute, o: p, h: p, l: p, c: p, v: 0, buyV: 0, sellV: 0, fp: new Map(), fpEstimated: false, closed: false };
      this.candles.push(cd);
      if (this.candles.length > MAX_CANDLES) this.candles.shift();
    } else if (cd.t > minute) {
      return; // stale trade for an older candle, ignore
    }
    if (cd.fpEstimated) {
      // first live trade in a REST-seeded candle: switch to exact accounting from here on
      cd.fp = new Map();
      cd.fpEstimated = false;
      cd.buyV = 0;
      cd.sellV = 0;
    }
    cd.h = Math.max(cd.h, p);
    cd.l = Math.min(cd.l, p);
    cd.c = p;
    if (side > 0) cd.buyV += q;
    else cd.sellV += q;
    cd.v = Math.max(cd.v, cd.buyV + cd.sellV);
    const key = +this.bucket(p).toFixed(10);
    let cell = cd.fp.get(key);
    if (!cell) {
      cell = { bid: 0, ask: 0 };
      cd.fp.set(key, cell);
    }
    if (side > 0) cell.ask += q;
    else cell.bid += q;
    this.candleVersion++;
  }

  onDepth(t: number, bids: Array<[string, string]>, asks: Array<[string, string]>): void {
    const b = new Float64Array(bids.length * 2);
    const a = new Float64Array(asks.length * 2);
    for (let i = 0; i < bids.length; i++) {
      b[i * 2] = +bids[i][0];
      b[i * 2 + 1] = +bids[i][1];
    }
    for (let i = 0; i < asks.length; i++) {
      a[i * 2] = +asks[i][0];
      a[i * 2 + 1] = +asks[i][1];
    }
    this.setDepth(t, b, a);
  }

  setDepth(t: number, b: Float64Array, a: Float64Array): void {
    this.bids = b;
    this.asks = a;
    const mid = b.length && a.length ? (b[0] + a[0]) / 2 : this.lastPrice;
    if (!isFinite(this.lastPrice) && isFinite(mid)) this.lastPrice = mid;
    this.depthHistory.push({ t, mid, bids: b, asks: a });
    if (this.depthHistory.length > DEPTH_HISTORY) this.depthHistory.shift();
    this.depthVersion++;
  }
}

export const market = new MarketState();
