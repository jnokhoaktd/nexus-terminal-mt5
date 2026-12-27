import { useTerminalStore } from '../store/useTerminalStore';
import {
  connectSignalsSocket,
  fetchMacroOverview,
  probeBackend,
  triggerBackendTestAlert,
} from './backendFeed';
import { BinanceFeedClient } from './binanceFeed';
import { SYMBOL_MAP, SYMBOLS } from './catalog';
import { marketBuffers } from './ringBuffer';
import { MarketSimulator } from './simFeed';
import { DataMode } from './types';

class DataFeedManager {
  private binance: BinanceFeedClient;
  private sim = new MarketSimulator();
  private snapshotTimer: number | null = null;
  private macroTimer: number | null = null;
  private watchlistSimTimer: number | null = null;
  private cleanupSignals: (() => void) | null = null;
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
        });
      },
      onFallback: () => {
        const store = useTerminalStore.getState();
        const meta = SYMBOL_MAP[this.activeSym];
        if (!meta) return;
        store.updateHealth({
          binance: { status: 'SIM', latencyMs: 12, venue: 'FALLBACK' },
        });
        if (meta.source === 'binance') {
          this.sim.startTicking(meta);
        }
      },
    });
  }

  start(): void {
    if (this.started) return;
    this.started = true;

    const initialSym = useTerminalStore.getState().activeSymbol;
    this.switchSymbol(initialSym);

    // Throttled 5 Hz UI sync from mutable ring buffers into Zustand
    this.snapshotTimer = window.setInterval(() => {
      const book = marketBuffers.orderBook;
      const price = marketBuffers.lastTradePrice || book.midPrice;
      if (!price) return;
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

    // Subtle background drift for non-live watchlist items (MT5 standby & offline crypto)
    this.watchlistSimTimer = window.setInterval(() => {
      const state = useTerminalStore.getState();
      for (const meta of SYMBOLS) {
        if (meta.id === state.activeSymbol) continue;
        const entry = state.watchlist[meta.id];
        if (!entry || entry.live) continue;
        const step = entry.price * 0.0005 * meta.volatilityScale * (Math.random() - 0.495);
        const nextPrice = Number(Math.max(meta.tickSize * 10, entry.price + step).toFixed(meta.priceDecimals));
        const base = entry.sparkline[0] || meta.basePrice;
        const pct = ((nextPrice - base) / base) * 100;
        state.updateWatchlistTicker(meta.id, {
          price: nextPrice,
          changePct24h: Number(pct.toFixed(2)),
        });
      }
    }, 1800);

    // Non-blocking backend probe & macro overview load
    void this.refreshBackendAndMacro();
    this.macroTimer = window.setInterval(() => {
      void this.refreshMacro();
    }, 60_000);
  }

  private async refreshBackendAndMacro(): Promise<void> {
    const telemetry = await probeBackend();
    useTerminalStore.getState().updateHealth({
      mt5: telemetry.mt5Connected
        ? { status: 'CONNECTED', detail: 'MT5 live terminal bridged' }
        : { status: 'STANDBY', detail: telemetry.online ? 'Backend online · MT5 closed' : 'Simulation ready' },
    });

    if (telemetry.online) {
      this.cleanupSignals?.();
      this.cleanupSignals = connectSignalsSocket((sig) => {
        useTerminalStore.getState().addTVSignal(sig);
      });
    }

    await this.refreshMacro();
  }

  private async refreshMacro(): Promise<void> {
    const { metrics, coins } = await fetchMacroOverview();
    useTerminalStore.getState().setMacroData(metrics, coins);
  }

  switchSymbol(sym: string): void {
    const clean = sym.toUpperCase();
    const meta = SYMBOL_MAP[clean] || SYMBOL_MAP.BTCUSDT;
    this.activeSym = meta.id;

    const store = useTerminalStore.getState();
    store.selectSymbol(meta.id);

    this.sim.stop();
    this.binance.disconnect();

    marketBuffers.reset(meta.id, meta.footprintStep, meta.priceDecimals);
    marketBuffers.setSurfaceMode(store.surfaceMode);

    // Immediately seed rich historical data so every view is populated on frame 1
    const existingPrice = store.watchlist[meta.id]?.price;
    this.sim.seedSymbol(meta, existingPrice);

    if (store.dataMode === 'sim' || meta.source === 'mt5') {
      if (meta.source === 'binance') {
        store.updateHealth({ binance: { status: 'SIM', latencyMs: 8, venue: 'SIM' } });
      }
      this.sim.startTicking(meta);
      return;
    }

    // Hybrid mode + Binance symbol: connect live public WS while keeping fallback ready
    void this.binance.connect(meta);
  }

  setDataMode(mode: DataMode): void {
    useTerminalStore.getState().setDataMode(mode);
    this.switchSymbol(this.activeSym);
  }

  async sendTestTVAlert(): Promise<void> {
    const store = useTerminalStore.getState();
    const sig = store.triggerTestTVSignal(store.activeSymbol);
    await triggerBackendTestAlert(sig.symbol, sig.price, sig.levelType);
  }

  stop(): void {
    this.started = false;
    this.sim.stop();
    this.binance.disconnect();
    this.cleanupSignals?.();
    this.cleanupSignals = null;
    if (this.snapshotTimer !== null) {
      window.clearInterval(this.snapshotTimer);
      this.snapshotTimer = null;
    }
    if (this.macroTimer !== null) {
      window.clearInterval(this.macroTimer);
      this.macroTimer = null;
    }
    if (this.watchlistSimTimer !== null) {
      window.clearInterval(this.watchlistSimTimer);
      this.watchlistSimTimer = null;
    }
  }
}

export const dataFeedManager = new DataFeedManager();
