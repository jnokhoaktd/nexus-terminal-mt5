import { AnimatePresence, motion } from 'framer-motion';
import { Brain, Cpu, ShieldCheck, Sparkles, Target, X } from 'lucide-react';
import { SYMBOL_MAP } from '../engine/catalog';
import { formatPrice } from '../engine/format';
import { useTerminalStore } from '../store/useTerminalStore';

export function AiMarketBrainDrawer() {
  const open = useTerminalStore((s) => s.brainOpen);
  const setOpen = useTerminalStore((s) => s.setBrainOpen);
  const brain = useTerminalStore((s) => s.confluenceBrain);
  const activeSymbol = useTerminalStore((s) => s.activeSymbol);
  const meta = SYMBOL_MAP[activeSymbol] || SYMBOL_MAP.BTCUSDT;

  const score = brain?.confluence_score ?? 0;
  const ringCircumference = 2 * Math.PI * 30;
  const ringOffset = ringCircumference * (1 - Math.max(0, Math.min(100, score)) / 100);

  const biasColor =
    brain?.bias?.includes('LONG')
      ? 'text-[#34D399] border-[#34D399]/35 bg-[#34D399]/10'
      : brain?.bias?.includes('SHORT')
        ? 'text-[#F87171] border-[#F87171]/35 bg-[#F87171]/10'
        : 'text-[#F5A623] border-[#F5A623]/35 bg-[#F5A623]/10';

  return (
    <AnimatePresence>
      {open && (
        <motion.aside
          initial={{ opacity: 0, x: 380 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: 380 }}
          transition={{ type: 'spring', stiffness: 280, damping: 28 }}
          className="fixed top-[60px] right-4 bottom-[80px] z-40 w-[355px] max-w-[92vw] glass-panel-elevated rounded-2xl p-4 flex flex-col gap-3 overflow-y-auto"
        >
          {/* Header */}
          <div className="flex items-center justify-between pb-2.5 border-b border-white/[0.08]">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-xl bg-[#38bdf8]/15 border border-[#38bdf8]/40 flex items-center justify-center shadow-[0_0_16px_rgba(56,189,248,0.28)]">
                <Brain className="w-4 h-4 text-[#7dd3fc]" />
              </div>
              <div>
                <div className="text-xs font-medium text-[#F4F4F6] flex items-center gap-1.5">
                  AI Market Brain
                  <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-white/[0.07] text-[#7dd3fc]">
                    {meta.label}
                  </span>
                </div>
                <div className="text-[10px] font-mono text-[#71717A]">
                  {brain?.source_badge ?? 'SYNTHESIZING...'}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="p-1.5 rounded-lg hover:bg-white/10 text-[#A1A1AA] hover:text-white transition-colors"
              aria-label="Close AI Market Brain"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {!brain ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center text-xs text-[#71717A] gap-2">
              <Sparkles className="w-5 h-5 text-[#38bdf8] animate-pulse" />
              <span>Computing MTF + Kalman + GARCH + ONNX ML confluence...</span>
            </div>
          ) : (
            <>
              {/* Regime & Confluence Gauge Card */}
              <div className="rounded-xl bg-white/[0.03] border border-white/[0.08] p-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[9px] uppercase tracking-[0.16em] text-[#71717A]">
                    Live Market Regime
                  </div>
                  <div className="text-sm font-medium text-[#F4F4F6] mt-0.5 truncate">
                    {brain.regime}
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <span className={`px-2 py-0.5 rounded-full text-[9px] font-mono border ${biasColor}`}>
                      {brain.bias}
                    </span>
                    <span className="text-[10px] font-mono text-[#A1A1AA]">
                      {brain.regime_confidence}% conf
                    </span>
                  </div>
                </div>

                {/* Circular Confluence Score Gauge */}
                <div className="relative w-[72px] h-[72px] shrink-0 flex items-center justify-center">
                  <svg className="w-full h-full -rotate-90" viewBox="0 0 72 72">
                    <circle
                      cx="36"
                      cy="36"
                      r="30"
                      fill="none"
                      stroke="rgba(255,255,255,0.08)"
                      strokeWidth="5"
                    />
                    <circle
                      cx="36"
                      cy="36"
                      r="30"
                      fill="none"
                      stroke={score >= 70 ? '#34D399' : score >= 52 ? '#38bdf8' : '#F5A623'}
                      strokeWidth="5"
                      strokeLinecap="round"
                      strokeDasharray={ringCircumference}
                      strokeDashoffset={ringOffset}
                      style={{ transition: 'stroke-dashoffset 0.6s ease' }}
                    />
                  </svg>
                  <div className="absolute inset-0 flex flex-col items-center justify-center">
                    <span className="mono-num text-base font-semibold text-[#F4F4F6]">{score}</span>
                    <span className="text-[8px] font-mono text-[#71717A]">SCORE</span>
                  </div>
                </div>
              </div>

              {/* Actionable Levels: Spot / Invalidation / Asymmetric Target */}
              {!brain.offline && brain.spot !== null && (
                <div className="grid grid-cols-3 gap-2 text-[10px] font-mono">
                  <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] p-2">
                    <div className="text-[8px] text-[#71717A] uppercase">Spot</div>
                    <div className="text-[#F4F4F6] mt-0.5">
                      {formatPrice(brain.spot, meta.priceDecimals)}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#F87171]/[0.06] border border-[#F87171]/25 p-2">
                    <div className="text-[8px] text-[#F87171] uppercase flex items-center gap-1">
                      <ShieldCheck className="w-2.5 h-2.5" /> Inval
                    </div>
                    <div className="text-[#FCA5A5] mt-0.5">
                      {brain.invalidation !== null
                        ? formatPrice(brain.invalidation, meta.priceDecimals)
                        : '--'}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#34D399]/[0.06] border border-[#34D399]/25 p-2">
                    <div className="text-[8px] text-[#34D399] uppercase flex items-center gap-1">
                      <Target className="w-2.5 h-2.5" /> 1:{brain.rr_ratio?.toFixed(1) ?? '3.5'}R
                    </div>
                    <div className="text-[#6EE7B7] mt-0.5">
                      {brain.target !== null
                        ? formatPrice(brain.target, meta.priceDecimals)
                        : '--'}
                    </div>
                  </div>
                </div>
              )}

              {/* MTF Structure Alignment Strip */}
              <div className="rounded-xl bg-white/[0.025] border border-white/[0.06] p-2.5">
                <div className="text-[9px] uppercase tracking-[0.14em] text-[#71717A] mb-2">
                  Multi-Timeframe Structure
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {(['M1', 'H1', 'H4', 'D1'] as const).map((tf) => {
                    const dir = brain.mtf_structure?.[tf] || 'NEUTRAL';
                    const cls =
                      dir === 'BULL'
                        ? 'border-[#34D399]/35 bg-[#34D399]/10 text-[#34D399]'
                        : dir === 'BEAR'
                          ? 'border-[#F87171]/35 bg-[#F87171]/10 text-[#F87171]'
                          : 'border-white/10 bg-white/[0.04] text-[#A1A1AA]';
                    return (
                      <div key={tf} className={`rounded-lg border px-2 py-1 text-center font-mono ${cls}`}>
                        <div className="text-[9px] opacity-80">{tf}</div>
                        <div className="text-[10px] font-semibold">{dir}</div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Factor Confluence Breakdown */}
              <div className="space-y-2">
                <div className="text-[9px] uppercase tracking-[0.14em] text-[#71717A]">
                  Confluence Factors
                </div>
                {brain.factors.map((f) => (
                  <div key={f.name} className="rounded-xl bg-white/[0.025] border border-white/[0.05] px-2.5 py-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-[#E4E4E7] font-medium">{f.name}</span>
                      <span className="mono-num text-[10px] text-[#7dd3fc]">{f.score}/100</span>
                    </div>
                    <div className="mt-1 h-1 rounded-full bg-white/[0.08] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-[#38bdf8] to-[#f5a623]"
                        style={{ width: `${Math.max(4, Math.min(100, f.score))}%` }}
                      />
                    </div>
                    <div className="text-[10px] font-mono text-[#71717A] mt-1">{f.detail}</div>
                  </div>
                ))}
              </div>

              {/* Actionable Live Thesis */}
              <div className="rounded-xl bg-[#38bdf8]/[0.06] border border-[#38bdf8]/25 p-3">
                <div className="flex items-center gap-1.5 text-[9px] font-mono uppercase tracking-[0.14em] text-[#7dd3fc] mb-1">
                  <Cpu className="w-3 h-3" /> Live Quant Thesis
                </div>
                <p className="text-[11px] leading-relaxed text-[#E4E4E7]">{brain.thesis}</p>
              </div>
            </>
          )}
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
