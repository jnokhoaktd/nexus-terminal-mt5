import { useEffect, useRef } from 'react';
import { formatCompact, formatPrice } from '../../engine/format';
import { marketBuffers } from '../../engine/ringBuffer';
import { useTerminalStore } from '../../store/useTerminalStore';
import { SYMBOL_MAP } from '../../engine/catalog';

function useHiDpiCanvas(canvasRef: React.RefObject<HTMLCanvasElement | null>, draw: (ctx: CanvasRenderingContext2D, w: number, h: number, t: number) => void) {
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const render = (t: number) => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.max(1, Math.floor(rect.width * dpr));
      const targetH = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw(ctx, rect.width, rect.height, t);
      rafId = window.requestAnimationFrame(render);
    };
    rafId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(rafId);
  }, [canvasRef, draw]);
}

function MiniCandlesCard() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeSymbol = useTerminalStore((s) => s.activeSymbol);
  const meta = SYMBOL_MAP[activeSymbol] || SYMBOL_MAP.BTCUSDT;

  const draw = useRef((ctx: CanvasRenderingContext2D, w: number, h: number) => {
    ctx.clearRect(0, 0, w, h);
    const candles = marketBuffers.candles.slice(-40);
    if (candles.length < 2) return;

    let minP = Infinity;
    let maxP = -Infinity;
    for (const c of candles) {
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
    }
    const padP = (maxP - minP) * 0.14 || 1;
    minP -= padP;
    maxP += padP;
    const span = maxP - minP;

    const toY = (p: number) => 10 + (1 - (p - minP) / span) * (h - 20);
    const stepX = (w - 14) / candles.length;
    const bodyW = Math.max(2.5, stepX * 0.56);

    // Subtle reference lines
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 3; i++) {
      const y = (h / 4) * i;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    candles.forEach((c, i) => {
      const x = 7 + i * stepX + stepX * 0.5;
      const bull = c.close >= c.open;
      const color = bull ? 'rgba(244,244,246,0.92)' : 'rgba(113,113,122,0.72)';
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, toY(c.high));
      ctx.lineTo(x, toY(c.low));
      ctx.stroke();

      const y1 = toY(Math.max(c.open, c.close));
      const y2 = toY(Math.min(c.open, c.close));
      ctx.fillStyle = bull ? 'rgba(244,244,246,0.88)' : 'rgba(24,24,27,0.95)';
      ctx.fillRect(x - bodyW / 2, y1, bodyW, Math.max(1.5, y2 - y1));
      if (!bull) {
        ctx.strokeStyle = 'rgba(161,161,170,0.65)';
        ctx.strokeRect(x - bodyW / 2, y1, bodyW, Math.max(1.5, y2 - y1));
      }
    });

    const last = candles[candles.length - 1];
    const lastY = toY(last.close);
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(245,166,35,0.7)';
    ctx.beginPath();
    ctx.moveTo(0, lastY);
    ctx.lineTo(w, lastY);
    ctx.stroke();
    ctx.setLineDash([]);
  }).current;

  useHiDpiCanvas(canvasRef, draw);

  return (
    <div className="glass-panel rounded-2xl p-3.5 flex flex-col flex-1 min-h-0">
      <div className="flex items-center justify-between mb-2">
        <span className="text-[10px] uppercase tracking-[0.14em] text-[#71717A]">
          Candlesticks · 1m
        </span>
        <span className="mono-num text-[11px] text-[#F4F4F6]">
          {marketBuffers.lastTradePrice > 0
            ? formatPrice(marketBuffers.lastTradePrice, meta.priceDecimals)
            : 'SYNCING...'}
        </span>
      </div>
      <div className="flex-1 min-h-[100px] relative">
        <canvas ref={canvasRef} className="w-full h-full block" />
      </div>
    </div>
  );
}

function PriceActionCard() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stats = useTerminalStore((s) => s.sessionStats);
  const activeSymbol = useTerminalStore((s) => s.activeSymbol);
  const meta = SYMBOL_MAP[activeSymbol] || SYMBOL_MAP.BTCUSDT;

  const draw = useRef((ctx: CanvasRenderingContext2D, w: number, h: number) => {
    ctx.clearRect(0, 0, w, h);
    const candles = marketBuffers.candles.slice(-64);
    if (candles.length < 3) return;

    const closes = candles.map((c) => c.close);
    const min = Math.min(...closes);
    const max = Math.max(...closes);
    const span = max - min || 1;

    const toX = (i: number) => 4 + (i / (closes.length - 1)) * (w - 10);
    const toY = (p: number) => 12 + (1 - (p - min) / span) * (h - 24);

    // Gradient area fill
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(244, 244, 246, 0.16)');
    grad.addColorStop(1, 'rgba(244, 244, 246, 0.0)');

    ctx.beginPath();
    closes.forEach((p, i) => {
      const x = toX(i);
      const y = toY(p);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.lineTo(toX(closes.length - 1), h);
    ctx.lineTo(toX(0), h);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Glowing spline line
    ctx.save();
    ctx.shadowColor = 'rgba(244,244,246,0.45)';
    ctx.shadowBlur = 8;
    ctx.strokeStyle = '#F4F4F6';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    closes.forEach((p, i) => {
      const x = toX(i);
      const y = toY(p);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();

    // VWAP dashed line
    const vwap = marketBuffers.sessionStats.vwap;
    if (vwap >= min && vwap <= max) {
      const vy = toY(vwap);
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(245,166,35,0.6)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, vy);
      ctx.lineTo(w, vy);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Live head dot
    const lx = toX(closes.length - 1);
    const ly = toY(closes[closes.length - 1]);
    ctx.fillStyle = '#F5A623';
    ctx.beginPath();
    ctx.arc(lx, ly, 3.2, 0, Math.PI * 2);
    ctx.fill();
  }).current;

  useHiDpiCanvas(canvasRef, draw);

  return (
    <div className="glass-panel rounded-2xl p-3.5 flex flex-col flex-1 min-h-0">
      <div className="flex items-center justify-between mb-2">
        <span className="text-[10px] uppercase tracking-[0.14em] text-[#71717A]">
          Price Action · VWAP
        </span>
        <span className="mono-num text-[10px] text-[#F5A623]">
          {formatPrice(stats.vwap || meta.basePrice, meta.priceDecimals)}
        </span>
      </div>
      <div className="flex-1 min-h-[90px] relative">
        <canvas ref={canvasRef} className="w-full h-full block" />
      </div>
      <div className="mt-2 pt-2 border-t border-white/[0.06] flex items-center justify-between text-[10px] mono-num">
        <span className="text-[#71717A]">
          H <span className="text-[#D4D4D8]">{formatPrice(stats.high, meta.priceDecimals)}</span>
        </span>
        <span className="text-[#71717A]">
          L <span className="text-[#D4D4D8]">{formatPrice(stats.low, meta.priceDecimals)}</span>
        </span>
      </div>
    </div>
  );
}

function VolumeWaveCard() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stats = useTerminalStore((s) => s.sessionStats);

  const draw = useRef((ctx: CanvasRenderingContext2D, w: number, h: number, t: number) => {
    ctx.clearRect(0, 0, w, h);
    const candles = marketBuffers.candles.slice(-36);
    const maxV = Math.max(...candles.map((c) => c.volume), 1);
    const avgRatio =
      candles.length > 0
        ? candles.slice(-10).reduce((a, b) => a + b.volume, 0) / (10 * maxV)
        : 0.4;

    const layers = 5;
    const phase = t * 0.0014;

    for (let l = 0; l < layers; l++) {
      const layerFrac = l / (layers - 1);
      const amp = (14 + avgRatio * 24) * (1 - layerFrac * 0.35);
      const baseY = h * (0.48 + layerFrac * 0.24);
      const alpha = 0.09 + (1 - layerFrac) * 0.28;

      ctx.beginPath();
      const samples = 48;
      for (let i = 0; i <= samples; i++) {
        const u = i / samples;
        const x = u * w;
        const cIdx = Math.min(candles.length - 1, Math.floor(u * Math.max(0, candles.length - 1)));
        const volMod = candles[cIdx] ? 0.35 + (candles[cIdx].volume / maxV) * 0.95 : 0.6;
        const env = Math.sin(u * Math.PI);
        const y =
          baseY -
          (Math.sin(u * 6.5 + phase + l * 0.65) * amp * 0.55 +
            Math.cos(u * 11 - phase * 0.8 + l * 0.4) * amp * 0.25) *
            volMod *
            env;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }

      ctx.strokeStyle =
        l === 0
          ? 'rgba(245, 166, 35, 0.72)'
          : `rgba(244, 244, 246, ${alpha.toFixed(3)})`;
      ctx.lineWidth = l === 0 ? 1.5 : 1;
      ctx.stroke();

      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      const fillGrad = ctx.createLinearGradient(0, baseY - amp, 0, h);
      fillGrad.addColorStop(0, `rgba(244, 244, 246, ${(alpha * 0.22).toFixed(3)})`);
      fillGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = fillGrad;
      ctx.fill();
    }
  }).current;

  useHiDpiCanvas(canvasRef, draw);

  return (
    <div className="glass-panel rounded-2xl p-3.5 flex flex-col flex-1 min-h-0">
      <div className="flex items-center justify-between mb-2">
        <span className="text-[10px] uppercase tracking-[0.14em] text-[#71717A]">
          Volume Wave · Harmonic
        </span>
        <span
          className={`mono-num text-[10px] ${
            stats.delta >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'
          }`}
        >
          Δ {stats.delta >= 0 ? '+' : ''}
          {formatCompact(stats.delta)}
        </span>
      </div>
      <div className="flex-1 min-h-[90px] relative">
        <canvas ref={canvasRef} className="w-full h-full block" />
      </div>
      <div className="mt-2 pt-2 border-t border-white/[0.06] flex items-center justify-between text-[10px] mono-num text-[#71717A]">
        <span>
          BUY <span className="text-[#34D399]">{formatCompact(stats.boughtVol)}</span>
        </span>
        <span>
          SELL <span className="text-[#F87171]">{formatCompact(stats.soldVol)}</span>
        </span>
      </div>
    </div>
  );
}

export function RightTelemetryColumn() {
  return (
    <aside className="flex flex-col gap-3 h-full min-h-0 w-full">
      <MiniCandlesCard />
      <PriceActionCard />
      <VolumeWaveCard />
    </aside>
  );
}
