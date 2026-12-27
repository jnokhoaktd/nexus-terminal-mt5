import { useEffect, useRef } from 'react';
import { SYMBOL_MAP } from '../../engine/catalog';
import { formatCompact, formatPrice } from '../../engine/format';
import { marketBuffers } from '../../engine/ringBuffer';
import { useTerminalStore } from '../../store/useTerminalStore';

export function Bookmap2DCanvas({
  depthLevels,
  historyWindow,
  intensity,
}: {
  depthLevels: number;
  historyWindow: number;
  intensity: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeSymbol = useTerminalStore((s) => s.activeSymbol);
  const meta = SYMBOL_MAP[activeSymbol] || SYMBOL_MAP.BTCUSDT;
  const paramsRef = useRef({ depthLevels, historyWindow, intensity });

  useEffect(() => {
    paramsRef.current = { depthLevels, historyWindow, intensity };
  }, [depthLevels, historyWindow, intensity]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = rect.width;
      const h = rect.height;
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.max(1, Math.floor(w * dpr));
        canvas.height = Math.max(1, Math.floor(h * dpr));
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const { depthLevels: dl, historyWindow: hw, intensity: int } = paramsRef.current;
      const hist = marketBuffers.depthHistory.slice(-hw);
      if (hist.length < 2) {
        rafId = window.requestAnimationFrame(render);
        return;
      }

      const rightHistW = 92;
      const axisW = 72;
      const plotW = Math.max(120, w - rightHistW - axisW);
      const plotH = Math.max(120, h - 24);

      let minP = Infinity;
      let maxP = -Infinity;
      let maxSz = 0.001;
      for (const f of hist) {
        if (f.minPrice < minP) minP = f.minPrice;
        if (f.maxPrice > maxP) maxP = f.maxPrice;
        for (const b of f.bids.slice(0, dl)) if (b.size > maxSz) maxSz = b.size;
        for (const a of f.asks.slice(0, dl)) if (a.size > maxSz) maxSz = a.size;
      }
      const spanP = Math.max(1e-9, maxP - minP);
      const toY = (p: number) => 10 + (1 - (p - minP) / spanP) * (plotH - 20);
      const colW = plotW / hist.length;
      const bandH = Math.max(4, (plotH - 20) / (dl * 2));

      // Horizontal grayscale obsidian -> silver-white liquidity heat bands
      for (let i = 0; i < hist.length; i++) {
        const f = hist[i];
        const x = i * colW;
        const allLvls = [...f.bids.slice(0, dl), ...f.asks.slice(0, dl)];
        for (const lv of allLvls) {
          const norm = Math.min(1, (lv.size / maxSz) * int * 0.9);
          if (norm < 0.06) continue;
          const y = toY(lv.price);
          const lum = Math.floor(35 + norm * 215);
          const alpha = 0.08 + norm * 0.68;
          ctx.fillStyle = `rgba(${lum},${lum},${Math.min(255, lum + 6)},${alpha.toFixed(2)})`;
          ctx.fillRect(x, y - bandH * 0.5, colW + 0.8, bandH);
        }
      }

      // Mid-price crisp line
      ctx.save();
      ctx.strokeStyle = '#F5A623';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      hist.forEach((f, i) => {
        const x = i * colW + colW * 0.5;
        const y = toY(f.midPrice);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();

      // 3D-shaded spherical radial-gradient trade bubbles
      let maxTrade = 0.001;
      for (const f of hist) {
        for (const t of f.trades) if (t.qty > maxTrade) maxTrade = t.qty;
      }

      for (let i = 0; i < hist.length; i++) {
        const f = hist[i];
        const x = i * colW + colW * 0.5;
        for (const t of f.trades) {
          const y = toY(t.price);
          const r = 3.5 + Math.sqrt(t.qty / maxTrade) * 14;
          const grad = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, 0.5, x, y, r);
          if (t.side === 'buy') {
            grad.addColorStop(0, 'rgba(244,244,246,0.92)');
            grad.addColorStop(0.5, 'rgba(52,211,153,0.65)');
            grad.addColorStop(1, 'rgba(52,211,153,0.08)');
          } else {
            grad.addColorStop(0, 'rgba(244,244,246,0.88)');
            grad.addColorStop(0.5, 'rgba(248,113,113,0.62)');
            grad.addColorStop(1, 'rgba(248,113,113,0.08)');
          }
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Live Right Depth Histogram
      const latest = hist[hist.length - 1];
      const histLeft = plotW + 6;
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.beginPath();
      ctx.moveTo(plotW, 0);
      ctx.lineTo(plotW, h);
      ctx.stroke();

      for (const a of latest.asks.slice(0, dl)) {
        const y = toY(a.price);
        const bw = (a.size / maxSz) * (rightHistW - 14);
        ctx.fillStyle = 'rgba(244,244,246,0.32)';
        ctx.fillRect(histLeft, y - bandH * 0.38, bw, Math.max(2, bandH * 0.76));
      }
      for (const b of latest.bids.slice(0, dl)) {
        const y = toY(b.price);
        const bw = (b.size / maxSz) * (rightHistW - 14);
        ctx.fillStyle = 'rgba(244,244,246,0.52)';
        ctx.fillRect(histLeft, y - bandH * 0.38, bw, Math.max(2, bandH * 0.76));
      }

      // Price Axis Labels
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(161,161,170,0.72)';
      const ticks = 7;
      for (let i = 0; i <= ticks; i++) {
        const y = 10 + (i / ticks) * (plotH - 20);
        const p = maxP - (i / ticks) * spanP;
        ctx.fillText(formatPrice(p, meta.priceDecimals), plotW + rightHistW + 4, y);
      }

      // Max wall annotation
      const wallLabel = `Max Wall ${formatCompact(maxSz)}`;
      ctx.fillStyle = 'rgba(161,161,170,0.7)';
      ctx.fillText(wallLabel, 12, h - 10);

      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(rafId);
  }, [meta]);

  return <canvas ref={canvasRef} className="w-full h-full block" />;
}
