import { useEffect, useMemo, useRef } from 'react';
import { formatUsd } from '../../engine/format';
import { JournalTrade } from '../../engine/types';

interface Props {
  trades: JournalTrade[];
  showActual: boolean;
  showNoWorst: boolean;
  showNoMistakes: boolean;
}

const STARTING_EQUITY = 50_000;

function computeSeries(trades: JournalTrade[], projectionSteps = 10): { actual: number[]; proj: number[] } {
  const sorted = [...trades].sort((a, b) => a.openedAt - b.openedAt);
  const actual: number[] = [STARTING_EQUITY];
  let eq = STARTING_EQUITY;
  for (const t of sorted) {
    eq += t.pnl;
    actual.push(eq);
  }
  const avgPnl = sorted.length > 0 ? (eq - STARTING_EQUITY) / sorted.length : 0;
  const proj: number[] = [eq];
  let p = eq;
  for (let i = 0; i < projectionSteps; i++) {
    p += avgPnl;
    proj.push(p);
  }
  return { actual, proj };
}

export function EquityCurveCanvas({
  trades,
  showActual,
  showNoWorst,
  showNoMistakes,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const { actualSeries, noWorstSeries, noMistakeSeries, worstSetupName } = useMemo(() => {
    const setupTotals: Record<string, number> = {};
    trades.forEach((t) => {
      setupTotals[t.setup] = (setupTotals[t.setup] ?? 0) + t.pnl;
    });
    const worstEntry = Object.entries(setupTotals).sort((a, b) => a[1] - b[1])[0];
    const worstName = worstEntry ? worstEntry[0] : '';

    const filteredWorst = worstName ? trades.filter((t) => t.setup !== worstName) : trades;
    const filteredClean = trades.filter(
      (t) => t.tags.length === 0 || t.tags.every((tag) => tag === 'Clean Execution'),
    );

    return {
      actualSeries: computeSeries(trades),
      noWorstSeries: computeSeries(filteredWorst),
      noMistakeSeries: computeSeries(filteredClean),
      worstSetupName: worstName,
    };
  }, [trades]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const render = (t: number) => {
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

      const padL = 62;
      const padR = 16;
      const padT = 18;
      const padB = 26;
      const plotW = Math.max(100, w - padL - padR);
      const plotH = Math.max(80, h - padT - padB);

      const activeValues: number[] = [STARTING_EQUITY];
      if (showActual) activeValues.push(...actualSeries.actual, ...actualSeries.proj);
      if (showNoWorst) activeValues.push(...noWorstSeries.actual, ...noWorstSeries.proj);
      if (showNoMistakes) activeValues.push(...noMistakeSeries.actual, ...noMistakeSeries.proj);

      let minV = Math.min(...activeValues);
      let maxV = Math.max(...activeValues);
      const padV = Math.max(400, (maxV - minV) * 0.14);
      minV -= padV;
      maxV += padV;
      const spanV = maxV - minV || 1;

      const totalSteps = Math.max(
        actualSeries.actual.length + actualSeries.proj.length - 1,
        12,
      );
      const toX = (idx: number) => padL + (idx / (totalSteps - 1)) * plotW;
      const toY = (val: number) => padT + (1 - (val - minV) / spanV) * plotH;

      // Grid lines & Y labels
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= 4; i++) {
        const y = padT + (i / 4) * plotH;
        const val = maxV - (i / 4) * spanV;
        ctx.strokeStyle = 'rgba(255,255,255,0.05)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(w - padR, y);
        ctx.stroke();

        ctx.fillStyle = 'rgba(113,113,122,0.85)';
        ctx.fillText(`$${Math.round(val).toLocaleString()}`, padL - 8, y);
      }

      // Divider between Actual & "If it continues" Projection
      const splitIdx = actualSeries.actual.length - 1;
      const splitX = toX(splitIdx);
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(splitX, padT);
      ctx.lineTo(splitX, padT + plotH);
      ctx.stroke();
      ctx.fillStyle = 'rgba(161,161,170,0.65)';
      ctx.textAlign = 'left';
      ctx.font = '9px "JetBrains Mono", monospace';
      ctx.fillText('IF IT CONTINUES →', splitX + 6, padT + 8);
      ctx.restore();

      const dashOffset = -(t * 0.018);

      const drawCurve = (
        series: { actual: number[]; proj: number[] },
        color: string,
        fillAlpha: number,
        projOnlyDashed: boolean,
      ) => {
        if (series.actual.length < 2) return;
        // Map actual smoothly onto [0..splitIdx]
        const mapActX = (i: number) =>
          padL + ((i / (series.actual.length - 1)) * splitIdx / (totalSteps - 1)) * plotW;

        ctx.save();
        if (fillAlpha > 0) {
          const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
          grad.addColorStop(0, `rgba(244,244,246,${fillAlpha})`);
          grad.addColorStop(1, 'rgba(244,244,246,0)');
          ctx.beginPath();
          series.actual.forEach((v, i) => {
            const x = mapActX(i);
            const y = toY(v);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          });
          ctx.lineTo(mapActX(series.actual.length - 1), padT + plotH);
          ctx.lineTo(padL, padT + plotH);
          ctx.closePath();
          ctx.fillStyle = grad;
          ctx.fill();
        }

        // Historical segment
        ctx.strokeStyle = color;
        ctx.lineWidth = projOnlyDashed ? 2 : 1.5;
        if (!projOnlyDashed) ctx.setLineDash([4, 3]);
        ctx.beginPath();
        series.actual.forEach((v, i) => {
          const x = mapActX(i);
          const y = toY(v);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();

        // Animated dashed forward projection
        ctx.setLineDash([5, 5]);
        ctx.lineDashOffset = dashOffset;
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        series.proj.forEach((v, i) => {
          const x = toX(splitIdx + i);
          const y = toY(v);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.restore();

        // End node dot
        const lastP = series.proj[series.proj.length - 1];
        const ex = toX(splitIdx + series.proj.length - 1);
        const ey = toY(lastP);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(ex, ey, 3.2, 0, Math.PI * 2);
        ctx.fill();
      };

      if (showNoMistakes) drawCurve(noMistakeSeries, '#34D399', 0, false);
      if (showNoWorst) drawCurve(noWorstSeries, '#F5A623', 0, false);
      if (showActual) drawCurve(actualSeries, '#F4F4F6', 0.14, true);

      // X-axis labels
      ctx.fillStyle = 'rgba(113,113,122,0.75)';
      ctx.textAlign = 'left';
      ctx.fillText('Start', padL, h - 8);
      ctx.textAlign = 'center';
      ctx.fillText('Current', splitX, h - 8);
      ctx.textAlign = 'right';
      ctx.fillText('+10 trades', w - padR, h - 8);

      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(rafId);
  }, [actualSeries, noWorstSeries, noMistakeSeries, showActual, showNoWorst, showNoMistakes]);

  const actualEnd = actualSeries.actual[actualSeries.actual.length - 1] ?? STARTING_EQUITY;
  const noWorstDiff =
    (noWorstSeries.actual[noWorstSeries.actual.length - 1] ?? STARTING_EQUITY) - actualEnd;
  const noMistakeDiff =
    (noMistakeSeries.actual[noMistakeSeries.actual.length - 1] ?? STARTING_EQUITY) - actualEnd;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex-1 min-h-[160px] relative">
        <canvas ref={canvasRef} className="w-full h-full block" />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-4 text-[10px] font-mono text-[#A1A1AA]">
        <span>
          Your account:{' '}
          <span className="text-[#F4F4F6]">{formatUsd(actualEnd)}</span>
        </span>
        {worstSetupName && (
          <span>
            Excl. <span className="text-[#F5A623]">{worstSetupName}</span>:{' '}
            <span className="text-[#F5A623]">{formatUsd(noWorstDiff, true)}</span>
          </span>
        )}
        <span>
          Clean execution only:{' '}
          <span className="text-[#34D399]">{formatUsd(noMistakeDiff, true)}</span>
        </span>
      </div>
    </div>
  );
}
