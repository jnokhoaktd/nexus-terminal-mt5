import { create } from 'zustand';
import {
  AgentPairingState,
  AiDrawingObject,
  AiObjectCore,
  ChartThemeState,
  IndicatorEvalOutput,
  ManagedIndicator,
  OrderFlowPanelsConfig,
} from '../agent/types';
import {
  buildEconomicEvents,
  DEFAULT_MACRO_METRICS,
  SYMBOL_MAP,
  SYMBOLS,
} from '../engine/catalog';
import { buildSeedJournalTrades, generatePaperReplay } from '../engine/journalSeed';
import { marketBuffers } from '../engine/ringBuffer';
import {
  ConfluenceBrainData,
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
  TimeframeId,
  TVLevelType,
  TVSignal,
  WatchlistEntry,
  WorkspaceId,
} from '../engine/types';

const STORAGE_KEY_TRADES = 'flowstate_journal_trades_v1';
const STORAGE_KEY_POSITIONS = 'flowstate_paper_positions_v1';

function buildInitialWatchlist(): Record<string, WatchlistEntry> {
  const out: Record<string, WatchlistEntry> = {};
  SYMBOLS.forEach((meta) => {
    out[meta.id] = {
      meta,
      price: 0,
      changePct24h: 0,
      high24h: 0,
      low24h: 0,
      volume24h: 0,
      sparkline: [],
      live: false,
      sourceBadge: 'SYNCING LIVE...',
      quoteTs: 0,
      offline: false,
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

export interface TerminalState {
  activeWorkspace: WorkspaceId;
  activeSymbol: string;
  dataMode: DataMode;
  surfaceMode: SurfaceMode;
  galaxyIntensity: number;
  brainOpen: boolean;
  confluenceBrain: ConfluenceBrainData | null;
  accountEquity: number;
  health: ConnectionHealth;
  watchlist: Record<string, WatchlistEntry>;
  livePrice: number;
  liveBid: number;
  liveAsk: number;
  liveSpread: number;
  activeSourceBadge: string;
  activeQuoteTs: number;
  activeOffline: boolean;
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
  setGalaxyIntensity: (v: number) => void;
  setBrainOpen: (v: boolean) => void;
  setConfluenceBrain: (data: ConfluenceBrainData | null) => void;
  setAccountEquity: (eq: number) => void;
  setActiveQuoteMeta: (badge: string, ts: number, offline: boolean) => void;
  updateHealth: (partial: Partial<ConnectionHealth>) => void;
  updateWatchlistTicker: (sym: string, update: Partial<WatchlistEntry>) => void;
  syncMarketSnapshot: (snapshot: {
    price: number;
    bid: number;
    ask: number;
    spread: number;
    stats: SessionStats;
  }) => void;
  addTVSignal: (sig: TVSignal, silent?: boolean) => void;
  dismissToast: () => void;
  triggerTestTVSignal: (customSymbol?: string) => TVSignal;
  setMacroData: (metrics: GlobalMacroMetrics, coins: MarketCapCoin[]) => void;
  setEconomicEvents: (events: EconomicEvent[]) => void;
  mergeMt5JournalTrades: (trades: JournalTrade[]) => void;
  placePaperOrder: (side: 'LONG' | 'SHORT', qty: number, setup?: string) => void;
  closePaperPosition: (id: string) => void;
  toggleTradeMistakeTag: (tradeId: string, tag: MistakeTag) => void;
  updateTradeNote: (tradeId: string, note: string) => void;
  setSelectedJournalDay: (day: string | null) => void;

  // MCP Agent Bridge + Visual Self-Verification State & Controls
  activeTimeframe: TimeframeId;
  chartTheme: ChartThemeState;
  orderflowPanels: OrderFlowPanelsConfig;
  agentState: AgentPairingState;
  aiObjects: AiDrawingObject[];
  indicators: ManagedIndicator[];

  setTimeframe: (tf: TimeframeId) => void;
  setChartTheme: (partial: Partial<ChartThemeState>) => void;
  setOrderflowPanels: (partial: Partial<OrderFlowPanelsConfig>) => void;
  updateAgentState: (partial: Partial<AgentPairingState>) => void;
  setAllowAiEdit: (allow: boolean) => void;
  setConnectModalOpen: (open: boolean) => void;
  setControlsDrawerOpen: (open: boolean) => void;
  upsertDrawingObjects: (objects: AiObjectCore[], origin?: 'ai' | 'user') => string[];
  toggleDrawingObjectVisible: (id: string, visible?: boolean) => void;
  removeDrawingObjects: (target: string[] | 'all_ai') => string[];
  upsertIndicator: (ind: Omit<ManagedIndicator, 'output' | 'lastError'> & { output?: IndicatorEvalOutput | null; lastError?: string | null }) => void;
  setIndicatorEvalResult: (name: string, output: IndicatorEvalOutput | null, lastError: string | null) => void;
  removeIndicator: (name: string) => boolean;
  clearIndicators: () => void;
}

export const useTerminalStore = create<TerminalState>((set, get) => ({
  activeWorkspace: 'overview',
  activeSymbol: 'BTCUSDT',
  activeTimeframe: 'M1',
  chartTheme: {
    theme: 'obsidian',
    gridlines: true,
  },
  orderflowPanels: {
    chartTab: 'orderflow',
    showDom: true,
    showTape: true,
    showFootprint: false,
    showBubbles: true,
    barWidth: 22,
  },
  agentState: {
    wsConnected: false,
    clientId: null,
    pairingCode: null,
    expiresAtMs: 0,
    mcpUrl: `${typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:8000'}/mcp`,
    llmsTxtUrl: `${typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:8000'}/llms.txt`,
    agentPaired: false,
    lastSessionId: null,
    allowAiEdit: true,
    connectModalOpen: false,
    controlsDrawerOpen: false,
    lastAgentAction: null,
  },
  aiObjects: [],
  indicators: [],
  dataMode: 'hybrid',
  surfaceMode: 'volatility',
  galaxyIntensity: 0.20,
  brainOpen: false,
  confluenceBrain: null,
  accountEquity: 50_000,
  health: {
    binance: { status: 'CONNECTING', latencyMs: 0, venue: 'LIVE' },
    mt5: { status: 'STANDBY', detail: 'Probing MT5 & Live Proxy...' },
    tvWebhook: { status: 'READY', count: 0 },
    cmc: { status: 'CACHED', source: 'SYNCING' },
  },
  watchlist: buildInitialWatchlist(),
  livePrice: 0,
  liveBid: 0,
  liveAsk: 0,
  liveSpread: 0,
  activeSourceBadge: 'SYNCING LIVE...',
  activeQuoteTs: 0,
  activeOffline: false,
  sessionStats: {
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
  },
  tvSignals: [],
  latestToast: null,
  macroMetrics: DEFAULT_MACRO_METRICS,
  cmcListings: [],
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
      livePrice: entry?.price ?? 0,
      liveBid: entry?.price ?? 0,
      liveAsk: entry?.price ?? 0,
      liveSpread: 0,
      activeSourceBadge: entry?.sourceBadge ?? 'SYNCING LIVE...',
      activeQuoteTs: entry?.quoteTs ?? 0,
      activeOffline: Boolean(entry?.offline),
    });
  },

  setDataMode: (m) => set({ dataMode: m }),

  setSurfaceMode: (m) => {
    marketBuffers.setSurfaceMode(m);
    set({ surfaceMode: m });
  },

  setGalaxyIntensity: (v) => set({ galaxyIntensity: Math.max(0.2, Math.min(1.0, v)) }),

  setBrainOpen: (v) => set({ brainOpen: v }),

  setConfluenceBrain: (data) => set({ confluenceBrain: data }),

  setAccountEquity: (eq) => set({ accountEquity: eq }),

  setActiveQuoteMeta: (badge, ts, offline) =>
    set({ activeSourceBadge: badge, activeQuoteTs: ts, activeOffline: offline }),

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

  addTVSignal: (sig, silent = false) =>
    set((s) => {
      const filtered = s.tvSignals.filter((existing) => {
        if (existing.id === sig.id) return false;
        if (
          sig.levelType !== 'SETUP' &&
          existing.symbol === sig.symbol &&
          existing.levelType === sig.levelType
        ) {
          return false;
        }
        return true;
      });
      const next = [sig, ...filtered].slice(0, 40);
      return {
        tvSignals: next,
        latestToast: silent ? s.latestToast : sig,
        health: {
          ...s.health,
          tvWebhook: { status: 'LIVE', count: next.length },
        },
      };
    }),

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

  setEconomicEvents: (events) => set({ economicEvents: events }),

  mergeMt5JournalTrades: (incoming) =>
    set((s) => {
      if (!incoming.length) return s;
      const paperOnly = s.journalTrades.filter((t) => t.source === 'PAPER');
      const seen = new Set(paperOnly.map((t) => t.id));
      const merged = [...paperOnly];
      for (const t of incoming) {
        if (!seen.has(t.id)) {
          seen.add(t.id);
          merged.push(t);
        }
      }
      merged.sort((a, b) => b.openedAt - a.openedAt);
      return { journalTrades: merged };
    }),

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

  setTimeframe: (tf) => set({ activeTimeframe: tf }),

  setChartTheme: (partial) =>
    set((s) => ({
      chartTheme: { ...s.chartTheme, ...partial },
    })),

  setOrderflowPanels: (partial) =>
    set((s) => ({
      orderflowPanels: { ...s.orderflowPanels, ...partial },
    })),

  updateAgentState: (partial) =>
    set((s) => ({
      agentState: { ...s.agentState, ...partial },
    })),

  setAllowAiEdit: (allow) =>
    set((s) => ({
      agentState: { ...s.agentState, allowAiEdit: allow },
    })),

  setConnectModalOpen: (open) =>
    set((s) => ({
      agentState: { ...s.agentState, connectModalOpen: open },
    })),

  setControlsDrawerOpen: (open) =>
    set((s) => ({
      agentState: { ...s.agentState, controlsDrawerOpen: open },
    })),

  upsertDrawingObjects: (objects, origin = 'ai') => {
    const ids: string[] = [];
    set((s) => {
      const byId = new Map<string, AiDrawingObject>();
      for (const existing of s.aiObjects) {
        byId.set(existing.id, existing);
      }
      const now = Date.now();
      for (const raw of objects) {
        const id = raw.id || `${origin}-${raw.type}-${Math.random().toString(36).slice(2, 7)}`;
        ids.push(id);
        const prev = byId.get(id);
        byId.set(id, {
          ...raw,
          id,
          visible: true,
          origin: prev?.origin ?? origin,
          createdAt: prev?.createdAt ?? now,
        });
      }
      return { aiObjects: Array.from(byId.values()) };
    });
    return ids;
  },

  toggleDrawingObjectVisible: (id, visible) =>
    set((s) => ({
      aiObjects: s.aiObjects.map((o) =>
        o.id === id ? { ...o, visible: visible !== undefined ? visible : !o.visible } : o,
      ),
    })),

  removeDrawingObjects: (target) => {
    const removed: string[] = [];
    set((s) => {
      if (target === 'all_ai') {
        const kept: AiDrawingObject[] = [];
        for (const o of s.aiObjects) {
          if (o.origin === 'ai') removed.push(o.id);
          else kept.push(o);
        }
        return { aiObjects: kept };
      }
      const idSet = new Set(target);
      const kept: AiDrawingObject[] = [];
      for (const o of s.aiObjects) {
        if (idSet.has(o.id)) removed.push(o.id);
        else kept.push(o);
      }
      return { aiObjects: kept };
    });
    return removed;
  },

  upsertIndicator: (ind) =>
    set((s) => {
      const cleanKey = ind.name.trim().toLowerCase();
      const idx = s.indicators.findIndex((x) => x.name.trim().toLowerCase() === cleanKey);
      const entry: ManagedIndicator = {
        name: ind.name.trim(),
        kind: ind.kind,
        enabled: ind.enabled,
        params: ind.params,
        code: ind.code,
        output: ind.output ?? (idx >= 0 ? s.indicators[idx].output : null),
        lastError: ind.lastError ?? null,
      };
      if (idx >= 0) {
        const next = [...s.indicators];
        next[idx] = entry;
        return { indicators: next };
      }
      return { indicators: [...s.indicators, entry] };
    }),

  setIndicatorEvalResult: (name, output, lastError) =>
    set((s) => {
      const cleanKey = name.trim().toLowerCase();
      return {
        indicators: s.indicators.map((ind) =>
          ind.name.trim().toLowerCase() === cleanKey ? { ...ind, output, lastError } : ind,
        ),
      };
    }),

  removeIndicator: (name) => {
    let found = false;
    const cleanKey = name.trim().toLowerCase();
    set((s) => {
      const next = s.indicators.filter((ind) => {
        const match = ind.name.trim().toLowerCase() === cleanKey;
        if (match) found = true;
        return !match;
      });
      return { indicators: next };
    });
    return found;
  },

  clearIndicators: () => set({ indicators: [] }),
}));
