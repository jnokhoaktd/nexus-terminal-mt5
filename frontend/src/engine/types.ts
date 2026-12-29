export type WorkspaceId =
  | 'overview'
  | 'orbit'
  | 'orderflow'
  | 'liqmap'
  | 'macro'
  | 'journal'
  | 'quantlab';

export type TimeframeId = 'M1' | 'M5' | 'M15' | 'H1' | 'H4' | 'D1';

export type ChartThemeId = 'obsidian' | 'midnight' | 'high_contrast';

export type AssetSource = 'binance' | 'mt5';

export type DataMode = 'hybrid' | 'sim';

export type SurfaceMode = 'volatility' | 'orderflow' | 'garch';

export type TVLevelType = 'CALL_WALL' | 'PUT_WALL' | 'POC' | 'SETUP';

export interface SymbolMeta {
  id: string;
  label: string;
  name: string;
  source: AssetSource;
  category: 'crypto' | 'cfd' | 'cmc';
  binanceSymbol?: string;
  tvSymbol: string;
  basePrice: number;
  priceDecimals: number;
  qtyDecimals: number;
  tickSize: number;
  footprintStep: number;
  defaultQty: number;
  volatilityScale: number;
  marketCapUsd?: number;
  volume24hUsd?: number;
  dominance?: number;
}

export interface WatchlistEntry {
  meta: SymbolMeta;
  price: number;
  changePct24h: number;
  high24h: number;
  low24h: number;
  volume24h: number;
  sparkline: number[];
  live: boolean;
  sourceBadge: string;
  quoteTs: number;
  offline?: boolean;
}

export interface ConfluenceFactor {
  name: string;
  score: number;
  detail: string;
}

export interface ConfluenceBrainData {
  symbol: string;
  ts: number;
  source_badge: string;
  offline: boolean;
  regime: string;
  regime_confidence: number;
  confluence_score: number;
  bias: string;
  spot: number | null;
  invalidation: number | null;
  target: number | null;
  rr_ratio: number | null;
  atr?: number | null;
  mtf_structure: Record<string, string>;
  factors: ConfluenceFactor[];
  ml: {
    action: string;
    prob_long: number;
    prob_short: number;
    meta_confidence: number;
    regime: string;
    latency_ms: number;
  } | null;
  kalman: { fair_value: number; z_score: number } | null;
  garch_ratio: number | null;
  sweep_alert?: string | null;
  thesis: string;
}

export interface Candle {
  time: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface TradeTick {
  id: number;
  time: number; // unix ms
  price: number;
  qty: number;
  side: 'buy' | 'sell'; // buy = lifted ask, sell = hit bid
}

export interface OrderBookLevel {
  price: number;
  size: number;
  total: number;
}

export interface OrderBookSnapshot {
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  midPrice: number;
  spread: number;
  ts: number;
}

export interface DepthHistoryFrame {
  ts: number;
  midPrice: number;
  minPrice: number;
  maxPrice: number;
  bids: Array<{ price: number; size: number }>;
  asks: Array<{ price: number; size: number }>;
  trades: Array<{ price: number; qty: number; side: 'buy' | 'sell' }>;
}

export interface FootprintLevel {
  price: number;
  bidVol: number;
  askVol: number;
  delta: number;
  totalVol: number;
}

export interface FootprintCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  delta: number;
  pocPrice: number;
  levels: FootprintLevel[];
}

export interface TVSignal {
  id: string;
  symbol: string;
  event: string;
  price: number;
  levelType: TVLevelType;
  message: string;
  timestamp: number;
  source: 'webhook' | 'test';
}

export interface MarketCapCoin {
  rank: number;
  symbol: string;
  name: string;
  price: number;
  changePct24h: number;
  marketCapUsd: number;
  volume24hUsd: number;
  dominance: number;
  sparkline: number[];
  tradableSymbol?: string;
}

export interface GlobalMacroMetrics {
  totalMarketCapUsd: number;
  totalVolume24hUsd: number;
  btcDominance: number;
  ethDominance: number;
  marketCapChange24h: number;
  fearGreedIndex: number;
  source: 'CMC' | 'COINGECKO' | 'BINANCE' | 'CACHED';
  updatedAt: number;
}

export interface EconomicEvent {
  id: string;
  title: string;
  currency: string;
  impact: 'high' | 'medium' | 'low';
  timestamp: number;
  previous: string;
  forecast: string;
  actual?: string;
  note: string;
}

export interface PaperPosition {
  id: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  qty: number;
  entryPrice: number;
  sl?: number;
  tp?: number;
  openedAt: number;
  setup: string;
  source: 'PAPER' | 'MT5';
}

export type MistakeTag =
  | 'FOMO'
  | 'Early Exit'
  | 'Moved SL'
  | 'Oversized'
  | 'Chasing'
  | 'Clean Execution';

export interface ReplayCandle {
  idx: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface JournalTrade {
  id: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  qty: number;
  entryPrice: number;
  exitPrice: number;
  slPrice: number;
  tpPrice: number;
  pnl: number;
  rMultiple: number;
  setup: string;
  date: string; // YYYY-MM-DD
  openedAt: number;
  closedAt: number;
  entryBarIdx: number;
  exitBarIdx: number;
  tags: MistakeTag[];
  note: string;
  replayCandles: ReplayCandle[];
  source: 'SEED' | 'PAPER' | 'MT5';
}

export interface ConnectionHealth {
  binance: { status: 'LIVE' | 'CONNECTING' | 'SIM' | 'OFFLINE'; latencyMs: number; venue: string };
  mt5: { status: 'CONNECTED' | 'STANDBY' | 'OFFLINE'; detail: string };
  tvWebhook: { status: 'READY' | 'LIVE' | 'OFFLINE'; count: number };
  cmc: { status: 'LIVE' | 'CACHED'; source: string };
}

export interface SessionStats {
  boughtVol: number;
  soldVol: number;
  delta: number;
  cvd: number;
  high: number;
  low: number;
  vwap: number;
  realizedVolPct: number;
  atr: number;
  skew: number;
}
