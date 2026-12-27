import { useEffect, useMemo, useRef, useState } from 'react';
import { formatUsd } from '../../engine/format';
import { JournalTrade } from '../../engine/types';

interface Props {
  trades: JournalTrade[];
  showActual: boolean;
  showNoWorst: boolean;
  showNoMistakes: boolean;
  showMonteCarlo?: boolean;
}

const STARTING_EQUITY = 50_000;
const MC_PATHS = 1000;
const MC_HORIZON = 30;
const TARGET_GAIN_PCT = 0.10; // +10% target
const MAX_DD_LIMIT_PCT = 0.06; // -6% prop-firm max DD

function computeSeries(trades: JournalTrade[], projectionSteps = 12): { actual: number[]; proj: number[] } {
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

interface MonteCarloSummary {
  p10: number[];
  p25: number[];
  p50: number[];
  p75: number[];
  p90: number[];
  samplePaths: number[][];
  probHitTarget: number;
  probHitMaxDD: number;
}

// Deterministic fast PRNG (Mulberry32) so 1,000-path simulation is reproducible & instant
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function runMonteCarlo(trades: JournalTrade[], startEq: number): MonteCarloSummary {
  const pnls = trades.map((t) => t.pnl);
  if (pnls.length === 0) {
    const flat = Array.from({ length: MC_HORIZON + 1 }, () => startEq);
    return {
      p10: flat,
      p25: flat,
      p50: flat,
      p75: flat,
      p90: flat,
      samplePaths: [],
      probHitTarget: 0,
      probHitMaxDD: 0,
    };
  }

  const rng = mulberry32(20261227 + pnls.length * 17);
  const perStep: number[][] = Array.from({ length: MC_HORIZON + 1 }, () => new Array<number>(MC_PATHS));
  const samplePaths: number[][] = [];
  let targetHits = 0;
  let ddHits = 0;
  const targetEq = startEq * (1 + TARGET_GAIN_PCT);

  for (let p = 0; p < MC_PATHS; p++) {
    let eq = startEq;
    let peak = startEq;
    let hitTarget = false;
    let hitDD = false;
    const capture = p < 28;
    const path = capture ? [eq] : null;
    perStep[0][p] = eq;

    for (let step = 1; step <= MC_HORIZON; step++) {
      const sample = pnls[Math.floor(rng() * pnls.length)];
      eq += sample;
      if (eq > peak) peak = eq;
      if (eq >= targetEq) hitTarget = true;
      if ((peak - eq) / Math.max(1, peak) >= MAX_DD_LIMIT_PCT) hitDD = true;
      perStep[step][p] = eq;
      if (path) path.push(eq);
    }

    if (hitTarget) targetHits++;
    if (hitDD) ddHits++;
    if (path) samplePaths.push(path);
  }

  const q = (sorted: number[], frac: number) =>
    sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * frac)))];

  const p10: number[] = [];
  const p25: number[] = [];
  const p50: number[] = [];
  const p75: number[] = [];
  const p90: number[] = [];

  for (let step = 0; step <= MC_HORIZON; step++) {
    const arr = perStep[step].sort((a, b) => a - b);
    p10.push(q(arr, 0.1));
    p25.push(q(arr, 0.25));
    p50.push(q(arr, 0.5));
    p75.push(q(arr, 0.75));
    p90.push(q(arr, 0.9));
  }

  return {
    p10,
    p25,
    p50,
    p75,
    p90,
    samplePaths,
    probHitTarget: (targetHits / MC_PATHS) * 100,
    probHitMaxDD: (ddHits / MC_PATHS) * 100,
  };
}

export function EquityCurveCanvas({
  trades,
  showActual,
  showNoWorst,
  showNoMistakes,
  showMonteCarlo = true,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [mcEnabled, setMcEnabled] = useState(showMonteCarlo);

  const { actualSeries, noWorstSeries, noMistakeSeries, worstSetupName, mc } = useMemo(() => {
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

    const actual = computeSeries(trades, MC_HORIZON);
    const curEq = actual.actual[actual.actual.length - 1] ?? STARTING_EQUITY;

    return {
      actualSeries: actual,
      noWorstSeries: computeSeries(filteredWorst, MC_HORIZON),
      noMistakeSeries: computeSeries(filteredClean, MC_HORIZON),
      worstSetupName: worstName,
      mc: runMonteCarlo(trades, curEq),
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
      const padB = 24;
      const plotW = Math.max(100, w - padL - padR);
      const plotH = Math.max(80, h - padT - padB);

      const activeValues: number[] = [STARTING_EQUITY];
      if (showActual) activeValues.push(...actualSeries.actual, ...actualSeries.proj);
      if (showNoWorst) activeValues.push(...noWorstSeries.actual, ...noWorstSeries.proj);
      if (showNoMistakes) activeValues.push(...noMistakeSeries.actual, ...noMistakeSeries.proj);
      if (mcEnabled) activeValues.push(...mc.p10, ...mc.p90);

      let minV = Math.min(...activeValues);
      let maxV = Math.max(...activeValues);
      const padV = Math.max(400, (maxV - minV) * 0.12);
      minV -= padV;
      maxV += padV;
      const spanV = maxV - minV || 1;

      const splitIdx = Math.max(1, actualSeries.actual.length - 1);
      const totalSteps = splitIdx + MC_HORIZON + 1;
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

        ctx.fillStyle = 'rgba(148,163,184,0.8)';
        ctx.fillText(`$${Math.round(val).toLocaleString()}`, padL - 8, y);
      }

      // Divider between Actual & 1,000-Path Monte Carlo Projection
      const splitX = toX(splitIdx);
      ctx.save();
      ctx.strokeStyle = 'rgba(56,189,248,0.28)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(splitX, padT);
      ctx.lineTo(splitX, padT + plotH);
      ctx.stroke();
      ctx.fillStyle = 'rgba(125,211,252,0.85)';
      ctx.textAlign = 'left';
      ctx.font = '9px "JetBrains Mono", monospace';
      ctx.fillText(mcEnabled ? '1,000-PATH MONTE CARLO FAN →' : 'IF IT CONTINUES →', splitX + 6, padT + 8);
      ctx.restore();

      // 1,000-Path Monte Carlo Fan Bands + Sample Stochastic Paths
      if (mcEnabled && mc.p90.length > 1) {
        const fillBand = (upper: number[], lower: number[], fillStyle: string) => {
          ctx.beginPath();
          upper.forEach((v, i) => {
            const x = toX(splitIdx + i);
            const y = toY(v);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          });
          for (let i = lower.length - 1; i >= 0; i--) {
            ctx.lineTo(toX(splitIdx + i), toY(lower[i]));
          }
          ctx.closePath();
          ctx.fillStyle = fillStyle;
          ctx.fill();
        };

        fillBand(mc.p90, mc.p10, 'rgba(34, 211, 238, 0.08)');
        fillBand(mc.p75, mc.p25, 'rgba(34, 211, 238, 0.14)');

        // Faint individual simulated paths
        ctx.strokeStyle = 'rgba(125, 211, 252, 0.13)';
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        for (const path of mc.samplePaths) {
          for (let i = 0; i < path.length; i++) {
            const x = toX(splitIdx + i);
            const y = toY(path[i]);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
        }
        ctx.stroke();

        // Glowing P50 Median Monte Carlo curve
        ctx.save();
        ctx.shadowColor = '#22d3ee';
        ctx.shadowBlur = 10;
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 2;
        ctx.beginPath();
        mc.p50.forEach((v, i) => {
          const x = toX(splitIdx + i);
          const y = toY(v);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.restore();
      }

      const dashOffset = -(t * 0.018);

      const drawCurve = (
        series: { actual: number[]; proj: number[] },
        color: string,
        fillAlpha: number,
        projOnlyDashed: boolean,
      ) => {
        if (series.actual.length < 2) return;
        const mapActX = (i: number) =>
          padL + (((i / (series.actual.length - 1)) * splitIdx) / (totalSteps - 1)) * plotW;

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
      ctx.fillStyle = 'rgba(148,163,184,0.75)';
      ctx.textAlign = 'left';
      ctx.fillText('Start', padL, h - 8);
      ctx.textAlign = 'center';
      ctx.fillText('Now', splitX, h - 8);
      ctx.textAlign = 'right';
      ctx.fillText(`+${MC_HORIZON} trades`, w - padR, h - 8);

      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(rafId);
  }, [actualSeries, noWorstSeries, noMistakeSeries, mc, mcEnabled, showActual, showNoWorst, showNoMistakes]);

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
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-[#A1A1AA]">
        <div className="flex flex-wrap items-center gap-3">
          <span>
            Account: <span className="text-[#F4F4F6]">{formatUsd(actualEnd)}</span>
          </span>
          {worstSetupName && (
            <span>
              No {worstSetupName}: <span className="text-[#F5A623]">{formatUsd(noWorstDiff, true)}</span>
            </span>
          )}
          <span>
            Clean: <span className="text-[#34D399]">{formatUsd(noMistakeDiff, true)}</span>
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span className="px-2 py-0.5 rounded-full bg-[#22d3ee]/15 border border-[#22d3ee]/35 text-[#67e8f9]">
            P(+10% Target): {mc.probHitTarget.toFixed(1)}%
          </span>
          <span className="px-2 py-0.5 rounded-full bg-[#F87171]/15 border border-[#F87171]/35 text-[#FCA5A5]">
            P(-6% MaxDD): {mc.probHitMaxDD.toFixed(1)}%
          </span>
          <button
            type="button"
            onClick={() => setMcEnabled((v) => !v)}
            className={`px-2 py-0.5 rounded-full border transition-colors ${
              mcEnabled
                ? 'border-[#22d3ee]/50 bg-[#22d3ee]/15 text-[#67e8f9]'
                : 'border-white/10 text-[#71717A]'
            }`}
          >
            MC 1000
          </button>
        </div>
      </div>
    </div>
  );
}
