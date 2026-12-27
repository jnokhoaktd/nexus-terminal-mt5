import { Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { SparklineSvg } from '../components/SparklineSvg';
import { WebGLErrorBoundary } from '../components/WebGLErrorBoundary';
import { SYMBOL_MAP, SYMBOLS } from '../engine/catalog';
import { dataFeedManager } from '../engine/dataFeedManager';
import { formatCompact, formatPct, formatPrice } from '../engine/format';
import { SurfaceMode } from '../engine/types';
import { useTerminalStore } from '../store/useTerminalStore';
import { RightTelemetryColumn } from './overview/RightTelemetryColumn';
import { VolatilitySurface3D } from './overview/VolatilitySurface3D';

const SURFACE_MODES: Array<{ id: SurfaceMode; label: string }> = [
  { id: 'volatility', label: 'Volatility' },
  { id: 'orderflow', label: 'Orderflow' },
  { id: 'garch', label: 'GARCH Smile' },
];

export function OverviewWorkspace() {
  const activeSymbol = useTerminalStore((s) => s.activeSymbol);
  const watchlist = useTerminalStore((s) => s.watchlist);
  const cmcListings = useTerminalStore((s) => s.cmcListings);
  const stats = useTerminalStore((s) => s.sessionStats);
  const surfaceMode = useTerminalStore((s) => s.surfaceMode);
  const setSurfaceMode = useTerminalStore((s) => s.setSurfaceMode);
  const setWorkspace = useTerminalStore((s) => s.setWorkspace);

  const [query, setQuery] = useState('');
  const meta = SYMBOL_MAP[activeSymbol] || SYMBOL_MAP.BTCUSDT;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return SYMBOLS.filter(
      (s) =>
        !q ||
        s.id.toLowerCase().includes(q) ||
        s.label.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q),
    );
  }, [query]);

  const cryptoItems = filtered.filter((s) => s.source === 'binance');
  const mt5Items = filtered.filter((s) => s.source === 'mt5');

  return (
    <div className="w-full h-full grid grid-cols-1 lg:grid-cols-[270px_1fr_290px] gap-3 overflow-hidden">
      {/* Left Watchlist */}
      <aside className="glass-panel rounded-2xl p-3 flex flex-col min-h-0 overflow-hidden">
        <div className="relative mb-3">
          <Search className="w-3.5 h-3.5 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter markets..."
            className="w-full h-8 pl-8 pr-3 rounded-xl bg-white/[0.04] border border-white/[0.07] text-xs text-[#F4F4F6] placeholder:text-[#52525B] focus:outline-none focus:border-white/20"
          />
        </div>

        <div className="flex-1 overflow-y-auto pr-1 space-y-4">
          {cryptoItems.length > 0 && (
            <section>
              <div className="px-2 mb-1.5 text-[10px] uppercase tracking-[0.14em] text-[#71717A]">
                Crypto · Binance
              </div>
              <div className="space-y-1">
                {cryptoItems.map((item) => {
                  const row = watchlist[item.id];
                  const isAct = item.id === activeSymbol;
                  const pct = row?.changePct24h ?? 0;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => dataFeedManager.switchSymbol(item.id)}
                      className={`w-full px-2.5 py-2 rounded-xl flex items-center gap-2 transition-colors ${
                        isAct
                          ? 'bg-white/[0.09] border border-white/[0.12]'
                          : 'border border-transparent hover:bg-white/[0.04]'
                      }`}
                    >
                      <div className="text-left min-w-[74px]">
                        <div className="text-xs font-medium text-[#F4F4F6]">{item.label}</div>
                        <div className="text-[9px] font-mono text-[#7dd3fc]/80 truncate">
                          {row?.sourceBadge ?? 'SYNCING...'}
                        </div>
                      </div>
                      <SparklineSvg
                        data={row?.sparkline ?? []}
                        width={42}
                        height={18}
                        stroke={pct >= 0 ? 'rgba(52,211,153,0.85)' : 'rgba(248,113,113,0.85)'}
                      />
                      <div className="ml-auto text-right mono-num">
                        <div className="text-[11px] text-[#F4F4F6]">
                          {row && row.price > 0
                            ? formatPrice(row.price, item.priceDecimals)
                            : row?.offline
                              ? 'OFFLINE'
                              : '...'}
                        </div>
                        <div
                          className={`text-[10px] ${
                            pct >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'
                          }`}
                        >
                          {row && row.price > 0 ? formatPct(pct) : '--'}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {mt5Items.length > 0 && (
            <section>
              <div className="px-2 mb-1.5 text-[10px] uppercase tracking-[0.14em] text-[#F5A623]">
                Gold / Indices / FX · MT5 & Live
              </div>
              <div className="space-y-1">
                {mt5Items.map((item) => {
                  const row = watchlist[item.id];
                  const isAct = item.id === activeSymbol;
                  const pct = row?.changePct24h ?? 0;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => dataFeedManager.switchSymbol(item.id)}
                      className={`w-full px-2.5 py-2 rounded-xl flex items-center gap-2 transition-colors ${
                        isAct
                          ? 'bg-white/[0.09] border border-white/[0.12]'
                          : 'border border-transparent hover:bg-white/[0.04]'
                      }`}
                    >
                      <div className="text-left min-w-[74px]">
                        <div className="text-xs font-medium text-[#F4F4F6]">{item.label}</div>
                        <div className="text-[9px] font-mono text-[#F5A623]/80 truncate">
                          {row?.sourceBadge ?? 'SYNCING...'}
                        </div>
                      </div>
                      <SparklineSvg
                        data={row?.sparkline ?? []}
                        width={42}
                        height={18}
                        stroke="rgba(125,211,252,0.72)"
                      />
                      <div className="ml-auto text-right mono-num">
                        <div className="text-[11px] text-[#F4F4F6]">
                          {row && row.price > 0
                            ? formatPrice(row.price, item.priceDecimals)
                            : row?.offline
                              ? 'OFFLINE'
                              : '...'}
                        </div>
                        <div
                          className={`text-[10px] ${
                            pct >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'
                          }`}
                        >
                          {row && row.price > 0 ? formatPct(pct) : '--'}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          <section>
            <div className="px-2 mb-1.5 flex items-center justify-between text-[10px] uppercase tracking-[0.14em] text-[#71717A]">
              <span>Market Cap Leaders</span>
              <button
                type="button"
                onClick={() => setWorkspace('macro')}
                className="hover:text-[#F4F4F6] transition-colors"
              >
                All
              </button>
            </div>
            <div className="space-y-1">
              {cmcListings.slice(0, 4).map((coin) => (
                <button
                  key={coin.symbol}
                  type="button"
                  onClick={() => {
                    if (coin.tradableSymbol) dataFeedManager.switchSymbol(coin.tradableSymbol);
                    else setWorkspace('macro');
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl flex items-center justify-between hover:bg-white/[0.04] transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <span className="mono-num text-[10px] text-[#52525B] w-3">{coin.rank}</span>
                    <span className="text-xs text-[#E4E4E7] font-medium">{coin.symbol}</span>
                  </div>
                  <div className="mono-num text-[10px] text-[#A1A1AA]">
                    ${formatCompact(coin.marketCapUsd)}
                  </div>
                </button>
              ))}
            </div>
          </section>
        </div>
      </aside>

      {/* Center 3D Volatility Surface Hero */}
      <section className="glass-panel rounded-2xl relative overflow-hidden min-h-[340px] flex flex-col">
        {/* Top Overlay Header */}
        <div className="absolute top-4 left-4 right-4 z-10 flex flex-wrap items-start justify-between gap-3 pointer-events-none">
          <div>
            <div className="text-[10px] uppercase tracking-[0.18em] text-[#71717A]">
              3D Volatility Surface Mesh
            </div>
            <h1 className="text-xl font-light tracking-tight text-[#F4F4F6] mt-0.5 flex items-baseline gap-2.5">
              <span>{meta.label}</span>
              <span className="mono-num text-xs text-[#A1A1AA]">{meta.name}</span>
            </h1>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-full bg-[#090a0f]/80 border border-white/[0.08] backdrop-blur-md pointer-events-auto">
            {SURFACE_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setSurfaceMode(m.id)}
                className={`px-3 py-1 rounded-full text-[11px] font-medium transition-colors ${
                  surfaceMode === m.id
                    ? 'bg-[#F4F4F6] text-[#050608]'
                    : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {/* 3D WebGL Canvas */}
        <div className="w-full h-full flex-1">
          <WebGLErrorBoundary title="3D Volatility Surface">
            <VolatilitySurface3D />
          </WebGLErrorBoundary>
        </div>

        {/* Bottom Overlay Telemetry Strip */}
        <div className="absolute bottom-4 left-4 right-4 z-10 flex flex-wrap items-center justify-between gap-3 pointer-events-none">
          <div className="flex items-center gap-4 px-3.5 py-2 rounded-xl bg-[#07080d]/75 border border-white/[0.07] backdrop-blur-md mono-num text-[11px]">
            <div>
              <div className="text-[9px] uppercase tracking-wider text-[#71717A]">Realized Vol</div>
              <div className="text-[#F4F4F6]">{stats.realizedVolPct.toFixed(1)}%</div>
            </div>
            <span className="w-px h-6 bg-white/10" />
            <div>
              <div className="text-[9px] uppercase tracking-wider text-[#71717A]">ATR (1m)</div>
              <div className="text-[#F4F4F6]">{formatPrice(stats.atr, meta.priceDecimals)}</div>
            </div>
            <span className="w-px h-6 bg-white/10" />
            <div>
              <div className="text-[9px] uppercase tracking-wider text-[#71717A]">Skew</div>
              <div className="text-[#F5A623]">
                {stats.skew >= 0 ? '+' : ''}
                {stats.skew.toFixed(2)}
              </div>
            </div>
            <span className="w-px h-6 bg-white/10" />
            <div>
              <div className="text-[9px] uppercase tracking-wider text-[#71717A]">Session CVD</div>
              <div className={stats.cvd >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'}>
                {stats.cvd >= 0 ? '+' : ''}
                {formatCompact(stats.cvd)}
              </div>
            </div>
          </div>

          <div className="text-[10px] font-mono text-[#A1A1AA] px-2.5 py-1 rounded-full bg-[#07080d]/75 border border-white/[0.06] backdrop-blur-md hidden sm:block">
            Drag to orbit · Scroll to zoom · Live vertex morphing
          </div>
        </div>
      </section>

      {/* Right Telemetry Column */}
      <div className="hidden lg:block min-h-0 h-full">
        <RightTelemetryColumn />
      </div>
    </div>
  );
}
