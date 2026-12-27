import { create } from 'zustand';
import type { FeedState, HubState, Level, MiniTicker, Mt5Tick, WorkspaceId } from '../types';

export const WATCHLIST = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'DOGEUSDT',
  'ADAUSDT',
  'AVAXUSDT',
  'LINKUSDT',
  'SUIUSDT',
  'TONUSDT',
  'LTCUSDT',
] as const;

export interface TickerView {
  price: number;
  change: number;
  high: number;
  low: number;
  quoteVolume: number;
  cvd: number;
  buyVol: number;
  sellVol: number;
  tradesPerSec: number;
}

interface TerminalState {
  workspace: WorkspaceId;
  symbol: string;
  binance: FeedState;
  hub: HubState;
  mt5Mode: 'live' | 'standby' | 'offline';
  ticker: TickerView;
  minis: Record<string, MiniTicker>;
  levels: Level[];
  mt5: Mt5Tick | null;
  tvEmbed: boolean;
  setWorkspace: (w: WorkspaceId) => void;
  setSymbol: (s: string) => void;
  setBinance: (s: FeedState) => void;
  setHub: (s: HubState) => void;
  setMt5: (t: Mt5Tick | null) => void;
  setTicker: (t: TickerView) => void;
  setMinis: (m: Record<string, MiniTicker>) => void;
  setLevels: (l: Level[]) => void;
  upsertLevel: (l: Level) => void;
  toggleTvEmbed: () => void;
}

const EMPTY_TICKER: TickerView = {
  price: NaN,
  change: 0,
  high: NaN,
  low: NaN,
  quoteVolume: 0,
  cvd: 0,
  buyVol: 0,
  sellVol: 0,
  tradesPerSec: 0,
};

/**
 * UI-facing state. High-frequency market data does NOT live here (see feeds/market.ts);
 * the feed pushes throttled snapshots (~4 Hz) so React re-renders stay cheap.
 */
export const useTerminal = create<TerminalState>((set) => ({
  workspace: 'markets',
  symbol: 'BTCUSDT',
  binance: 'connecting',
  hub: 'checking',
  mt5Mode: 'offline',
  ticker: EMPTY_TICKER,
  minis: {},
  levels: [],
  mt5: null,
  tvEmbed: false,
  setWorkspace: (workspace) => set({ workspace }),
  setSymbol: (symbol) => set({ symbol: symbol.toUpperCase(), ticker: EMPTY_TICKER }),
  setBinance: (binance) => set({ binance }),
  setHub: (hub) => set({ hub }),
  setMt5: (mt5) => set({ mt5, mt5Mode: mt5 ? mt5.mode : 'offline' }),
  setTicker: (ticker) => set({ ticker }),
  setMinis: (minis) => set({ minis }),
  setLevels: (levels) => set({ levels }),
  upsertLevel: (l) =>
    set((s) => {
      // Keep the latest level per (symbol, kind); SETUP keeps a short history.
      const others =
        l.kind === 'SETUP'
          ? s.levels.filter((x) => x.id !== l.id).slice(-60)
          : s.levels.filter((x) => !(x.symbol === l.symbol && x.kind === l.kind));
      return { levels: [...others, l] };
    }),
  toggleTvEmbed: () => set((s) => ({ tvEmbed: !s.tvEmbed })),
}));
