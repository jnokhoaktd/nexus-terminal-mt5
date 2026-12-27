import { BellRing, Minus, Plus } from 'lucide-react';
import { useState } from 'react';
import { SYMBOL_MAP } from '../engine/catalog';
import { dataFeedManager } from '../engine/dataFeedManager';
import { useTerminalStore } from '../store/useTerminalStore';
import { DomAndTapePanel } from './orderflow/DomAndTapePanel';
import { FootprintCanvas } from './orderflow/FootprintCanvas';
import { TradingViewEmbed } from './orderflow/TradingViewEmbed';

export function OrderFlowWorkspace() {
  const activeSymbol = useTerminalStore((s) => s.activeSymbol);
  const tvSignals = useTerminalStore((s) => s.tvSignals);
  const meta = SYMBOL_MAP[activeSymbol] || SYMBOL_MAP.BTCUSDT;

  const [chartTab, setChartTab] = useState<'orderflow' | 'tv'>('orderflow');
  const [barWidth, setBarWidth] = useState<number>(22);
  const [showBubbles, setShowBubbles] = useState<boolean>(true);

  const isFootprint = barWidth >= 42;
  const symbolSignals = tvSignals.filter((s) => s.symbol === activeSymbol).length;

  return (
    <div className="w-full h-full grid grid-cols-1 lg:grid-cols-[1fr_330px] gap-3 overflow-hidden">
      {/* Main Chart Card */}
      <section className="glass-panel rounded-2xl flex flex-col min-h-0 overflow-hidden">
        {/* Sub-Toolbar */}
        <div className="px-3.5 py-2.5 border-b border-white/[0.06] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="flex items-center gap-1 p-0.5 rounded-full bg-white/[0.04] border border-white/[0.08]">
              <button
                type="button"
                onClick={() => setChartTab('orderflow')}
                className={`px-3 py-1 rounded-full text-[11px] font-medium transition-colors ${
                  chartTab === 'orderflow'
                    ? 'bg-[#F4F4F6] text-[#050608]'
                    : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                Order Flow
              </button>
              <button
                type="button"
                onClick={() => setChartTab('tv')}
                className={`px-3 py-1 rounded-full text-[11px] font-medium transition-colors ${
                  chartTab === 'tv'
                    ? 'bg-[#F4F4F6] text-[#050608]'
                    : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                TradingView Embed
              </button>
            </div>

            <span className="hidden sm:inline text-[10px] font-mono text-[#71717A]">
              {meta.label} · {symbolSignals} TV levels
            </span>
          </div>

          {chartTab === 'orderflow' && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowBubbles((b) => !b)}
                className={`px-2.5 py-1 rounded-full text-[10px] font-mono border transition-colors ${
                  showBubbles
                    ? 'border-white/20 bg-white/[0.08] text-[#F4F4F6]'
                    : 'border-white/[0.06] text-[#71717A]'
                }`}
              >
                Bubbles
              </button>

              <div className="flex items-center gap-1.5 px-2 py-1 rounded-full bg-white/[0.04] border border-white/[0.07]">
                <button
                  type="button"
                  onClick={() => setBarWidth((w) => Math.max(8, w - 12))}
                  className="text-[#A1A1AA] hover:text-white"
                  aria-label="Zoom out"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <span className="mono-num text-[10px] text-[#E4E4E7] min-w-[66px] text-center">
                  {isFootprint ? 'FOOTPRINT' : 'CANDLES'}
                </span>
                <button
                  type="button"
                  onClick={() => setBarWidth((w) => Math.min(110, w + 18))}
                  className="text-[#A1A1AA] hover:text-white"
                  aria-label="Zoom in to Footprint"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>

              <button
                type="button"
                onClick={() => void dataFeedManager.sendTestTVAlert()}
                className="px-2.5 py-1 rounded-full border border-[#F5A623]/30 bg-[#F5A623]/10 text-[#F5A623] text-[10px] font-mono flex items-center gap-1 hover:bg-[#F5A623]/20 transition-colors"
              >
                <BellRing className="w-3 h-3" />
                + TV Level
              </button>
            </div>
          )}
        </div>

        {/* Chart Area */}
        <div className="flex-1 min-h-0 relative">
          {chartTab === 'orderflow' ? (
            <FootprintCanvas
              barWidth={barWidth}
              setBarWidth={setBarWidth}
              showBubbles={showBubbles}
            />
          ) : (
            <TradingViewEmbed />
          )}
        </div>
      </section>

      {/* Right DOM + Tape + Quick-Order Panel */}
      <div className="min-h-0 h-full overflow-hidden">
        <DomAndTapePanel />
      </div>
    </div>
  );
}
