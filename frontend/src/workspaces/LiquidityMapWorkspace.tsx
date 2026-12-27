import { useEffect, useState } from 'react';
import { WebGLErrorBoundary } from '../components/WebGLErrorBoundary';
import { SYMBOL_MAP } from '../engine/catalog';
import { formatCompact, formatPrice } from '../engine/format';
import { marketBuffers } from '../engine/ringBuffer';
import { useTerminalStore } from '../store/useTerminalStore';
import { Bookmap2DCanvas } from './liqmap/Bookmap2DCanvas';
import { LiquidityMap3D } from './liqmap/LiquidityMap3D';

export function LiquidityMapWorkspace() {
  const activeSymbol = useTerminalStore((s) => s.activeSymbol);
  const meta = SYMBOL_MAP[activeSymbol] || SYMBOL_MAP.BTCUSDT;

  const [mode, setMode] = useState<'3d' | '2d'>('3d');
  const [depthLevels, setDepthLevels] = useState(16);
  const [historyWindow, setHistoryWindow] = useState(72);
  const [intensity, setIntensity] = useState(1.25);

  const [summary, setSummary] = useState({ totalBid: 0, totalAsk: 0, wallPrice: 0, wallSize: 0 });

  useEffect(() => {
    const id = window.setInterval(() => {
      const b = marketBuffers.orderBook.bids.slice(0, depthLevels);
      const a = marketBuffers.orderBook.asks.slice(0, depthLevels);
      const totalBid = b.reduce((acc, x) => acc + x.size, 0);
      const totalAsk = a.reduce((acc, x) => acc + x.size, 0);
      let wallPrice = 0;
      let wallSize = 0;
      for (const x of [...b, ...a]) {
        if (x.size > wallSize) {
          wallSize = x.size;
          wallPrice = x.price;
        }
      }
      setSummary({ totalBid, totalAsk, wallPrice, wallSize });
    }, 350);
    return () => window.clearInterval(id);
  }, [depthLevels]);

  return (
    <div className="w-full h-full flex flex-col gap-3 overflow-hidden">
      {/* Top Floating Controls Bar */}
      <div className="glass-panel rounded-2xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1 p-0.5 rounded-full bg-white/[0.04] border border-white/[0.08]">
            <button
              type="button"
              id="liq-mode-3d"
              onClick={() => setMode('3d')}
              className={`px-3 py-1 rounded-full text-[11px] font-medium transition-colors ${
                mode === '3d'
                  ? 'bg-[#F4F4F6] text-[#050608]'
                  : 'text-[#A1A1AA] hover:text-white'
              }`}
            >
              3D Peak Mode
            </button>
            <button
              type="button"
              id="liq-mode-2d"
              onClick={() => setMode('2d')}
              className={`px-3 py-1 rounded-full text-[11px] font-medium transition-colors ${
                mode === '2d'
                  ? 'bg-[#F4F4F6] text-[#050608]'
                  : 'text-[#A1A1AA] hover:text-white'
              }`}
            >
              2D Heatmap Mode
            </button>
          </div>

          <div className="hidden xl:flex items-center gap-4 mono-num text-[11px]">
            <span className="text-[#71717A]">
              Bids <span className="text-[#34D399]">{formatCompact(summary.totalBid)}</span>
            </span>
            <span className="text-[#71717A]">
              Asks <span className="text-[#F87171]">{formatCompact(summary.totalAsk)}</span>
            </span>
            <span className="text-[#71717A]">
              Largest Wall{' '}
              <span className="text-[#F5A623]">
                {formatCompact(summary.wallSize)} @ {formatPrice(summary.wallPrice, meta.priceDecimals)}
              </span>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-[10px] font-mono text-[#A1A1AA]">
          <label className="flex items-center gap-2">
            <span className="text-[#71717A]">DEPTH</span>
            <input
              type="range"
              min={8}
              max={20}
              step={1}
              value={depthLevels}
              onChange={(e) => setDepthLevels(Number(e.target.value))}
              className="obsidian-slider w-20"
            />
            <span className="mono-num w-5 text-right text-[#F4F4F6]">{depthLevels}</span>
          </label>
          <label className="flex items-center gap-2">
            <span className="text-[#71717A]">WINDOW</span>
            <input
              type="range"
              min={30}
              max={120}
              step={6}
              value={historyWindow}
              onChange={(e) => setHistoryWindow(Number(e.target.value))}
              className="obsidian-slider w-20"
            />
            <span className="mono-num w-7 text-right text-[#F4F4F6]">{historyWindow}</span>
          </label>
          <label className="flex items-center gap-2">
            <span className="text-[#71717A]">GAIN</span>
            <input
              type="range"
              min={0.6}
              max={2.4}
              step={0.1}
              value={intensity}
              onChange={(e) => setIntensity(Number(e.target.value))}
              className="obsidian-slider w-16"
            />
            <span className="mono-num w-7 text-right text-[#F4F4F6]">{intensity.toFixed(1)}</span>
          </label>
        </div>
      </div>

      {/* Main Viewport */}
      <div className="glass-panel rounded-2xl flex-1 min-h-0 relative overflow-hidden">
        {mode === '3d' ? (
          <WebGLErrorBoundary title="3D Liquidity Map">
            <LiquidityMap3D
              depthLevels={depthLevels}
              historyWindow={historyWindow}
              intensity={intensity}
            />
          </WebGLErrorBoundary>
        ) : (
          <Bookmap2DCanvas
            depthLevels={depthLevels}
            historyWindow={historyWindow}
            intensity={intensity}
          />
        )}

        <div className="absolute bottom-3 left-4 z-10 pointer-events-none text-[10px] font-mono text-[#A1A1AA] px-2.5 py-1 rounded-full bg-[#07080d]/75 border border-white/[0.06] backdrop-blur-md">
          {mode === '3d'
            ? `${meta.label} · Volumetric resting liquidity ridges & amber mid-price trail`
            : `${meta.label} · Grayscale Bookmap liquidity bands with 3D-shaded trade bubbles`}
        </div>
      </div>
    </div>
  );
}
