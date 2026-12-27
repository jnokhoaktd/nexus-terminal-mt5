import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play, Sliders, TrendingUp } from 'lucide-react';
import { Glass, Stat } from '../components/Glass';
import { useCanvasLoop } from '../hooks/useCanvasLoop';
import { hubGet } from '../feeds/hub';
import { fallbackJournal } from '../lib/fallbacks';
import { clamp, fmtPrice, fmtUsd, mulberry32 } from '../lib/format';
import type { JournalResponse, JournalTrade } from '../types';

interface SimParams {
  winRateDelta: number; // percentage points, e.g. +5%
  winMulti: number; // multiplier on winner R
  riskScale: number; // position size multiplier
  horizon: number; // projected future trade count
}

interface ProjectionResult {
  realizedCurve: number[]; // length = trades.length + 1
  projectedMean: number[]; // length = horizon + 1 (starts at realized end)
  projectedUpper: number[];
  projectedLower: number[];
  projectedEnd: number;
  projectedExpectancy: number;
}

function computeProjection(journal: JournalResponse, params: SimParams): ProjectionResult {
  const start = journal.starting_balance;
  const trades = journal.trades;
  const realizedCurve = [start];
  let eq = start;
  const wins: number[] = [];
  const losses: number[] = [];
  for (const t of trades) {
    eq += t.pnl;
    realizedCurve.push(eq);
    if (t.pnl >= 0) wins.push(t.pnl);
    else losses.push(Math.abs(t.pnl));
  }

  const baseWr = trades.length ? wins.length / trades.length : 0.54;
  const simWr = clamp(baseWr + params.winRateDelta / 100, 0.08, 0.92);
  const avgWin = (wins.length ? wins.reduce((a, b) => a + b, 0) / wins.length : 165) * params.winMulti * params.riskScale;
  const avgLoss = (losses.length ? losses.reduce((a, b) => a + b, 0) / losses.length : 110) * params.riskScale;
  const expPerTrade = simWr * avgWin - (1 - simWr) * avgLoss;
  const variance = simWr * (avgWin - expPerTrade) ** 2 + (1 - simWr) * (-avgLoss - expPerTrade) ** 2;
  const sigma = Math.sqrt(Math.max(1, variance));

  // Deterministic wavy realization around the mathematical expectancy drift so slider drags feel alive
  const rng = mulberry32(42079);
  const projectedMean = [eq];
  const projectedUpper = [eq];
  const projectedLower = [eq];
  let cur = eq;
  for (let k = 1; k <= params.horizon; k++) {
    const microCycle = (rng() - 0.5) * sigma * 0.42;
    cur = eq + k * expPerTrade + microCycle;
    const band = Math.sqrt(k) * sigma * 0.85;
    projectedMean.push(cur);
    projectedUpper.push(eq + k * expPerTrade + band);
    projectedLower.push(eq + k * expPerTrade - band);
  }

  return {
    realizedCurve,
    projectedMean,
    projectedUpper,
    projectedLower,
    projectedEnd: eq + params.horizon * expPerTrade,
    projectedExpectancy: expPerTrade,
  };
}

/** 60 FPS Equity Curve Canvas: solid `So far` curve + animated marching-ants dashed `If it continues` curve. */
function EquitySimulatorCanvas({
  proj,
  replayIdx,
}: {
  proj: ProjectionResult;
  replayIdx: number;
}) {
  const projRef = useRef(proj);
  projRef.current = proj;
  const replayRef = useRef(replayIdx);
  replayRef.current = replayIdx;

  const canvasRef = useCanvasLoop((ctx, w, h, now) => {
    ctx.fillStyle = '#05070a';
    ctx.fillRect(0, 0, w, h);

    const p = projRef.current;
    const nReal = p.realizedCurve.length;
    const nProj = p.projectedMean.length - 1;
    const totalPts = nReal + nProj;
    if (totalPts < 2) return;

    const padL = 14;
    const padR = 76;
    const padT = 22;
    const padB = 24;
    const plotW = Math.max(40, w - padL - padR);
    const plotH = Math.max(40, h - padT - padB);

    let minY = Infinity;
    let maxY = -Infinity;
    for (const v of p.realizedCurve) {
      if (v < minY) minY = v;
      if (v > maxY) maxY = v;
    }
    for (let i = 0; i < p.projectedUpper.length; i++) {
      if (p.projectedLower[i] < minY) minY = p.projectedLower[i];
      if (p.projectedUpper[i] > maxY) maxY = p.projectedUpper[i];
    }
    const spanY = Math.max(100, (maxY - minY) * 1.12);
    minY -= spanY * 0.06;
    maxY = minY + spanY;

    const xOf = (idx: number) => padL + (idx / Math.max(1, totalPts - 1)) * plotW;
    const yOf = (val: number) => padT + plotH - ((val - minY) / (maxY - minY)) * plotH;

    // Grid lines
    ctx.strokeStyle = 'rgba(255,255,255,0.045)';
    ctx.lineWidth = 1;
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillStyle = '#8a93a6';
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH / 4) * i;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      const val = maxY - (i / 4) * (maxY - minY);
      ctx.fillText(fmtUsd(val, 0), padL + plotW + 8, y + 3.5);
    }

    // Divider line between "So far" and "If it continues"
    const splitX = xOf(nReal - 1);
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(splitX, padT);
    ctx.lineTo(splitX, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    // 1) Projected 1-sigma Uncertainty Cone
    const profitableProj = p.projectedEnd >= p.realizedCurve[nReal - 1];
    ctx.beginPath();
    for (let i = 0; i < p.projectedUpper.length; i++) {
      const x = xOf(nReal - 1 + i);
      const y = yOf(p.projectedUpper[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    for (let i = p.projectedLower.length - 1; i >= 0; i--) {
      ctx.lineTo(xOf(nReal - 1 + i), yOf(p.projectedLower[i]));
    }
    ctx.closePath();
    ctx.fillStyle = profitableProj ? 'rgba(46,230,166,0.09)' : 'rgba(255,77,109,0.09)';
    ctx.fill();

    // 2) Realized "So far" Solid Curve + subtle area fill
    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, 'rgba(232,235,242,0.18)');
    grad.addColorStop(1, 'rgba(232,235,242,0.0)');
    ctx.beginPath();
    for (let i = 0; i < nReal; i++) {
      const x = xOf(i);
      const y = yOf(p.realizedCurve[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.lineTo(splitX, padT + plotH);
    ctx.lineTo(xOf(0), padT + plotH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < nReal; i++) {
      const x = xOf(i);
      const y = yOf(p.realizedCurve[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#f0f3fa';
    ctx.lineWidth = 2.1;
    ctx.stroke();

    // 3) Animated Dashed "If it continues" Curve
    ctx.save();
    ctx.strokeStyle = profitableProj ? '#2ee6a6' : '#ff4d6d';
    ctx.lineWidth = 2.1;
    ctx.setLineDash([7, 5]);
    ctx.lineDashOffset = -(now * 0.028) % 24;
    ctx.beginPath();
    for (let i = 0; i < p.projectedMean.length; i++) {
      const x = xOf(nReal - 1 + i);
      const y = yOf(p.projectedMean[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();

    // Labels
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.fillStyle = '#e8ebf2';
    ctx.fillText('SO FAR (REALIZED)', padL + 8, padT + 12);
    ctx.fillStyle = profitableProj ? '#2ee6a6' : '#ff4d6d';
    ctx.fillText('IF IT CONTINUES (WHAT-IF)', Math.min(plotW - 140, splitX + 10), padT + 12);

    // 4) Trade Replay Scrubber Marker on the "So far" curve
    const rIdx = clamp(replayRef.current + 1, 0, nReal - 1);
    const rx = xOf(rIdx);
    const ry = yOf(p.realizedCurve[rIdx]);
    ctx.strokeStyle = 'rgba(245,196,107,0.45)';
    ctx.beginPath();
    ctx.moveTo(rx, padT);
    ctx.lineTo(rx, padT + plotH);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(rx, ry, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#f5c46b';
    ctx.fill();
    ctx.strokeStyle = '#040507';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  });

  return <canvas ref={canvasRef} className="h-full w-full" />;
}

function DaySparkline({ points, positive }: { points: number[]; positive: boolean }) {
  if (points.length < 2) return null;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = Math.max(1e-6, max - min);
  const d = points
    .map((v, i) => {
      const x = (i / (points.length - 1)) * 56;
      const y = 16 - ((v - min) / span) * 14;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  return (
    <svg viewBox="0 0 56 18" className="h-4 w-full overflow-visible">
      <path
        d={d}
        fill="none"
        stroke={positive ? '#2ee6a6' : '#ff4d6d'}
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function JournalWorkspace() {
  const [journal, setJournal] = useState<JournalResponse>(() => fallbackJournal(120));
  const [sim, setSim] = useState<SimParams>({
    winRateDelta: 4,
    winMulti: 1.15,
    riskScale: 1.0,
    horizon: 65,
  });
  const [replayIdx, setReplayIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [monthOffset, setMonthOffset] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void hubGet('/api/mt5/journal?days=120', () => fallbackJournal(120)).then((res) => {
      if (!cancelled) {
        setJournal(res);
        setReplayIdx(Math.max(0, res.trades.length - 1));
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!playing || !journal.trades.length) return;
    const iv = window.setInterval(() => {
      setReplayIdx((idx) => {
        if (idx + 1 >= journal.trades.length) {
          setPlaying(false);
          return idx;
        }
        return idx + 1;
      });
    }, 320);
    return () => window.clearInterval(iv);
  }, [playing, journal.trades.length]);

  const proj = useMemo(() => computeProjection(journal, sim), [journal, sim]);

  const activeTrade: JournalTrade | undefined = journal.trades[replayIdx];

  // Build Monthly PnL Calendar cells for the viewed month (anchored to latest trade's month)
  const calendarView = useMemo(() => {
    const anchorMs = journal.trades.length
      ? journal.trades[journal.trades.length - 1].close_time * 1000
      : Date.now();
    const baseDate = new Date(anchorMs);
    const target = new Date(Date.UTC(baseDate.getUTCFullYear(), baseDate.getUTCMonth() + monthOffset, 1));
    const year = target.getUTCFullYear();
    const month = target.getUTCMonth();
    const firstDow = target.getUTCDay(); // 0 = Sun
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

    const byDay = new Map<number, { pnl: number; count: number; curve: number[] }>();
    for (const t of journal.trades) {
      const d = new Date(t.close_time * 1000);
      if (d.getUTCFullYear() === year && d.getUTCMonth() === month) {
        const day = d.getUTCDate();
        let entry = byDay.get(day);
        if (!entry) {
          entry = { pnl: 0, count: 0, curve: [0] };
          byDay.set(day, entry);
        }
        entry.pnl += t.pnl;
        entry.count += 1;
        entry.curve.push(entry.pnl);
      }
    }

    const cells: Array<{ day: number | null; pnl: number; count: number; curve: number[] }> = [];
    for (let i = 0; i < firstDow; i++) cells.push({ day: null, pnl: 0, count: 0, curve: [] });
    for (let d = 1; d <= daysInMonth; d++) {
      const info = byDay.get(d);
      cells.push({
        day: d,
        pnl: info?.pnl ?? 0,
        count: info?.count ?? 0,
        curve: info?.curve ?? [],
      });
    }
    const label = target.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const monthPnl = Array.from(byDay.values()).reduce((a, b) => a + b.pnl, 0);
    return { label, cells, monthPnl };
  }, [journal.trades, monthOffset]);

  return (
    <div className="grid h-full min-h-0 grid-cols-12 gap-3">
      {/* Left + Center: Equity Simulator + Trade Replay Scrubber */}
      <div className="col-span-12 flex min-h-0 flex-col gap-3 lg:col-span-7">
        <Glass
          title={
            <>
              <TrendingUp className="h-3.5 w-3.5 text-white/70" />
              <span>What-If Equity Simulator · So Far vs If It Continues</span>
              <span className="num rounded bg-white/[0.06] px-1.5 py-0.5 text-[9px] uppercase text-white/80">
                {journal.mode}
              </span>
            </>
          }
          className="min-h-0 flex-1"
          bodyClassName="flex flex-col"
        >
          {/* Summary KPI strip */}
          <div className="grid grid-cols-2 gap-3 border-b border-white/[0.05] px-4 py-2 sm:grid-cols-5">
            <Stat
              label="Realized Net PnL"
              value={fmtUsd(journal.summary.net_pnl)}
              tone={journal.summary.net_pnl >= 0 ? 'bull' : 'bear'}
            />
            <Stat label="Win Rate" value={`${journal.summary.win_rate.toFixed(1)}%`} />
            <Stat label="Profit Factor" value={journal.summary.profit_factor.toFixed(2)} />
            <Stat label="Max Drawdown" value={fmtUsd(journal.summary.max_drawdown)} tone="bear" />
            <Stat
              label={`Projected (+${sim.horizon}T)`}
              value={fmtUsd(proj.projectedEnd, 0)}
              sub={`${proj.projectedExpectancy >= 0 ? '+' : ''}${fmtUsd(proj.projectedExpectancy, 1)}/trade`}
              tone={proj.projectedExpectancy >= 0 ? 'bull' : 'bear'}
            />
          </div>

          <div className="min-h-[200px] flex-1">
            <EquitySimulatorCanvas proj={proj} replayIdx={replayIdx} />
          </div>

          {/* Interactive What-If Parameter Sliders */}
          <div className="grid grid-cols-2 gap-3 border-t border-white/[0.06] bg-black/25 px-4 py-2.5 text-[10px] sm:grid-cols-4">
            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-haze">
                <span>WIN RATE Δ</span>
                <span className="num text-white">{sim.winRateDelta >= 0 ? '+' : ''}{sim.winRateDelta}%</span>
              </div>
              <input
                type="range"
                min={-15}
                max={20}
                step={1}
                value={sim.winRateDelta}
                onChange={(e) => setSim((s) => ({ ...s, winRateDelta: +e.target.value }))}
              />
            </label>

            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-haze">
                <span>WINNER R×</span>
                <span className="num text-white">{sim.winMulti.toFixed(2)}×</span>
              </div>
              <input
                type="range"
                min={0.65}
                max={1.75}
                step={0.05}
                value={sim.winMulti}
                onChange={(e) => setSim((s) => ({ ...s, winMulti: +e.target.value }))}
              />
            </label>

            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-haze">
                <span>RISK SIZE×</span>
                <span className="num text-white">{sim.riskScale.toFixed(2)}×</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={2.5}
                step={0.1}
                value={sim.riskScale}
                onChange={(e) => setSim((s) => ({ ...s, riskScale: +e.target.value }))}
              />
            </label>

            <label className="flex flex-col gap-1">
              <div className="flex justify-between text-haze">
                <span>HORIZON</span>
                <span className="num text-white">+{sim.horizon} TRADES</span>
              </div>
              <input
                type="range"
                min={25}
                max={150}
                step={5}
                value={sim.horizon}
                onChange={(e) => setSim((s) => ({ ...s, horizon: +e.target.value }))}
              />
            </label>
          </div>
        </Glass>

        {/* Trade Replay Scrubber */}
        <Glass
          delay={0.05}
          title={
            <>
              <Sliders className="h-3.5 w-3.5 text-amber" />
              <span>Trade Replay Scrubber</span>
            </>
          }
          right={
            <span className="num text-[10px] text-haze">
              TRADE {journal.trades.length ? replayIdx + 1 : 0} / {journal.trades.length}
            </span>
          }
          className="shrink-0"
          bodyClassName="p-3.5"
        >
          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                if (replayIdx + 1 >= journal.trades.length) setReplayIdx(0);
                setPlaying((p) => !p);
              }}
              className="btn px-2.5 py-1"
            >
              {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              <span>{playing ? 'Pause' : 'Replay'}</span>
            </button>
            <button
              onClick={() => setReplayIdx((i) => Math.max(0, i - 1))}
              className="btn px-2 py-1"
              title="Previous Trade"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <input
              aria-label="Trade Replay Scrubber"
              type="range"
              min={0}
              max={Math.max(0, journal.trades.length - 1)}
              value={replayIdx}
              onChange={(e) => {
                setPlaying(false);
                setReplayIdx(+e.target.value);
              }}
              className="flex-1 cursor-pointer"
            />
            <button
              onClick={() => setReplayIdx((i) => Math.min(journal.trades.length - 1, i + 1))}
              className="btn px-2 py-1"
              title="Next Trade"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {activeTrade && (
            <div className="mt-3 grid grid-cols-2 gap-3 rounded-xl border border-white/[0.06] bg-black/30 p-3 text-xs sm:grid-cols-5">
              <div>
                <div className="text-[9px] text-haze">TICKET / SYMBOL</div>
                <div className="num font-semibold text-white">
                  {activeTrade.symbol}{' '}
                  <span className={activeTrade.side === 'BUY' ? 'text-bull' : 'text-bear'}>
                    {activeTrade.side}
                  </span>
                </div>
                <div className="num text-[10px] text-haze">{activeTrade.volume} lot</div>
              </div>
              <div>
                <div className="text-[9px] text-haze">SETUP</div>
                <div className="font-medium text-white/90">{activeTrade.setup}</div>
                <div className="num text-[10px] text-haze">
                  {new Date(activeTrade.close_time * 1000).toISOString().slice(0, 10)}
                </div>
              </div>
              <div>
                <div className="text-[9px] text-haze">ENTRY → EXIT</div>
                <div className="num text-white/90">
                  {fmtPrice(activeTrade.open_price)} → {fmtPrice(activeTrade.close_price)}
                </div>
              </div>
              <div>
                <div className="text-[9px] text-haze">R-MULTIPLE</div>
                <div className={`num font-semibold ${activeTrade.r_multiple >= 0 ? 'text-bull' : 'text-bear'}`}>
                  {activeTrade.r_multiple >= 0 ? '+' : ''}
                  {activeTrade.r_multiple.toFixed(2)}R
                </div>
              </div>
              <div className="text-right">
                <div className="text-[9px] text-haze">REALIZED PNL</div>
                <div className={`num text-sm font-semibold ${activeTrade.pnl >= 0 ? 'text-bull' : 'text-bear'}`}>
                  {activeTrade.pnl >= 0 ? '+' : ''}
                  {fmtUsd(activeTrade.pnl)}
                </div>
              </div>
            </div>
          )}
        </Glass>
      </div>

      {/* Right Column: Monthly PnL Calendar with Intraday Sparklines */}
      <Glass
        delay={0.07}
        title={
          <>
            <span>Monthly PnL Calendar</span>
            <span
              className={`num rounded px-1.5 py-0.5 text-[10px] ${
                calendarView.monthPnl >= 0 ? 'bg-bull/15 text-bull' : 'bg-bear/15 text-bear'
              }`}
            >
              {calendarView.monthPnl >= 0 ? '+' : ''}
              {fmtUsd(calendarView.monthPnl, 0)}
            </span>
          </>
        }
        right={
          <div className="flex items-center gap-1">
            <button onClick={() => setMonthOffset((m) => m - 1)} className="btn px-1.5 py-0.5">
              <ChevronLeft className="h-3 w-3" />
            </button>
            <span className="num min-w-[104px] text-center text-[10px] text-white">
              {calendarView.label}
            </span>
            <button
              onClick={() => setMonthOffset((m) => Math.min(0, m + 1))}
              className="btn px-1.5 py-0.5"
            >
              <ChevronRight className="h-3 w-3" />
            </button>
          </div>
        }
        className="col-span-12 lg:col-span-5"
        bodyClassName="flex flex-col p-3 overflow-y-auto"
      >
        <div className="mb-1.5 grid grid-cols-7 text-center text-[9px] font-semibold uppercase tracking-wider text-haze">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
            <div key={d}>{d}</div>
          ))}
        </div>

        <div className="grid flex-1 grid-cols-7 gap-1.5">
          {calendarView.cells.map((cell, i) => {
            if (cell.day === null) {
              return <div key={`empty-${i}`} className="rounded-lg bg-white/[0.01]" />;
            }
            const active = cell.count > 0;
            const pos = cell.pnl >= 0;
            return (
              <div
                key={cell.day}
                className={`flex min-h-[64px] flex-col justify-between rounded-xl border p-1.5 transition ${
                  !active
                    ? 'border-white/[0.04] bg-white/[0.015] text-haze'
                    : pos
                      ? 'border-bull/25 bg-bull/[0.07]'
                      : 'border-bear/25 bg-bear/[0.07]'
                }`}
              >
                <div className="flex items-center justify-between text-[9px]">
                  <span className="num font-medium text-white/75">{cell.day}</span>
                  {active && <span className="num text-[8px] text-haze">{cell.count}T</span>}
                </div>

                {active && (
                  <>
                    <DaySparkline points={cell.curve} positive={pos} />
                    <div className={`num truncate text-right text-[10px] font-semibold ${pos ? 'text-bull' : 'text-bear'}`}>
                      {pos ? '+' : ''}
                      {fmtUsd(cell.pnl, 0)}
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </Glass>
    </div>
  );
}
