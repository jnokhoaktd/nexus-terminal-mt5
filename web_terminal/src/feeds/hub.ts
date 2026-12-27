import { useTerminal } from '../store/useTerminal';
import type { HubHealth, Level, Mt5Tick } from '../types';

/**
 * Data hub base URLs.
 * - VITE_HUB_URL set  -> use it (e.g. http://localhost:8000)
 * - served by Vite dev/preview (proxy configured) -> same-origin relative paths
 * - anything else (static hosting / file) -> http://localhost:8000
 */
function resolveHttpBase(): string {
  const env = (import.meta.env.VITE_HUB_URL as string | undefined)?.trim();
  if (env) return env.replace(/\/$/, '');
  if (typeof window !== 'undefined' && ['5173', '4173'].includes(window.location.port)) return '';
  if (typeof window !== 'undefined' && window.location.port === '8000') return '';
  return 'http://localhost:8000';
}

export const HUB_HTTP = resolveHttpBase();
export const HUB_WS = HUB_HTTP
  ? HUB_HTTP.replace(/^http/, 'ws')
  : `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}`;

/** GET JSON from the hub; on any failure return the provided fallback (never throws). */
export async function hubGet<T>(path: string, fallback: () => T | Promise<T>, timeoutMs = 8000): Promise<T> {
  const ctl = new AbortController();
  const timer = window.setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(`${HUB_HTTP}${path}`, { signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return (await r.json()) as T;
  } catch {
    return await fallback();
  } finally {
    window.clearTimeout(timer);
  }
}

export async function hubPost<T>(path: string, body?: unknown): Promise<T | null> {
  try {
    const r = await fetch(`${HUB_HTTP}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  }
}

/** Generic auto-reconnecting JSON WebSocket. Returns a disposer. */
export function connectJsonWs(path: string, onMessage: (m: unknown) => void, onState?: (up: boolean) => void): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let retry = 0;
  let timer: number | undefined;
  const open = () => {
    if (closed) return;
    try {
      ws = new WebSocket(`${HUB_WS}${path}`);
    } catch {
      schedule();
      return;
    }
    ws.onopen = () => {
      retry = 0;
      onState?.(true);
    };
    ws.onmessage = (ev) => {
      try {
        onMessage(JSON.parse(ev.data as string));
      } catch {
        /* ignore malformed frame */
      }
    };
    ws.onerror = () => ws?.close();
    ws.onclose = () => {
      onState?.(false);
      schedule();
    };
  };
  const schedule = () => {
    if (closed) return;
    retry++;
    timer = window.setTimeout(open, Math.min(20000, 1000 * 2 ** Math.min(retry, 4)));
  };
  open();
  return () => {
    closed = true;
    window.clearTimeout(timer);
    if (ws) {
      ws.onclose = null;
      ws.close();
    }
  };
}

/** Health polling + TradingView signal stream. Started once from App. */
export function startHubServices(): () => void {
  const st = useTerminal.getState;
  const poll = async () => {
    const h = await hubGet<HubHealth | null>('/api/health', () => null, 4000);
    st().setHub(h ? 'online' : 'offline');
  };
  void poll();
  const iv = window.setInterval(poll, 10000);

  const disposeSignals = connectJsonWs('/ws/signals', (m) => {
    const msg = m as { type: string; levels?: Level[]; level?: Level };
    if (msg.type === 'snapshot' && msg.levels) st().setLevels(msg.levels);
    else if (msg.type === 'level' && msg.level) st().upsertLevel(msg.level);
  });

  return () => {
    window.clearInterval(iv);
    disposeSignals();
  };
}

/** MT5 bridge stream for a symbol (hub degrades to standby synthetic data when MT5 is down). */
export function connectMt5(symbol: string): () => void {
  return connectJsonWs(
    `/ws/mt5/${encodeURIComponent(symbol)}`,
    (m) => {
      const t = m as Mt5Tick;
      if (t.type === 'mt5_tick') useTerminal.getState().setMt5(t);
    },
    (up) => {
      if (!up) useTerminal.getState().setMt5(null);
    },
  );
}
