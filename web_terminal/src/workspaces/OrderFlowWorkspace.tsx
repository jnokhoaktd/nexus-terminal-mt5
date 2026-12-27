import { useMemo, useRef, useState } from 'react';
import { BellRing, ExternalLink, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { Glass } from '../components/Glass';
import { useCanvasLoop } from '../hooks/useCanvasLoop';
import { useTerminal } from '../store/useTerminal';
import { market } from '../feeds/market';
import { hubPost } from '../feeds/hub';
import { synthesizeLocalLevels } from '../lib/fallbacks';
import { clamp, decimalsFor, fmtCompact, fmtPrice, fmtQty, fmtTime } from '../lib/format';
import type { Level } from '../types';

const LEVEL_COLORS: Record<Level['kind'], string> = {
  CALL_WALL: '#ff4d6d',
  PUT_WALL: '#2ee6a6',
  POC: '#f5c46b',
  SETUP: '#9fb4ff',
};

function FootprintCanvas({ levels }: { levels: Level[] }) {
  // Mutable view parameters read at 60 FPS without re-mounting the loop
  const viewRef = useRef({
    barWidth: 26, // <36: Candle+Bubbles, 36..68: Profile Cluster, >=68: Full Bid x Ask Footprint
    scrollBars: 0, // bars scrolled back from latest
    dragging: false,
    dragStartX: 0,
    dragStartScroll: 0,
    hoverX: -1,
    hoverY: -1,
  });
  const [zoomUi, setZoomUi] = useState(26);
  const levelsRef = useRef(levels);
  levelsRef.current = levels;

  const setBarWidth = (next: number) => {
    const clamped = clamp(next, 8, 136);
    viewRef.current.barWidth = clamped;
    setZoomUi(Math.round(clamped));
  };

  const canvasRef = useCanvasLoop((ctx, w, h) => {
    const candles = market.candles;
    const priceAxisW = 74;
    const timeAxisH = 22;
    const deltaPaneH = 54;
    const plotW = Math.max(40, w - priceAxisW);
    const plotH = Math.max(60, h - timeAxisH - deltaPaneH);

    // Subtle background grid
    ctx.fillStyle = '#05070a';
    ctx.fillRect(0, 0, w, h);

    if (!candles.length) {
      ctx.fillStyle = '#8a93a6';
      ctx.font = '11px "JetBrains Mono", monospace';
      ctx.fillText('SYNCHRONIZING BINANCE FUTURES KLINE + AGGTRADE STREAM...', 20, 32);
      return;
    }

    const bw = viewRef.current.barWidth;
    const visibleCount = Math.max(3, Math.floor(plotW / bw));
    const maxScroll = Math.max(0, candles.length - Math.min(candles.length, Math.floor(visibleCount * 0.8)));
    viewRef.current.scrollBars = clamp(viewRef.current.scrollBars, 0, maxScroll);

    const endIdx = candles.length - Math.round(viewRef.current.scrollBars);
    const startIdx = Math.max(0, endIdx - visibleCount);
    const slice = candles.slice(startIdx, endIdx);
    if (!slice.length) return;

    let minP = Infinity;
    let maxP = -Infinity;
    let maxDeltaAbs = 1;
    for (const c of slice) {
      if (c.l < minP) minP = c.l;
      if (c.h > maxP) maxP = c.h;
      const d = Math.abs(c.buyV - c.sellV);
      if (d > maxDeltaAbs) maxDeltaAbs = d;
    }
    // Expand range slightly to keep active TradingView levels visible when nearby
    for (const lv of levelsRef.current) {
      if (lv.price > minP * 0.985 && lv.price < maxP * 1.015) {
        minP = Math.min(minP, lv.price);
        maxP = Math.max(maxP, lv.price);
      }
    }
    const pad = Math.max((maxP - minP) * 0.08, market.step * 2);
    minP -= pad;
    maxP += pad;
    const spanP = Math.max(1e-9, maxP - minP);
    const yOf = (p: number) => plotH - ((p - minP) / spanP) * plotH;
    const pOf = (y: number) => minP + ((plotH - y) / plotH) * spanP;
    const dec = decimalsFor(slice[slice.length - 1].c);

    // Horizontal grid lines + price labels
    const gridRows = 7;
    ctx.strokeStyle = 'rgba(255,255,255,0.045)';
    ctx.lineWidth = 1;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillStyle = '#8a93a6';
    for (let i = 0; i <= gridRows; i++) {
      const y = Math.round((plotH / gridRows) * i) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      const gp = pOf(y);
      ctx.fillText(fmtPrice(gp, dec), plotW + 7, y + 3);
    }

    // Semantic Zoom Mode Banner
    const semanticMode = bw >= 68 ? 'FOOTPRINT BID × ASK' : bw >= 36 ? 'VOLUME CLUSTER' : 'CANDLE + BUBBLES';

    // Render Candles / Clusters / Footprints
    const rightMarginBars = 1.5;
    const xForIndex = (localIdx: number) =>
      plotW - (slice.length - localIdx + rightMarginBars) * bw + bw * 0.5;

    for (let i = 0; i < slice.length; i++) {
      const c = slice[i];
      const cx = xForIndex(i);
      if (cx + bw < 0 || cx - bw > plotW) continue;

      const up = c.c >= c.o;
      const yO = yOf(c.o);
      const yC = yOf(c.c);
      const yH = yOf(c.h);
      const yL = yOf(c.l);

      if (bw < 36) {
        // Mode 1: Crisp Candlesticks
        ctx.strokeStyle = up ? '#2ee6a6' : '#ff4d6d';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(cx, yH);
        ctx.lineTo(cx, yL);
        ctx.stroke();

        const bodyW = Math.max(3, bw * 0.62);
        const top = Math.min(yO, yC);
        const bh = Math.max(1.5, Math.abs(yC - yO));
        ctx.fillStyle = up ? 'rgba(46,230,166,0.82)' : 'rgba(255,77,109,0.82)';
        ctx.fillRect(cx - bodyW / 2, top, bodyW, bh);
      } else {
        // Mode 2 & 3: Semantic Zoom -> Volume Cluster / Bid x Ask Footprint Cells
        const boxW = bw * 0.88;
        const leftX = cx - boxW / 2;

        // Thin candle open-close spine on left edge
        ctx.fillStyle = up ? '#2ee6a6' : '#ff4d6d';
        ctx.fillRect(leftX - 3, Math.min(yO, yC), 2, Math.max(2, Math.abs(yC - yO)));

        // Subtle bounding frame
        ctx.strokeStyle = 'rgba(255,255,255,0.09)';
        ctx.strokeRect(leftX, yH, boxW, Math.max(2, yL - yH));

        let maxCellTot = 1e-6;
        let pocPrice = c.c;
        for (const [bp, cell] of c.fp.entries()) {
          const tot = cell.bid + cell.ask;
          if (tot > maxCellTot) {
            maxCellTot = tot;
            pocPrice = bp;
          }
        }

        const cellH = Math.max(2, Math.abs(yOf(minP) - yOf(minP + market.step)) - 1);
        const showNumbers = bw >= 68 && cellH >= 10;
        ctx.font = '9px "JetBrains Mono", monospace';

        for (const [bp, cell] of c.fp.entries()) {
          const yTop = yOf(bp + market.step);
          const tot = cell.bid + cell.ask;
          if (tot <= 0) continue;
          const midX = cx;
          const halfW = boxW / 2 - 1;

          // Bid bar (left) & Ask bar (right)
          const bidFrac = clamp(cell.bid / maxCellTot, 0, 1);
          const askFrac = clamp(cell.ask / maxCellTot, 0, 1);
          const askImb = cell.ask > cell.bid * 2.6 && cell.ask > maxCellTot * 0.18;
          const bidImb = cell.bid > cell.ask * 2.6 && cell.bid > maxCellTot * 0.18;

          ctx.fillStyle = bidImb ? 'rgba(255,77,109,0.52)' : 'rgba(255,77,109,0.22)';
          ctx.fillRect(midX - halfW * bidFrac, yTop, halfW * bidFrac, Math.max(1.5, cellH));

          ctx.fillStyle = askImb ? 'rgba(46,230,166,0.52)' : 'rgba(46,230,166,0.22)';
          ctx.fillRect(midX + 0.5, yTop, halfW * askFrac, Math.max(1.5, cellH));

          // Highlight bar Point of Control (POC)
          if (Math.abs(bp - pocPrice) < market.step * 0.25) {
            ctx.strokeStyle = 'rgba(245,196,107,0.85)';
            ctx.lineWidth = 1;
            ctx.strokeRect(leftX + 0.5, yTop, boxW - 1, Math.max(2, cellH));
          }

          if (showNumbers) {
            ctx.fillStyle = bidImb ? '#ff8fa3' : '#cfd5e2';
            ctx.textAlign = 'right';
            ctx.fillText(fmtQty(cell.bid), midX - 3, yTop + cellH * 0.76);

            ctx.fillStyle = askImb ? '#6ff5c8' : '#cfd5e2';
            ctx.textAlign = 'left';
            ctx.fillText(fmtQty(cell.ask), midX + 3, yTop + cellH * 0.76);
          }
        }
        ctx.textAlign = 'left';
      }

      // Bottom Delta Histogram Pane
      const delta = c.buyV - c.sellV;
      const dZeroY = plotH + deltaPaneH / 2;
      const dH = (Math.abs(delta) / maxDeltaAbs) * (deltaPaneH * 0.42);
      ctx.fillStyle = delta >= 0 ? 'rgba(46,230,166,0.55)' : 'rgba(255,77,109,0.55)';
      const dW = Math.max(2, bw * 0.55);
      ctx.fillRect(cx - dW / 2, delta >= 0 ? dZeroY - dH : dZeroY, dW, Math.max(1, dH));

      // Time axis labels
      const stride = Math.max(1, Math.round(90 / bw));
      if (i % stride === 0) {
        ctx.fillStyle = '#6f7787';
        ctx.font = '9px "JetBrains Mono", monospace';
        ctx.fillText(fmtTime(c.t, false), cx - 14, h - 6);
      }
    }

    // Volume Bubbles from live trade ring buffer (visible mainly in Candle/Cluster modes)
    if (bw < 68 && market.trades.length > 0) {
      const tFirst = slice[0].t;
      const tLast = slice[slice.length - 1].t + 60000;
      const tr = market.trades;
      const scan = Math.min(tr.length, 1600);
      let maxQ = 0.001;
      for (let k = 0; k < scan; k++) {
        const idx = tr.idxFromEnd(k);
        const q = tr.cols.q[idx];
        if (q > maxQ) maxQ = q;
      }
      for (let k = 0; k < scan; k += 2) {
        const idx = tr.idxFromEnd(k);
        const tt = tr.cols.t[idx];
        if (tt < tFirst) break;
        if (tt > tLast) continue;
        const q = tr.cols.q[idx];
        if (q < maxQ * 0.12) continue; // show significant institutional bursts
        const p = tr.cols.p[idx];
        const s = tr.cols.s[idx];
        const minuteBucket = Math.floor(tt / 60000) * 60000;
        const barIdx = slice.findIndex((c) => c.t === minuteBucket);
        if (barIdx < 0) continue;
        const intraOffset = ((tt - minuteBucket) / 60000 - 0.5) * bw * 0.6;
        const bx = xForIndex(barIdx) + intraOffset;
        const by = yOf(p);
        const rad = clamp(3 + Math.sqrt(q / maxQ) * 16, 3, 19);
        ctx.beginPath();
        ctx.arc(bx, by, rad, 0, Math.PI * 2);
        ctx.fillStyle = s > 0 ? 'rgba(46,230,166,0.22)' : 'rgba(255,77,109,0.22)';
        ctx.fill();
        ctx.strokeStyle = s > 0 ? 'rgba(46,230,166,0.75)' : 'rgba(255,77,109,0.75)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    // TradingView Pine Script Webhook Level Overlays (CALL_WALL, PUT_WALL, POC, SETUP)
    for (const lv of levelsRef.current) {
      const ly = yOf(lv.price);
      if (ly < 0 || ly > plotH) continue;
      const col = LEVEL_COLORS[lv.kind] ?? '#e8ebf2';
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.25;
      ctx.setLineDash(lv.kind === 'SETUP' ? [3, 3] : [6, 4]);
      ctx.beginPath();
      ctx.moveTo(0, ly);
      ctx.lineTo(plotW, ly);
      ctx.stroke();
      ctx.setLineDash([]);

      const tag = `${lv.kind}${lv.side ? ` · ${lv.side}` : ''} ${fmtPrice(lv.price, dec)}`;
      ctx.font = '600 9px "JetBrains Mono", monospace';
      const tw = ctx.measureText(tag).width + 12;
      ctx.fillStyle = 'rgba(8,10,14,0.88)';
      ctx.fillRect(10, ly - 10, tw, 17);
      ctx.strokeStyle = col;
      ctx.strokeRect(10, ly - 10, tw, 17);
      ctx.fillStyle = col;
      ctx.fillText(tag, 16, ly + 1.5);
      ctx.restore();
    }

    // Live Price Line & Right Axis Tag
    const lastPrice = isFinite(market.lastPrice) ? market.lastPrice : slice[slice.length - 1].c;
    const ly = clamp(yOf(lastPrice), 8, plotH - 8);
    const lastUp = lastPrice >= slice[slice.length - 1].o;
    ctx.strokeStyle = lastUp ? 'rgba(46,230,166,0.5)' : 'rgba(255,77,109,0.5)';
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(0, ly);
    ctx.lineTo(plotW, ly);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = lastUp ? '#2ee6a6' : '#ff4d6d';
    ctx.fillRect(plotW, ly - 9, priceAxisW, 18);
    ctx.fillStyle = '#040507';
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.fillText(fmtPrice(lastPrice, dec), plotW + 6, ly + 3.5);

    // Pane dividers
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    ctx.moveTo(plotW + 0.5, 0);
    ctx.lineTo(plotW + 0.5, h);
    ctx.moveTo(0, plotH + 0.5);
    ctx.lineTo(plotW, plotH + 0.5);
    ctx.moveTo(0, plotH + deltaPaneH + 0.5);
    ctx.lineTo(w, plotH + deltaPaneH + 0.5);
    ctx.stroke();

    ctx.fillStyle = '#6f7787';
    ctx.font = '9px "JetBrains Mono", monospace';
    ctx.fillText('BAR DELTA (ASK - BID)', 10, plotH + 13);
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.fillText(`MODE: ${semanticMode} · STEP ${market.step}`, 10, 16);

    // Crosshair
    const hx = viewRef.current.hoverX;
    const hy = viewRef.current.hoverY;
    if (hx > 0 && hx < plotW && hy > 0 && hy < plotH) {
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, 0);
      ctx.lineTo(hx, plotH + deltaPaneH);
      ctx.moveTo(0, hy);
      ctx.lineTo(plotW, hy);
      ctx.stroke();
      ctx.setLineDash([]);

      const hp = pOf(hy);
      ctx.fillStyle = '#1b2029';
      ctx.fillRect(plotW, hy - 8, priceAxisW, 16);
      ctx.fillStyle = '#e8ebf2';
      ctx.fillText(fmtPrice(hp, dec), plotW + 6, hy + 3);
    }
  });

  return (
    <div className="relative flex h-full w-full flex-col">
      {/* Semantic Zoom Controls */}
      <div className="flex items-center justify-between border-b border-white/[0.05] bg-black/20 px-3 py-1.5 text-[10px]">
        <div className="flex items-center gap-2">
          <span className="text-haze">SEMANTIC ZOOM</span>
          <button onClick={() => setBarWidth(viewRef.current.barWidth * 0.8)} className="btn px-1.5 py-0.5" title="Zoom Out">
            <ZoomOut className="h-3 w-3" />
          </button>
          <input
            aria-label="Semantic Zoom"
            type="range"
            min={8}
            max={136}
            value={zoomUi}
            onChange={(e) => setBarWidth(+e.target.value)}
            className="h-1 w-28 cursor-pointer"
          />
          <button onClick={() => setBarWidth(viewRef.current.barWidth * 1.25)} className="btn px-1.5 py-0.5" title="Zoom In to Bid x Ask Footprint">
            <ZoomIn className="h-3 w-3" />
          </button>
          <button
            onClick={() => setBarWidth(84)}
            className={`chip py-0.5 ${zoomUi >= 68 ? 'chip-active' : ''}`}
          >
            Footprint 1:1
          </button>
          <button
            onClick={() => {
              viewRef.current.scrollBars = 0;
              setBarWidth(24);
            }}
            className="btn px-2 py-0.5"
            title="Reset View"
          >
            <RotateCcw className="h-3 w-3" />
          </button>
        </div>
        <div className="hidden items-center gap-3 text-haze sm:flex">
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-bull" /> Ask Aggressor
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-bear" /> Bid Aggressor
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-amber" /> POC / Pine Levels
          </span>
        </div>
      </div>

      <canvas
        ref={canvasRef}
        onWheel={(e) => {
          e.preventDefault();
          const factor = e.deltaY < 0 ? 1.14 : 0.88;
          setBarWidth(viewRef.current.barWidth * factor);
        }}
        onMouseDown={(e) => {
          viewRef.current.dragging = true;
          viewRef.current.dragStartX = e.clientX;
          viewRef.current.dragStartScroll = viewRef.current.scrollBars;
        }}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          viewRef.current.hoverX = e.clientX - r.left;
          viewRef.current.hoverY = e.clientY - r.top;
          if (viewRef.current.dragging) {
            const dx = e.clientX - viewRef.current.dragStartX;
            viewRef.current.scrollBars = Math.max(
              0,
              viewRef.current.dragStartScroll + dx / viewRef.current.barWidth,
            );
          }
        }}
        onMouseUp={() => {
          viewRef.current.dragging = false;
        }}
        onMouseLeave={() => {
          viewRef.current.dragging = false;
          viewRef.current.hoverX = -1;
          viewRef.current.hoverY = -1;
        }}
        className="min-h-0 flex-1 w-full cursor-crosshair select-none"
      />
    </div>
  );
}

/** 60 FPS Order-Book DOM Ladder Canvas (20 asks + 20 bids + cumulative depth bars). */
function DomCanvas() {
  const canvasRef = useCanvasLoop((ctx, w, h) => {
    const bids = market.bids;
    const asks = market.asks;
    ctx.fillStyle = '#07090d';
    ctx.fillRect(0, 0, w, h);

    const levels = 14;
    const askCount = Math.min(levels, Math.floor(asks.length / 2));
    const bidCount = Math.min(levels, Math.floor(bids.length / 2));
    if (!askCount && !bidCount) {
      ctx.fillStyle = '#8a93a6';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText('AWAITING @depth20@100ms...', 12, 24);
      return;
    }

    let maxQ = 1e-6;
    let sumBid = 0;
    let sumAsk = 0;
    for (let i = 0; i < askCount; i++) {
      const q = asks[i * 2 + 1];
      sumAsk += q;
      if (q > maxQ) maxQ = q;
    }
    for (let i = 0; i < bidCount; i++) {
      const q = bids[i * 2 + 1];
      sumBid += q;
      if (q > maxQ) maxQ = q;
    }

    // Top Bid vs Ask Book Imbalance Meter
    const imbRatio = sumBid / Math.max(1e-6, sumBid + sumAsk);
    ctx.fillStyle = 'rgba(46,230,166,0.35)';
    ctx.fillRect(8, 6, (w - 16) * imbRatio, 5);
    ctx.fillStyle = 'rgba(255,77,109,0.35)';
    ctx.fillRect(8 + (w - 16) * imbRatio, 6, (w - 16) * (1 - imbRatio), 5);

    ctx.font = '9px "JetBrains Mono", monospace';
    ctx.fillStyle = '#8a93a6';
    ctx.fillText(`BID ${(imbRatio * 100).toFixed(0)}%`, 8, 22);
    ctx.textAlign = 'right';
    ctx.fillText(`ASK ${((1 - imbRatio) * 100).toFixed(0)}%`, w - 8, 22);
    ctx.textAlign = 'left';

    const topOffset = 28;
    const midBannerH = 22;
    const availH = Math.max(60, h - topOffset - midBannerH);
    const rowH = availH / (levels * 2);
    const dec = decimalsFor(bids[0] || asks[0]);

    // Asks (highest shown -> best ask just above mid)
    let cumAsk = 0;
    const askCum: number[] = [];
    for (let i = 0; i < askCount; i++) {
      cumAsk += asks[i * 2 + 1];
      askCum.push(cumAsk);
    }
    for (let i = 0; i < askCount; i++) {
      const revIdx = askCount - 1 - i;
      const p = asks[revIdx * 2];
      const q = asks[revIdx * 2 + 1];
      const y = topOffset + (levels - askCount + i) * rowH;
      const barW = (q / maxQ) * (w - 12);
      ctx.fillStyle = 'rgba(255,77,109,0.17)';
      ctx.fillRect(w - 6 - barW, y + 1, barW, Math.max(2, rowH - 2));

      ctx.fillStyle = '#ff6b86';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText(fmtPrice(p, dec), 10, y + rowH * 0.72);

      ctx.textAlign = 'right';
      ctx.fillStyle = '#e8ebf2';
      ctx.fillText(fmtQty(q), w * 0.68, y + rowH * 0.72);
      ctx.fillStyle = '#7e8799';
      ctx.fillText(fmtQty(askCum[revIdx]), w - 10, y + rowH * 0.72);
      ctx.textAlign = 'left';
    }

    // Spread / Mid divider
    const midY = topOffset + levels * rowH;
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    ctx.fillRect(0, midY, w, midBannerH);
    const spread = asks.length && bids.length ? asks[0] - bids[0] : 0;
    ctx.fillStyle = '#e8ebf2';
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.fillText(`MID ${fmtPrice((asks[0] + bids[0]) / 2, dec)}`, 10, midY + 14);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#8a93a6';
    ctx.fillText(`SPR ${spread.toFixed(dec)}`, w - 10, midY + 14);
    ctx.textAlign = 'left';

    // Bids (best bid just below mid -> deeper bids)
    let cumBid = 0;
    for (let i = 0; i < bidCount; i++) {
      const p = bids[i * 2];
      const q = bids[i * 2 + 1];
      cumBid += q;
      const y = midY + midBannerH + i * rowH;
      const barW = (q / maxQ) * (w - 12);
      ctx.fillStyle = 'rgba(46,230,166,0.17)';
      ctx.fillRect(w - 6 - barW, y + 1, barW, Math.max(2, rowH - 2));

      ctx.fillStyle = '#2ee6a6';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText(fmtPrice(p, dec), 10, y + rowH * 0.72);

      ctx.textAlign = 'right';
      ctx.fillStyle = '#e8ebf2';
      ctx.fillText(fmtQty(q), w * 0.68, y + rowH * 0.72);
      ctx.fillStyle = '#7e8799';
      ctx.fillText(fmtQty(cumBid), w - 10, y + rowH * 0.72);
      ctx.textAlign = 'left';
    }
  });

  return <canvas ref={canvasRef} className="h-full w-full" />;
}

/** 60 FPS Time & Sales Tape Canvas reading directly from the typed-array trade ring buffer. */
function TapeCanvas({ minUsd }: { minUsd: number }) {
  const filterRef = useRef(minUsd);
  filterRef.current = minUsd;

  const canvasRef = useCanvasLoop((ctx, w, h) => {
    ctx.fillStyle = '#07090d';
    ctx.fillRect(0, 0, w, h);

    const tr = market.trades;
    if (!tr.length) {
      ctx.fillStyle = '#8a93a6';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText('AWAITING @aggTrade...', 12, 24);
      return;
    }

    const rowH = 17;
    const maxRows = Math.floor((h - 6) / rowH);
    const dec = decimalsFor(market.lastPrice);
    ctx.font = '10px "JetBrains Mono", monospace';

    let drawn = 0;
    const scanLimit = Math.min(tr.length, 4000);
    for (let i = 0; i < scanLimit && drawn < maxRows; i++) {
      const idx = tr.idxFromEnd(i);
      const p = tr.cols.p[idx];
      const q = tr.cols.q[idx];
      const notional = p * q;
      if (notional < filterRef.current) continue;
      const t = tr.cols.t[idx];
      const s = tr.cols.s[idx];
      const y = 4 + drawn * rowH;

      const whale = notional >= 50_000;
      if (whale) {
        ctx.fillStyle = s > 0 ? 'rgba(46,230,166,0.14)' : 'rgba(255,77,109,0.14)';
        ctx.fillRect(4, y, w - 8, rowH - 1);
      }

      ctx.fillStyle = '#7e8799';
      ctx.fillText(fmtTime(t, true), 10, y + 12);

      ctx.fillStyle = s > 0 ? '#2ee6a6' : '#ff4d6d';
      ctx.fillText(fmtPrice(p, dec), 74, y + 12);

      ctx.textAlign = 'right';
      ctx.fillStyle = whale ? '#ffffff' : '#cfd5e2';
      ctx.fillText(fmtQty(q), w - 54, y + 12);
      ctx.fillStyle = '#8a93a6';
      ctx.fillText(`$${fmtCompact(notional, 0)}`, w - 8, y + 12);
      ctx.textAlign = 'left';
      drawn++;
    }
  });

  return <canvas ref={canvasRef} className="h-full w-full" />;
}

export function OrderFlowWorkspace() {
  const symbol = useTerminal((s) => s.symbol);
  const tvEmbed = useTerminal((s) => s.tvEmbed);
  const toggleTvEmbed = useTerminal((s) => s.toggleTvEmbed);
  const allLevels = useTerminal((s) => s.levels);
  const upsertLevel = useTerminal((s) => s.upsertLevel);
  const [minUsd, setMinUsd] = useState(0);
  const [emitting, setEmitting] = useState(false);

  const symbolLevels = useMemo(
    () => allLevels.filter((l) => l.symbol === symbol),
    [allLevels, symbol],
  );

  const triggerTestWebhook = async () => {
    setEmitting(true);
    const px = isFinite(market.lastPrice) ? market.lastPrice : undefined;
    const qs = new URLSearchParams({ symbol });
    if (px) qs.set('price', String(px));
    const res = await hubPost<{ levels?: Level[] }>(`/api/signals/test?${qs.toString()}`);
    if (res?.levels) {
      for (const lv of res.levels) upsertLevel(lv);
    } else {
      for (const lv of synthesizeLocalLevels(symbol, px ?? 97000)) upsertLevel(lv);
    }
    setEmitting(false);
  };

  const tvUrl = `https://s.tradingview.com/widgetembed/?frameElementId=nexus_tv&symbol=${encodeURIComponent(
    `BINANCE:${symbol}.P`,
  )}&interval=1&hidesidetoolbar=0&symboledit=1&saveimage=0&toolbarbg=07080b&theme=dark&style=1&timezone=Etc%2FUTC&withdateranges=1`;

  return (
    <div className="grid h-full min-h-0 grid-cols-12 gap-3">
      {/* Main Footprint / TradingView Embed Chart */}
      <Glass
        title={
          <>
            <span>Order Flow · Footprint & Pine Overlays</span>
            <span className="num rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-white">
              {symbol} · 1M
            </span>
          </>
        }
        right={
          <div className="flex items-center gap-1.5">
            <button
              onClick={triggerTestWebhook}
              disabled={emitting}
              className="btn py-1 text-[10px]"
              title="Emit CALL_WALL, PUT_WALL, POC & SETUP via TradingView Webhook Bus"
            >
              <BellRing className="h-3 w-3 text-amber" />
              <span>{emitting ? 'Emitting...' : 'Test Pine Alert'}</span>
            </button>
            <button
              onClick={toggleTvEmbed}
              className={`btn py-1 text-[10px] ${tvEmbed ? 'border-white/35 bg-white/15 text-white' : ''}`}
            >
              <ExternalLink className="h-3 w-3" />
              <span>{tvEmbed ? 'Footprint Canvas' : 'TradingView Embed'}</span>
            </button>
          </div>
        }
        className="col-span-12 lg:col-span-8"
      >
        {tvEmbed ? (
          <iframe
            title="TradingView Advanced Chart"
            src={tvUrl}
            className="h-full w-full border-0 bg-void"
            allowFullScreen
          />
        ) : (
          <FootprintCanvas levels={symbolLevels} />
        )}
      </Glass>

      {/* Right Column: DOM Ladder + Time & Sales Tape */}
      <div className="col-span-12 grid min-h-0 grid-rows-2 gap-3 lg:col-span-4">
        <Glass
          delay={0.04}
          title="DOM Liquidity Ladder (20×2)"
          right={<span className="num text-[9px] text-haze">PRICE · SIZE · CUM</span>}
        >
          <DomCanvas />
        </Glass>

        <Glass
          delay={0.08}
          title="Time & Sales Aggressor Tape"
          right={
            <div className="flex items-center gap-1">
              {[0, 5000, 25000].map((v) => (
                <button
                  key={v}
                  onClick={() => setMinUsd(v)}
                  className={`num rounded px-1.5 py-0.5 text-[9px] transition ${
                    minUsd === v ? 'bg-white/15 text-white' : 'text-haze hover:text-white'
                  }`}
                >
                  {v === 0 ? 'ALL' : `>${v / 1000}K`}
                </button>
              ))}
            </div>
          }
        >
          <TapeCanvas minUsd={minUsd} />
        </Glass>
      </div>
    </div>
  );
}
