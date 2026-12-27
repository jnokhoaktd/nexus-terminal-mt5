import { Activity, Cpu, Radio, Sparkles } from 'lucide-react';
import { useTerminal, WATCHLIST } from '../store/useTerminal';
import { fmtCompact, fmtPct, fmtPrice } from '../lib/format';

function StatusDot({ state }: { state: 'live' | 'simulated' | 'standby' | 'online' | 'offline' | 'connecting' | 'checking' | 'down' }) {
  const cls =
    state === 'live' || state === 'online'
      ? 'bg-bull shadow-[0_0_8px_#2ee6a6]'
      : state === 'simulated' || state === 'standby' || state === 'connecting' || state === 'checking'
        ? 'bg-amber shadow-[0_0_8px_#f5c46b]'
        : 'bg-bear shadow-[0_0_8px_#ff4d6d]';
  return <span className={`inline-block h-1.5 w-1.5 rounded-full ${cls}`} />;
}

export function TopBar() {
  const symbol = useTerminal((s) => s.symbol);
  const setSymbol = useTerminal((s) => s.setSymbol);
  const ticker = useTerminal((s) => s.ticker);
  const binance = useTerminal((s) => s.binance);
  const hub = useTerminal((s) => s.hub);
  const mt5Mode = useTerminal((s) => s.mt5Mode);
  const mt5 = useTerminal((s) => s.mt5);
  const levelsCount = useTerminal((s) => s.levels.filter((l) => l.symbol === s.symbol).length);

  const up = ticker.change >= 0;

  return (
    <header className="glass relative z-20 mx-3 mt-2.5 flex h-12 shrink-0 items-center justify-between gap-3 px-4">
      {/* Brand + active symbol selector */}
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 items-center justify-center rounded-md border border-white/15 bg-white/[0.06]">
            <Sparkles className="h-3.5 w-3.5 text-white/90" />
          </div>
          <div className="leading-none">
            <div className="text-[11px] font-semibold tracking-[0.24em] text-white">NEXUS</div>
            <div className="text-[8px] uppercase tracking-[0.22em] text-haze">Cosmic Obsidian</div>
          </div>
        </div>

        <div className="h-5 w-px bg-white/10" />

        <select
          aria-label="Active Symbol"
          value={symbol}
          onChange={(e) => setSymbol(e.target.value)}
          className="num rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs font-semibold text-white outline-none transition hover:border-white/25 focus:border-white/30"
        >
          {WATCHLIST.map((s) => (
            <option key={s} value={s} className="bg-obsidian-800 text-white">
              {s} · PERP
            </option>
          ))}
        </select>

        {/* Live spot & 24h metrics */}
        <div className="flex items-baseline gap-2.5">
          <span className={`num text-base font-semibold ${up ? 'text-bull' : 'text-bear'}`}>
            {fmtPrice(ticker.price)}
          </span>
          <span className={`num rounded px-1.5 py-0.5 text-[10px] font-medium ${up ? 'bg-bull/10 text-bull' : 'bg-bear/10 text-bear'}`}>
            {fmtPct(ticker.change)}
          </span>
        </div>

        <div className="hidden items-center gap-4 pl-2 text-[10px] lg:flex">
          <div>
            <span className="text-haze">24H VOL </span>
            <span className="num text-white/90">${fmtCompact(ticker.quoteVolume)}</span>
          </div>
          <div>
            <span className="text-haze">SESSION CVD </span>
            <span className={`num ${ticker.cvd >= 0 ? 'text-bull' : 'text-bear'}`}>
              {ticker.cvd >= 0 ? '+' : ''}
              {fmtCompact(ticker.cvd, 1)}
            </span>
          </div>
          <div>
            <span className="text-haze">FLOW </span>
            <span className="num text-white/90">{ticker.tradesPerSec}/s</span>
          </div>
        </div>
      </div>

      {/* 4-Source Telemetry Strip */}
      <div className="flex items-center gap-2 text-[10px]">
        <div className="chip" title="Direct Binance USD-M Futures Stream (@aggTrade + @depth20@100ms + @kline_1m)">
          <StatusDot state={binance} />
          <Activity className="h-3 w-3 text-white/70" />
          <span>BINANCE</span>
          <span className="num text-white/90">{binance.toUpperCase()}</span>
        </div>

        <div className="chip hidden sm:inline-flex" title="MetaTrader 5 Bridge WebSocket (ws://localhost:8000/ws/mt5/XAUUSD)">
          <StatusDot state={mt5Mode === 'live' ? 'live' : mt5Mode === 'standby' ? 'standby' : 'offline'} />
          <Cpu className="h-3 w-3 text-white/70" />
          <span>MT5</span>
          <span className="num text-white/90">
            {mt5 ? `${mt5.symbol} ${fmtPrice(mt5.bid, 2)} (${mt5.mode.toUpperCase()})` : 'OFFLINE'}
          </span>
        </div>

        <div className="chip hidden md:inline-flex" title="FastAPI Unified Data Hub & TradingView Signal Bus">
          <StatusDot state={hub} />
          <Radio className="h-3 w-3 text-white/70" />
          <span>HUB</span>
          <span className="num text-white/90">
            {hub.toUpperCase()} · {levelsCount} LVL
          </span>
        </div>
      </div>
    </header>
  );
}
