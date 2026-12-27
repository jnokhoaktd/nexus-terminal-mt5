import { create } from 'zustand';
import {
  buildEconomicEvents,
  DEFAULT_CMC_LISTINGS,
  DEFAULT_MACRO_METRICS,
  SYMBOL_MAP,
  SYMBOLS,
} from '../engine/catalog';
import { buildSeedJournalTrades, generatePaperReplay } from '../engine/journalSeed';
import { marketBuffers } from '../engine/ringBuffer';
import {
  ConnectionHealth,
  DataMode,
  EconomicEvent,
  GlobalMacroMetrics,
  JournalTrade,
  MarketCapCoin,
  MistakeTag,
  PaperPosition,
  SessionStats,
  SurfaceMode,
  TVLevelType,
  TVSignal,
  WatchlistEntry,
  WorkspaceId,
} from '../engine/types';

const STORAGE_KEY_TRADES = 'flowstate_journal_trades_v1';
const STORAGE_KEY_POSITIONS = 'flowstate_paper_positions_v1';

function buildInitialWatchlist(): Record<string, WatchlistEntry> {
  const out: Record<string, WatchlistEntry> = {};
  SYMBOLS.forEach((meta, idx) => {
    const base = meta.basePrice;
    const sparkline: number[] = [];
    let p = base * (1 - 0.006 + (idx % 3) * 0.003);
    for (let i = 0; i < 16; i++) {
      p = p + Math.sin(i * 0.55 + idx) * base * 0.0018 + (i > 8 ? base * 0.0004 : -base * 0.0001);
      sparkline.push(Number(p.toFixed(meta.priceDecimals)));
    }
    const changePct = ((sparkline[sparkline.length - 1] - sparkline[0]) / sparkline[0]) * 100;
    out[meta.id] = {
      meta,
      price: sparkline[sparkline.length - 1],
      changePct24h: Number(changePct.toFixed(2)),
      high24h: Number((base * 1.018).toFixed(meta.priceDecimals)),
      low24h: Number((base * 0.984).toFixed(meta.priceDecimals)),
      volume24h: meta.volume24hUsd ?? base * 42_000,
      sparkline,
      live: false,
    };
  });
  return out;
}

function loadInitialTrades(): JournalTrade[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_TRADES);
    if (raw) {
      const parsed = JSON.parse(raw) as JournalTrade[];
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return buildSeedJournalTrades();
}

function loadInitialPositions(): PaperPosition[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_POSITIONS);
    if (raw) {
      const parsed = JSON.parse(raw) as PaperPosition[];
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore
  }
  return [];
}

function persistTrades(trades: JournalTrade[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY_TRADES, JSON.stringify(trades));
  } catch {
    // ignore quota errors
  }
}

function persistPositions(positions: PaperPosition[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY_POSITIONS, JSON.stringify(positions));
  } catch {
    // ignore
  }
}

function buildInitialSignals(): TVSignal[] {
  const btc = SYMBOL_MAP.BTCUSDT.basePrice;
  const now = Date.now();
  return [
    {
      id: 'tv-seed-1',
      symbol: 'BTCUSDT',
      event: 'GAMMA_WALL',
      price: Number((btc * 1.0038).toFixed(1)),
      levelType: 'CALL_WALL',
      message: 'Major dealer call wall concentration overhead.',
      timestamp: now - 14 * 60_000,
      source: 'webhook',
    },
    {
      id: 'tv-seed-2',
      symbol: 'BTCUSDT',
      event: 'GAMMA_WALL',
      price: Number((btc * 0.9964).toFixed(1)),
      levelType: 'PUT_WALL',
      message: 'Strong passive put wall cushioning downside.',
      timestamp: now - 9 * 60_000,
      source: 'webhook',
    },
    {
      id: 'tv-seed-3',
      symbol: 'BTCUSDT',
      event: 'PINE_SETUP',
      price: Number((btc * 1.0005).toFixed(1)),
      levelType: 'POC',
      message: 'Session Point of Control absorption trigger.',
      timestamp: now - 4 * 60_000,
      source: 'webhook',
    },
  ];
}

export interface TerminalState {
  activeWorkspace: WorkspaceId;
  activeSymbol: string;
  dataMode: DataMode;
  surfaceMode: SurfaceMode;
  health: ConnectionHealth;
  watchlist: Record<string, WatchlistEntry>;
  livePrice: number;
  liveBid: number;
  liveAsk: number;
  liveSpread: number;
  sessionStats: SessionStats;
  tvSignals: TVSignal[];
  latestToast: TVSignal | null;
  macroMetrics: GlobalMacroMetrics;
  cmcListings: MarketCapCoin[];
  economicEvents: EconomicEvent[];
  paperPositions: PaperPosition[];
  journalTrades: JournalTrade[];
  selectedJournalDay: string | null;

  setWorkspace: (w: WorkspaceId) => void;
  selectSymbol: (sym: string) => void;
  setDataMode: (m: DataMode) => void;
  setSurfaceMode: (m: SurfaceMode) => void;
  updateHealth: (partial: Partial<ConnectionHealth>) => void;
  updateWatchlistTicker: (sym: string, update: Partial<WatchlistEntry>) => void;
  syncMarketSnapshot: (snapshot: {
    price: number;
    bid: number;
    ask: number;
    spread: number;
    stats: SessionStats;
  }) => void;
  addTVSignal: (sig: TVSignal) => void;
  dismissToast: () => void;
  triggerTestTVSignal: (customSymbol?: string) => TVSignal;
  setMacroData: (metrics: GlobalMacroMetrics, coins: MarketCapCoin[]) => void;
  placePaperOrder: (side: 'LONG' | 'SHORT', qty: number, setup?: string) => void;
  closePaperPosition: (id: string) => void;
  toggleTradeMistakeTag: (tradeId: string, tag: MistakeTag) => void;
  updateTradeNote: (tradeId: string, note: string) => void;
  setSelectedJournalDay: (day: string | null) => void;
}

export const useTerminalStore = create<TerminalState>((set, get) => ({
  activeWorkspace: 'overview',
  activeSymbol: 'BTCUSDT',
  dataMode: 'hybrid',
  surfaceMode: 'volatility',
  health: {
    binance: { status: 'CONNECTING', latencyMs: 0, venue: 'FUTURES' },
    mt5: { status: 'STANDBY', detail: 'Simulation ready' },
    tvWebhook: { status: 'READY', count: 3 },
    cmc: { status: 'CACHED', source: 'CACHE' },
  },
  watchlist: buildInitialWatchlist(),
  livePrice: SYMBOL_MAP.BTCUSDT.basePrice,
  liveBid: SYMBOL_MAP.BTCUSDT.basePrice - 0.5,
  liveAsk: SYMBOL_MAP.BTCUSDT.basePrice + 0.5,
  liveSpread: 1.0,
  sessionStats: {
    boughtVol: 0,
    soldVol: 0,
    delta: 0,
    cvd: 0,
    high: SYMBOL_MAP.BTCUSDT.basePrice,
    low: SYMBOL_MAP.BTCUSDT.basePrice,
    vwap: SYMBOL_MAP.BTCUSDT.basePrice,
    realizedVolPct: 48.2,
    atr: 62.5,
    skew: 0.14,
  },
  tvSignals: buildInitialSignals(),
  latestToast: null,
  macroMetrics: DEFAULT_MACRO_METRICS,
  cmcListings: DEFAULT_CMC_LISTINGS,
  economicEvents: buildEconomicEvents(),
  paperPositions: loadInitialPositions(),
  journalTrades: loadInitialTrades(),
  selectedJournalDay: null,

  setWorkspace: (w) => set({ activeWorkspace: w }),

  selectSymbol: (sym) => {
    const clean = sym.toUpperCase();
    if (!SYMBOL_MAP[clean]) return;
    const entry = get().watchlist[clean];
    set({
      activeSymbol: clean,
      livePrice: entry?.price ?? SYMBOL_MAP[clean].basePrice,
    });
  },

  setDataMode: (m) => set({ dataMode: m }),

  setSurfaceMode: (m) => {
    marketBuffers.setSurfaceMode(m);
    set({ surfaceMode: m });
  },

  updateHealth: (partial) =>
    set((s) => ({
      health: {
        ...s.health,
        ...partial,
      },
    })),

  updateWatchlistTicker: (sym, update) =>
    set((s) => {
      const existing = s.watchlist[sym];
      if (!existing) return s;
      const nextPrice = update.price ?? existing.price;
      const sparkline =
        update.sparkline ??
        (Math.abs(nextPrice - existing.price) > existing.meta.tickSize
          ? [...existing.sparkline.slice(-15), nextPrice]
          : existing.sparkline);
      return {
        watchlist: {
          ...s.watchlist,
          [sym]: {
            ...existing,
            ...update,
            price: nextPrice,
            sparkline,
          },
        },
      };
    }),

  syncMarketSnapshot: ({ price, bid, ask, spread, stats }) =>
    set((s) => {
      const existing = s.watchlist[s.activeSymbol];
      const nextWatchlist = existing
        ? {
            ...s.watchlist,
            [s.activeSymbol]: {
              ...existing,
              price,
              sparkline:
                existing.sparkline[existing.sparkline.length - 1] !== price
                  ? [...existing.sparkline.slice(-15), price]
                  : existing.sparkline,
            },
          }
        : s.watchlist;
      return {
        livePrice: price,
        liveBid: bid,
        liveAsk: ask,
        liveSpread: spread,
        sessionStats: stats,
        watchlist: nextWatchlist,
      };
    }),

  addTVSignal: (sig) =>
    set((s) => ({
      tvSignals: [sig, ...s.tvSignals].slice(0, 40),
      latestToast: sig,
      health: {
        ...s.health,
        tvWebhook: { status: 'LIVE', count: s.tvSignals.length + 1 },
      },
    })),

  dismissToast: () => set({ latestToast: null }),

  triggerTestTVSignal: (customSymbol) => {
    const state = get();
    const sym = customSymbol || state.activeSymbol;
    const meta = SYMBOL_MAP[sym] || SYMBOL_MAP.BTCUSDT;
    const refPrice = sym === state.activeSymbol ? state.livePrice || meta.basePrice : meta.basePrice;
    const cycle: TVLevelType[] = ['CALL_WALL', 'PUT_WALL', 'POC', 'SETUP'];
    const levelType = cycle[state.tvSignals.length % cycle.length];
    const offsetPct =
      levelType === 'CALL_WALL'
        ? 0.0028
        : levelType === 'PUT_WALL'
          ? -0.0028
          : levelType === 'POC'
            ? 0.0002
            : -0.0011;
    const price = Number((refPrice * (1 + offsetPct)).toFixed(meta.priceDecimals));
    const messages: Record<TVLevelType, string> = {
      CALL_WALL: `Pine alert: dealer gamma resistance detected at ${price}.`,
      PUT_WALL: `Pine alert: resting bid put-wall absorption zone at ${price}.`,
      POC: `Pine alert: high-volume session POC shifted to ${price}.`,
      SETUP: `Pine alert: Orderflow sweep + delta flip setup triggered at ${price}.`,
    };
    const sig: TVSignal = {
      id: `tv-test-${Date.now()}`,
      symbol: sym,
      event: `${levelType}_ALERT`,
      price,
      levelType,
      message: messages[levelType],
      timestamp: Date.now(),
      source: 'test',
    };
    state.addTVSignal(sig);
    return sig;
  },

  setMacroData: (metrics, coins) =>
    set((s) => ({
      macroMetrics: metrics,
      cmcListings: coins,
      health: {
        ...s.health,
        cmc: {
          status: metrics.source === 'CACHED' ? 'CACHED' : 'LIVE',
          source: metrics.source,
        },
      },
    })),

  placePaperOrder: (side, qty, setup = 'Orderflow Scalp') => {
    const state = get();
    const meta = SYMBOL_MAP[state.activeSymbol] || SYMBOL_MAP.BTCUSDT;
    const entry = side === 'LONG' ? state.liveAsk || state.livePrice : state.liveBid || state.livePrice;
    if (!entry || qty <= 0) return;
    const riskDist = entry * 0.004 * meta.volatilityScale;
    const pos: PaperPosition = {
      id: `pos-${Date.now()}`,
      symbol: state.activeSymbol,
      side,
      qty,
      entryPrice: Number(entry.toFixed(meta.priceDecimals)),
      sl: Number((side === 'LONG' ? entry - riskDist : entry + riskDist).toFixed(meta.priceDecimals)),
      tp: Number((side === 'LONG' ? entry + riskDist * 2 : entry - riskDist * 2).toFixed(meta.priceDecimals)),
      openedAt: Date.now(),
      setup,
      source: state.health.mt5.status === 'CONNECTED' && meta.source === 'mt5' ? 'MT5' : 'PAPER',
    };
    const next = [pos, ...state.paperPositions];
    persistPositions(next);
    set({ paperPositions: next });
  },

  closePaperPosition: (id) => {
    const state = get();
    const pos = state.paperPositions.find((p) => p.id === id);
    if (!pos) return;
    const meta = SYMBOL_MAP[pos.symbol] || SYMBOL_MAP.BTCUSDT;
    const exitPrice =
      pos.symbol === state.activeSymbol
        ? pos.side === 'LONG'
          ? state.liveBid || state.livePrice
          : state.liveAsk || state.livePrice
        : state.watchlist[pos.symbol]?.price ?? pos.entryPrice;

    const dir = pos.side === 'LONG' ? 1 : -1;
    const priceDiff = (exitPrice - pos.entryPrice) * dir;
    const pnl = Number((priceDiff * pos.qty).toFixed(2));
    const riskUnit = Math.abs(pos.entryPrice - (pos.sl ?? pos.entryPrice * 0.996)) * pos.qty || 1;
    const rMultiple = Number((pnl / riskUnit).toFixed(2));
    const dt = new Date();
    const dateStr = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    const slPrice = pos.sl ?? pos.entryPrice * (pos.side === 'LONG' ? 0.996 : 1.004);
    const tpPrice = pos.tp ?? pos.entryPrice * (pos.side === 'LONG' ? 1.008 : 0.992);
    const replay = generatePaperReplay(pos.entryPrice, exitPrice, slPrice, tpPrice, pos.side);

    const newTrade: JournalTrade = {
      id: `paper-${Date.now()}`,
      symbol: pos.symbol,
      side: pos.side,
      qty: pos.qty,
      entryPrice: pos.entryPrice,
      exitPrice: Number(exitPrice.toFixed(meta.priceDecimals)),
      slPrice,
      tpPrice,
      pnl,
      rMultiple,
      setup: pos.setup,
      date: dateStr,
      openedAt: pos.openedAt,
      closedAt: Date.now(),
      entryBarIdx: replay.entryIdx,
      exitBarIdx: replay.exitIdx,
      tags: pnl >= 0 ? ['Clean Execution'] : ['Early Exit'],
      note: `Executed from Order Flow desk (${pos.source}).`,
      replayCandles: replay.candles,
      source: 'PAPER',
    };

    const nextPositions = state.paperPositions.filter((p) => p.id !== id);
    const nextTrades = [newTrade, ...state.journalTrades];
    persistPositions(nextPositions);
    persistTrades(nextTrades);
    set({ paperPositions: nextPositions, journalTrades: nextTrades });
  },

  toggleTradeMistakeTag: (tradeId, tag) =>
    set((s) => {
      const next = s.journalTrades.map((t) => {
        if (t.id !== tradeId) return t;
        const has = t.tags.includes(tag);
        const tags = has ? t.tags.filter((x) => x !== tag) : [...t.tags, tag];
        return { ...t, tags };
      });
      persistTrades(next);
      return { journalTrades: next };
    }),

  updateTradeNote: (tradeId, note) =>
    set((s) => {
      const next = s.journalTrades.map((t) => (t.id === tradeId ? { ...t, note } : t));
      persistTrades(next);
      return { journalTrades: next };
    }),

  setSelectedJournalDay: (day) => set({ selectedJournalDay: day }),
}));
