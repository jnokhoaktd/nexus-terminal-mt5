import {
  buildEconomicEvents,
  DEFAULT_MACRO_METRICS,
  SYMBOL_MAP,
} from './catalog';
import {
  computeClientConfluenceBrain,
  fetchDirectCloudKlines,
  fetchDirectCloudMacro,
  fetchDirectCloudQuotes,
  runClientDemoSignalLab,
} from './cloudLiveFallback';
import { generatePaperReplay } from './journalSeed';
import {
  EconomicEvent,
  GlobalMacroMetrics,
  JournalTrade,
  MarketCapCoin,
  TVLevelType,
  TVSignal,
} from './types';

const EXPLICIT_BACKEND = (import.meta.env.VITE_BACKEND_URL as string | undefined) || '';
const IS_LOCAL_HOST =
  typeof window !== 'undefined' &&
  ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname);
const HAS_BACKEND = Boolean(EXPLICIT_BACKEND) || IS_LOCAL_HOST;
const BACKEND_URL = EXPLICIT_BACKEND ? EXPLICIT_BACKEND.replace(/\/$/, '') : '';
const WS_URL = BACKEND_URL
  ? BACKEND_URL.replace(/^http/i, 'ws')
  : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`;

const TRADABLE_COIN_MAP: Record<string, string> = {
  BTC: 'BTCUSDT',
  ETH: 'ETHUSDT',
  SOL: 'SOLUSDT',
  XRP: 'XRPUSDT',
  BNB: 'BNBUSDT',
};

export interface BackendTelemetry {
  online: boolean;
  mt5Connected: boolean;
  mt5Detail: string;
  mlModels: string[];
}

export interface MT5TickFrame {
  type: 'mt5_tick';
  mode: 'live' | 'standby';
  connected: boolean;
  symbol: string;
  ts: number;
  bid: number;
  ask: number;
  spread: number;
  candle?: {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  } | null;
  tape?: {
    time: string;
    price: number;
    vol: number;
    side: 'ASK' | 'BID' | 'MID';
  } | null;
  orderflow?: {
    cvd: number;
    buy_vol: number;
    sell_vol: number;
  };
}

export interface SignalLabHorizonStats {
  bars: number;
  hit_rate: number;
  gross_expectancy_bps: number;
  net_expectancy_bps: number;
  median_return_bps: number;
}

export interface SignalLabSlice {
  event_count: number;
  hit_rate: number;
  gross_expectancy_bps: number;
  net_expectancy_bps: number;
  correct_paths: number[][];
  wrong_paths: number[][];
  median_correct_path: number[];
  median_wrong_path: number[];
  median_all_path: number[];
  horizons: Record<string, SignalLabHorizonStats>;
}

export interface SignalLabRegime {
  name: string;
  event_count: number;
  hit_rate: number;
  net_expectancy_bps: number;
  evaluated: boolean;
  collapsed: boolean;
}

export interface SignalLabSignal {
  name: string;
  direction: number;
  primary_horizon: string;
  is_event_count: number;
  oos_event_count: number;
  is_hit_rate: number;
  oos_hit_rate: number;
  p_value: number;
  q_value: number;
  null_mean_bps: number;
  gross_expectancy_bps: number;
  net_expectancy_bps: number;
  regime_stability_score: number;
  collapsed_regimes: number;
  evaluated_regimes: number;
  collapsed_regime_ratio: number;
  passed: boolean;
  badge: string;
  rejection_reasons: string[];
  inverse_flip_blocked: boolean;
  inverse_audit?: {
    reason?: string;
    would_invert?: boolean;
  };
  in_sample: SignalLabSlice;
  out_of_sample: SignalLabSlice;
  regimes: SignalLabRegime[];
}

export interface SignalLabPayload {
  symbol: string;
  timeframe: string;
  bar_minutes: number;
  data_source: string;
  primary_horizon: string;
  horizon_bars: Record<string, number>;
  costs: {
    spread_bps: number;
    slippage_bps: number;
    round_trip_cost_bps: number;
  };
  validation: {
    n_permutations: number;
    alpha: number;
    is_bars: number;
    oos_bars: number;
  };
  summary: {
    total_signals: number;
    approved_count: number;
    rejected_count: number;
    approved_signals: string[];
  };
  signals: SignalLabSignal[];
}

function buildMiniSparkline(price: number, ch7d: number, ch24h: number, ch1h: number): number[] {
  const start = price / Math.max(0.2, 1 + ch7d / 100);
  const mid = price / Math.max(0.2, 1 + ch24h / 100);
  const near = price / Math.max(0.2, 1 + ch1h / 100);
  const pts: number[] = [];
  for (let i = 0; i < 8; i++) {
    const t = i / 7;
    let val: number;
    if (t < 0.55) {
      const k = t / 0.55;
      val = start + (mid - start) * k;
    } else if (t < 0.85) {
      const k = (t - 0.55) / 0.3;
      val = mid + (near - mid) * k;
    } else {
      const k = (t - 0.85) / 0.15;
      val = near + (price - near) * k;
    }
    const wave = Math.sin(i * 1.45) * price * 0.004;
    pts.push(Number(Math.max(0.0001, val + (i === 7 ? 0 : wave)).toFixed(price < 10 ? 4 : 2)));
  }
  return pts;
}

export async function probeBackend(): Promise<BackendTelemetry> {
  if (!HAS_BACKEND) {
    return { online: false, mt5Connected: false, mt5Detail: 'Simulation ready', mlModels: [] };
  }
  try {
    const ctrl = new AbortController();
    const tid = window.setTimeout(() => ctrl.abort(), 1800);
    const res = await fetch(`${BACKEND_URL}/api/health`, { signal: ctrl.signal });
    window.clearTimeout(tid);
    if (res.ok) {
      const data = (await res.json()) as {
        sources?: {
          mt5?: { state?: string; detail?: string };
          ml_engine?: { models?: string[] };
        };
      };
      const mt5Live = data.sources?.mt5?.state === 'live';
      return {
        online: true,
        mt5Connected: mt5Live,
        mt5Detail:
          data.sources?.mt5?.detail || (mt5Live ? 'MT5 live terminal bridged' : 'Backend online · MT5 standby'),
        mlModels: data.sources?.ml_engine?.models ?? [],
      };
    }
  } catch {
    // Fallback to legacy telemetry probe
  }

  try {
    const ctrl = new AbortController();
    const tid = window.setTimeout(() => ctrl.abort(), 1600);
    const res = await fetch(`${BACKEND_URL}/api/terminal/telemetry`, { signal: ctrl.signal });
    window.clearTimeout(tid);
    if (!res.ok) {
      return { online: false, mt5Connected: false, mt5Detail: 'Simulation ready', mlModels: [] };
    }
    const data = (await res.json()) as { mt5_connected?: boolean; ml_models?: string[] };
    return {
      online: true,
      mt5Connected: Boolean(data.mt5_connected),
      mt5Detail: data.mt5_connected ? 'MT5 live terminal bridged' : 'Backend online · MT5 closed',
      mlModels: data.ml_models ?? [],
    };
  } catch {
    return { online: false, mt5Connected: false, mt5Detail: 'Simulation ready', mlModels: [] };
  }
}

export async function fetchMacroOverview(): Promise<{
  metrics: GlobalMacroMetrics;
  coins: MarketCapCoin[];
} | null> {
  if (HAS_BACKEND) {
    try {
      const ctrl = new AbortController();
      const tid = window.setTimeout(() => ctrl.abort(), 7500);
      const res = await fetch(`${BACKEND_URL}/api/marketcap/overview?limit=30`, {
        signal: ctrl.signal,
      });
      window.clearTimeout(tid);
      if (res.ok) {
        const data = (await res.json()) as {
          provider?: 'coinmarketcap' | 'coingecko' | 'binance' | 'static';
          global?: {
            total_market_cap?: number;
            total_volume_24h?: number;
            btc_dominance?: number;
            eth_dominance?: number;
            market_cap_change_24h?: number;
          };
          assets?: Array<{
            rank: number;
            symbol: string;
            name: string;
            price: number;
            market_cap: number;
            volume_24h: number;
            change_1h?: number;
            change_24h?: number;
            change_7d?: number;
          }>;
        };

        if (data.global && Array.isArray(data.assets) && data.assets.length > 0) {
          const totalCap = Math.max(1, data.global.total_market_cap ?? DEFAULT_MACRO_METRICS.totalMarketCapUsd);
          const sourceMap: Record<string, GlobalMacroMetrics['source']> = {
            coinmarketcap: 'CMC',
            coingecko: 'COINGECKO',
            binance: 'BINANCE',
            static: 'CACHED',
          };
          const mappedCoins: MarketCapCoin[] = data.assets.map((a) => {
            const sym = a.symbol.toUpperCase();
            const ch24 = Number((a.change_24h ?? 0).toFixed(2));
            return {
              rank: a.rank,
              symbol: sym,
              name: a.name,
              price: a.price,
              changePct24h: ch24,
              marketCapUsd: a.market_cap,
              volume24hUsd: a.volume_24h,
              dominance: Number(((a.market_cap / totalCap) * 100).toFixed(2)),
              sparkline: buildMiniSparkline(a.price, a.change_7d ?? ch24 * 1.8, ch24, a.change_1h ?? ch24 * 0.15),
              tradableSymbol: TRADABLE_COIN_MAP[sym],
            };
          });

          const change24h = data.global.market_cap_change_24h ?? DEFAULT_MACRO_METRICS.marketCapChange24h;
          return {
            metrics: {
              totalMarketCapUsd: totalCap,
              totalVolume24hUsd: data.global.total_volume_24h ?? DEFAULT_MACRO_METRICS.totalVolume24hUsd,
              btcDominance: data.global.btc_dominance ?? DEFAULT_MACRO_METRICS.btcDominance,
              ethDominance: data.global.eth_dominance ?? DEFAULT_MACRO_METRICS.ethDominance,
              marketCapChange24h: change24h,
              fearGreedIndex: Math.max(15, Math.min(92, Math.round(58 + change24h * 4))),
              source: sourceMap[data.provider ?? 'static'] ?? 'CACHED',
              updatedAt: Date.now(),
            },
            coins: mappedCoins,
          };
        }
      }
    } catch {
      // Fall through to direct browser live CoinGecko API
    }
  }
  return fetchDirectCloudMacro();
}

export async function fetchEconomicCalendar(): Promise<EconomicEvent[]> {
  if (!HAS_BACKEND) return buildEconomicEvents();
  try {
    const ctrl = new AbortController();
    const tid = window.setTimeout(() => ctrl.abort(), 3500);
    const res = await fetch(`${BACKEND_URL}/api/calendar/economic`, { signal: ctrl.signal });
    window.clearTimeout(tid);
    if (!res.ok) return buildEconomicEvents();
    const data = (await res.json()) as {
      provider?: string;
      events?: Array<{
        id: string;
        time: number;
        country: string;
        title: string;
        impact: string;
        forecast?: string;
        previous?: string;
        actual?: string;
      }>;
    };
    if (!Array.isArray(data.events) || data.events.length === 0) return buildEconomicEvents();
    return data.events.map((ev) => ({
      id: ev.id,
      title: ev.title,
      currency: ev.country || 'USD',
      impact: ev.impact === 'high' ? 'high' : ev.impact === 'medium' ? 'medium' : 'low',
      timestamp: ev.time * 1000,
      previous: ev.previous || '—',
      forecast: ev.forecast || '—',
      actual: ev.actual || undefined,
      note:
        data.provider === 'forexfactory'
          ? 'Live ForexFactory macro schedule'
          : 'Unified backend macro calendar feed',
    }));
  } catch {
    return buildEconomicEvents();
  }
}

export async function fetchMt5Journal(days = 120): Promise<{
  mode: 'live' | 'mock';
  trades: JournalTrade[];
} | null> {
  if (!HAS_BACKEND) return null;
  try {
    const ctrl = new AbortController();
    const tid = window.setTimeout(() => ctrl.abort(), 3500);
    const res = await fetch(`${BACKEND_URL}/api/mt5/journal?days=${days}`, { signal: ctrl.signal });
    window.clearTimeout(tid);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      mode: 'live' | 'mock';
      trades: Array<{
        id: string;
        symbol: string;
        side: 'BUY' | 'SELL';
        volume: number;
        open_time: number;
        close_time: number;
        open_price: number;
        close_price: number;
        pnl: number;
        r_multiple: number;
        setup: string;
      }>;
    };
    if (!Array.isArray(data.trades) || data.trades.length === 0) return null;
    const mapped: JournalTrade[] = data.trades.map((t) => {
      const side: 'LONG' | 'SHORT' = t.side === 'BUY' ? 'LONG' : 'SHORT';
      const dist = Math.max(Math.abs(t.close_price - t.open_price), t.open_price * 0.002);
      const slPrice = side === 'LONG' ? t.open_price - dist : t.open_price + dist;
      const tpPrice = side === 'LONG' ? t.open_price + dist * 2 : t.open_price - dist * 2;
      const replay = generatePaperReplay(t.open_price, t.close_price, slPrice, tpPrice, side);
      const dt = new Date(t.close_time * 1000);
      const date = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
        dt.getDate(),
      ).padStart(2, '0')}`;
      return {
        id: `mt5-${t.id}`,
        symbol: t.symbol,
        side,
        qty: t.volume,
        entryPrice: t.open_price,
        exitPrice: t.close_price,
        slPrice,
        tpPrice,
        pnl: t.pnl,
        rMultiple: t.r_multiple,
        setup: t.setup || 'MT5 Execution',
        date,
        openedAt: t.open_time * 1000,
        closedAt: t.close_time * 1000,
        entryBarIdx: replay.entryIdx,
        exitBarIdx: replay.exitIdx,
        tags: t.pnl >= 0 ? ['Clean Execution'] : ['Early Exit'],
        note:
          data.mode === 'live'
            ? 'Synced directly from MetaTrader 5 deal history.'
            : 'MT5 standby journal feed.',
        replayCandles: replay.candles,
        source: 'MT5',
      };
    });
    return { mode: data.mode, trades: mapped };
  } catch {
    return null;
  }
}

export interface LiveQuoteItem {
  symbol: string;
  price: number | null;
  bid: number | null;
  ask: number | null;
  change_pct_24h: number | null;
  high_24h: number | null;
  low_24h: number | null;
  volume_24h: number | null;
  source_badge: string;
  provider: string;
  live: boolean;
  offline: boolean;
  quote_ts: number;
}

export async function fetchLiveQuotes(symbols?: string[]): Promise<Record<string, LiveQuoteItem> | null> {
  if (HAS_BACKEND) {
    try {
      const ctrl = new AbortController();
      const tid = window.setTimeout(() => ctrl.abort(), 5000);
      const qs = symbols?.length ? `?symbols=${encodeURIComponent(symbols.join(','))}` : '';
      const res = await fetch(`${BACKEND_URL}/api/quotes/live${qs}`, { signal: ctrl.signal });
      window.clearTimeout(tid);
      if (res.ok) {
        const data = (await res.json()) as { quotes?: Record<string, LiveQuoteItem> };
        if (data.quotes) return data.quotes;
      }
    } catch {
      // Fall back to direct browser public live APIs
    }
  }
  return fetchDirectCloudQuotes(symbols?.length ? symbols : Object.keys(SYMBOL_MAP));
}

export async function fetchLiveKlines(symbol: string, limit = 120): Promise<{
  symbol: string;
  source_badge: string;
  quote: LiveQuoteItem;
  candles: Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }>;
  orderbook: { bids: Array<[number, number]>; asks: Array<[number, number]> } | null;
} | null> {
  if (HAS_BACKEND) {
    try {
      const ctrl = new AbortController();
      const tid = window.setTimeout(() => ctrl.abort(), 5500);
      const res = await fetch(
        `${BACKEND_URL}/api/quotes/klines/${encodeURIComponent(symbol)}?limit=${limit}`,
        { signal: ctrl.signal },
      );
      window.clearTimeout(tid);
      if (res.ok) {
        return (await res.json()) as {
          symbol: string;
          source_badge: string;
          quote: LiveQuoteItem;
          candles: Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }>;
          orderbook: { bids: Array<[number, number]>; asks: Array<[number, number]> } | null;
        };
      }
    } catch {
      // Fall back to direct browser public klines
    }
  }
  return fetchDirectCloudKlines(symbol, limit);
}

export async function fetchConfluenceBrain(
  symbol: string,
  fallbackBadge = 'LIVE',
  tvSignals: TVSignal[] = [],
): Promise<import('./types').ConfluenceBrainData | null> {
  if (HAS_BACKEND) {
    try {
      const ctrl = new AbortController();
      const tid = window.setTimeout(() => ctrl.abort(), 6000);
      const res = await fetch(`${BACKEND_URL}/api/quant/confluence/${encodeURIComponent(symbol)}`, {
        signal: ctrl.signal,
      });
      window.clearTimeout(tid);
      if (res.ok) {
        return (await res.json()) as import('./types').ConfluenceBrainData;
      }
    } catch {
      // Fall back to client-side quant confluence engine
    }
  }
  return computeClientConfluenceBrain(symbol, fallbackBadge, tvSignals);
}

export function connectLiveMarketSocket(
  symbol: string,
  onQuote: (quote: LiveQuoteItem) => void,
): () => void {
  if (!HAS_BACKEND) return () => {};
  let ws: WebSocket | null = null;
  let closed = false;
  let retry = 0;
  let timer: number | null = null;

  const open = () => {
    if (closed) return;
    try {
      ws = new WebSocket(`${WS_URL}/ws/market/${encodeURIComponent(symbol.toUpperCase())}`);
      ws.onopen = () => {
        retry = 0;
      };
      ws.onmessage = (evt) => {
        if (closed) return;
        try {
          const data = JSON.parse(evt.data as string) as LiveQuoteItem & { type?: string };
          if (data.type === 'market_quote') {
            onQuote(data);
          }
        } catch {
          // ignore
        }
      };
      ws.onerror = () => ws?.close();
      ws.onclose = () => {
        if (closed) return;
        const wait = Math.min(10_000, 1200 * 2 ** Math.min(retry++, 3));
        timer = window.setTimeout(open, wait);
      };
    } catch {
      // ignore
    }
  };

  open();
  return () => {
    closed = true;
    if (timer !== null) window.clearTimeout(timer);
    ws?.close();
  };
}

export async function fetchSignalLab(params: {
  symbol: string;
  tf: string;
  horizon: string;
  bars?: number;
  demoMode?: 'live' | 'mean_reversion' | 'random_walk';
}): Promise<SignalLabPayload> {
  if (!HAS_BACKEND) {
    if (!params.demoMode || params.demoMode === 'live') {
      throw new Error(
        'Live MT5 Signal Lab requires the local Python backend (uvicorn main:app). Switch to Demo Edge or Random Walk to run Signal Lab in Cloud mode.',
      );
    }
    return runClientDemoSignalLab(params.symbol, params.tf, params.horizon, params.demoMode);
  }

  const qs = new URLSearchParams({
    tf: params.tf,
    horizon: params.horizon,
    bars: String(params.bars ?? 1500),
    n_permutations: '1000',
    max_paths: '240',
  });
  if (params.demoMode && params.demoMode !== 'live') {
    qs.set('demo_mode', params.demoMode);
  }
  const url = `${BACKEND_URL}/api/ml/signal-lab/${encodeURIComponent(params.symbol)}?${qs.toString()}`;
  const res = await fetch(url);
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errBody = (await res.json()) as { detail?: string };
      if (errBody.detail) detail = errBody.detail;
    } catch {
      // ignore non-json error
    }
    throw new Error(detail);
  }
  return (await res.json()) as SignalLabPayload;
}

export async function triggerBackendTestAlert(
  symbol: string,
  price?: number,
): Promise<boolean> {
  if (!HAS_BACKEND) return false;
  try {
    const ctrl = new AbortController();
    const tid = window.setTimeout(() => ctrl.abort(), 2200);
    const qs = new URLSearchParams({ symbol });
    if (price && price > 0) qs.set('price', String(price));
    const res = await fetch(`${BACKEND_URL}/api/signals/test?${qs.toString()}`, {
      method: 'POST',
      signal: ctrl.signal,
    });
    window.clearTimeout(tid);
    return res.ok;
  } catch {
    return false;
  }
}

function parseBackendLevel(raw: Record<string, unknown>): TVSignal | null {
  const price = Number(raw.price);
  if (!Number.isFinite(price) || price <= 0) return null;
  const kind = String(raw.kind ?? raw.level_type ?? raw.type ?? 'SETUP').toUpperCase() as TVLevelType;
  const symbol = String(raw.symbol ?? 'BTCUSDT').toUpperCase();
  const side = raw.side ? ` ${String(raw.side)}` : '';
  return {
    id: String(raw.id ?? `tv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`),
    symbol,
    event: String(raw.event ?? `${kind}${side}`),
    price,
    levelType: ['CALL_WALL', 'PUT_WALL', 'POC', 'SETUP'].includes(kind) ? kind : 'SETUP',
    message: String(raw.note ?? raw.message ?? `${kind} level triggered at ${price}`),
    timestamp: Number(raw.ts ?? raw.timestamp ?? Date.now()),
    source: raw.source === 'test' ? 'test' : 'webhook',
  };
}

export function connectSignalsSocket(
  onSignal: (sig: TVSignal, silent?: boolean) => void,
): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let retry = 0;
  let retryTimer: number | null = null;

  const open = () => {
    if (closed) return;
    try {
      ws = new WebSocket(`${WS_URL}/ws/signals`);
      ws.onopen = () => {
        retry = 0;
      };
      ws.onmessage = (evt) => {
        if (closed) return;
        try {
          const msg = JSON.parse(evt.data as string) as Record<string, unknown>;
          if (msg.type === 'ping') return;
          if (msg.type === 'snapshot' && Array.isArray(msg.levels)) {
            for (const item of msg.levels) {
              if (item && typeof item === 'object') {
                const parsed = parseBackendLevel(item as Record<string, unknown>);
                if (parsed) onSignal(parsed, true);
              }
            }
            return;
          }
          if (msg.type === 'level' && msg.level && typeof msg.level === 'object') {
            const parsed = parseBackendLevel(msg.level as Record<string, unknown>);
            if (parsed) onSignal(parsed, false);
            return;
          }
          const flat = parseBackendLevel(msg);
          if (flat) onSignal(flat, false);
        } catch {
          // ignore malformed frames
        }
      };
      ws.onerror = () => ws?.close();
      ws.onclose = () => {
        if (closed) return;
        const wait = Math.min(12_000, 1200 * 2 ** Math.min(retry++, 4));
        retryTimer = window.setTimeout(open, wait);
      };
    } catch {
      // ignore if backend unreachable
    }
  };

  open();
  return () => {
    closed = true;
    if (retryTimer !== null) window.clearTimeout(retryTimer);
    ws?.close();
  };
}

export function connectMt5Socket(
  symbol: string,
  onTick: (tick: MT5TickFrame) => void,
  onStatus?: (connected: boolean, mode?: 'live' | 'standby') => void,
): () => void {
  if (!HAS_BACKEND) return () => {};
  let ws: WebSocket | null = null;
  let closed = false;
  let retry = 0;
  let retryTimer: number | null = null;
  const meta = SYMBOL_MAP[symbol.toUpperCase()];
  const symParam = encodeURIComponent(meta?.id ?? symbol.toUpperCase());

  const open = () => {
    if (closed) return;
    try {
      ws = new WebSocket(`${WS_URL}/ws/mt5/${symParam}?tf=M1`);
      ws.onopen = () => {
        retry = 0;
      };
      ws.onmessage = (evt) => {
        if (closed) return;
        try {
          const data = JSON.parse(evt.data as string) as MT5TickFrame;
          if (data.type === 'mt5_tick') {
            onStatus?.(true, data.mode);
            onTick(data);
          }
        } catch {
          // ignore malformed tick
        }
      };
      ws.onerror = () => ws?.close();
      ws.onclose = () => {
        onStatus?.(false);
        if (closed) return;
        const wait = Math.min(10_000, 1000 * 2 ** Math.min(retry++, 3));
        retryTimer = window.setTimeout(open, wait);
      };
    } catch {
      onStatus?.(false);
    }
  };

  open();
  return () => {
    closed = true;
    if (retryTimer !== null) window.clearTimeout(retryTimer);
    ws?.close();
  };
}
