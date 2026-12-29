import { formatPrice } from '../engine/format';
import { FootprintCandle } from '../engine/types';
import {
  AiDrawingObject,
  IndicatorBarColor,
  LineStyleId,
  ManagedIndicator,
} from './types';

function applyLineStyle(ctx: CanvasRenderingContext2D, style: LineStyleId = 'solid'): void {
  if (style === 'dashed') ctx.setLineDash([6, 4]);
  else if (style === 'dotted') ctx.setLineDash([2, 3]);
  else ctx.setLineDash([]);
}

function resolveTimeToX(
  t: number | null | undefined,
  visible: FootprintCandle[],
  bw: number,
  fallbackX: number,
): number {
  if (t === null || t === undefined || visible.length === 0) return fallbackX;
  if (t <= visible[0].time) return 0;
  const last = visible[visible.length - 1];
  if (t >= last.time) return (visible.length - 0.15) * bw;
  for (let i = 0; i < visible.length; i++) {
    if (visible[i].time >= t) {
      return i * bw + bw * 0.5;
    }
  }
  return fallbackX;
}

export function buildBarColorMap(indicators: ManagedIndicator[]): Map<number, IndicatorBarColor> {
  const map = new Map<number, IndicatorBarColor>();
  for (const ind of indicators) {
    if (!ind.enabled || !ind.output) continue;
    for (const bc of ind.output.barColors) {
      map.set(bc.time, bc);
    }
  }
  return map;
}

export function expandPriceBoundsForDrawings(
  minP: number,
  maxP: number,
  aiObjects: AiDrawingObject[],
): { minP: number; maxP: number } {
  const span = Math.max(1e-9, maxP - minP);
  const maxExpand = span * 1.35;
  let lo = minP;
  let hi = maxP;

  const include = (p: number) => {
    if (!Number.isFinite(p) || p <= 0) return;
    if (p < minP && minP - p <= maxExpand) lo = Math.min(lo, p);
    if (p > maxP && p - maxP <= maxExpand) hi = Math.max(hi, p);
  };

  for (const obj of aiObjects) {
    if (!obj.visible) continue;
    if (obj.type === 'hline') include(obj.price);
    else if (obj.type === 'zone') {
      include(obj.price_low);
      include(obj.price_high);
    } else if (obj.type === 'rr_box') {
      include(obj.entry);
      include(obj.sl);
      include(obj.tp);
    }
  }
  return { minP: lo, maxP: hi };
}

export function renderIndicatorsAndAiObjects(params: {
  ctx: CanvasRenderingContext2D;
  visible: FootprintCandle[];
  allCandles: FootprintCandle[];
  bw: number;
  plotW: number;
  plotH: number;
  minP: number;
  maxP: number;
  priceDecimals: number;
  toY: (price: number) => number;
  indicators: ManagedIndicator[];
  aiObjects: AiDrawingObject[];
}): void {
  const {
    ctx,
    visible,
    allCandles,
    bw,
    plotW,
    plotH,
    minP,
    maxP,
    priceDecimals,
    toY,
    indicators,
    aiObjects,
  } = params;

  const timeToIndex = new Map<number, number>();
  visible.forEach((c, idx) => timeToIndex.set(c.time, idx));

  // 1. Render Active Indicator Boxes, HLines, Plots, and Markers
  const legendItems: Array<{ label: string; color: string }> = [];

  for (const ind of indicators) {
    if (!ind.enabled || !ind.output) continue;
    const out = ind.output;

    // Indicator Boxes
    for (const bx of out.boxes) {
      const x1 = Math.max(0, resolveTimeToX(bx.t1, visible, bw, 0));
      const x2 = Math.min(plotW, resolveTimeToX(bx.t2, visible, bw, plotW));
      const yTop = Math.max(2, toY(bx.high));
      const yBot = Math.min(plotH - 2, toY(bx.low));
      if (x2 <= x1 || yBot < 2 || yTop > plotH - 2) continue;

      ctx.save();
      ctx.fillStyle = bx.color || 'rgba(56, 189, 248, 0.14)';
      ctx.fillRect(x1, yTop, Math.max(6, x2 - x1), Math.max(2, yBot - yTop));
      ctx.strokeStyle = bx.borderColor || 'rgba(56, 189, 248, 0.55)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x1, yTop, Math.max(6, x2 - x1), Math.max(2, yBot - yTop));
      if (bx.label) {
        ctx.font = '600 9px "JetBrains Mono", monospace';
        ctx.fillStyle = bx.borderColor || '#7dd3fc';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(bx.label, x1 + 4, yTop + 3);
      }
      ctx.restore();
    }

    // Indicator Horizontal Lines
    for (const hl of out.hlines) {
      if (hl.price < minP || hl.price > maxP) continue;
      const y = toY(hl.price);
      ctx.save();
      applyLineStyle(ctx, hl.style || 'dashed');
      ctx.strokeStyle = hl.color || '#F5A623';
      ctx.lineWidth = hl.width || 1.2;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      if (hl.label) {
        ctx.font = '9px "JetBrains Mono", monospace';
        ctx.fillStyle = hl.color || '#F5A623';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillText(`${hl.label} ${formatPrice(hl.price, priceDecimals)}`, 10, Math.max(12, y - 3));
      }
      ctx.restore();
    }

    // Indicator Line Plots
    for (const pl of out.plots) {
      const col = pl.color || '#38bdf8';
      legendItems.push({ label: pl.name || ind.name, color: col });
      ctx.save();
      applyLineStyle(ctx, pl.style || 'solid');
      ctx.strokeStyle = col;
      ctx.lineWidth = pl.width || 1.8;
      ctx.beginPath();
      let started = false;
      for (const pt of pl.data) {
        const vIdx = timeToIndex.get(pt.time);
        if (vIdx === undefined) continue;
        const x = vIdx * bw + bw * 0.5;
        const y = toY(pt.value);
        if (y < -40 || y > plotH + 40) continue;
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      if (started) ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Indicator Markers
    for (const mk of out.markers) {
      const vIdx = timeToIndex.get(mk.time);
      if (vIdx === undefined) continue;
      const bar = visible[vIdx];
      const cx = vIdx * bw + bw * 0.5;
      const above = mk.position === 'aboveBar';
      const baseY = above ? Math.max(16, toY(bar.high) - 10) : Math.min(plotH - 14, toY(bar.low) + 10);
      const col = mk.color || (above ? '#F87171' : '#34D399');

      ctx.save();
      ctx.fillStyle = col;
      ctx.beginPath();
      if (mk.shape === 'circle') {
        ctx.arc(cx, baseY, 3.6, 0, Math.PI * 2);
      } else if (mk.shape === 'arrowDown') {
        ctx.moveTo(cx, baseY + 4);
        ctx.lineTo(cx - 4, baseY - 3);
        ctx.lineTo(cx + 4, baseY - 3);
        ctx.closePath();
      } else {
        ctx.moveTo(cx, baseY - 4);
        ctx.lineTo(cx - 4, baseY + 3);
        ctx.lineTo(cx + 4, baseY + 3);
        ctx.closePath();
      }
      ctx.fill();

      if (mk.text) {
        ctx.font = '600 9px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = above ? 'bottom' : 'top';
        ctx.fillText(mk.text, cx, above ? baseY - 5 : baseY + 5);
      }
      ctx.restore();
    }

    if (out.barColors.length > 0) {
      legendItems.push({ label: `${ind.name} (barColors)`, color: '#22d3ee' });
    }
  }

  // 2. Render Visible AI & Manual Drawing Objects
  for (const obj of aiObjects) {
    if (!obj.visible) continue;

    if (obj.type === 'hline') {
      if (obj.price < minP || obj.price > maxP) continue;
      const y = toY(obj.price);
      const col = obj.color || '#38bdf8';
      ctx.save();
      applyLineStyle(ctx, obj.style || 'dashed');
      ctx.strokeStyle = col;
      ctx.lineWidth = obj.width || 1.4;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);

      const tag = `${obj.label || 'AI LVL'} · ${formatPrice(obj.price, priceDecimals)}`;
      ctx.font = '600 9px "JetBrains Mono", monospace';
      const tw = ctx.measureText(tag).width + 12;
      const bx = Math.max(8, plotW - tw - 8);
      ctx.fillStyle = 'rgba(5, 8, 18, 0.92)';
      ctx.fillRect(bx, y - 8, tw, 16);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx, y - 8, tw, 16);
      ctx.fillStyle = col;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(tag, bx + 6, y);
      ctx.restore();
    } else if (obj.type === 'zone') {
      const x1 = Math.max(0, resolveTimeToX(obj.t_start, visible, bw, plotW * 0.18));
      const x2 = Math.min(plotW, resolveTimeToX(obj.t_end, visible, bw, plotW));
      const yTop = Math.max(0, toY(obj.price_high));
      const yBot = Math.min(plotH, toY(obj.price_low));
      if (x2 <= x1 || yBot <= 0 || yTop >= plotH) continue;

      const baseColor =
        obj.color ||
        (obj.subtype === 'demand'
          ? '#34D399'
          : obj.subtype === 'supply'
            ? '#F87171'
            : '#38bdf8');
      const fillBg =
        obj.subtype === 'demand'
          ? 'rgba(52, 211, 153, 0.13)'
          : obj.subtype === 'supply'
            ? 'rgba(248, 113, 113, 0.13)'
            : 'rgba(56, 189, 248, 0.14)';

      ctx.save();
      ctx.fillStyle = fillBg;
      ctx.fillRect(x1, yTop, Math.max(12, x2 - x1), Math.max(3, yBot - yTop));
      ctx.strokeStyle = baseColor;
      ctx.lineWidth = 1.1;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(x1, yTop, Math.max(12, x2 - x1), Math.max(3, yBot - yTop));
      ctx.setLineDash([]);

      const title = `${obj.label || obj.subtype.toUpperCase()} (${formatPrice(obj.price_low, priceDecimals)}–${formatPrice(obj.price_high, priceDecimals)})`;
      ctx.font = '600 9px "JetBrains Mono", monospace';
      ctx.fillStyle = baseColor;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(title, x1 + 6, Math.max(4, yTop + 4));
      ctx.restore();
    } else if (obj.type === 'anchored_vp') {
      const slice = allCandles.filter((c) => {
        if (obj.t_start && c.time < obj.t_start) return false;
        if (obj.t_end && c.time > obj.t_end) return false;
        return true;
      });
      const src = slice.length >= 2 ? slice : visible;
      if (src.length >= 2) {
        const bins = Math.max(8, Math.min(48, obj.bins ?? 20));
        let lo = Infinity;
        let hi = -Infinity;
        for (const c of src) {
          if (c.low < lo) lo = c.low;
          if (c.high > hi) hi = c.high;
        }
        if (hi > lo) {
          const step = (hi - lo) / bins;
          const vols = new Array<number>(bins).fill(0);
          for (const c of src) {
            if (c.levels.length > 0) {
              for (const lv of c.levels) {
                const idx = Math.min(bins - 1, Math.max(0, Math.floor((lv.price - lo) / step)));
                vols[idx] += lv.totalVol;
              }
            } else {
              const tp = (c.high + c.low + c.close) / 3;
              const idx = Math.min(bins - 1, Math.max(0, Math.floor((tp - lo) / step)));
              vols[idx] += c.volume;
            }
          }
          const maxBinVol = Math.max(1e-6, ...vols);
          let pocIdx = 0;
          let tot = 0;
          for (let i = 0; i < bins; i++) {
            tot += vols[i];
            if (vols[i] > vols[pocIdx]) pocIdx = i;
          }
          let acc = vols[pocIdx];
          let lIdx = pocIdx;
          let hIdx = pocIdx;
          while (acc < tot * 0.7 && (lIdx > 0 || hIdx < bins - 1)) {
            const upV = hIdx + 1 < bins ? vols[hIdx + 1] : -1;
            const dnV = lIdx - 1 >= 0 ? vols[lIdx - 1] : -1;
            if (upV >= dnV && hIdx + 1 < bins) {
              hIdx++;
              acc += vols[hIdx];
            } else if (lIdx - 1 >= 0) {
              lIdx--;
              acc += vols[lIdx];
            } else break;
          }

          const anchorX = Math.max(0, resolveTimeToX(obj.t_start, visible, bw, 0));
          const endX = Math.min(plotW, resolveTimeToX(obj.t_end, visible, bw, plotW));
          const maxBarW = Math.min(135, Math.max(48, (endX - anchorX) * 0.38));

          ctx.save();
          // Anchor vertical spine
          ctx.strokeStyle = obj.color || 'rgba(56, 189, 248, 0.55)';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(anchorX + 1, Math.max(4, toY(hi)));
          ctx.lineTo(anchorX + 1, Math.min(plotH - 4, toY(lo)));
          ctx.stroke();

          for (let i = 0; i < bins; i++) {
            const pLow = lo + i * step;
            const pHigh = pLow + step;
            const y1 = toY(pHigh);
            const y2 = toY(pLow);
            const bh = Math.max(1.5, Math.abs(y2 - y1) - 1);
            const bwPx = (vols[i] / maxBinVol) * maxBarW;
            const inVa = i >= lIdx && i <= hIdx;
            ctx.fillStyle =
              i === pocIdx
                ? 'rgba(245, 166, 35, 0.52)'
                : inVa
                  ? 'rgba(56, 189, 248, 0.30)'
                  : 'rgba(148, 163, 184, 0.16)';
            ctx.fillRect(anchorX + 2, Math.min(y1, y2), bwPx, bh);
          }

          if (obj.show_poc !== false) {
            const pocPrice = lo + (pocIdx + 0.5) * step;
            const py = toY(pocPrice);
            ctx.strokeStyle = '#F5A623';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(anchorX + 2, py);
            ctx.lineTo(endX, py);
            ctx.stroke();
            ctx.font = '600 9px "JetBrains Mono", monospace';
            ctx.fillStyle = '#F5A623';
            ctx.fillText(`${obj.label || 'AVP'} POC ${formatPrice(pocPrice, priceDecimals)}`, anchorX + 6, Math.max(12, py - 4));
          }

          if (obj.show_va !== false) {
            const vah = lo + (hIdx + 1) * step;
            const val = lo + lIdx * step;
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(anchorX + 2, toY(vah));
            ctx.lineTo(endX, toY(vah));
            ctx.moveTo(anchorX + 2, toY(val));
            ctx.lineTo(endX, toY(val));
            ctx.stroke();
            ctx.setLineDash([]);
          }
          ctx.restore();
        }
      }
    } else if (obj.type === 'rr_box') {
      const x1 = Math.max(12, resolveTimeToX(obj.t_start, visible, bw, plotW * 0.48));
      const x2 = Math.min(plotW - 6, resolveTimeToX(obj.t_end, visible, bw, plotW - 10));
      const boxW = Math.max(84, x2 - x1);
      const entryY = toY(obj.entry);
      const tpY = toY(obj.tp);
      const slY = toY(obj.sl);

      const tpTop = Math.max(0, Math.min(entryY, tpY));
      const tpBot = Math.min(plotH, Math.max(entryY, tpY));
      const slTop = Math.max(0, Math.min(entryY, slY));
      const slBot = Math.min(plotH, Math.max(entryY, slY));

      ctx.save();
      // Reward (TP) shaded box
      ctx.fillStyle = 'rgba(52, 211, 153, 0.16)';
      ctx.fillRect(x1, tpTop, boxW, Math.max(2, tpBot - tpTop));
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.68)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x1, tpTop, boxW, Math.max(2, tpBot - tpTop));

      // Risk (SL) shaded box
      ctx.fillStyle = 'rgba(248, 113, 113, 0.16)';
      ctx.fillRect(x1, slTop, boxW, Math.max(2, slBot - slTop));
      ctx.strokeStyle = 'rgba(248, 113, 113, 0.68)';
      ctx.strokeRect(x1, slTop, boxW, Math.max(2, slBot - slTop));

      // Entry center line
      ctx.strokeStyle = '#F4F4F6';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x1, entryY);
      ctx.lineTo(x1 + boxW, entryY);
      ctx.stroke();

      // Badge header
      const header = `${obj.label || `${obj.side} ${obj.r_multiple}R`} · E ${formatPrice(obj.entry, priceDecimals)} · TP ${formatPrice(obj.tp, priceDecimals)} · SL ${formatPrice(obj.sl, priceDecimals)}`;
      ctx.font = '600 9px "JetBrains Mono", monospace';
      const tw = Math.min(boxW - 6, ctx.measureText(header).width + 10);
      const pillY = Math.max(4, Math.min(plotH - 18, entryY - 8));
      ctx.fillStyle = 'rgba(5, 8, 18, 0.92)';
      ctx.fillRect(x1 + 4, pillY, tw, 16);
      ctx.strokeStyle = obj.side === 'LONG' ? '#34D399' : '#F87171';
      ctx.lineWidth = 0.9;
      ctx.strokeRect(x1 + 4, pillY, tw, 16);
      ctx.fillStyle = obj.side === 'LONG' ? '#6EE7B7' : '#FCA5A5';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(header, x1 + 9, pillY + 8, boxW - 14);
      ctx.restore();
    }
  }

  // 3. Compact Top-Right Indicator Legend Strip
  if (legendItems.length > 0) {
    ctx.save();
    ctx.font = '600 9px "JetBrains Mono", monospace';
    let curY = 14;
    for (const item of legendItems.slice(0, 6)) {
      const tw = ctx.measureText(item.label).width + 18;
      const lx = Math.max(10, plotW - tw - 10);
      ctx.fillStyle = 'rgba(7, 10, 20, 0.84)';
      ctx.fillRect(lx, curY - 7, tw, 14);
      ctx.fillStyle = item.color;
      ctx.fillRect(lx + 4, curY - 3, 6, 6);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(item.label, lx + 14, curY);
      curY += 17;
    }
    ctx.restore();
  }
}
