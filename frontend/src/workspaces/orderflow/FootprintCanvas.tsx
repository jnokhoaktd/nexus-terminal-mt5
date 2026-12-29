import { useEffect, useRef, useState } from 'react';
import {
  buildBarColorMap,
  expandPriceBoundsForDrawings,
  renderIndicatorsAndAiObjects,
} from '../../agent/canvasOverlayRenderer';
import { registerChartCanvas } from '../../agent/screenshotCapture';
import { SYMBOL_MAP } from '../../engine/catalog';
import { formatCompact, formatPrice } from '../../engine/format';
import { marketBuffers } from '../../engine/ringBuffer';
import { FootprintCandle, TVSignal } from '../../engine/types';
import { useTerminalStore } from '../../store/useTerminalStore';

interface Props {
  barWidth: number;
  setBarWidth: (w: number) => void;
  showBubbles: boolean;
}

export function FootprintCanvas({ barWidth, setBarWidth, showBubbles }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeSymbol = useTerminalStore((s) => s.activeSymbol);
  const tvSignals = useTerminalStore((s) => s.tvSignals);

  const meta = SYMBOL_MAP[activeSymbol] || SYMBOL_MAP.BTCUSDT;
  const signalsRef = useRef<TVSignal[]>([]);
  const barWidthRef = useRef(barWidth);
  const bubblesRef = useRef(showBubbles);
  const panOffsetRef = useRef(0); // bars from right
  const draggingRef = useRef<{ active: boolean; startX: number; startPan: number }>({
    active: false,
    startX: 0,
    startPan: 0,
  });
  const hoverRef = useRef<{ x: number; y: number; active: boolean }>({ x: 0, y: 0, active: false });
  const [hoverInfo, setHoverInfo] = useState<{
    open: number;
    high: number;
    low: number;
    close: number;
    vol: number;
    delta: number;
    poc: number;
    time: string;
  } | null>(null);

  useEffect(() => {
    registerChartCanvas(canvasRef.current);
    return () => registerChartCanvas(null);
  }, []);

  useEffect(() => {
    signalsRef.current = tvSignals.filter((s) => s.symbol === activeSymbol);
  }, [tvSignals, activeSymbol]);

  useEffect(() => {
    barWidthRef.current = barWidth;
  }, [barWidth]);

  useEffect(() => {
    bubblesRef.current = showBubbles;
  }, [showBubbles]);

  useEffect(() => {
    panOffsetRef.current = 0;
  }, [activeSymbol]);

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
      const targetW = Math.max(1, Math.floor(w * dpr));
      const targetH = Math.max(1, Math.floor(h * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const { chartTheme, aiObjects, indicators } = useTerminalStore.getState();
      if (chartTheme.theme === 'midnight') {
        ctx.fillStyle = 'rgba(4, 12, 30, 0.72)';
        ctx.fillRect(0, 0, w, h);
      } else if (chartTheme.theme === 'high_contrast') {
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, w, h);
      }

      const rightAxisW = 74;
      const bottomAxisH = 24;
      const deltaPaneH = 54;
      const plotW = Math.max(100, w - rightAxisW);
      const plotH = Math.max(100, h - bottomAxisH - deltaPaneH - 8);
      const deltaTop = plotH + 8;

      const fps: FootprintCandle[] = marketBuffers.footprintCandles;
      if (fps.length < 2) {
        rafId = window.requestAnimationFrame(render);
        return;
      }

      const bw = barWidthRef.current;
      const isFootprint = bw >= 42;
      const fpBlend = Math.max(0, Math.min(1, (bw - 34) / 14));
      const visibleCount = Math.max(4, Math.floor(plotW / bw));
      const maxPan = Math.max(0, fps.length - visibleCount);
      panOffsetRef.current = Math.max(0, Math.min(maxPan, panOffsetRef.current));

      const endIdx = Math.max(1, fps.length - Math.floor(panOffsetRef.current));
      const startIdx = Math.max(0, endIdx - visibleCount);
      const visible = fps.slice(startIdx, endIdx);

      // Determine Y range (include nearby TV levels & AI drawings so overlays stay framed)
      let minP = Infinity;
      let maxP = -Infinity;
      let maxBarVol = 1;
      let maxAbsDelta = 1;
      for (const c of visible) {
        if (c.low < minP) minP = c.low;
        if (c.high > maxP) maxP = c.high;
        if (c.volume > maxBarVol) maxBarVol = c.volume;
        if (Math.abs(c.delta) > maxAbsDelta) maxAbsDelta = Math.abs(c.delta);
      }

      const expanded = expandPriceBoundsForDrawings(minP, maxP, aiObjects);
      minP = expanded.minP;
      maxP = expanded.maxP;

      const refSpan = Math.max(maxP - minP, meta.footprintStep * 4);
      const padP = refSpan * 0.14;
      minP -= padP;
      maxP += padP;
      const spanP = maxP - minP || 1;
      const toY = (p: number) => 12 + (1 - (p - minP) / spanP) * (plotH - 24);

      const barColorsMap = buildBarColorMap(indicators);

      // Subtle horizontal price gridlines & right price scale labels
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const gridRows = 6;
      for (let i = 0; i <= gridRows; i++) {
        const y = 12 + (i / gridRows) * (plotH - 24);
        const price = maxP - (i / gridRows) * spanP;
        if (chartTheme.gridlines) {
          ctx.strokeStyle =
            chartTheme.theme === 'high_contrast'
              ? 'rgba(255,255,255,0.12)'
              : 'rgba(255,255,255,0.045)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(plotW, y);
          ctx.stroke();
        }

        ctx.fillStyle =
          chartTheme.theme === 'high_contrast' ? '#E4E4E7' : 'rgba(161,161,170,0.68)';
        ctx.fillText(formatPrice(price, meta.priceDecimals), plotW + 8, y);
      }

      // Draw candles / semantic-zoom footprint clusters
      visible.forEach((c, idx) => {
        const slotX = idx * bw;
        const cx = slotX + bw * 0.5;
        const bull = c.close >= c.open;
        const hiY = toY(c.high);
        const loY = toY(c.low);
        const openY = toY(c.open);
        const closeY = toY(c.close);
        const customBarCol = barColorsMap.get(c.time);

        // Regular Candle layer (fades slightly when deep in Footprint mode; supports native barColors)
        const candleAlpha = 1 - fpBlend * 0.72;
        if (candleAlpha > 0.08) {
          ctx.save();
          ctx.globalAlpha = candleAlpha;
          const bodyW = Math.max(2.5, Math.min(20, bw * 0.52));
          const defaultWick =
            chartTheme.theme === 'high_contrast'
              ? bull
                ? '#34D399'
                : '#F87171'
              : bull
                ? 'rgba(244,244,246,0.85)'
                : 'rgba(113,113,122,0.75)';
          const defaultBody =
            chartTheme.theme === 'high_contrast'
              ? bull
                ? '#34D399'
                : '#F87171'
              : bull
                ? 'rgba(244,244,246,0.9)'
                : 'rgba(16,17,22,0.95)';

          ctx.strokeStyle = customBarCol?.wickColor || customBarCol?.color || defaultWick;
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(cx, hiY);
          ctx.lineTo(cx, loY);
          ctx.stroke();

          ctx.fillStyle = customBarCol?.color || defaultBody;
          const bTop = Math.min(openY, closeY);
          const bH = Math.max(1.8, Math.abs(closeY - openY));
          ctx.fillRect(cx - bodyW / 2, bTop, bodyW, bH);
          if (customBarCol?.borderColor) {
            ctx.strokeStyle = customBarCol.borderColor;
            ctx.strokeRect(cx - bodyW / 2, bTop, bodyW, bH);
          } else if (!bull && chartTheme.theme !== 'high_contrast' && !customBarCol) {
            ctx.strokeStyle = 'rgba(161,161,170,0.7)';
            ctx.strokeRect(cx - bodyW / 2, bTop, bodyW, bH);
          }
          ctx.restore();
        }

        // Monochrome Volume Bubbles when zoomed out
        if (bubblesRef.current && !isFootprint && c.volume > maxBarVol * 0.42) {
          const r = 4 + (c.volume / maxBarVol) * Math.min(18, bw * 0.72);
          ctx.save();
          const bGrad = ctx.createRadialGradient(cx - r * 0.28, closeY - r * 0.28, 1, cx, closeY, r);
          if (c.delta >= 0) {
            bGrad.addColorStop(0, 'rgba(244,244,246,0.38)');
            bGrad.addColorStop(1, 'rgba(244,244,246,0.06)');
          } else {
            bGrad.addColorStop(0, 'rgba(161,161,170,0.28)');
            bGrad.addColorStop(1, 'rgba(24,24,27,0.08)');
          }
          ctx.fillStyle = bGrad;
          ctx.beginPath();
          ctx.arc(cx, closeY, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = c.delta >= 0 ? 'rgba(244,244,246,0.32)' : 'rgba(161,161,170,0.22)';
          ctx.lineWidth = 0.8;
          ctx.stroke();
          ctx.restore();
        }

        // Semantic Zoom: Full Bid x Ask Footprint Clusters
        if (fpBlend > 0.05 && c.levels.length > 0) {
          ctx.save();
          ctx.globalAlpha = fpBlend;

          // Thin structural spine on left of cell
          ctx.strokeStyle = bull ? 'rgba(52,211,153,0.7)' : 'rgba(248,113,113,0.7)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(slotX + 3, openY);
          ctx.lineTo(slotX + 3, closeY);
          ctx.stroke();

          const cellW = bw - 8;
          const levelH = Math.max(
            11,
            Math.min(18, (Math.abs(loY - hiY) || 14) / Math.max(1, c.levels.length)),
          );
          const maxCellVol = Math.max(...c.levels.map((lv) => lv.totalVol), 1);

          c.levels.forEach((lv) => {
            const ly = toY(lv.price);
            if (ly < 4 || ly > plotH - 4) return;
            const isPoc = Math.abs(lv.price - c.pocPrice) < meta.footprintStep * 0.4;
            const halfW = (cellW - 2) * 0.5;
            const bidFrac = Math.min(1, lv.bidVol / maxCellVol);
            const askFrac = Math.min(1, lv.askVol / maxCellVol);

            // Imbalance / heat shading bars
            ctx.fillStyle = `rgba(248,113,113,${(0.08 + bidFrac * 0.34).toFixed(2)})`;
            ctx.fillRect(cx - halfW * bidFrac, ly - levelH * 0.45, halfW * bidFrac, levelH * 0.9);
            ctx.fillStyle = `rgba(52,211,153,${(0.08 + askFrac * 0.34).toFixed(2)})`;
            ctx.fillRect(cx + 1, ly - levelH * 0.45, halfW * askFrac, levelH * 0.9);

            // POC Amber Outline
            if (isPoc) {
              ctx.strokeStyle = 'rgba(245,166,35,0.9)';
              ctx.lineWidth = 1.2;
              ctx.strokeRect(slotX + 5, ly - levelH * 0.46, cellW - 1, levelH * 0.92);
            }

            if (bw >= 56 && levelH >= 11) {
              ctx.font = '9px "JetBrains Mono", monospace';
              ctx.textBaseline = 'middle';
              ctx.textAlign = 'right';
              ctx.fillStyle = lv.bidVol > lv.askVol * 1.45 ? '#F87171' : 'rgba(212,212,216,0.85)';
              ctx.fillText(formatCompact(lv.bidVol), cx - 3, ly);

              ctx.textAlign = 'left';
              ctx.fillStyle = lv.askVol > lv.bidVol * 1.45 ? '#34D399' : 'rgba(212,212,216,0.85)';
              ctx.fillText(formatCompact(lv.askVol), cx + 4, ly);
            }
          });
          ctx.restore();
        }

        // Bottom Delta Bar Strip
        const dMidY = deltaTop + deltaPaneH * 0.5;
        const dBarH = (Math.abs(c.delta) / maxAbsDelta) * (deltaPaneH * 0.42);
        ctx.fillStyle =
          c.delta >= 0 ? 'rgba(52,211,153,0.45)' : 'rgba(248,113,113,0.45)';
        const dbw = Math.max(2, bw * 0.46);
        ctx.fillRect(
          cx - dbw / 2,
          c.delta >= 0 ? dMidY - dBarH : dMidY,
          dbw,
          Math.max(1.5, dBarH),
        );

        // X-axis time ticks
        const tickEvery = isFootprint ? 3 : 8;
        if (idx % tickEvery === 0 && cx > 26 && cx < plotW - 22) {
          const dt = new Date(c.time * 1000);
          const lbl = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
          ctx.fillStyle = 'rgba(113,113,122,0.75)';
          ctx.font = '9px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.fillText(lbl, cx, h - 10);
        }
      });

      // Delta pane divider & zero line
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, deltaTop);
      ctx.lineTo(w, deltaTop);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(0, deltaTop + deltaPaneH * 0.5);
      ctx.lineTo(plotW, deltaTop + deltaPaneH * 0.5);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = 'rgba(113,113,122,0.8)';
      ctx.font = '9px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText('DELTA', 8, deltaTop + 10);

      // TradingView Webhook Level Overlays
      signalsRef.current.slice(0, 6).forEach((sig) => {
        if (sig.price < minP || sig.price > maxP) return;
        const y = toY(sig.price);
        const col =
          sig.levelType === 'CALL_WALL'
            ? '#F87171'
            : sig.levelType === 'PUT_WALL'
              ? '#34D399'
              : sig.levelType === 'POC'
                ? '#F5A623'
                : '#E4E4E7';

        ctx.save();
        ctx.setLineDash([5, 5]);
        ctx.strokeStyle = col;
        ctx.globalAlpha = 0.72;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plotW, y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Label badge anchored cleanly near right edge (above live price axis)
        ctx.globalAlpha = 0.94;
        ctx.fillStyle = 'rgba(8, 9, 14, 0.9)';
        const text = `${sig.levelType} · ${formatPrice(sig.price, meta.priceDecimals)}`;
        ctx.font = '9px "JetBrains Mono", monospace';
        const tw = ctx.measureText(text).width + 10;
        const bx = Math.max(8, plotW - tw - 6);
        ctx.fillRect(bx, y - 9, tw, 16);
        ctx.strokeStyle = col;
        ctx.lineWidth = 0.8;
        ctx.strokeRect(bx, y - 9, tw, 16);
        ctx.fillStyle = col;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.fillText(text, bx + 5, y - 1);
        ctx.restore();
      });

      // AI Co-Pilot Drawings (hline, zone, anchored_vp, rr_box) & Sandboxed Indicator Overlays
      renderIndicatorsAndAiObjects({
        ctx,
        visible,
        allCandles: fps,
        bw,
        plotW,
        plotH,
        minP,
        maxP,
        priceDecimals: meta.priceDecimals,
        toY,
        indicators,
        aiObjects,
      });

      // Live Spot Price line + right-axis pill
      const liveP = marketBuffers.lastTradePrice || visible[visible.length - 1].close;
      if (liveP >= minP && liveP <= maxP) {
        const ly = toY(liveP);
        ctx.setLineDash([2, 2]);
        ctx.strokeStyle = 'rgba(244,244,246,0.55)';
        ctx.beginPath();
        ctx.moveTo(0, ly);
        ctx.lineTo(plotW, ly);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = '#F4F4F6';
        ctx.fillRect(plotW + 2, ly - 9, rightAxisW - 6, 18);
        ctx.fillStyle = '#050608';
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(formatPrice(liveP, meta.priceDecimals), plotW + rightAxisW / 2 - 1, ly);
      }

      // === REAL-TIME ORDER FLOW PATTERN DETECTOR (PULSING RADAR RINGS) ===
      if (visible.length >= 6) {
        const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.006);
        let sessHigh = -Infinity;
        let sessLow = Infinity;
        let avgVol = 0;
        for (const vc of visible) {
          if (vc.high > sessHigh) sessHigh = vc.high;
          if (vc.low < sessLow) sessLow = vc.low;
          avgVol += vc.volume;
        }
        avgVol = avgVol / visible.length || 1;

        // Session High / Low liquidity reference lines
        const shY = toY(sessHigh);
        const slY = toY(sessLow);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(245, 166, 35, 0.36)';
        ctx.beginPath();
        ctx.moveTo(0, shY);
        ctx.lineTo(plotW, shY);
        ctx.moveTo(0, slY);
        ctx.lineTo(plotW, slY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = '9px "JetBrains Mono", monospace';
        ctx.fillStyle = 'rgba(245, 166, 35, 0.8)';
        ctx.textAlign = 'left';
        ctx.fillText('SESSION HIGH', 6, Math.max(12, shY - 6));
        ctx.fillText('SESSION LOW', 6, Math.min(plotH - 6, slY + 11));
        ctx.restore();

        const drawRadarRing = (
          rx: number,
          ry: number,
          color: string,
          label: string,
          above: boolean,
        ) => {
          ctx.save();
          const rOuter = 8 + pulse * 8;
          ctx.strokeStyle = color;
          ctx.globalAlpha = 0.8 - pulse * 0.48;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(rx, ry, rOuter, 0, Math.PI * 2);
          ctx.stroke();

          ctx.globalAlpha = 0.95;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(rx, ry, 3, 0, Math.PI * 2);
          ctx.fill();

          ctx.font = '600 9px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const badgeY = above ? Math.max(14, ry - 18) : Math.min(plotH - 12, ry + 18);
          const tw = ctx.measureText(label).width + 10;
          ctx.fillStyle = 'rgba(7, 10, 20, 0.9)';
          ctx.strokeStyle = color;
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.roundRect(rx - tw / 2, badgeY - 7, tw, 14, 7);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = color;
          ctx.fillText(label, rx, badgeY + 0.5);
          ctx.restore();
        };

        let markerCount = 0;
        for (let i = 3; i < visible.length && markerCount < 7; i++) {
          const c = visible[i];
          const prev = visible[i - 1];
          const cx = i * bw + bw * 0.5;
          const range = Math.max(1e-9, c.high - c.low);
          const body = Math.abs(c.close - c.open);

          let buyStack = 0;
          let sellStack = 0;
          let imbPrice = c.pocPrice;
          for (const lvl of c.levels) {
            if (lvl.askVol > lvl.bidVol * 2.2 && lvl.askVol > 0) {
              buyStack++;
              sellStack = 0;
              if (buyStack >= 2) imbPrice = lvl.price;
            } else if (lvl.bidVol > lvl.askVol * 2.2 && lvl.bidVol > 0) {
              sellStack++;
              buyStack = 0;
              if (sellStack >= 2) imbPrice = lvl.price;
            } else {
              buyStack = 0;
              sellStack = 0;
            }
          }
          if (buyStack >= 2 || sellStack >= 2) {
            drawRadarRing(
              cx,
              toY(imbPrice),
              buyStack >= 2 ? '#34D399' : '#FB7185',
              buyStack >= 2 ? 'IMB+' : 'IMB-',
              buyStack >= 2,
            );
            markerCount++;
            continue;
          }

          if (c.volume > avgVol * 1.45 && body / range < 0.35) {
            drawRadarRing(cx, toY(c.pocPrice), '#22D3EE', 'ABS', c.close >= c.open);
            markerCount++;
            continue;
          }

          if (c.high > prev.high && c.delta < 0) {
            drawRadarRing(cx, toY(c.high), '#F5A623', 'DIV↓', true);
            markerCount++;
            continue;
          }
          if (c.low < prev.low && c.delta > 0) {
            drawRadarRing(cx, toY(c.low), '#38BDF8', 'DIV↑', false);
            markerCount++;
            continue;
          }

          if (c.high >= sessHigh * 0.9999 && c.close < c.open) {
            drawRadarRing(cx, toY(c.high), '#F59E0B', 'SWEEP', true);
            markerCount++;
          } else if (c.low <= sessLow * 1.0001 && c.close > c.open) {
            drawRadarRing(cx, toY(c.low), '#34D399', 'SWEEP', false);
            markerCount++;
          }
        }
      }

      // Crosshair
      if (hoverRef.current.active && hoverRef.current.x < plotW && hoverRef.current.y < plotH) {
        const hx = hoverRef.current.x;
        const hy = hoverRef.current.y;
        ctx.strokeStyle = 'rgba(255,255,255,0.22)';
        ctx.lineWidth = 0.8;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(hx, 0);
        ctx.lineTo(hx, plotH + deltaPaneH + 8);
        ctx.moveTo(0, hy);
        ctx.lineTo(plotW, hy);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Right axis separator
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotW, 0);
      ctx.lineTo(plotW, h);
      ctx.stroke();

      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(rafId);
  }, [meta]);

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 5 : -5;
    setBarWidth(Math.max(8, Math.min(110, barWidthRef.current + delta)));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    draggingRef.current = {
      active: true,
      startX: e.clientX,
      startPan: panOffsetRef.current,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    hoverRef.current = { x, y, active: true };

    if (draggingRef.current.active) {
      const dx = e.clientX - draggingRef.current.startX;
      panOffsetRef.current = draggingRef.current.startPan + dx / Math.max(8, barWidthRef.current);
    }

    // Update OHLC hover readout
    const plotW = Math.max(100, rect.width - 74);
    const fps = marketBuffers.footprintCandles;
    if (fps.length > 0 && x < plotW) {
      const bw = barWidthRef.current;
      const visibleCount = Math.max(4, Math.floor(plotW / bw));
      const endIdx = Math.max(1, fps.length - Math.floor(panOffsetRef.current));
      const startIdx = Math.max(0, endIdx - visibleCount);
      const idx = Math.floor(x / bw) + startIdx;
      const c = fps[idx];
      if (c) {
        const dt = new Date(c.time * 1000);
        setHoverInfo({
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          vol: c.volume,
          delta: c.delta,
          poc: c.pocPrice,
          time: `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`,
        });
      }
    }
  };

  const handlePointerUp = () => {
    draggingRef.current.active = false;
  };

  return (
    <div className="relative w-full h-full overflow-hidden">
      {/* Compact OHLC/Footprint Crosshair Readout */}
      {hoverInfo && (
        <div className="absolute top-2.5 left-3 z-10 pointer-events-none flex flex-wrap items-center gap-3 mono-num text-[10px] px-2.5 py-1 rounded-lg bg-[#08090e]/80 border border-white/[0.06]">
          <span className="text-[#71717A]">{hoverInfo.time}</span>
          <span>O {formatPrice(hoverInfo.open, meta.priceDecimals)}</span>
          <span>H {formatPrice(hoverInfo.high, meta.priceDecimals)}</span>
          <span>L {formatPrice(hoverInfo.low, meta.priceDecimals)}</span>
          <span>C {formatPrice(hoverInfo.close, meta.priceDecimals)}</span>
          <span className="text-[#A1A1AA]">V {formatCompact(hoverInfo.vol)}</span>
          <span className={hoverInfo.delta >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'}>
            Δ {hoverInfo.delta >= 0 ? '+' : ''}
            {formatCompact(hoverInfo.delta)}
          </span>
          <span className="text-[#F5A623]">POC {formatPrice(hoverInfo.poc, meta.priceDecimals)}</span>
        </div>
      )}

      <canvas
        ref={canvasRef}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          draggingRef.current.active = false;
          hoverRef.current.active = false;
          setHoverInfo(null);
        }}
        className="w-full h-full block cursor-crosshair touch-none"
      />
    </div>
  );
}
