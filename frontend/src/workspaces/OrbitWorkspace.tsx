import { AnimatePresence, motion } from 'framer-motion';
import { ArrowUpRight, Pause, Play, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { WebGLErrorBoundary } from '../components/WebGLErrorBoundary';
import { SYMBOL_MAP } from '../engine/catalog';
import { dataFeedManager } from '../engine/dataFeedManager';
import { formatCompact, formatPct, formatPrice } from '../engine/format';
import { useTerminalStore } from '../store/useTerminalStore';
import { MarketOrbit3D, OrbitPlanetData } from './orbit/MarketOrbit3D';

export function OrbitWorkspace() {
  const activeSymbol = useTerminalStore((s) => s.activeSymbol);
  const cmcListings = useTerminalStore((s) => s.cmcListings);
  const macro = useTerminalStore((s) => s.macroMetrics);
  const stats = useTerminalStore((s) => s.sessionStats);
  const tvSignals = useTerminalStore((s) => s.tvSignals);
  const events = useTerminalStore((s) => s.economicEvents);
  const livePrice = useTerminalStore((s) => s.livePrice);
  const setWorkspace = useTerminalStore((s) => s.setWorkspace);

  const [mode, setMode] = useState<'marketcap' | 'symbol'>('marketcap');
  const [paused, setPaused] = useState(false);
  const [speedMult, setSpeedMult] = useState(1.0);
  const [selected, setSelected] = useState<OrbitPlanetData | null>(null);

  const meta = SYMBOL_MAP[activeSymbol] || SYMBOL_MAP.BTCUSDT;

  const planets = useMemo<OrbitPlanetData[]>(() => {
    if (mode === 'marketcap') {
      const top = cmcListings.slice(0, 6);
      const maxCap = Math.max(...top.map((c) => c.marketCapUsd), 1);
      const tones = [
        ['#d4a259', '#f5c77e'],
        ['#8e9aaf', '#d4d4d8'],
        ['#6c757d', '#adb5bd'],
        ['#4f5d75', '#bfc0c0'],
        ['#9a8c66', '#e6d5a8'],
        ['#5c6066', '#b8bdc4'],
      ];

      const list: OrbitPlanetData[] = top.map((c, i) => {
        const capRatio = Math.pow(c.marketCapUsd / maxCap, 0.28);
        const radius = 0.28 + capRatio * 0.44;
        return {
          id: `cmc-${c.symbol}`,
          label: c.symbol,
          subtitle: c.name,
          radius,
          orbitX: 2.9 + i * 1.15,
          orbitZ: 2.3 + i * 0.92,
          speed: 0.42 / (1 + i * 0.28),
          phase: i * 1.05,
          tint: tones[i % tones.length][0],
          accent: tones[i % tones.length][1],
          primaryMetric: `${c.dominance.toFixed(1)}%`,
          secondaryMetric: `$${formatCompact(c.marketCapUsd)}`,
          changePct: c.changePct24h,
          tradableSymbol: c.tradableSymbol,
          details: [
            { label: 'Spot Price', value: `$${formatPrice(c.price, c.price < 10 ? 4 : 2)}` },
            { label: 'Market Cap', value: `$${formatCompact(c.marketCapUsd)}` },
            { label: '24h Volume', value: `$${formatCompact(c.volume24hUsd)}` },
            { label: 'Dominance', value: `${c.dominance.toFixed(2)}%` },
          ],
        };
      });

      list.push({
        id: 'cmc-vol',
        label: '24H VOL',
        subtitle: 'Global Liquidity Flow',
        radius: 0.34,
        orbitX: 9.8,
        orbitZ: 7.7,
        speed: 0.14,
        phase: 2.6,
        tint: '#3f3f46',
        accent: '#a1a1aa',
        primaryMetric: `$${formatCompact(macro.totalVolume24hUsd)}`,
        secondaryMetric: 'Global',
        details: [
          { label: 'Total Market Cap', value: `$${formatCompact(macro.totalMarketCapUsd)}` },
          { label: '24h Global Volume', value: `$${formatCompact(macro.totalVolume24hUsd)}` },
          { label: 'BTC Dominance', value: `${macro.btcDominance.toFixed(1)}%` },
          { label: 'Data Source', value: macro.source },
        ],
      });
      return list;
    }

    // Symbol Mode
    const rangePct = livePrice > 0 ? ((stats.high - stats.low) / livePrice) * 100 : 0;
    const symSignals = tvSignals.filter((s) => s.symbol === activeSymbol);
    const nextEvent = events[0];
    return [
      {
        id: 'sym-today',
        label: "TODAY'S RANGE",
        subtitle: `${meta.label} Session Spread`,
        radius: 0.46,
        orbitX: 3.1,
        orbitZ: 2.5,
        speed: 0.34,
        phase: 0.4,
        tint: '#a1a1aa',
        accent: '#f4f4f6',
        primaryMetric: `${rangePct.toFixed(2)}%`,
        secondaryMetric: meta.label,
        details: [
          { label: 'Session High', value: formatPrice(stats.high, meta.priceDecimals) },
          { label: 'Session Low', value: formatPrice(stats.low, meta.priceDecimals) },
          { label: 'VWAP', value: formatPrice(stats.vwap, meta.priceDecimals) },
          { label: 'ATR (1m)', value: formatPrice(stats.atr, meta.priceDecimals) },
        ],
      },
      {
        id: 'sym-on',
        label: 'OVERNIGHT',
        subtitle: 'Off-Hours Inventory',
        radius: 0.36,
        orbitX: 4.5,
        orbitZ: 3.6,
        speed: 0.27,
        phase: 1.7,
        tint: '#52525b',
        accent: '#d4d4d8',
        primaryMetric: formatPrice(stats.vwap * 0.9985, meta.priceDecimals),
        secondaryMetric: 'ON Mid',
        details: [
          { label: 'ON High', value: formatPrice(stats.high * 1.001, meta.priceDecimals) },
          { label: 'ON Low', value: formatPrice(stats.low * 0.999, meta.priceDecimals) },
          { label: 'Inventory Bias', value: stats.cvd >= 0 ? 'Net Long' : 'Net Short' },
        ],
      },
      {
        id: 'sym-prev',
        label: 'PREVIOUS DAY',
        subtitle: 'Prior Value Area',
        radius: 0.42,
        orbitX: 5.9,
        orbitZ: 4.7,
        speed: 0.22,
        phase: 3.0,
        tint: '#3b82f6',
        accent: '#7dd3fc',
        primaryMetric: livePrice > 0 ? formatPrice((stats.vwap || livePrice) * 0.996, meta.priceDecimals) : 'SYNC',
        secondaryMetric: 'PD Close',
        details: [
          { label: 'PD High', value: livePrice > 0 ? formatPrice((stats.high || livePrice) * 1.006, meta.priceDecimals) : '--' },
          { label: 'PD Low', value: livePrice > 0 ? formatPrice((stats.low || livePrice) * 0.994, meta.priceDecimals) : '--' },
          { label: 'PD POC', value: livePrice > 0 ? formatPrice(stats.vwap || livePrice, meta.priceDecimals) : '--' },
        ],
      },
      {
        id: 'sym-vol',
        label: 'VOLATILITY',
        subtitle: 'Realized Variance Regime',
        radius: 0.48,
        orbitX: 7.3,
        orbitZ: 5.8,
        speed: 0.18,
        phase: 4.3,
        tint: '#b88b4a',
        accent: '#f5a623',
        primaryMetric: `${stats.realizedVolPct.toFixed(1)}%`,
        secondaryMetric: 'RV Ann.',
        details: [
          { label: 'Realized Vol', value: `${stats.realizedVolPct.toFixed(1)}%` },
          { label: 'Return Skew', value: stats.skew.toFixed(2) },
          { label: 'Session Delta', value: formatCompact(stats.delta) },
        ],
      },
      {
        id: 'sym-tv',
        label: 'TV SIGNALS',
        subtitle: 'Pine Webhook Levels',
        radius: 0.34,
        orbitX: 8.6,
        orbitZ: 6.8,
        speed: 0.15,
        phase: 5.2,
        tint: '#6b7280',
        accent: '#f5a623',
        primaryMetric: `${symSignals.length} live`,
        secondaryMetric: 'Webhook',
        details: symSignals.slice(0, 4).map((s) => ({
          label: s.levelType,
          value: formatPrice(s.price, meta.priceDecimals),
        })),
      },
      {
        id: 'sym-econ',
        label: 'MACRO EVENTS',
        subtitle: 'Upcoming Catalysts',
        radius: 0.38,
        orbitX: 9.8,
        orbitZ: 7.8,
        speed: 0.12,
        phase: 0.9,
        tint: '#3f3f46',
        accent: '#a1a1aa',
        primaryMetric: nextEvent ? nextEvent.currency : 'USD',
        secondaryMetric: `${events.length} scheduled`,
        details: [
          { label: 'Next Event', value: nextEvent?.title ?? '—' },
          { label: 'Forecast', value: nextEvent?.forecast ?? '—' },
          { label: 'Previous', value: nextEvent?.previous ?? '—' },
        ],
      },
    ];
  }, [mode, cmcListings, macro, stats, tvSignals, events, activeSymbol, livePrice, meta]);

  return (
    <div className="w-full h-full relative rounded-2xl overflow-hidden glass-panel">
      {/* Top Floating Controls */}
      <div className="absolute top-4 left-4 right-4 z-20 flex flex-wrap items-center justify-between gap-3 pointer-events-none">
        <div>
          <div className="text-[10px] uppercase tracking-[0.18em] text-[#71717A]">
            Market Orbit · Gravitational Macro View
          </div>
          <h1 className="text-lg font-light tracking-tight text-[#F4F4F6] mt-0.5">
            {mode === 'marketcap'
              ? `Global Cap $${formatCompact(macro.totalMarketCapUsd)}`
              : `${meta.label} Session System`}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2 pointer-events-auto">
          <div className="flex items-center gap-1 p-1 rounded-full bg-[#090a0f]/80 border border-white/[0.08] backdrop-blur-md">
            <button
              type="button"
              onClick={() => {
                setMode('marketcap');
                setSelected(null);
              }}
              className={`px-3 py-1 rounded-full text-[11px] font-medium transition-colors ${
                mode === 'marketcap'
                  ? 'bg-[#F4F4F6] text-[#050608]'
                  : 'text-[#A1A1AA] hover:text-white'
              }`}
            >
              MarketCap Mode
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('symbol');
                setSelected(null);
              }}
              className={`px-3 py-1 rounded-full text-[11px] font-medium transition-colors ${
                mode === 'symbol'
                  ? 'bg-[#F4F4F6] text-[#050608]'
                  : 'text-[#A1A1AA] hover:text-white'
              }`}
            >
              Symbol Mode
            </button>
          </div>

          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            className="h-8 px-3 rounded-full bg-[#090a0f]/80 border border-white/[0.08] backdrop-blur-md flex items-center gap-1.5 text-[11px] text-[#F4F4F6] hover:border-white/25 transition-colors"
          >
            {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
            {paused ? 'Play' : 'Pause'}
          </button>

          <div className="h-8 px-3 rounded-full bg-[#090a0f]/80 border border-white/[0.08] backdrop-blur-md flex items-center gap-2">
            <span className="text-[10px] font-mono text-[#71717A]">SPD</span>
            <input
              type="range"
              min={0.2}
              max={2.6}
              step={0.1}
              value={speedMult}
              onChange={(e) => setSpeedMult(Number(e.target.value))}
              className="obsidian-slider w-16"
            />
          </div>
        </div>
      </div>

      {/* 3D Canvas */}
      <div className="w-full h-full">
        <WebGLErrorBoundary title="Market Orbit 3D Solar System">
          <MarketOrbit3D
            planets={planets}
            paused={paused}
            speedMult={speedMult}
            selectedId={selected?.id ?? null}
            onSelect={setSelected}
          />
        </WebGLErrorBoundary>
      </div>

      {/* Bottom Hint */}
      <div className="absolute bottom-4 left-4 z-10 text-[10px] font-mono text-[#71717A] pointer-events-none">
        Click any planet to inspect telemetry · Planet radii scale with dominance
      </div>

      {/* Spring-Animated Right Planet Inspector Drawer */}
      <AnimatePresence>
        {selected && (
          <motion.aside
            initial={{ opacity: 0, x: 320 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 320 }}
            transition={{ type: 'spring', stiffness: 260, damping: 28 }}
            className="glass-panel-elevated absolute top-16 right-4 bottom-16 w-[290px] rounded-2xl p-4 z-30 flex flex-col"
          >
            <div className="flex items-start justify-between">
              <div>
                <div className="text-[10px] uppercase tracking-[0.14em] text-[#71717A]">
                  Orbital Node
                </div>
                <h2 className="text-lg font-medium text-[#F4F4F6] mt-0.5">{selected.label}</h2>
                <p className="text-xs text-[#A1A1AA]">{selected.subtitle}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="p-1 rounded-lg text-[#71717A] hover:text-white hover:bg-white/[0.06] transition-colors"
                aria-label="Close planet inspector"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-4 p-3 rounded-xl bg-white/[0.04] border border-white/[0.06] flex items-baseline justify-between">
              <span className="mono-num text-xl text-[#F4F4F6]">{selected.primaryMetric}</span>
              {selected.changePct !== undefined ? (
                <span
                  className={`mono-num text-xs ${
                    selected.changePct >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'
                  }`}
                >
                  {formatPct(selected.changePct)}
                </span>
              ) : (
                <span className="text-[10px] font-mono text-[#71717A]">
                  {selected.secondaryMetric}
                </span>
              )}
            </div>

            <div className="mt-4 space-y-2.5 flex-1 overflow-y-auto">
              {selected.details.map((d) => (
                <div
                  key={d.label}
                  className="flex items-center justify-between py-2 border-b border-white/[0.05]"
                >
                  <span className="text-xs text-[#71717A]">{d.label}</span>
                  <span className="mono-num text-xs text-[#F4F4F6]">{d.value}</span>
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={() => {
                if (selected.tradableSymbol) dataFeedManager.switchSymbol(selected.tradableSymbol);
                setWorkspace('orderflow');
              }}
              className="mt-4 w-full h-9 rounded-xl bg-[#F4F4F6] text-[#050608] text-xs font-medium flex items-center justify-center gap-1.5 hover:bg-white transition-colors"
            >
              Open in Order Flow
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </motion.aside>
        )}
      </AnimatePresence>
    </div>
  );
}
