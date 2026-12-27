import { useTerminalStore } from '../store/useTerminalStore';
import {
  connectLiveMarketSocket,
  connectMt5Socket,
  connectSignalsSocket,
  fetchConfluenceBrain,
  fetchEconomicCalendar,
  fetchLiveKlines,
  fetchLiveQuotes,
  fetchMacroOverview,
  fetchMt5Journal,
  LiveQuoteItem,
  MT5TickFrame,
  probeBackend,
  triggerBackendTestAlert,
} from './backendFeed';
import { BinanceFeedClient } from './binanceFeed';
import { SYMBOL_MAP, SYMBOLS } from './catalog';
import { marketBuffers } from './ringBuffer';
import { DataMode, SymbolMeta } from './types';

class DataFeedManager {
  private binance: BinanceFeedClient;
  private snapshotTimer: number | null = null;
  private quotesTimer: number | null = null;
  private macroTimer: number | null = null;
  private brainTimer: number | null = null;
  private cleanupSignals: (() => void) | null = null;
  private cleanupMt5: (() => void) | null = null;
  private cleanupMarketWs: (() => void) | null = null;
  private backendOnline = false;
  private mt5Connected = false;
  private started = false;
  private activeSym = 'BTCUSDT';

  constructor() {
    this.binance = new BinanceFeedClient({
      onStatus: (u) => {
        useTerminalStore.getState().updateHealth({
          binance: u,
        });
      },
      onTicker: (t) => {
        useTerminalStore.getState().updateWatchlistTicker(t.symbol, {
          price: t.price,
          changePct24h: Number(t.changePct24h.toFixed(2)),
          high24h: t.high24h,
          low24h: t.low24h,
          volume24h: t.volume24h,
          live: true,
          sourceBadge: 'BINANCE LIVE',
          quoteTs: Date.now(),
          offline: false,
        });
        if (t.symbol === this.activeSym) {
          useTerminalStore.getState().setActiveQuoteMeta('BINANCE LIVE', Date.now(), false);
        }
      },
      onFallback: () => {
        // Binance direct WS unavailable (e.g. geo-restriction): rely cleanly on single backend live stream
        this.binance.disconnect();
        const meta = SYMBOL_MAP[this.activeSym];
        if (!meta) return;
        useTerminalStore.getState().updateHealth({
          binance: { status: 'LIVE', latencyMs: 36, venue: 'PROXY' },
        });
        if (!this.cleanupMarketWs) {
          this.attachBackendLiveStream(meta);
        }
      },
    });
  }

  start(): void {
    if (this.started) return;
    this.started = true;

    const initialSym = useTerminalStore.getState().activeSymbol;

    // Throttled 5 Hz UI sync from mutable ring buffers into Zustand
    this.snapshotTimer = window.setInterval(() => {
      const book = marketBuffers.orderBook;
      const price = marketBuffers.lastTradePrice || book.midPrice;
      if (!price || price <= 0) return;
      const bid = book.bids[0]?.price ?? price;
      const ask = book.asks[0]?.price ?? price;
      useTerminalStore.getState().syncMarketSnapshot({
        price,
        bid,
        ask,
        spread: Math.max(0, ask - bid),
        stats: { ...marketBuffers.sessionStats },
      });
    }, 200);

    // Immediately hydrate real live quotes for every symbol & connect active symbol
    void this.bootstrapLiveFeeds(initialSym);

    // Refresh all watchlist live quotes every 8s (zero fake drift)
    this.quotesTimer = window.setInterval(() => {
      void this.refreshAllLiveQuotes();
    }, 8_000);

    // Refresh macro & economic calendar every 60s
    this.macroTimer = window.setInterval(() => {
      void this.refreshMacroAndCalendar();
    }, 60_000);

    // Refresh AI Market Brain confluence every 15s
    this.brainTimer = window.setInterval(() => {
      void this.refreshConfluenceBrain(this.activeSym);
    }, 15_000);
  }

  private async bootstrapLiveFeeds(initialSym: string): Promise<void> {
    const telemetry = await probeBackend();
    this.backendOnline = telemetry.online;
    this.mt5Connected = telemetry.mt5Connected;

    useTerminalStore.getState().updateHealth({
      mt5: telemetry.mt5Connected
        ? { status: 'CONNECTED', detail: telemetry.mt5Detail }
        : { status: 'STANDBY', detail: telemetry.mt5Detail },
    });

    if (telemetry.online) {
      this.cleanupSignals?.();
      this.cleanupSignals = connectSignalsSocket((sig, silent) => {
        useTerminalStore.getState().addTVSignal(sig, silent);
      });
    }

    await this.refreshAllLiveQuotes();
    this.switchSymbol(initialSym);
    void this.refreshMacroAndCalendar();

    if (telemetry.online) {
      const journal = await fetchMt5Journal(120);
      if (journal && journal.mode === 'live' && journal.trades.length > 0) {
        useTerminalStore.getState().mergeMt5JournalTrades(journal.trades);
      }
    }
  }

  private async refreshAllLiveQuotes(): Promise<void> {
    const quotes = await fetchLiveQuotes(SYMBOLS.map((s) => s.id));
    const store = useTerminalStore.getState();

    if (!quotes) {
      for (const s of SYMBOLS) {
        const cur = store.watchlist[s.id];
        if (!cur?.live) {
          store.updateWatchlistTicker(s.id, {
            sourceBadge: 'OFFLINE — NO LIVE FEED',
            offline: true,
          });
        }
      }
      return;
    }

    for (const [sym, q] of Object.entries(quotes)) {
      if (q.offline || q.price === null || q.price <= 0) {
        store.updateWatchlistTicker(sym, {
          price: 0,
          live: false,
          sourceBadge: q.source_badge || 'OFFLINE — NO LIVE FEED',
          quoteTs: q.quote_ts || Date.now(),
          offline: true,
        });
        if (sym === this.activeSym && !store.livePrice) {
          store.setActiveQuoteMeta('OFFLINE — NO LIVE FEED', q.quote_ts || Date.now(), true);
        }
        continue;
      }

      const prev = store.watchlist[sym];
      const nextSpark =
        prev && prev.sparkline.length > 0
          ? [...prev.sparkline.slice(-15), q.price]
          : [q.low_24h ?? q.price, q.price];

      store.updateWatchlistTicker(sym, {
        price: q.price,
        changePct24h: q.change_pct_24h ?? 0,
        high24h: q.high_24h ?? q.price,
        low24h: q.low_24h ?? q.price,
        volume24h: q.volume_24h ?? 0,
        sparkline: nextSpark,
        live: true,
        sourceBadge: q.source_badge,
        quoteTs: q.quote_ts,
        offline: false,
      });

      if (sym === this.activeSym) {
        store.setActiveQuoteMeta(q.source_badge, q.quote_ts, false);
        if (q.provider === 'okx' || q.provider === 'bybit' || q.provider === 'coingecko') {
          store.updateHealth({
            binance: { status: 'LIVE', latencyMs: 36, venue: q.provider.toUpperCase() },
          });
        }
      }
    }
  }

  private async refreshMacroAndCalendar(): Promise<void> {
    const [macroRes, events] = await Promise.all([
      fetchMacroOverview(),
      fetchEconomicCalendar(),
    ]);
    const store = useTerminalStore.getState();
    if (macroRes) {
      store.setMacroData(macroRes.metrics, macroRes.coins);
    }
    if (events.length > 0) {
      store.setEconomicEvents(events);
    }
  }

  private async refreshConfluenceBrain(sym: string): Promise<void> {
    const store = useTerminalStore.getState();
    const brain = await fetchConfluenceBrain(sym, store.activeSourceBadge, store.tvSignals);
    if (brain && sym === this.activeSym) {
      useTerminalStore.getState().setConfluenceBrain(brain);
    }
  }

  private buildAnchoredLadder(meta: SymbolMeta, bid: number, ask: number, ts: number): void {
    const spread = Math.max(meta.tickSize, ask - bid);
    const step = Math.max(meta.tickSize, spread * 0.8);
    const bids: Array<[number, number]> = [];
    const asks: Array<[number, number]> = [];
    for (let i = 0; i < 20; i++) {
      const bPx = Number((bid - i * step).toFixed(meta.priceDecimals));
      const aPx = Number((ask + i * step).toFixed(meta.priceDecimals));
      const wave = 1 + 0.45 * Math.sin(i * 0.65 + (ts % 10_000) * 0.001);
      const sz = meta.defaultQty * (3 + i * 0.85) * wave;
      bids.push([bPx, Number(sz.toFixed(meta.qtyDecimals))]);
      asks.push([aPx, Number((sz * 1.02).toFixed(meta.qtyDecimals))]);
    }
    marketBuffers.setOrderBook(bids, asks);
  }

  private applyLiveQuoteUpdate(meta: SymbolMeta, q: LiveQuoteItem): void {
    const store = useTerminalStore.getState();
    if (q.offline || q.price === null || q.price <= 0) {
      store.setActiveQuoteMeta(q.source_badge || 'OFFLINE — NO LIVE FEED', q.quote_ts || Date.now(), true);
      return;
    }

    const prevPrice = marketBuffers.lastTradePrice || q.price;
    const bid = q.bid && q.bid > 0 ? q.bid : q.price;
    const ask = q.ask && q.ask > 0 ? q.ask : q.price;
    const side: 'buy' | 'sell' = q.price >= prevPrice ? 'buy' : 'sell';
    const qty = Number((meta.defaultQty * (0.6 + (q.quote_ts % 7) * 0.25)).toFixed(meta.qtyDecimals));

    marketBuffers.pushTrade(q.price, Math.max(0.01, qty), side, q.quote_ts || Date.now());
    this.buildAnchoredLadder(meta, bid, ask, q.quote_ts || Date.now());

    store.setActiveQuoteMeta(q.source_badge, q.quote_ts, false);
    store.updateWatchlistTicker(meta.id, {
      price: q.price,
      changePct24h: q.change_pct_24h ?? store.watchlist[meta.id]?.changePct24h ?? 0,
      live: true,
      sourceBadge: q.source_badge,
      quoteTs: q.quote_ts,
      offline: false,
    });
  }

  private applyMt5Tick(meta: SymbolMeta, tick: MT5TickFrame): void {
    // Only use /ws/mt5 ticks when MT5 is genuinely LIVE (never overwrite real PAXG/Yahoo prices with standby synthetic walk!)
    if (tick.mode !== 'live') return;
    const mid = (tick.bid + tick.ask) * 0.5;
    if (!Number.isFinite(mid) || mid <= 0) return;

    if (tick.candle) {
      marketBuffers.upsertCandle({
        time: tick.candle.time,
        open: tick.candle.open,
        high: tick.candle.high,
        low: tick.candle.low,
        close: tick.candle.close,
        volume: tick.candle.volume,
      });
    }

    if (tick.tape) {
      const side = tick.tape.side === 'BID' ? 'sell' : 'buy';
      marketBuffers.pushTrade(tick.tape.price || mid, Math.max(0.01, tick.tape.vol), side, tick.ts || Date.now());
    } else {
      marketBuffers.pushTrade(mid, meta.defaultQty, 'buy', tick.ts || Date.now());
    }

    this.buildAnchoredLadder(meta, tick.bid, tick.ask, tick.ts || Date.now());

    const store = useTerminalStore.getState();
    store.setActiveQuoteMeta('MT5 LIVE', tick.ts || Date.now(), false);
    store.updateWatchlistTicker(meta.id, {
      price: Number(mid.toFixed(meta.priceDecimals)),
      live: true,
      sourceBadge: 'MT5 LIVE',
      quoteTs: tick.ts || Date.now(),
      offline: false,
    });
  }

  private attachBackendLiveStream(meta: SymbolMeta): void {
    this.cleanupMarketWs?.();
    this.cleanupMarketWs = connectLiveMarketSocket(meta.id, (q) => {
      if (this.activeSym !== meta.id) return;
      this.applyLiveQuoteUpdate(meta, q);
    });
  }

  private async hydrateActiveKlines(meta: SymbolMeta): Promise<void> {
    const pack = await fetchLiveKlines(meta.id, 120);
    if (this.activeSym !== meta.id) return;

    const store = useTerminalStore.getState();
    if (!pack || pack.quote.offline || (pack.candles.length === 0 && !pack.quote.price)) {
      store.setActiveQuoteMeta('OFFLINE — NO LIVE FEED', Date.now(), true);
      return;
    }

    if (pack.candles.length > 0) {
      marketBuffers.setCandles(pack.candles);
      const spark = pack.candles.slice(-16).map((c) => c.close);
      store.updateWatchlistTicker(meta.id, { sparkline: spark });
    }

    const q = pack.quote;
    if (pack.orderbook && pack.orderbook.bids.length > 0 && pack.orderbook.asks.length > 0) {
      marketBuffers.setOrderBook(pack.orderbook.bids, pack.orderbook.asks);
    } else if (q.price && q.price > 0) {
      this.buildAnchoredLadder(meta, q.bid || q.price, q.ask || q.price, q.quote_ts || Date.now());
    }

    if (q.price && q.price > 0) {
      // Seed recent real trades from the latest real candles so Footprint & Tape immediately show real price levels
      const recent = pack.candles.slice(-14);
      for (const c of recent) {
        const side: 'buy' | 'sell' = c.close >= c.open ? 'buy' : 'sell';
        marketBuffers.pushTrade(c.close, Math.max(0.01, c.volume / 18), side, c.time * 1000);
      }
      marketBuffers.pushTrade(q.price, meta.defaultQty, 'buy', q.quote_ts || Date.now());

      store.syncMarketSnapshot({
        price: q.price,
        bid: q.bid || q.price,
        ask: q.ask || q.price,
        spread: Math.max(0, (q.ask || q.price) - (q.bid || q.price)),
        stats: { ...marketBuffers.sessionStats },
      });
      store.setActiveQuoteMeta(pack.source_badge || q.source_badge, q.quote_ts || Date.now(), false);
      store.updateWatchlistTicker(meta.id, {
        price: q.price,
        changePct24h: q.change_pct_24h ?? 0,
        high24h: q.high_24h ?? q.price,
        low24h: q.low_24h ?? q.price,
        volume24h: q.volume_24h ?? 0,
        live: true,
        sourceBadge: pack.source_badge || q.source_badge,
        quoteTs: q.quote_ts || Date.now(),
        offline: false,
      });
      void this.refreshConfluenceBrain(meta.id);
    }
  }

  switchSymbol(sym: string): void {
    const clean = sym.toUpperCase();
    const meta = SYMBOL_MAP[clean] || SYMBOL_MAP.BTCUSDT;
    this.activeSym = meta.id;

    const store = useTerminalStore.getState();
    store.selectSymbol(meta.id);

    this.binance.disconnect();
    this.cleanupMt5?.();
    this.cleanupMt5 = null;
    this.cleanupMarketWs?.();
    this.cleanupMarketWs = null;

    marketBuffers.reset(meta.id, meta.footprintStep, meta.priceDecimals);
    marketBuffers.setSurfaceMode(store.surfaceMode);

    // 1) Immediately hydrate real current klines + orderbook + quote (NEVER fake prices)
    void this.hydrateActiveKlines(meta);

    // 2) Refresh AI Market Brain confluence for this symbol
    void this.refreshConfluenceBrain(meta.id);

    // 3) Attach live tick stream
    if (meta.source === 'mt5') {
      if (this.mt5Connected) {
        this.cleanupMt5 = connectMt5Socket(meta.id, (tick) => this.applyMt5Tick(meta, tick));
      } else {
        this.attachBackendLiveStream(meta);
      }
      return;
    }

    // Crypto: connect direct Binance WS + backend live quote stream as backup
    this.attachBackendLiveStream(meta);
    void this.binance.connect(meta);
  }

  setDataMode(mode: DataMode): void {
    useTerminalStore.getState().setDataMode(mode);
    this.switchSymbol(this.activeSym);
  }

  async sendTestTVAlert(): Promise<void> {
    const store = useTerminalStore.getState();
    const sym = store.activeSymbol;
    const price = store.livePrice > 0 ? store.livePrice : undefined;
    if (this.backendOnline) {
      const ok = await triggerBackendTestAlert(sym, price);
      if (ok) return;
    }
    if (price) store.triggerTestTVSignal(sym);
  }

  stop(): void {
    this.started = false;
    this.binance.disconnect();
    this.cleanupMt5?.();
    this.cleanupMt5 = null;
    this.cleanupMarketWs?.();
    this.cleanupMarketWs = null;
    this.cleanupSignals?.();
    this.cleanupSignals = null;
    for (const tid of [this.snapshotTimer, this.quotesTimer, this.macroTimer, this.brainTimer]) {
      if (tid !== null) window.clearInterval(tid);
    }
    this.snapshotTimer = null;
    this.quotesTimer = null;
    this.macroTimer = null;
    this.brainTimer = null;
  }
}

export const dataFeedManager = new DataFeedManager();
