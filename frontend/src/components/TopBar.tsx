import { AnimatePresence, motion } from 'framer-motion';
import { BellRing, ChevronDown, Radio } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { SYMBOL_MAP, SYMBOLS } from '../engine/catalog';
import { dataFeedManager } from '../engine/dataFeedManager';
import { formatPct, formatPrice } from '../engine/format';
import { useTerminalStore } from '../store/useTerminalStore';

export function TopBar() {
  const activeSymbol = useTerminalStore((s) => s.activeSymbol);
  const watchlist = useTerminalStore((s) => s.watchlist);
  const livePrice = useTerminalStore((s) => s.livePrice);
  const liveSpread = useTerminalStore((s) => s.liveSpread);
  const health = useTerminalStore((s) => s.health);
  const dataMode = useTerminalStore((s) => s.dataMode);

  const [open, setOpen] = useState(false);
  const dropRef = useRef<HTMLDivElement | null>(null);

  const meta = SYMBOL_MAP[activeSymbol] || SYMBOL_MAP.BTCUSDT;
  const entry = watchlist[activeSymbol];
  const changePct = entry?.changePct24h ?? 0;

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

  const binanceDot =
    health.binance.status === 'LIVE'
      ? 'bg-[#34D399]'
      : health.binance.status === 'CONNECTING'
        ? 'bg-[#F5A623]'
        : 'bg-[#71717A]';

  const mt5Dot = health.mt5.status === 'CONNECTED' ? 'bg-[#34D399]' : 'bg-[#71717A]';
  const tvDot = health.tvWebhook.status === 'LIVE' ? 'bg-[#F5A623]' : 'bg-white/60';
  const cmcDot = health.cmc.status === 'LIVE' ? 'bg-[#34D399]' : 'bg-white/45';

  return (
    <header className="fixed top-0 inset-x-0 z-40 h-[50px] px-4 flex items-center justify-between pointer-events-none">
      {/* Left Cluster: Brand + Active Symbol Switcher + Live Quote */}
      <div className="flex items-center gap-2.5 pointer-events-auto" ref={dropRef}>
        <div className="glass-panel rounded-full h-9 px-3.5 flex items-center gap-2.5">
          <div className="w-2 h-2 rounded-full bg-[#F5A623] shadow-[0_0_10px_rgba(245,166,35,0.85)]" />
          <span className="text-[11px] font-medium tracking-[0.2em] text-[#F4F4F6] uppercase">
            FlowState
          </span>
          <span className="text-[10px] text-[#52525B] font-mono hidden sm:inline">NEXUS</span>
        </div>

        {/* Symbol Switcher Button */}
        <div className="relative">
          <button
            type="button"
            id="symbol-switcher-btn"
            onClick={() => setOpen((v) => !v)}
            className="glass-panel rounded-full h-9 px-3.5 flex items-center gap-3 hover:border-white/20 transition-colors"
          >
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium tracking-wide text-[#F4F4F6]">
                {meta.label}
              </span>
              <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-white/[0.06] text-[#A1A1AA] uppercase">
                {meta.source === 'binance' ? 'BN' : 'MT5'}
              </span>
            </div>
            <span className="h-3.5 w-px bg-white/10" />
            <span className="mono-num text-xs font-medium text-[#F4F4F6]">
              {formatPrice(livePrice, meta.priceDecimals)}
            </span>
            <span
              className={`mono-num text-[11px] ${
                changePct >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'
              }`}
            >
              {formatPct(changePct)}
            </span>
            <span className="hidden md:inline mono-num text-[10px] text-[#71717A]">
              SPR {formatPrice(liveSpread, meta.priceDecimals)}
            </span>
            <ChevronDown
              className={`w-3.5 h-3.5 text-[#71717A] transition-transform ${open ? 'rotate-180' : ''}`}
            />
          </button>

          <AnimatePresence>
            {open && (
              <motion.div
                initial={{ opacity: 0, y: 8, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 6, scale: 0.97 }}
                transition={{ type: 'spring', stiffness: 320, damping: 28 }}
                className="glass-panel-elevated absolute top-11 left-0 w-[300px] rounded-2xl p-2 z-50"
              >
                <div className="px-2.5 py-1.5 text-[10px] uppercase tracking-[0.14em] text-[#71717A]">
                  Crypto · Binance WS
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
                          <div className="text-xs font-medium">{s.label}</div>
                          <div className="text-[10px] text-[#71717A]">{s.name}</div>
                        </div>
                        <div className="text-right mono-num">
                          <div className="text-xs">{formatPrice(row?.price ?? s.basePrice, s.priceDecimals)}</div>
                          <div
                            className={`text-[10px] ${
                              (row?.changePct24h ?? 0) >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'
                            }`}
                          >
                            {formatPct(row?.changePct24h ?? 0)}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="border-t border-white/[0.06] pt-2 px-2.5 py-1.5 text-[10px] uppercase tracking-[0.14em] text-[#71717A]">
                  CFD / Futures · MT5 Bridge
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
                          <div className="text-xs font-medium">{s.label}</div>
                          <div className="text-[10px] text-[#71717A]">{s.name}</div>
                        </div>
                        <div className="text-right mono-num">
                          <div className="text-xs">{formatPrice(row?.price ?? s.basePrice, s.priceDecimals)}</div>
                          <div
                            className={`text-[10px] ${
                              (row?.changePct24h ?? 0) >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'
                            }`}
                          >
                            {formatPct(row?.changePct24h ?? 0)}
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

      {/* Right Cluster: 4-Source Health Pills + Mode Toggle + Test TV Alert */}
      <div className="flex items-center gap-2 pointer-events-auto">
        <div className="glass-panel rounded-full h-9 px-3 hidden lg:flex items-center gap-3 text-[10px] font-mono tracking-wide">
          <span className="flex items-center gap-1.5 text-[#D4D4D8]">
            <span className={`w-1.5 h-1.5 rounded-full ${binanceDot}`} />
            BN:{' '}
            <span className="text-[#F4F4F6]">
              {health.binance.status === 'LIVE'
                ? `LIVE ${health.binance.latencyMs}ms`
                : health.binance.status}
            </span>
          </span>
          <span className="w-px h-3 bg-white/10" />
          <span className="flex items-center gap-1.5 text-[#D4D4D8]">
            <span className={`w-1.5 h-1.5 rounded-full ${mt5Dot}`} />
            MT5: <span className="text-[#A1A1AA]">{health.mt5.status}</span>
          </span>
          <span className="w-px h-3 bg-white/10" />
          <span className="flex items-center gap-1.5 text-[#D4D4D8]">
            <span className={`w-1.5 h-1.5 rounded-full ${tvDot}`} />
            TV: <span className="text-[#A1A1AA]">{health.tvWebhook.status}</span>
          </span>
          <span className="w-px h-3 bg-white/10" />
          <span className="flex items-center gap-1.5 text-[#D4D4D8]">
            <span className={`w-1.5 h-1.5 rounded-full ${cmcDot}`} />
            CMC: <span className="text-[#A1A1AA]">{health.cmc.status}</span>
          </span>
        </div>

        <button
          type="button"
          id="data-mode-toggle"
          onClick={() => dataFeedManager.setDataMode(dataMode === 'hybrid' ? 'sim' : 'hybrid')}
          title="Switch between Hybrid Live feeds and deterministic Simulation mode"
          className="glass-panel rounded-full h-9 px-3 flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-[#D4D4D8] hover:text-white hover:border-white/20 transition-colors"
        >
          <Radio className="w-3 h-3 text-[#A1A1AA]" />
          {dataMode === 'hybrid' ? 'Hybrid' : 'Sim'}
        </button>

        <button
          type="button"
          id="test-tv-alert-btn"
          onClick={() => void dataFeedManager.sendTestTVAlert()}
          className="glass-panel rounded-full h-9 px-3 flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-[#F4F4F6] hover:border-[#F5A623]/40 hover:text-[#F5A623] transition-colors"
        >
          <BellRing className="w-3 h-3" />
          <span className="hidden sm:inline">Test TV Alert</span>
        </button>
      </div>
    </header>
  );
}
