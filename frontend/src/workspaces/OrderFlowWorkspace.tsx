import { BellRing, Grid, Minus, PanelRight, Plus } from 'lucide-react';
import { AiChartControlsBar } from '../components/AiChartControlsBar';
import { SYMBOL_MAP } from '../engine/catalog';
import { dataFeedManager } from '../engine/dataFeedManager';
import { ChartThemeId, TimeframeId } from '../engine/types';
import { useTerminalStore } from '../store/useTerminalStore';
import { DomAndTapePanel } from './orderflow/DomAndTapePanel';
import { FootprintCanvas } from './orderflow/FootprintCanvas';
import { TradingViewEmbed } from './orderflow/TradingViewEmbed';

const TIMEFRAMES: TimeframeId[] = ['M1', 'M5', 'M15', 'H1', 'H4', 'D1'];
const THEMES: Array<{ id: ChartThemeId; label: string }> = [
  { id: 'obsidian', label: 'Obsidian' },
  { id: 'midnight', label: 'Midnight' },
  { id: 'high_contrast', label: 'Hi-Con' },
];

export function OrderFlowWorkspace() {
  const activeSymbol = useTerminalStore((s) => s.activeSymbol);
  const activeTimeframe = useTerminalStore((s) => s.activeTimeframe);
  const setTimeframe = useTerminalStore((s) => s.setTimeframe);
  const chartTheme = useTerminalStore((s) => s.chartTheme);
  const setChartTheme = useTerminalStore((s) => s.setChartTheme);
  const panels = useTerminalStore((s) => s.orderflowPanels);
  const setOrderflowPanels = useTerminalStore((s) => s.setOrderflowPanels);
  const tvSignals = useTerminalStore((s) => s.tvSignals);

  const meta = SYMBOL_MAP[activeSymbol] || SYMBOL_MAP.BTCUSDT;
  const { chartTab, barWidth, showBubbles, showDom } = panels;
  const isFootprint = barWidth >= 42;
  const symbolSignals = tvSignals.filter((s) => s.symbol === activeSymbol).length;

  const setBarWidth = (next: number | ((prev: number) => number)) => {
    const val = typeof next === 'function' ? next(barWidth) : next;
    const clamped = Math.max(8, Math.min(110, val));
    setOrderflowPanels({ barWidth: clamped, showFootprint: clamped >= 42 });
  };

  return (
    <div
      className={`w-full h-full grid grid-cols-1 ${
        showDom ? 'lg:grid-cols-[1fr_330px]' : 'lg:grid-cols-1'
      } gap-3 overflow-hidden`}
    >
      {/* Main Chart Card */}
      <section className="glass-panel rounded-2xl flex flex-col min-h-0 overflow-hidden">
        {/* Sub-Toolbar */}
        <div className="px-3.5 py-2 border-b border-white/[0.06] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-0.5 rounded-full bg-white/[0.04] border border-white/[0.08]">
              <button
                type="button"
                onClick={() => setOrderflowPanels({ chartTab: 'orderflow' })}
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
                onClick={() => setOrderflowPanels({ chartTab: 'tv' })}
                className={`px-3 py-1 rounded-full text-[11px] font-medium transition-colors ${
                  chartTab === 'tv'
                    ? 'bg-[#F4F4F6] text-[#050608]'
                    : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                TradingView Embed
              </button>
            </div>

            {/* Timeframe Selector */}
            <div className="hidden md:flex items-center gap-0.5 p-0.5 rounded-full bg-white/[0.03] border border-white/[0.07] font-mono text-[10px]">
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className={`px-2 py-0.5 rounded-full transition-colors ${
                    activeTimeframe === tf
                      ? 'bg-[#38bdf8]/20 text-[#e0f2fe]'
                      : 'text-[#71717A] hover:text-[#E4E4E7]'
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>

            <span className="hidden xl:inline text-[10px] font-mono text-[#71717A]">
              {meta.label} · {symbolSignals} TV levels
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {chartTab === 'orderflow' && (
              <>
                <AiChartControlsBar />

                <button
                  type="button"
                  onClick={() => setOrderflowPanels({ showBubbles: !showBubbles })}
                  className={`px-2.5 py-1 rounded-full text-[10px] font-mono border transition-colors ${
                    showBubbles
                      ? 'border-white/20 bg-white/[0.08] text-[#F4F4F6]'
                      : 'border-white/[0.06] text-[#71717A]'
                  }`}
                >
                  Bubbles
                </button>

                <button
                  type="button"
                  onClick={() => setChartTheme({ gridlines: !chartTheme.gridlines })}
                  title="Toggle price gridlines"
                  className={`px-2 py-1 rounded-full text-[10px] font-mono border flex items-center gap-1 transition-colors ${
                    chartTheme.gridlines
                      ? 'border-white/15 bg-white/[0.06] text-[#D4D4D8]'
                      : 'border-white/[0.06] text-[#71717A]'
                  }`}
                >
                  <Grid className="w-3 h-3" />
                </button>

                <select
                  aria-label="Chart Theme"
                  value={chartTheme.theme}
                  onChange={(e) => setChartTheme({ theme: e.target.value as ChartThemeId })}
                  className="px-2 py-1 rounded-full text-[10px] font-mono bg-[#080b15] border border-white/[0.09] text-[#D4D4D8] focus:outline-none"
                >
                  {THEMES.map((t) => (
                    <option key={t.id} value={t.id} className="bg-[#080b15]">
                      {t.label}
                    </option>
                  ))}
                </select>

                <div className="flex items-center gap-1.5 px-2 py-1 rounded-full bg-white/[0.04] border border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => setBarWidth((w) => w - 12)}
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
                    onClick={() => setBarWidth((w) => w + 18)}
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
                  <span className="hidden sm:inline">+ TV</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setOrderflowPanels({ showDom: !showDom })}
              title="Toggle Smart DOM & Tape Panel"
              className={`px-2 py-1 rounded-full text-[10px] font-mono border flex items-center gap-1 transition-colors ${
                showDom
                  ? 'border-[#38bdf8]/35 bg-[#38bdf8]/12 text-[#7dd3fc]'
                  : 'border-white/[0.08] text-[#71717A] hover:text-white'
              }`}
            >
              <PanelRight className="w-3 h-3" />
              <span className="hidden sm:inline">DOM</span>
            </button>
          </div>
        </div>

        {/* Chart Area */}
        <div className="flex-1 min-h-0 relative">
          {chartTab === 'orderflow' ? (
            <FootprintCanvas
              barWidth={barWidth}
              setBarWidth={(w) => setBarWidth(w)}
              showBubbles={showBubbles}
            />
          ) : (
            <TradingViewEmbed />
          )}
        </div>
      </section>

      {/* Right DOM + Tape + Quick-Order Panel */}
      {showDom && (
        <div className="min-h-0 h-full overflow-hidden">
          <DomAndTapePanel />
        </div>
      )}
    </div>
  );
}
