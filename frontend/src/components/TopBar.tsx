import { AnimatePresence, motion } from 'framer-motion';
import { BellRing, Brain, ChevronDown, PlugZap, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { SYMBOL_MAP, SYMBOLS } from '../engine/catalog';
import { dataFeedManager } from '../engine/dataFeedManager';
import { formatPct, formatPrice } from '../engine/format';
import { useTerminalStore } from '../store/useTerminalStore';

function formatShortTime(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function TopBar() {
  const activeSymbol = useTerminalStore((s) => s.activeSymbol);
  const watchlist = useTerminalStore((s) => s.watchlist);
  const livePrice = useTerminalStore((s) => s.livePrice);
  const liveSpread = useTerminalStore((s) => s.liveSpread);
  const activeSourceBadge = useTerminalStore((s) => s.activeSourceBadge);
  const activeQuoteTs = useTerminalStore((s) => s.activeQuoteTs);
  const activeOffline = useTerminalStore((s) => s.activeOffline);
  const health = useTerminalStore((s) => s.health);
  const galaxyIntensity = useTerminalStore((s) => s.galaxyIntensity);
  const setGalaxyIntensity = useTerminalStore((s) => s.setGalaxyIntensity);
  const brainOpen = useTerminalStore((s) => s.brainOpen);
  const setBrainOpen = useTerminalStore((s) => s.setBrainOpen);
  const confluenceScore = useTerminalStore((s) => s.confluenceBrain?.confluence_score ?? null);
  const agentState = useTerminalStore((s) => s.agentState);
  const setConnectModalOpen = useTerminalStore((s) => s.setConnectModalOpen);

  const [open, setOpen] = useState(false);
  const [flashCls, setFlashCls] = useState<string>('');
  const prevPriceRef = useRef<number>(0);
  const dropRef = useRef<HTMLDivElement | null>(null);

  const meta = SYMBOL_MAP[activeSymbol] || SYMBOL_MAP.BTCUSDT;
  const entry = watchlist[activeSymbol];
  const changePct = entry?.changePct24h ?? 0;

  useEffect(() => {
    if (livePrice > 0 && prevPriceRef.current > 0 && livePrice !== prevPriceRef.current) {
      setFlashCls(livePrice > prevPriceRef.current ? 'flash-up' : 'flash-down');
      const id = window.setTimeout(() => setFlashCls(''), 520);
      prevPriceRef.current = livePrice;
      return () => window.clearTimeout(id);
    }
    prevPriceRef.current = livePrice;
  }, [livePrice]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (dropRef.current && !dropRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  const cryptoSymbols = SYMBOLS.filter((s) => s.source === 'binance');
  const mt5Symbols = SYMBOLS.filter((s) => s.source === 'mt5');

  const sourceBadgeTone = activeOffline
    ? 'bg-[#F87171]/20 text-[#FCA5A5] border-[#F87171]/40'
    : activeSourceBadge.includes('LIVE') || activeSourceBadge.includes('24/7')
      ? 'bg-[#34D399]/15 text-[#6EE7B7] border-[#34D399]/35'
      : 'bg-[#F5A623]/15 text-[#FDE68A] border-[#F5A623]/35';

  const mt5Dot = health.mt5.status === 'CONNECTED' ? 'bg-[#34D399]' : 'bg-[#F5A623]';
  const tvDot = health.tvWebhook.status === 'LIVE' ? 'bg-[#38bdf8]' : 'bg-white/50';

  return (
    <header className="fixed top-0 inset-x-0 z-40 h-[52px] px-4 flex items-center justify-between pointer-events-none">
      {/* Left Cluster: Brand + Active Symbol Switcher + Real-Time Quote & Exact Source Badge */}
      <div className="flex items-center gap-2 pointer-events-auto" ref={dropRef}>
        <div className="glass-panel rounded-full h-9 px-3.5 flex items-center gap-2">
          <div className="w-2 h-2 rounded-full bg-[#38bdf8] shadow-[0_0_12px_rgba(56,189,248,0.95)]" />
          <span className="text-[11px] font-medium tracking-[0.2em] text-[#F4F4F6] uppercase">
            FlowState
          </span>
          <span className="text-[10px] text-[#7dd3fc] font-mono hidden sm:inline">NEXUS</span>
        </div>

        {/* Symbol Switcher Button */}
        <div className="relative">
          <button
            type="button"
            id="symbol-switcher-btn"
            onClick={() => setOpen((v) => !v)}
            className={`glass-panel rounded-full h-9 px-3.5 flex items-center gap-2.5 hover:border-[#7dd3fc]/40 transition-colors ${flashCls}`}
          >
            <span className="text-xs font-medium tracking-wide text-[#F4F4F6]">{meta.label}</span>
            <span className={`text-[9px] font-mono px-1.5 py-0.5 rounded-full border ${sourceBadgeTone}`}>
              {activeSourceBadge}
            </span>
            <span className="h-3.5 w-px bg-white/10" />
            {activeOffline || livePrice <= 0 ? (
              <span className="mono-num text-[11px] text-[#F87171]">
                {activeOffline ? 'OFFLINE' : 'SYNCING...'}
              </span>
            ) : (
              <>
                <span className="mono-num text-xs font-semibold text-[#F4F4F6]">
                  {formatPrice(livePrice, meta.priceDecimals)}
                </span>
                <span
                  className={`mono-num text-[11px] ${
                    changePct >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'
                  }`}
                >
                  {formatPct(changePct)}
                </span>
                <span className="hidden xl:inline mono-num text-[10px] text-[#71717A]">
                  SPR {formatPrice(liveSpread, meta.priceDecimals)}
                </span>
                {activeQuoteTs > 0 && (
                  <span className="hidden 2xl:inline mono-num text-[9px] text-[#71717A]">
                    {formatShortTime(activeQuoteTs)}
                  </span>
                )}
              </>
            )}
            <ChevronDown
              className={`w-3.5 h-3.5 text-[#A1A1AA] transition-transform ${open ? 'rotate-180' : ''}`}
            />
          </button>

          <AnimatePresence>
            {open && (
              <motion.div
                initial={{ opacity: 0, y: 8, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 6, scale: 0.97 }}
                transition={{ type: 'spring', stiffness: 320, damping: 28 }}
                className="glass-panel-elevated absolute top-11 left-0 w-[330px] rounded-2xl p-2 z-50"
              >
                <div className="px-2.5 py-1.5 text-[10px] uppercase tracking-[0.14em] text-[#7dd3fc]">
                  Crypto · 24/7 Live Feeds
                </div>
                <div className="space-y-0.5 mb-2">
                  {cryptoSymbols.map((s) => {
                    const row = watchlist[s.id];
                    const active = s.id === activeSymbol;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          dataFeedManager.switchSymbol(s.id);
                          setOpen(false);
                        }}
                        className={`w-full px-2.5 py-2 rounded-xl flex items-center justify-between transition-colors ${
                          active
                            ? 'bg-white/10 text-white'
                            : 'hover:bg-white/[0.05] text-[#D4D4D8]'
                        }`}
                      >
                        <div className="text-left">
                          <div className="text-xs font-medium flex items-center gap-1.5">
                            {s.label}
                            <span className="text-[8px] font-mono text-[#71717A]">
                              {row?.sourceBadge || 'SYNCING'}
                            </span>
                          </div>
                          <div className="text-[10px] text-[#71717A]">{s.name}</div>
                        </div>
                        <div className="text-right mono-num">
                          <div className="text-xs">
                            {row && row.price > 0
                              ? formatPrice(row.price, s.priceDecimals)
                              : row?.offline
                                ? 'OFFLINE'
                                : '...'}
                          </div>
                          <div
                            className={`text-[10px] ${
                              (row?.changePct24h ?? 0) >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'
                            }`}
                          >
                            {row && row.price > 0 ? formatPct(row.changePct24h) : '--'}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="border-t border-white/[0.08] pt-2 px-2.5 py-1.5 text-[10px] uppercase tracking-[0.14em] text-[#F5A623]">
                  Gold / Indices / FX · MT5 & Live Futures
                </div>
                <div className="space-y-0.5">
                  {mt5Symbols.map((s) => {
                    const row = watchlist[s.id];
                    const active = s.id === activeSymbol;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          dataFeedManager.switchSymbol(s.id);
                          setOpen(false);
                        }}
                        className={`w-full px-2.5 py-2 rounded-xl flex items-center justify-between transition-colors ${
                          active
                            ? 'bg-white/10 text-white'
                            : 'hover:bg-white/[0.05] text-[#D4D4D8]'
                        }`}
                      >
                        <div className="text-left">
                          <div className="text-xs font-medium flex items-center gap-1.5">
                            {s.label}
                            <span className="text-[8px] font-mono text-[#71717A]">
                              {row?.sourceBadge || 'SYNCING'}
                            </span>
                          </div>
                          <div className="text-[10px] text-[#71717A]">{s.name}</div>
                        </div>
                        <div className="text-right mono-num">
                          <div className="text-xs">
                            {row && row.price > 0
                              ? formatPrice(row.price, s.priceDecimals)
                              : row?.offline
                                ? 'OFFLINE'
                                : '...'}
                          </div>
                          <div
                            className={`text-[10px] ${
                              (row?.changePct24h ?? 0) >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'
                            }`}
                          >
                            {row && row.price > 0 ? formatPct(row.changePct24h) : '--'}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* Right Cluster: Galaxy Intensity Slider + Health Pills + AI Market Brain + Test TV Alert */}
      <div className="flex items-center gap-2 pointer-events-auto">
        {/* Galaxy Intensity Slider (20% - 100%) */}
        <div
          className="glass-panel rounded-full h-9 px-3 hidden xl:flex items-center gap-2 text-[10px] font-mono text-[#A1A1AA]"
          title="Adjust living 3D Galaxy & Nebula backdrop intensity"
        >
          <Sparkles className="w-3 h-3 text-[#7dd3fc]" />
          <span className="uppercase tracking-wider">Galaxy</span>
          <input
            type="range"
            aria-label="Galaxy Intensity"
            min={20}
            max={100}
            value={Math.round(galaxyIntensity * 100)}
            onChange={(e) => setGalaxyIntensity(Number(e.target.value) / 100)}
            className="w-16 accent-[#38bdf8] cursor-pointer"
          />
          <span className="text-[#F4F4F6] w-7 text-right">{Math.round(galaxyIntensity * 100)}%</span>
        </div>

        {/* Compact Status Pill */}
        <div className="glass-panel rounded-full h-9 px-3 hidden lg:flex items-center gap-2.5 text-[10px] font-mono">
          <span className="flex items-center gap-1.5 text-[#D4D4D8]">
            <span className={`w-1.5 h-1.5 rounded-full ${mt5Dot}`} />
            MT5:{' '}
            <span className="text-[#A1A1AA]">
              {health.mt5.status === 'CONNECTED' ? 'LIVE' : 'PROXY'}
            </span>
          </span>
          <span className="w-px h-3 bg-white/10" />
          <span className="flex items-center gap-1.5 text-[#D4D4D8]">
            <span className={`w-1.5 h-1.5 rounded-full ${tvDot}`} />
            TV: <span className="text-[#A1A1AA]">{health.tvWebhook.count}</span>
          </span>
        </div>

        {/* Connect MCP Co-Pilot Agent Trigger */}
        <button
          type="button"
          id="connect-agent-btn"
          onClick={() => setConnectModalOpen(true)}
          className={`glass-panel rounded-full h-9 px-3 flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider transition-all ${
            agentState.agentPaired
              ? 'border-[#34D399]/60 bg-[#34D399]/15 text-[#6EE7B7] shadow-[0_0_18px_rgba(52,211,153,0.28)]'
              : 'text-[#E4E4E7] hover:border-[#38bdf8]/45 hover:text-[#7dd3fc]'
          }`}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              agentState.agentPaired
                ? 'bg-[#34D399] animate-pulse'
                : agentState.wsConnected
                  ? 'bg-[#38bdf8]'
                  : 'bg-[#71717A]'
            }`}
          />
          <PlugZap className="w-3.5 h-3.5" />
          <span>{agentState.agentPaired ? 'Agent Live' : 'Connect agent'}</span>
        </button>

        {/* Persistent AI Market Brain Co-Pilot Trigger */}
        <button
          type="button"
          id="ai-brain-toggle-btn"
          onClick={() => setBrainOpen(!brainOpen)}
          className={`glass-panel rounded-full h-9 px-3 flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider transition-all ${
            brainOpen
              ? 'border-[#38bdf8]/70 bg-[#38bdf8]/20 text-[#e0f2fe] shadow-[0_0_20px_rgba(56,189,248,0.35)]'
              : 'text-[#7dd3fc] hover:border-[#38bdf8]/45 hover:text-white'
          }`}
        >
          <Brain className="w-3.5 h-3.5" />
          <span>AI Brain</span>
          {confluenceScore !== null && (
            <span className="px-1.5 py-0.5 rounded-full bg-[#38bdf8]/20 text-[#e0f2fe] text-[9px]">
              {confluenceScore}
            </span>
          )}
        </button>

        {/* Test TradingView Alert */}
        <button
          type="button"
          id="test-tv-alert-btn"
          onClick={() => void dataFeedManager.sendTestTVAlert()}
          className="glass-panel rounded-full h-9 px-3 flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-[#F4F4F6] hover:border-[#F5A623]/45 hover:text-[#F5A623] transition-colors"
        >
          <BellRing className="w-3 h-3" />
          <span className="hidden sm:inline">Test TV</span>
        </button>
      </div>
    </header>
  );
}
