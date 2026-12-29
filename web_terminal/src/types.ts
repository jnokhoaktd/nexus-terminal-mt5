/** Shared domain types for the Cosmic Obsidian terminal. Hub payloads mirror data_hub/API_CONTRACT.md. */

export type WorkspaceId = 'markets' | 'orbit' | 'orderflow' | 'liquidity' | 'macro' | 'journal' | 'quantlab';

export type FeedState = 'connecting' | 'live' | 'simulated' | 'down';
export type HubState = 'online' | 'offline' | 'checking';

export interface MiniTicker {
  symbol: string;
  price: number;
  open: number;
  high: number;
  low: number;
  volume: number; // base volume 24h
  quoteVolume: number; // USDT volume 24h
  change: number; // % 24h
  ts: number;
}

export interface FootprintCell {
  bid: number; // volume hit on the bid (sell aggressor)
  ask: number; // volume lifted on the ask (buy aggressor)
}

export interface Candle {
  t: number; // open time ms
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  buyV: number;
  sellV: number;
  /** price bucket -> bid x ask volumes */
  fp: Map<number, FootprintCell>;
  /** true when footprint is reconstructed from kline taker volume (history) instead of live aggTrades */
  fpEstimated: boolean;
  closed: boolean;
}

export interface DepthSnapshot {
  t: number;
  mid: number;
  bids: Float64Array; // [p0,q0,p1,q1,...] best first
  asks: Float64Array;
}

export type LevelKind = 'CALL_WALL' | 'PUT_WALL' | 'POC' | 'SETUP';

export interface Level {
  id: string;
  symbol: string;
  kind: LevelKind;
  price: number;
  side?: 'LONG' | 'SHORT' | null;
  note?: string;
  timeframe?: string;
  source: string;
  ts: number;
}

export interface Mt5Tick {
  type: 'mt5_tick';
  mode: 'live' | 'standby';
  connected: boolean;
  symbol: string;
  ts: number;
  bid: number;
  ask: number;
  spread: number;
  account: { login: number; balance: number; equity: number; profit: number };
  candle?: { time: number; open: number; high: number; low: number; close: number; volume: number } | null;
  tape?: { time: string; price: number; vol: number; side: 'ASK' | 'BID' | 'MID' } | null;
  orderflow: { cvd: number; buy_vol: number; sell_vol: number };
  positions: Array<{
    ticket: number;
    symbol: string;
    type: 'BUY' | 'SELL';
    volume: number;
    open: number;
    sl: number;
    tp: number;
    profit: number;
    source: string;
  }>;
}

export interface JournalTrade {
  id: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  volume: number;
  open_time: number; // epoch s
  close_time: number; // epoch s
  open_price: number;
  close_price: number;
  pnl: number;
  r_multiple: number;
  setup: string;
}

export interface JournalResponse {
  mode: 'live' | 'mock' | 'client-mock';
  ts: number;
  starting_balance: number;
  trades: JournalTrade[];
  summary: {
    net_pnl: number;
    win_rate: number;
    profit_factor: number;
    max_drawdown: number;
    expectancy: number;
    avg_win: number;
    avg_loss: number;
    trades: number;
  };
}

export interface MarketAsset {
  rank: number;
  symbol: string;
  name: string;
  price: number;
  market_cap: number;
  volume_24h: number;
  change_1h: number;
  change_24h: number;
  change_7d: number;
}

export interface MarketOverview {
  provider: string;
  cached: boolean;
  ts: number;
  global: {
    total_market_cap: number;
    total_volume_24h: number;
    btc_dominance: number;
    eth_dominance: number;
    market_cap_change_24h: number;
    active_cryptocurrencies: number;
  };
  assets: MarketAsset[];
}

export interface EconEvent {
  id: string;
  time: number; // epoch s
  country: string;
  title: string;
  impact: 'high' | 'medium' | 'low' | 'holiday';
  forecast: string;
  previous: string;
  actual: string;
}

export interface CalendarResponse {
  provider: string;
  ts: number;
  events: EconEvent[];
}

export interface HubHealth {
  status: string;
  version: string;
  ts: number;
  sources: Record<string, { state: string; detail?: string; provider?: string }>;
}
