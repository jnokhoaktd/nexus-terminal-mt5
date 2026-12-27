import { ArrowUpRight, Clock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { SparklineSvg } from '../components/SparklineSvg';
import { dataFeedManager } from '../engine/dataFeedManager';
import { formatCompact, formatCountdown, formatPct, formatPrice } from '../engine/format';
import { useTerminalStore } from '../store/useTerminalStore';

export function MacroWorkspace() {
  const macro = useTerminalStore((s) => s.macroMetrics);
  const coins = useTerminalStore((s) => s.cmcListings);
  const events = useTerminalStore((s) => s.economicEvents);
  const setWorkspace = useTerminalStore((s) => s.setWorkspace);

  const [impactFilter, setImpactFilter] = useState<'all' | 'high' | 'medium'>('all');
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const filteredEvents = events.filter((e) => impactFilter === 'all' || e.impact === impactFilter);

  return (
    <div className="w-full h-full flex flex-col gap-3 overflow-hidden">
      {/* Top 4 Global Macro KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        <div className="glass-panel rounded-2xl p-4">
          <div className="flex items-center justify-between">
            <span className="text-[10px] uppercase tracking-[0.14em] text-[#71717A]">
              Total Market Cap
            </span>
            <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-white/[0.06] text-[#A1A1AA]">
              {macro.source}
            </span>
          </div>
          <div className="mono-num text-2xl font-light text-[#F4F4F6] mt-2">
            ${formatCompact(macro.totalMarketCapUsd)}
          </div>
          <div
            className={`mono-num text-[11px] mt-1 ${
              macro.marketCapChange24h >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'
            }`}
          >
            {formatPct(macro.marketCapChange24h)} (24h)
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-4">
          <div className="text-[10px] uppercase tracking-[0.14em] text-[#71717A]">
            24h Global Volume
          </div>
          <div className="mono-num text-2xl font-light text-[#F4F4F6] mt-2">
            ${formatCompact(macro.totalVolume24hUsd)}
          </div>
          <div className="mono-num text-[11px] text-[#A1A1AA] mt-1">
            Vol/Cap {((macro.totalVolume24hUsd / Math.max(1, macro.totalMarketCapUsd)) * 100).toFixed(2)}%
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-4">
          <div className="text-[10px] uppercase tracking-[0.14em] text-[#71717A]">
            BTC Dominance
          </div>
          <div className="mono-num text-2xl font-light text-[#F4F4F6] mt-2">
            {macro.btcDominance.toFixed(1)}%
          </div>
          <div className="mt-2 h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
            <div
              className="h-full rounded-full bg-[#F5A623]"
              style={{ width: `${Math.min(100, macro.btcDominance)}%` }}
            />
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-4">
          <div className="text-[10px] uppercase tracking-[0.14em] text-[#71717A]">
            ETH Dominance
          </div>
          <div className="mono-num text-2xl font-light text-[#F4F4F6] mt-2">
            {macro.ethDominance.toFixed(1)}%
          </div>
          <div className="mt-1 flex items-center justify-between text-[11px] font-mono text-[#A1A1AA]">
            <span>Sentiment</span>
            <span className="text-[#F4F4F6]">{macro.fearGreedIndex} · Risk-On</span>
          </div>
        </div>
      </div>

      {/* Main Split Tables */}
      <div className="flex-1 min-h-0 grid grid-cols-1 xl:grid-cols-[1.15fr_1fr] gap-3 overflow-hidden">
        {/* Economic Calendar */}
        <section className="glass-panel rounded-2xl p-4 flex flex-col min-h-0 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3 shrink-0">
            <div>
              <h2 className="text-sm font-medium text-[#F4F4F6]">Economic Calendar</h2>
              <p className="text-[11px] text-[#71717A]">Live macro event countdowns</p>
            </div>
            <div className="flex items-center gap-1 p-0.5 rounded-full bg-white/[0.04] border border-white/[0.08]">
              {(['all', 'high', 'medium'] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setImpactFilter(lvl)}
                  className={`px-2.5 py-1 rounded-full text-[10px] font-mono uppercase transition-colors ${
                    impactFilter === lvl
                      ? 'bg-[#F4F4F6] text-[#050608]'
                      : 'text-[#A1A1AA] hover:text-white'
                  }`}
                >
                  {lvl}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto pr-1">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 bg-[#0b0c11]/95 backdrop-blur-md">
                <tr className="text-[10px] uppercase tracking-wider text-[#71717A] border-b border-white/[0.06]">
                  <th className="py-2 font-medium">Event</th>
                  <th className="py-2 font-medium text-center">CCY</th>
                  <th className="py-2 font-medium text-center">Impact</th>
                  <th className="py-2 font-medium text-right">Prev</th>
                  <th className="py-2 font-medium text-right">Fcst</th>
                  <th className="py-2 font-medium text-right">Countdown</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05] text-xs">
                {filteredEvents.map((ev) => (
                  <tr key={ev.id} className="hover:bg-white/[0.03] transition-colors">
                    <td className="py-3 pr-2">
                      <div className="text-[#F4F4F6] font-medium">{ev.title}</div>
                      <div className="text-[10px] text-[#71717A] mt-0.5">{ev.note}</div>
                    </td>
                    <td className="py-3 px-2 text-center mono-num text-[11px] text-[#D4D4D8]">
                      {ev.currency}
                    </td>
                    <td className="py-3 px-2 text-center">
                      <span
                        className={`inline-block px-2 py-0.5 rounded-full text-[9px] font-mono uppercase ${
                          ev.impact === 'high'
                            ? 'bg-[#F5A623]/15 text-[#F5A623]'
                            : 'bg-white/[0.08] text-[#A1A1AA]'
                        }`}
                      >
                        {ev.impact}
                      </span>
                    </td>
                    <td className="py-3 px-2 text-right mono-num text-[11px] text-[#A1A1AA]">
                      {ev.previous}
                    </td>
                    <td className="py-3 px-2 text-right mono-num text-[11px] text-[#F4F4F6]">
                      {ev.forecast}
                    </td>
                    <td className="py-3 pl-2 text-right mono-num text-[11px] text-[#F4F4F6] whitespace-nowrap">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3 text-[#71717A]" />
                        {formatCountdown(ev.timestamp, nowMs)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Market Cap Macro Feed */}
        <section className="glass-panel rounded-2xl p-4 flex flex-col min-h-0 overflow-hidden">
          <div className="flex items-center justify-between mb-3 shrink-0">
            <div>
              <h2 className="text-sm font-medium text-[#F4F4F6]">Market Cap Leaders</h2>
              <p className="text-[11px] text-[#71717A]">Click a tradable asset to open Order Flow</p>
            </div>
            <span className="text-[10px] font-mono text-[#71717A]">{coins.length} assets</span>
          </div>

          <div className="flex-1 overflow-y-auto pr-1">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 bg-[#0b0c11]/95 backdrop-blur-md">
                <tr className="text-[10px] uppercase tracking-wider text-[#71717A] border-b border-white/[0.06]">
                  <th className="py-2 font-medium w-7">#</th>
                  <th className="py-2 font-medium">Asset</th>
                  <th className="py-2 font-medium text-right">Price</th>
                  <th className="py-2 font-medium text-right">24h</th>
                  <th className="py-2 font-medium text-center">7d</th>
                  <th className="py-2 font-medium text-right">MCap</th>
                  <th className="py-2 font-medium text-right">Dom</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05] text-xs">
                {coins.map((c) => {
                  const pos = c.changePct24h >= 0;
                  return (
                    <tr
                      key={c.symbol}
                      onClick={() => {
                        if (c.tradableSymbol) {
                          dataFeedManager.switchSymbol(c.tradableSymbol);
                          setWorkspace('orderflow');
                        }
                      }}
                      className={`transition-colors ${
                        c.tradableSymbol ? 'cursor-pointer hover:bg-white/[0.04]' : 'opacity-80'
                      }`}
                    >
                      <td className="py-2.5 mono-num text-[10px] text-[#52525B]">{c.rank}</td>
                      <td className="py-2.5 pr-2">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-[#F4F4F6]">{c.symbol}</span>
                          {c.tradableSymbol && (
                            <ArrowUpRight className="w-3 h-3 text-[#71717A]" />
                          )}
                        </div>
                        <div className="text-[10px] text-[#71717A]">{c.name}</div>
                      </td>
                      <td className="py-2.5 px-1 text-right mono-num text-[11px] text-[#F4F4F6]">
                        ${formatPrice(c.price, c.price < 10 ? 4 : 2)}
                      </td>
                      <td
                        className={`py-2.5 px-1 text-right mono-num text-[11px] ${
                          pos ? 'text-[#34D399]' : 'text-[#F87171]'
                        }`}
                      >
                        {formatPct(c.changePct24h)}
                      </td>
                      <td className="py-2.5 px-2">
                        <div className="flex justify-center">
                          <SparklineSvg
                            data={c.sparkline}
                            width={48}
                            height={18}
                            stroke={pos ? 'rgba(52,211,153,0.75)' : 'rgba(248,113,113,0.75)'}
                          />
                        </div>
                      </td>
                      <td className="py-2.5 px-1 text-right mono-num text-[11px] text-[#D4D4D8]">
                        ${formatCompact(c.marketCapUsd)}
                      </td>
                      <td className="py-2.5 pl-1 text-right mono-num text-[10px] text-[#A1A1AA]">
                        {c.dominance.toFixed(1)}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
