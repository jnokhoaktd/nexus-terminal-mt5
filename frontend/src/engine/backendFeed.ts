import { DEFAULT_CMC_LISTINGS, DEFAULT_MACRO_METRICS } from './catalog';
import { GlobalMacroMetrics, MarketCapCoin, TVLevelType, TVSignal } from './types';

const EXPLICIT_BACKEND = (import.meta.env.VITE_BACKEND_URL as string | undefined) || '';
const IS_LOCAL_HOST =
  typeof window !== 'undefined' &&
  ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname);
const HAS_BACKEND = Boolean(EXPLICIT_BACKEND) || IS_LOCAL_HOST;
const BACKEND_URL = EXPLICIT_BACKEND || '';
const WS_URL = BACKEND_URL
  ? BACKEND_URL.replace(/^http/i, 'ws')
  : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`;

export interface BackendTelemetry {
  online: boolean;
  mt5Connected: boolean;
}

export async function probeBackend(): Promise<BackendTelemetry> {
  if (!HAS_BACKEND) return { online: false, mt5Connected: false };
  try {
    const ctrl = new AbortController();
    const tid = window.setTimeout(() => ctrl.abort(), 1600);
    const res = await fetch(`${BACKEND_URL}/api/terminal/telemetry`, { signal: ctrl.signal });
    window.clearTimeout(tid);
    if (!res.ok) return { online: false, mt5Connected: false };
    const data = (await res.json()) as { mt5_connected?: boolean; status?: string };
    return {
      online: true,
      mt5Connected: Boolean(data.mt5_connected),
    };
  } catch {
    return { online: false, mt5Connected: false };
  }
}

export async function fetchMacroOverview(): Promise<{
  metrics: GlobalMacroMetrics;
  coins: MarketCapCoin[];
}> {
  // 1) Try local FastAPI CoinMarketCap proxy when backend is available
  if (HAS_BACKEND) {
    try {
      const ctrl = new AbortController();
      const tid = window.setTimeout(() => ctrl.abort(), 1800);
      const res = await fetch(`${BACKEND_URL}/api/marketcap/overview`, { signal: ctrl.signal });
      window.clearTimeout(tid);
      if (res.ok) {
        const data = (await res.json()) as {
          metrics?: Partial<GlobalMacroMetrics>;
          coins?: MarketCapCoin[];
        };
        if (data.metrics && data.coins && data.coins.length > 0) {
          return {
            metrics: { ...DEFAULT_MACRO_METRICS, ...data.metrics, source: 'CMC', updatedAt: Date.now() },
            coins: data.coins,
          };
        }
      }
    } catch {
      // Fallback to public APIs below
    }
  }

  // 2) Try CoinGecko public global metrics
  try {
    const ctrl = new AbortController();
    const tid = window.setTimeout(() => ctrl.abort(), 3200);
    const res = await fetch('https://api.coingecko.com/api/v3/global', { signal: ctrl.signal });
    window.clearTimeout(tid);
    if (res.ok) {
      const json = (await res.json()) as {
        data?: {
          total_market_cap?: { usd?: number };
          total_volume?: { usd?: number };
          market_cap_percentage?: { btc?: number; eth?: number };
          market_cap_change_percentage_24h_usd?: number;
        };
      };
      const d = json.data;
      if (d?.total_market_cap?.usd) {
        return {
          metrics: {
            totalMarketCapUsd: d.total_market_cap.usd,
            totalVolume24hUsd: d.total_volume?.usd ?? DEFAULT_MACRO_METRICS.totalVolume24hUsd,
            btcDominance: d.market_cap_percentage?.btc ?? DEFAULT_MACRO_METRICS.btcDominance,
            ethDominance: d.market_cap_percentage?.eth ?? DEFAULT_MACRO_METRICS.ethDominance,
            marketCapChange24h:
              d.market_cap_change_percentage_24h_usd ?? DEFAULT_MACRO_METRICS.marketCapChange24h,
            fearGreedIndex: 71,
            source: 'COINGECKO',
            updatedAt: Date.now(),
          },
          coins: DEFAULT_CMC_LISTINGS,
        };
      }
    }
  } catch {
    // Fallback to Binance 24h ticker / cached
  }

  // 3) Return cached snapshot so UI is never empty
  return {
    metrics: { ...DEFAULT_MACRO_METRICS, source: 'CACHED', updatedAt: Date.now() },
    coins: DEFAULT_CMC_LISTINGS,
  };
}

export async function triggerBackendTestAlert(
  symbol: string,
  price: number,
  levelType: TVLevelType,
): Promise<boolean> {
  if (!HAS_BACKEND) return false;
  try {
    const ctrl = new AbortController();
    const tid = window.setTimeout(() => ctrl.abort(), 1400);
    const res = await fetch(`${BACKEND_URL}/api/tradingview/test-alert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol, price, level_type: levelType }),
      signal: ctrl.signal,
    });
    window.clearTimeout(tid);
    return res.ok;
  } catch {
    return false;
  }
}

export function connectSignalsSocket(onSignal: (sig: TVSignal) => void): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  try {
    ws = new WebSocket(`${WS_URL}/ws/signals`);
    ws.onmessage = (evt) => {
      try {
        const raw = JSON.parse(evt.data as string) as {
          symbol?: string;
          event?: string;
          price?: number;
          level_type?: TVLevelType;
          message?: string;
          timestamp?: number;
        };
        if (closed || !raw.price) return;
        onSignal({
          id: `tv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          symbol: String(raw.symbol ?? 'BTCUSDT').toUpperCase(),
          event: String(raw.event ?? 'PINE_ALERT'),
          price: Number(raw.price),
          levelType: (raw.level_type as TVLevelType) || 'SETUP',
          message: String(raw.message ?? 'Incoming TradingView webhook signal'),
          timestamp: Number(raw.timestamp ?? Date.now()),
          source: 'webhook',
        });
      } catch {
        // ignore invalid message
      }
    };
  } catch {
    // ignore if backend not running
  }
  return () => {
    closed = true;
    ws?.close();
  };
}
