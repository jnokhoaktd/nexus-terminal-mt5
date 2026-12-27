import { Activity, AlertTriangle, CheckCircle2, Play, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchSignalLab,
  SignalLabPayload,
  SignalLabSignal,
  SignalLabSlice,
} from '../../engine/backendFeed';
import { useTerminalStore } from '../../store/useTerminalStore';

type DemoSourceMode = 'live' | 'mean_reversion' | 'random_walk';
type ViewSliceMode = 'oos' | 'is' | 'compare';

const LAB_SYMBOLS = ['XAUUSD', 'BTCUSDT', 'US100', 'EURUSD', 'ETHUSDT'];
const LAB_TFS = ['M5', 'M15', 'H1'];
const LAB_HORIZONS = ['30m', '1h', '2h', '4h'];

function fmtPct(v: number, digits = 1): string {
  return Number.isFinite(v) ? `${(v * 100).toFixed(digits)}%` : '--';
}

function fmtBps(v: number): string {
  if (!Number.isFinite(v)) return '--';
  return `${v > 0 ? '+' : ''}${v.toFixed(2)} bp`;
}

function fmtQ(v: number): string {
  if (!Number.isFinite(v)) return '--';
  return v < 0.001 ? '<0.001' : v.toFixed(3);
}

function computeSharedYBounds(slices: Array<SignalLabSlice | undefined>): { minY: number; maxY: number } {
  let minY = -1.5;
  let maxY = 1.5;
  let found = false;
  for (const sl of slices) {
    if (!sl) continue;
    for (const grp of [sl.correct_paths || [], sl.wrong_paths || []]) {
      for (let i = 0; i < grp.length; i++) {
        const p = grp[i];
        for (let k = 0; k < p.length; k++) {
          const v = p[k];
          if (!found) {
            minY = v;
            maxY = v;
            found = true;
          } else {
            if (v < minY) minY = v;
            if (v > maxY) maxY = v;
          }
        }
      }
    }
  }
  const absMax = Math.max(1.5, Math.abs(minY), Math.abs(maxY));
  const padded = Math.min(8.0, absMax * 1.08);
  return { minY: -padded, maxY: padded };
}

function drawFanPanel(
  ctx: CanvasRenderingContext2D,
  box: { x: number; y: number; w: number; h: number },
  slice: SignalLabSlice | undefined,
  title: string,
  yBounds: { minY: number; maxY: number },
  horizonBars: Record<string, number>,
  barMinutes: number,
  hoverRatio: number | null,
) {
  const { x, y, w, h } = box;
  const padL = 46;
  const padR = 14;
  const padT = 26;
  const padB = 26;
  const pw = Math.max(10, w - padL - padR);
  const ph = Math.max(10, h - padT - padB);
  const px0 = x + padL;
  const py0 = y + padT;

  const bgGrad = ctx.createRadialGradient(
    px0 + pw * 0.45,
    py0 + ph * 0.45,
    10,
    px0 + pw * 0.5,
    py0 + ph * 0.5,
    Math.max(pw, ph) * 0.85,
  );
  bgGrad.addColorStop(0, 'rgba(13, 20, 42, 0.72)');
  bgGrad.addColorStop(0.65, 'rgba(7, 10, 22, 0.68)');
  bgGrad.addColorStop(1, 'rgba(4, 6, 14, 0.78)');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(x, y, w, h);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

  const correctPaths = slice?.correct_paths ?? [];
  const wrongPaths = slice?.wrong_paths ?? [];
  const samplePath = correctPaths[0] || wrongPaths[0] || slice?.median_all_path || [];
  const pathLen = Math.max(2, samplePath.length);
  const maxStep = pathLen - 1;

  const toX = (step: number) => px0 + (step / maxStep) * pw;
  const toY = (val: number) => {
    const clamped = Math.max(yBounds.minY, Math.min(yBounds.maxY, val));
    const norm = (clamped - yBounds.minY) / (yBounds.maxY - yBounds.minY);
    return py0 + (1 - norm) * ph;
  };

  // Horizontal ATR sigma grid
  ctx.font = '10px "JetBrains Mono", monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const yTicks = 5;
  for (let i = 0; i < yTicks; i++) {
    const val = yBounds.minY + (i / (yTicks - 1)) * (yBounds.maxY - yBounds.minY);
    const gy = toY(val);
    const isZero = Math.abs(val) < 1e-6;
    ctx.strokeStyle = isZero ? 'rgba(244, 244, 246, 0.35)' : 'rgba(148, 163, 184, 0.09)';
    ctx.setLineDash(isZero ? [5, 4] : []);
    ctx.beginPath();
    ctx.moveTo(px0, gy);
    ctx.lineTo(px0 + pw, gy);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = isZero ? '#F4F4F6' : '#71717A';
    ctx.fillText(`${val >= 0 ? '+' : ''}${val.toFixed(1)}σ`, px0 - 6, gy);
  }

  // Vertical horizon guides
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const [lbl, bars] of Object.entries(horizonBars)) {
    if (bars < 0 || bars > maxStep) continue;
    const gx = toX(bars);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(gx, py0);
    ctx.lineTo(gx, py0 + ph);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#A1A1AA';
    ctx.fillText(lbl, gx, py0 + ph + 6);
  }

  const strokeBundle = (paths: number[][], strokeStyle: string, lineWidth: number) => {
    if (!paths.length) return;
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      if (!p || p.length < 2) continue;
      ctx.moveTo(toX(0), toY(p[0]));
      for (let k = 1; k < p.length; k++) {
        ctx.lineTo(toX(k), toY(p[k]));
      }
    }
    ctx.stroke();
  };

  const total = correctPaths.length + wrongPaths.length;
  const wrongAlpha = Math.max(0.11, Math.min(0.36, 26 / Math.max(40, total)));
  const corrAlpha = Math.max(0.14, Math.min(0.45, 34 / Math.max(40, total)));

  // 1) Losing spaghetti paths (vivid coral)
  strokeBundle(wrongPaths, `rgba(251, 113, 133, ${wrongAlpha.toFixed(3)})`, 0.95);
  // 2) Winning spaghetti paths (luminous electric cyan)
  strokeBundle(correctPaths, `rgba(34, 211, 238, ${corrAlpha.toFixed(3)})`, 1.0);

  const strokeMedian = (med: number[] | undefined, color: string, width: number, glow: boolean) => {
    if (!med || med.length < 2) return;
    ctx.save();
    if (glow) {
      ctx.shadowColor = color;
      ctx.shadowBlur = 12;
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(toX(0), toY(med[0]));
    for (let k = 1; k < med.length; k++) {
      ctx.lineTo(toX(k), toY(med[k]));
    }
    ctx.stroke();
    ctx.restore();
  };

  if (slice) {
    strokeMedian(slice.median_wrong_path, '#FB7185', 2.0, true);
    strokeMedian(slice.median_correct_path, '#22D3EE', 2.4, true);
    strokeMedian(slice.median_all_path, '#F5A623', 1.9, true);
  }

  // Glowing Entry Singularity Node at t=0, y=0σ
  const ex0 = toX(0);
  const ey0 = toY(0);
  ctx.save();
  const entryGlow = ctx.createRadialGradient(ex0, ey0, 0, ex0, ey0, 14);
  entryGlow.addColorStop(0, 'rgba(244, 244, 246, 0.95)');
  entryGlow.addColorStop(0.35, 'rgba(34, 211, 238, 0.7)');
  entryGlow.addColorStop(1, 'rgba(34, 211, 238, 0)');
  ctx.fillStyle = entryGlow;
  ctx.beginPath();
  ctx.arc(ex0, ey0, 14, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(ex0, ey0, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Panel header overlay
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#F4F4F6';
  ctx.font = '600 10px "JetBrains Mono", monospace';
  ctx.fillText(title, px0, y + 8);

  if (slice) {
    ctx.textAlign = 'right';
    ctx.fillStyle = '#A1A1AA';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.fillText(
      `n=${slice.event_count} · Hit ${fmtPct(slice.hit_rate)} · Net ${fmtBps(slice.net_expectancy_bps)}`,
      px0 + pw,
      y + 8,
    );
  }

  // Interactive hover crosshair
  if (hoverRatio !== null && hoverRatio >= 0 && hoverRatio <= 1 && slice) {
    const step = Math.round(hoverRatio * maxStep);
    const hx = toX(step);
    ctx.strokeStyle = 'rgba(245, 166, 35, 0.55)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(hx, py0);
    ctx.lineTo(hx, py0 + ph);
    ctx.stroke();
    ctx.setLineDash([]);

    const winVal = slice.median_correct_path?.[step];
    const allVal = slice.median_all_path?.[step];
    const lossVal = slice.median_wrong_path?.[step];
    const mins = step * barMinutes;

    const tipW = 152;
    const tipH = 54;
    const tx = hx + 10 + tipW > px0 + pw ? hx - tipW - 10 : hx + 10;
    const ty = py0 + 8;

    ctx.fillStyle = 'rgba(8, 10, 16, 0.92)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(tx, ty, tipW, tipH, 8);
    ctx.fill();
    ctx.stroke();

    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#A1A1AA';
    ctx.fillText(`t+${step}b (${mins}m)`, tx + 8, ty + 6);
    ctx.fillStyle = '#34D399';
    ctx.fillText(`WIN  ${Number.isFinite(winVal) ? `${winVal >= 0 ? '+' : ''}${winVal.toFixed(2)}σ` : '--'}`, tx + 8, ty + 20);
    ctx.fillStyle = '#F5A623';
    ctx.fillText(`ALL  ${Number.isFinite(allVal) ? `${allVal >= 0 ? '+' : ''}${allVal.toFixed(2)}σ` : '--'}`, tx + 82, ty + 20);
    ctx.fillStyle = '#F87171';
    ctx.fillText(`LOSS ${Number.isFinite(lossVal) ? `${lossVal >= 0 ? '+' : ''}${lossVal.toFixed(2)}σ` : '--'}`, tx + 8, ty + 34);
  }
}

export function SignalLabPanel() {
  const activeSymbol = useTerminalStore((s) => s.activeSymbol);
  const mt5Connected = useTerminalStore((s) => s.health.mt5.status === 'CONNECTED');

  const [symbol, setSymbol] = useState<string>(() =>
    LAB_SYMBOLS.includes(activeSymbol) ? activeSymbol : 'XAUUSD',
  );
  const [tf, setTf] = useState<string>('M15');
  const [horizon, setHorizon] = useState<string>('1h');
  const [sourceMode, setSourceMode] = useState<DemoSourceMode>(() =>
    mt5Connected ? 'live' : 'mean_reversion',
  );
  const [viewMode, setViewMode] = useState<ViewSliceMode>('oos');
  const [payload, setPayload] = useState<SignalLabPayload | null>(null);
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const runAudit = useCallback(
    async (override?: {
      symbol?: string;
      tf?: string;
      horizon?: string;
      sourceMode?: DemoSourceMode;
    }) => {
      const sym = override?.symbol ?? symbol;
      const timeframe = override?.tf ?? tf;
      const hor = override?.horizon ?? horizon;
      const mode = override?.sourceMode ?? sourceMode;
      setLoading(true);
      setError(null);
      try {
        const data = await fetchSignalLab({
          symbol: sym,
          tf: timeframe,
          horizon: hor,
          bars: 1500,
          demoMode: mode,
        });
        setPayload(data);
        setSelectedName((prev) =>
          prev && data.signals.some((s) => s.name === prev)
            ? prev
            : data.signals[0]?.name ?? null,
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to run Signal Lab audit');
      } finally {
        setLoading(false);
      }
    },
    [symbol, tf, horizon, sourceMode],
  );

  useEffect(() => {
    void runAudit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedSignal: SignalLabSignal | null = useMemo(() => {
    if (!payload?.signals?.length) return null;
    return payload.signals.find((s) => s.name === selectedName) ?? payload.signals[0];
  }, [payload, selectedName]);

  // Render HiDPI Spaghetti Fan Chart
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(10, Math.floor(rect.width));
      const h = Math.max(10, Math.floor(rect.height));
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      if (!selectedSignal || !payload) {
        ctx.fillStyle = '#05060b';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#71717A';
        ctx.font = '11px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          loading
            ? 'Running 1,000-permutation Purged Event-Study...'
            : error || 'Click Run Audit to render trajectory spaghetti fan',
          w / 2,
          h / 2,
        );
        return;
      }

      const hb = payload.horizon_bars || {};
      const bm = payload.bar_minutes || 15;

      if (viewMode === 'compare') {
        const gap = 8;
        const halfW = Math.floor((w - gap) / 2);
        const bounds = computeSharedYBounds([selectedSignal.in_sample, selectedSignal.out_of_sample]);
        drawFanPanel(
          ctx,
          { x: 0, y: 0, w: halfW, h },
          selectedSignal.in_sample,
          'IN-SAMPLE (60%)',
          bounds,
          hb,
          bm,
          hoverRatio,
        );
        drawFanPanel(
          ctx,
          { x: halfW + gap, y: 0, w: w - halfW - gap, h },
          selectedSignal.out_of_sample,
          'OUT-OF-SAMPLE (40% PURGED)',
          bounds,
          hb,
          bm,
          hoverRatio,
        );
      } else {
        const slice = viewMode === 'is' ? selectedSignal.in_sample : selectedSignal.out_of_sample;
        const label = viewMode === 'is' ? 'IN-SAMPLE (60%)' : 'OUT-OF-SAMPLE (40% PURGED)';
        const bounds = computeSharedYBounds([slice]);
        drawFanPanel(ctx, { x: 0, y: 0, w, h }, slice, label, bounds, hb, bm, hoverRatio);
      }
    };

    render();
    const ro = new ResizeObserver(render);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, [payload, selectedSignal, viewMode, hoverRatio, loading, error]);

  return (
    <div className="w-full h-full flex flex-col gap-3 overflow-hidden">
      {/* Control Strip */}
      <div className="glass-panel rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#F4F4F6]">
            <Activity className="w-3.5 h-3.5 text-[#F5A623]" />
            <span>Anti-Overfitting Signal Lab</span>
          </div>

          <select
            aria-label="Signal Lab Symbol"
            value={symbol}
            onChange={(e) => {
              setSymbol(e.target.value);
              void runAudit({ symbol: e.target.value });
            }}
            className="h-7 px-2.5 rounded-full bg-white/[0.05] border border-white/[0.1] text-[11px] font-mono text-[#F4F4F6] focus:outline-none"
          >
            {LAB_SYMBOLS.map((s) => (
              <option key={s} value={s} className="bg-[#090a0f]">
                {s}
              </option>
            ))}
          </select>

          <select
            aria-label="Signal Lab Timeframe"
            value={tf}
            onChange={(e) => {
              setTf(e.target.value);
              void runAudit({ tf: e.target.value });
            }}
            className="h-7 px-2.5 rounded-full bg-white/[0.05] border border-white/[0.1] text-[11px] font-mono text-[#F4F4F6] focus:outline-none"
          >
            {LAB_TFS.map((t) => (
              <option key={t} value={t} className="bg-[#090a0f]">
                {t}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-0.5 p-0.5 rounded-full bg-white/[0.04] border border-white/[0.08]">
            {LAB_HORIZONS.map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => {
                  setHorizon(h);
                  void runAudit({ horizon: h });
                }}
                className={`px-2 py-0.5 rounded-full text-[10px] font-mono transition-colors ${
                  horizon === h ? 'bg-[#F4F4F6] text-[#050608]' : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                {h}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-0.5 p-0.5 rounded-full bg-white/[0.04] border border-white/[0.08]">
            {(
              [
                { id: 'live', label: 'Live MT5' },
                { id: 'mean_reversion', label: 'Demo Edge' },
                { id: 'random_walk', label: 'Random Walk' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  setSourceMode(m.id);
                  void runAudit({ sourceMode: m.id });
                }}
                className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono transition-colors ${
                  sourceMode === m.id
                    ? 'bg-[#F5A623] text-[#050608] font-medium'
                    : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void runAudit()}
            disabled={loading}
            className="h-7 px-3 rounded-full bg-[#F4F4F6] text-[#050608] text-[10px] font-mono font-semibold uppercase tracking-wider flex items-center gap-1.5 hover:bg-white transition-colors disabled:opacity-50"
          >
            <Play className="w-3 h-3" />
            {loading ? 'Auditing...' : 'Run Audit'}
          </button>
        </div>
      </div>

      {error && (
        <div className="glass-panel rounded-xl px-3.5 py-2 border border-[#F5A623]/30 bg-[#F5A623]/[0.07] flex items-center justify-between gap-2 text-xs text-[#F5A623] shrink-0">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          {sourceMode === 'live' && (
            <button
              type="button"
              onClick={() => {
                setSourceMode('mean_reversion');
                void runAudit({ sourceMode: 'mean_reversion' });
              }}
              className="px-2.5 py-1 rounded-full bg-[#F5A623] text-[#050608] text-[10px] font-mono font-semibold whitespace-nowrap"
            >
              Switch to Demo Edge
            </button>
          )}
        </div>
      )}

      {/* Main Split: 8 Canonical Signals Table + Spaghetti Trajectory Fan & Audit */}
      <div className="flex-1 min-h-0 grid grid-cols-1 xl:grid-cols-[400px_1fr] gap-3 overflow-hidden">
        {/* Left: 8 Signals Leaderboard */}
        <section className="glass-panel rounded-2xl p-3.5 flex flex-col min-h-0 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-1.5 mb-2.5 shrink-0">
            <span className="text-xs font-medium text-[#F4F4F6]">8 Canonical Signals Gate</span>
            {payload && (
              <div className="flex items-center gap-1 text-[9px] font-mono">
                <span className="px-1.5 py-0.5 rounded bg-[#34D399]/15 text-[#34D399]">
                  PASS {payload.summary.approved_count}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-[#F87171]/15 text-[#F87171]">
                  REJECT {payload.summary.rejected_count}
                </span>
              </div>
            )}
          </div>

          {payload && (
            <div className="flex flex-wrap items-center gap-1.5 mb-2.5 text-[9px] font-mono text-[#A1A1AA] shrink-0">
              <span className="px-2 py-0.5 rounded-full bg-white/[0.04] border border-white/[0.07]">
                {payload.data_source}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-white/[0.04] border border-white/[0.07]">
                COST {payload.costs.round_trip_cost_bps}bp RT
              </span>
              <span className="px-2 py-0.5 rounded-full bg-white/[0.04] border border-white/[0.07]">
                {payload.validation.n_permutations} PERM
              </span>
            </div>
          )}

          <div className="flex-1 overflow-y-auto pr-1">
            <table className="w-full text-left border-collapse text-[11px]">
              <thead className="sticky top-0 bg-[#0b0c11]/95">
                <tr className="text-[9px] uppercase tracking-wider text-[#71717A] border-b border-white/[0.06]">
                  <th className="py-1.5 font-medium">Signal</th>
                  <th className="py-1.5 font-medium text-right">Hit</th>
                  <th className="py-1.5 font-medium text-right">BH q</th>
                  <th className="py-1.5 font-medium text-right">Net</th>
                  <th className="py-1.5 font-medium text-center">Gate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.04]">
                {(payload?.signals ?? []).map((sig) => {
                  const active = selectedSignal?.name === sig.name;
                  return (
                    <tr
                      key={sig.name}
                      onClick={() => setSelectedName(sig.name)}
                      className={`cursor-pointer transition-colors ${
                        active ? 'bg-white/[0.09]' : 'hover:bg-white/[0.04]'
                      }`}
                    >
                      <td className="py-2 pr-1">
                        <div className="font-medium text-[#F4F4F6] text-[11px]">{sig.name}</div>
                        <div className="text-[9px] font-mono text-[#71717A]">
                          {sig.oos_event_count} OOS / {sig.is_event_count} IS
                        </div>
                      </td>
                      <td className="py-2 text-right mono-num text-[#D4D4D8]">
                        {fmtPct(sig.oos_hit_rate)}
                      </td>
                      <td
                        className={`py-2 text-right mono-num ${
                          sig.q_value < 0.05 ? 'text-[#34D399]' : 'text-[#71717A]'
                        }`}
                      >
                        {fmtQ(sig.q_value)}
                      </td>
                      <td
                        className={`py-2 text-right mono-num ${
                          sig.net_expectancy_bps > 0 ? 'text-[#34D399]' : 'text-[#F87171]'
                        }`}
                      >
                        {fmtBps(sig.net_expectancy_bps)}
                      </td>
                      <td className="py-2 text-center">
                        <span
                          className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-mono uppercase ${
                            sig.passed
                              ? 'bg-[#34D399]/15 text-[#34D399] border border-[#34D399]/30'
                              : 'bg-[#F87171]/15 text-[#F87171] border border-[#F87171]/30'
                          }`}
                        >
                          {sig.passed ? 'PASS' : 'REJECT'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Right: Spaghetti Trajectory Fan Chart + Statistical Audit */}
        <div className="flex flex-col gap-3 min-h-0 overflow-hidden">
          <section className="glass-panel rounded-2xl p-3.5 flex flex-col flex-[1.35] min-h-[220px] overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2 shrink-0">
              <div>
                <h3 className="text-xs font-medium text-[#F4F4F6]">
                  {selectedSignal
                    ? `${selectedSignal.name} · Trajectory Spaghetti Fan`
                    : 'Trajectory Spaghetti Fan'}
                </h3>
                <div className="flex items-center gap-3 text-[10px] font-mono text-[#71717A] mt-0.5">
                  <span className="flex items-center gap-1">
                    <span className="w-2 h-0.5 bg-[#34D399] inline-block" /> Win Median
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="w-2 h-0.5 bg-[#F5A623] inline-block" /> All Median
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="w-2 h-0.5 bg-[#F87171] inline-block" /> Loss Median
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1 p-0.5 rounded-full bg-white/[0.04] border border-white/[0.08]">
                {(
                  [
                    { id: 'oos', label: 'OOS' },
                    { id: 'is', label: 'IS' },
                    { id: 'compare', label: 'IS vs OOS' },
                  ] as const
                ).map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => setViewMode(v.id)}
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono transition-colors ${
                      viewMode === v.id
                        ? 'bg-[#F4F4F6] text-[#050608]'
                        : 'text-[#A1A1AA] hover:text-white'
                    }`}
                  >
                    {v.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 min-h-0 relative rounded-xl overflow-hidden">
              <canvas
                ref={canvasRef}
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
                  if (viewMode === 'compare') {
                    const local = relX < 0.5 ? relX * 2 : (relX - 0.5) * 2;
                    setHoverRatio(Math.max(0, Math.min(1, (local - 0.08) / 0.88)));
                  } else {
                    setHoverRatio(Math.max(0, Math.min(1, (relX - 0.06) / 0.91)));
                  }
                }}
                onMouseLeave={() => setHoverRatio(null)}
                className="w-full h-full block cursor-crosshair"
              />
            </div>
          </section>

          {/* Bottom Statistical Audit & Regime Stability */}
          {selectedSignal && (
            <section className="glass-panel rounded-2xl p-3.5 flex flex-col gap-2.5 shrink-0 overflow-y-auto max-h-[210px]">
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-[10px] font-mono">
                <div className="rounded-xl bg-white/[0.03] px-2.5 py-1.5">
                  <div className="text-[9px] text-[#71717A]">P-VALUE</div>
                  <div className="text-[#F4F4F6] mt-0.5">{fmtQ(selectedSignal.p_value)}</div>
                </div>
                <div className="rounded-xl bg-white/[0.03] px-2.5 py-1.5">
                  <div className="text-[9px] text-[#71717A]">BH Q-VALUE</div>
                  <div
                    className={`mt-0.5 ${
                      selectedSignal.q_value < 0.05 ? 'text-[#34D399]' : 'text-[#F4F4F6]'
                    }`}
                  >
                    {fmtQ(selectedSignal.q_value)}
                  </div>
                </div>
                <div className="rounded-xl bg-white/[0.03] px-2.5 py-1.5">
                  <div className="text-[9px] text-[#71717A]">NULL MEAN</div>
                  <div className="text-[#D4D4D8] mt-0.5">{fmtBps(selectedSignal.null_mean_bps)}</div>
                </div>
                <div className="rounded-xl bg-white/[0.03] px-2.5 py-1.5">
                  <div className="text-[9px] text-[#71717A]">GROSS EXP</div>
                  <div className="text-[#D4D4D8] mt-0.5">
                    {fmtBps(selectedSignal.gross_expectancy_bps)}
                  </div>
                </div>
                <div className="rounded-xl bg-white/[0.03] px-2.5 py-1.5">
                  <div className="text-[9px] text-[#71717A]">NET EXP</div>
                  <div
                    className={`mt-0.5 ${
                      selectedSignal.net_expectancy_bps > 0 ? 'text-[#34D399]' : 'text-[#F87171]'
                    }`}
                  >
                    {fmtBps(selectedSignal.net_expectancy_bps)}
                  </div>
                </div>
                <div className="rounded-xl bg-white/[0.03] px-2.5 py-1.5">
                  <div className="text-[9px] text-[#71717A]">STABILITY</div>
                  <div className="text-[#F4F4F6] mt-0.5">
                    {fmtPct(selectedSignal.regime_stability_score, 0)} (
                    {selectedSignal.collapsed_regimes}/{selectedSignal.evaluated_regimes})
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                {selectedSignal.passed ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#34D399]/15 text-[#34D399] border border-[#34D399]/30">
                    <CheckCircle2 className="w-3 h-3" />
                    ALL ANTI-OVERFITTING GATES PASSED · APPROVED FOR ML_ENGINE
                  </span>
                ) : (
                  selectedSignal.rejection_reasons.map((r) => (
                    <span
                      key={r}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#F87171]/10 text-[#F87171] border border-[#F87171]/25"
                    >
                      <ShieldAlert className="w-3 h-3" />
                      {r}
                    </span>
                  ))
                )}
                {selectedSignal.inverse_flip_blocked && (
                  <span className="px-2 py-0.5 rounded-full bg-[#F5A623]/15 text-[#F5A623] border border-[#F5A623]/30">
                    NO INVERSE-FLIP GUARD ACTIVE
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px] font-mono">
                {(selectedSignal.regimes ?? []).slice(0, 4).map((reg) => (
                  <div
                    key={reg.name}
                    className={`rounded-xl px-2.5 py-1.5 border ${
                      !reg.evaluated
                        ? 'border-white/[0.05] bg-white/[0.02] text-[#71717A]'
                        : reg.collapsed
                          ? 'border-[#F87171]/25 bg-[#F87171]/[0.06] text-[#F87171]'
                          : 'border-[#34D399]/25 bg-[#34D399]/[0.05] text-[#D4D4D8]'
                    }`}
                  >
                    <div className="text-[9px] uppercase truncate">{reg.name.replace(/_/g, ' ')}</div>
                    <div className="mt-0.5">
                      {fmtPct(reg.hit_rate, 0)} · {fmtBps(reg.net_expectancy_bps)}
                    </div>
                    <div className="text-[9px] text-[#71717A]">
                      n={reg.event_count}
                      {reg.collapsed ? ' · COLLAPSE' : ''}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
