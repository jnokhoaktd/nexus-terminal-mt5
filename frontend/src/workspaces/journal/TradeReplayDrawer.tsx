import { AnimatePresence, motion } from 'framer-motion';
import { ChevronLeft, ChevronRight, Pause, Play, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { SYMBOL_MAP } from '../../engine/catalog';
import { formatPrice, formatUsd } from '../../engine/format';
import { JournalTrade, MistakeTag } from '../../engine/types';
import { useTerminalStore } from '../../store/useTerminalStore';

const ALL_TAGS: MistakeTag[] = [
  'Clean Execution',
  'FOMO',
  'Early Exit',
  'Moved SL',
  'Oversized',
  'Chasing',
];

export function TradeReplayDrawer({
  trade,
  onClose,
}: {
  trade: JournalTrade | null;
  onClose: () => void;
}) {
  const toggleTag = useTerminalStore((s) => s.toggleTradeMistakeTag);
  const updateNote = useTerminalStore((s) => s.updateTradeNote);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [scrubIdx, setScrubIdx] = useState(0);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (trade) {
      setScrubIdx(Math.min(trade.replayCandles.length - 1, trade.exitBarIdx + 4));
      setPlaying(false);
    }
  }, [trade?.id]);

  useEffect(() => {
    if (!playing || !trade) return;
    const id = window.setInterval(() => {
      setScrubIdx((prev) => {
        if (prev >= trade.replayCandles.length - 1) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 180);
    return () => window.clearInterval(id);
  }, [playing, trade]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !trade) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const all = trade.replayCandles;
    if (all.length === 0) return;

    let minP = Math.min(trade.slPrice, trade.tpPrice, trade.entryPrice, trade.exitPrice);
    let maxP = Math.max(trade.slPrice, trade.tpPrice, trade.entryPrice, trade.exitPrice);
    for (const c of all) {
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
    }
    const pad = (maxP - minP) * 0.14 || 1;
    minP -= pad;
    maxP += pad;
    const span = maxP - minP;
    const toY = (p: number) => 14 + (1 - (p - minP) / span) * (h - 28);
    const stepX = (w - 18) / all.length;
    const bodyW = Math.max(3, stepX * 0.56);

    // Horizontal SL / TP / Entry lines
    const drawLevel = (p: number, color: string, label: string) => {
      const y = toY(p);
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      ctx.font = '9px "JetBrains Mono", monospace';
      ctx.fillText(label, 6, y - 4);
    };

    drawLevel(trade.slPrice, 'rgba(248,113,113,0.65)', 'SL');
    drawLevel(trade.tpPrice, 'rgba(52,211,153,0.65)', 'TP');
    drawLevel(trade.entryPrice, 'rgba(245,166,35,0.7)', 'ENTRY');

    // Candles up to scrubIdx
    const shown = all.slice(0, scrubIdx + 1);
    shown.forEach((c, i) => {
      const x = 9 + i * stepX + stepX * 0.5;
      const bull = c.close >= c.open;
      ctx.strokeStyle = bull ? 'rgba(244,244,246,0.9)' : 'rgba(113,113,122,0.75)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, toY(c.high));
      ctx.lineTo(x, toY(c.low));
      ctx.stroke();

      const y1 = toY(Math.max(c.open, c.close));
      const y2 = toY(Math.min(c.open, c.close));
      ctx.fillStyle = bull ? '#F4F4F6' : '#18181b';
      ctx.fillRect(x - bodyW / 2, y1, bodyW, Math.max(1.5, y2 - y1));
      if (!bull) {
        ctx.strokeStyle = 'rgba(161,161,170,0.7)';
        ctx.strokeRect(x - bodyW / 2, y1, bodyW, Math.max(1.5, y2 - y1));
      }

      if (i === trade.entryBarIdx) {
        ctx.fillStyle = '#F5A623';
        ctx.beginPath();
        ctx.arc(x, toY(trade.entryPrice), 4.2, 0, Math.PI * 2);
        ctx.fill();
      }
      if (i === trade.exitBarIdx) {
        ctx.fillStyle = trade.pnl >= 0 ? '#34D399' : '#F87171';
        ctx.beginPath();
        ctx.arc(x, toY(trade.exitPrice), 4.2, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }, [trade, scrubIdx]);

  const meta = trade ? SYMBOL_MAP[trade.symbol] || SYMBOL_MAP.BTCUSDT : SYMBOL_MAP.BTCUSDT;
  const activeCandle = trade?.replayCandles[scrubIdx];
  const runningPnl =
    trade && activeCandle && scrubIdx >= trade.entryBarIdx
      ? scrubIdx >= trade.exitBarIdx
        ? trade.pnl
        : (activeCandle.close - trade.entryPrice) *
          (trade.side === 'LONG' ? 1 : -1) *
          (Math.abs(trade.pnl) / Math.max(1e-6, Math.abs(trade.exitPrice - trade.entryPrice)))
      : 0;

  return (
    <AnimatePresence>
      {trade && (
        <motion.aside
          initial={{ opacity: 0, x: 420 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0, x: 420 }}
          transition={{ type: 'spring', stiffness: 260, damping: 28 }}
          className="glass-panel-elevated fixed top-[58px] right-4 bottom-20 w-[min(420px,92vw)] rounded-2xl p-4 z-50 flex flex-col overflow-hidden"
        >
          <div className="flex items-start justify-between gap-2 shrink-0">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[10px] uppercase tracking-[0.14em] text-[#71717A]">
                  Trade Review & Replay
                </span>
                <span
                  className={`mono-num text-[9px] px-1.5 py-0.5 rounded ${
                    trade.side === 'LONG'
                      ? 'bg-[#34D399]/15 text-[#34D399]'
                      : 'bg-[#F87171]/15 text-[#F87171]'
                  }`}
                >
                  {trade.side}
                </span>
              </div>
              <h2 className="text-lg font-medium text-[#F4F4F6] mt-0.5">
                {trade.symbol} · {trade.setup}
              </h2>
              <div className="mono-num text-[11px] text-[#A1A1AA]">
                {trade.date} · Qty {trade.qty} ·{' '}
                <span className={trade.pnl >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'}>
                  {formatUsd(trade.pnl, true)} ({trade.rMultiple >= 0 ? '+' : ''}
                  {trade.rMultiple.toFixed(2)}R)
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-[#71717A] hover:text-white hover:bg-white/[0.06]"
              aria-label="Close replay drawer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Interactive Candle Replay Canvas */}
          <div className="mt-4 rounded-xl bg-[#050609]/90 border border-white/[0.07] p-2.5 shrink-0">
            <div className="flex items-center justify-between text-[10px] mono-num mb-1.5">
              <span className="text-[#71717A]">
                Bar {scrubIdx + 1}/{trade.replayCandles.length}
              </span>
              <span className={runningPnl >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'}>
                Unrealized {formatUsd(runningPnl, true)}
              </span>
            </div>
            <div className="h-[190px] w-full">
              <canvas ref={canvasRef} className="w-full h-full block" />
            </div>

            {/* Scrubber Controls */}
            <div className="mt-2.5 flex items-center gap-2">
              <button
                type="button"
                onClick={() => setScrubIdx((i) => Math.max(0, i - 1))}
                className="p-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-[#E4E4E7]"
                aria-label="Step back"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (scrubIdx >= trade.replayCandles.length - 1) setScrubIdx(0);
                  setPlaying((p) => !p);
                }}
                className="h-7 px-2.5 rounded-lg bg-[#F4F4F6] text-[#050608] text-[10px] font-medium flex items-center gap-1"
              >
                {playing ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                {playing ? 'Pause' : 'Play'}
              </button>
              <button
                type="button"
                onClick={() =>
                  setScrubIdx((i) => Math.min(trade.replayCandles.length - 1, i + 1))
                }
                className="p-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-[#E4E4E7]"
                aria-label="Step forward"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
              <input
                type="range"
                min={0}
                max={Math.max(0, trade.replayCandles.length - 1)}
                value={scrubIdx}
                onChange={(e) => {
                  setPlaying(false);
                  setScrubIdx(Number(e.target.value));
                }}
                className="obsidian-slider flex-1"
              />
            </div>
          </div>

          {/* Price Specs */}
          <div className="mt-3 grid grid-cols-4 gap-2 text-[10px] mono-num shrink-0">
            <div className="p-2 rounded-lg bg-white/[0.03] border border-white/[0.05]">
              <div className="text-[#71717A]">Entry</div>
              <div className="text-[#F4F4F6] mt-0.5">{formatPrice(trade.entryPrice, meta.priceDecimals)}</div>
            </div>
            <div className="p-2 rounded-lg bg-white/[0.03] border border-white/[0.05]">
              <div className="text-[#71717A]">Exit</div>
              <div className="text-[#F4F4F6] mt-0.5">{formatPrice(trade.exitPrice, meta.priceDecimals)}</div>
            </div>
            <div className="p-2 rounded-lg bg-white/[0.03] border border-white/[0.05]">
              <div className="text-[#71717A]">SL</div>
              <div className="text-[#F87171] mt-0.5">{formatPrice(trade.slPrice, meta.priceDecimals)}</div>
            </div>
            <div className="p-2 rounded-lg bg-white/[0.03] border border-white/[0.05]">
              <div className="text-[#71717A]">TP</div>
              <div className="text-[#34D399] mt-0.5">{formatPrice(trade.tpPrice, meta.priceDecimals)}</div>
            </div>
          </div>

          {/* Self-Review Mistake Tags */}
          <div className="mt-4 flex-1 overflow-y-auto pr-1 space-y-3">
            <div>
              <div className="text-[10px] uppercase tracking-[0.14em] text-[#71717A] mb-2">
                Self-Review Tags (Updates What-If Curve)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ALL_TAGS.map((tag) => {
                  const active = trade.tags.includes(tag);
                  const isClean = tag === 'Clean Execution';
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleTag(trade.id, tag)}
                      className={`px-2.5 py-1 rounded-full text-[11px] border transition-colors ${
                        active
                          ? isClean
                            ? 'bg-[#34D399]/20 border-[#34D399]/50 text-[#34D399]'
                            : 'bg-[#F5A623]/20 border-[#F5A623]/50 text-[#F5A623]'
                          : 'bg-white/[0.03] border-white/[0.08] text-[#A1A1AA] hover:text-white'
                      }`}
                    >
                      {tag}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label
                htmlFor="trade-note-input"
                className="block text-[10px] uppercase tracking-[0.14em] text-[#71717A] mb-1.5"
              >
                Execution Notes
              </label>
              <textarea
                id="trade-note-input"
                rows={4}
                value={trade.note}
                onChange={(e) => updateNote(trade.id, e.target.value)}
                className="w-full rounded-xl bg-white/[0.04] border border-white/[0.08] p-2.5 text-xs text-[#F4F4F6] focus:outline-none focus:border-white/25 resize-none"
              />
            </div>
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
