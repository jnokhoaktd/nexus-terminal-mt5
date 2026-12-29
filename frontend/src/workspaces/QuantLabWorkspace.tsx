import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  ExternalLink,
  FlaskConical,
  Lock,
  RefreshCw,
  ShieldAlert,
  Terminal,
} from 'lucide-react';

type StudioTrack = 'all' | 'signal_lab' | 'vol_terrain';
type AspectMode = '16:9' | '9:16';

interface LabMeta {
  id: string;
  code: string;
  title: string;
  track: 'signal_lab' | 'vol_terrain';
  workspaceName: string;
  assets: string;
  formula: string;
  summary: string;
  filePath: string;
}

interface LabRuntimeStatus {
  status: string;
  math?: boolean;
  lookahead_ok?: boolean;
  oos_sharpe?: number;
  oos_dd?: number;
  src?: string;
  detail?: string;
}

interface QuantLabStatusPayload {
  ts_utc: string;
  passed: string;
  defense_gate: string;
  onnx_export: string;
  labs: Record<string, LabRuntimeStatus>;
}

interface ManifestEntry {
  file: string;
  workspace: string;
  source_badge: string;
}

const LAB_CATALOG: readonly LabMeta[] = [
  {
    id: 'lab_01_dom_voxels',
    code: 'LAB 01',
    title: '3D Orderbook / Liquidity Voxels',
    track: 'signal_lab',
    workspaceName: 'Anti-Overfitting Signal Lab',
    assets: 'XAUUSD / NQ · M1',
    formula: 'V⁺ = V · clip((C - L) / (H - L)) | Causal Z-Score tanh(z/2)',
    summary: 'Orange-copper Bid/Buy absorption vs cyan-violet Ask/Sell voxels on M1 real bars.',
    filePath: 'quant_labs/lab_01_dom_voxels/core.py',
  },
  {
    id: 'lab_02_tail_copula',
    code: 'LAB 02',
    title: 'Student-t Copula Tail Dependence Surface',
    track: 'vol_terrain',
    workspaceName: '3D Volatility Terrain',
    assets: 'XAUUSD × NQ × DXY · H1/H4',
    formula: 'λ = 2 · t_(ν+1)(-√((ν+1)(1-ρ)/(1+ρ)))',
    summary: 'Glowing upper/lower macro tail-risk peaks with ν, ρ, λ HUD on aligned real returns.',
    filePath: 'quant_labs/lab_02_tail_copula/core.py',
  },
  {
    id: 'lab_03_sobol_stress',
    code: 'LAB 03',
    title: 'Random vs Sobol QMC 3D Cloud & Log-Log',
    track: 'signal_lab',
    workspaceName: 'Anti-Overfitting Signal Lab',
    assets: 'Topstep DD · SL 10 / TP 50',
    formula: 'O(N⁻¹/²) MC vs O((log N)ᵈ / N) Sobol QMC',
    summary: 'Asymmetric R:R prop-firm drawdown breach stress test with log2(N) convergence.',
    filePath: 'quant_labs/lab_03_sobol_stress/core.py',
  },
  {
    id: 'lab_04_market_impact',
    code: 'LAB 04',
    title: '3D Waterfall Decay (Square-Root Impact)',
    track: 'vol_terrain',
    workspaceName: '3D Volatility Terrain',
    assets: 'XAUUSD · M1 Footprint',
    formula: 'I(Q, Δt) = Y·σ_D·√(Q/V_D)·[α + (1-α)e^(-Δt/τ)]',
    summary: 'Transient + permanent slippage & orderflow pressure decay across lot size and time.',
    filePath: 'quant_labs/lab_04_market_impact/core.py',
  },
  {
    id: 'lab_05_regime_slices',
    code: 'LAB 05',
    title: '3D Evolving Return/Volatility Density Slices',
    track: 'vol_terrain',
    workspaceName: '3D Volatility Terrain',
    assets: 'Asian / London / NY Sessions',
    formula: 'f̂_k(r) = (1 / n_k h_k √2π) Σ exp(-(r - r_i)² / 2h_k²)',
    summary: 'Causal rolling KDE return distributions & session volatility state cloud.',
    filePath: 'quant_labs/lab_05_regime_slices/core.py',
  },
  {
    id: 'lab_06_orderbook_pde',
    code: 'LAB 06',
    title: '2D Contour + 3D Wireframe Orderbook PDE',
    track: 'signal_lab',
    workspaceName: 'Anti-Overfitting Signal Lab',
    assets: 'Live L2 Depth · Reaction-Diffusion',
    formula: '∂u/∂t = D·∂²u/∂x² - κu + S(x) | ρ(A) ≤ 1',
    summary: 'Liquidity diffusion stability surface & spectral radius check for persistent imbalance.',
    filePath: 'quant_labs/lab_06_orderbook_pde/core.py',
  },
];

const EMPTY_STATUS: QuantLabStatusPayload = {
  ts_utc: '',
  passed: '0/6',
  defense_gate: 'MANUAL_REQUIRED',
  onnx_export: 'LOCKED',
  labs: {},
};

export function QuantLabWorkspace() {
  const [track, setTrack] = useState<StudioTrack>('all');
  const [selectedId, setSelectedId] = useState<string>(LAB_CATALOG[0].id);
  const [aspect, setAspect] = useState<AspectMode>('16:9');
  const [statusData, setStatusData] = useState<QuantLabStatusPayload>(EMPTY_STATUS);
  const [manifest, setManifest] = useState<Record<string, ManifestEntry>>({});
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    const [st, man] = await Promise.all([
      fetch('./state/mt5_lab_status.json')
        .then((r) => (r.ok ? (r.json() as Promise<QuantLabStatusPayload>) : null))
        .catch(() => null)
        .then(async (staticStatus) => {
          if (staticStatus && staticStatus.labs) return staticStatus;
          try {
            const r = await fetch('/api/quant-lab/status');
            if (r.ok) return (await r.json()) as QuantLabStatusPayload;
          } catch {
            /* offline or static GitHub Pages */
          }
          return EMPTY_STATUS;
        }),
      fetch('./quant_studio/manifest.json')
        .then((r) => (r.ok ? (r.json() as Promise<Record<string, ManifestEntry>>) : {}))
        .catch(() => ({})),
    ]);
    setStatusData(st);
    setManifest(man);
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const visibleLabs = useMemo(() => {
    if (track === 'all') return LAB_CATALOG;
    return LAB_CATALOG.filter((l) => l.track === track);
  }, [track]);

  const activeLab = useMemo(
    () => visibleLabs.find((l) => l.id === selectedId) ?? visibleLabs[0] ?? LAB_CATALOG[0],
    [visibleLabs, selectedId],
  );

  const activeStatus = statusData.labs[activeLab.id] ?? { status: 'TODO_KHOA', math: false, lookahead_ok: false };
  const renderedEntry = manifest[activeLab.id];
  const isUnlocked = activeStatus.status === 'PASSED' || Boolean(renderedEntry);

  const badgeClass = (st: string) => {
    if (st === 'PASSED') return 'border-emerald-400/40 bg-emerald-400/15 text-emerald-300';
    if (st === 'FAILED' || st === 'ERROR') return 'border-rose-400/40 bg-rose-400/15 text-rose-300';
    return 'border-amber-400/35 bg-amber-400/10 text-amber-300';
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-12 gap-3">
      {/* Left: 6 Quant Research Labs & Strict Gates */}
      <section className="glass-panel col-span-12 flex min-h-0 flex-col overflow-hidden rounded-2xl lg:col-span-4">
        <header className="flex h-10 shrink-0 items-center justify-between border-b border-white/[0.06] px-3.5">
          <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#A1A1AA]">
            <FlaskConical className="h-3.5 w-3.5 text-sky-300" />
            <span>Quant Research Labs (#TODO KHOA)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <a
              href="./insights/index.html"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.05] px-2 py-1 text-[10px] text-[#E4E4E7] hover:border-white/25"
              title="Open NEXUS Insights SEO Hub"
            >
              <BookOpen className="h-3 w-3 text-emerald-300" />
              <span>SEO Hub</span>
            </a>
            <button
              type="button"
              onClick={() => void refresh()}
              className="rounded-lg border border-white/10 bg-white/[0.05] p-1 text-[#A1A1AA] hover:text-white"
              title="Refresh Lab Status"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </header>

        <div className="flex items-center justify-between border-b border-white/[0.05] px-3.5 py-2">
          <div className="flex gap-1 rounded-full border border-white/10 bg-black/30 p-0.5 text-[10px]">
            {(
              [
                ['all', 'All 6'],
                ['signal_lab', 'Signal Lab'],
                ['vol_terrain', '3D Terrain'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTrack(id)}
                className={`rounded-full px-2.5 py-0.5 font-medium transition ${
                  track === id ? 'bg-white text-[#050712]' : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <span className="font-mono text-[10px] tabular-nums text-[#A1A1AA]">{statusData.passed} PASSED</span>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-white/[0.04]">
          {visibleLabs.map((lab) => {
            const st = statusData.labs[lab.id]?.status ?? (manifest[lab.id] ? 'PASSED' : 'TODO_KHOA');
            const active = lab.id === activeLab.id;
            return (
              <button
                key={lab.id}
                type="button"
                onClick={() => setSelectedId(lab.id)}
                className={`flex w-full flex-col gap-1 px-3.5 py-2.5 text-left transition ${
                  active ? 'bg-white/[0.08] text-white' : 'text-white/80 hover:bg-white/[0.03]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] font-semibold tracking-wider text-[#A1A1AA]">
                    {lab.code}
                  </span>
                  <span className={`font-mono rounded border px-1.5 py-0.5 text-[9px] font-semibold ${badgeClass(st)}`}>
                    {st}
                  </span>
                </div>
                <div className="text-xs font-medium text-white">{lab.title}</div>
                <div className="flex items-center justify-between text-[10px] text-[#A1A1AA]">
                  <span>{lab.assets}</span>
                  <span className="truncate pl-2 text-[9px] opacity-80">{lab.workspaceName}</span>
                </div>
              </button>
            );
          })}
        </div>

        <div className="border-t border-white/[0.06] bg-black/35 p-3 text-[10px] text-[#A1A1AA]">
          <div className="flex items-center justify-between">
            <span>DEFENSE GATE</span>
            <span className="font-mono font-semibold text-amber-300">{statusData.defense_gate}</span>
          </div>
          <div className="mt-1 flex items-center justify-between">
            <span>ONNX LIVE EXPORT</span>
            <span className="font-mono font-semibold text-rose-400">{statusData.onnx_export}</span>
          </div>
          <div className="mt-1.5 text-[9px] opacity-80">
            Offline Research strictly isolated from Live MT5 execution. Real data only (MT5 / PAXGUSDT / Yahoo).
          </div>
        </div>
      </section>

      {/* Right: Visual 3D Studio Viewport */}
      <section className="glass-panel col-span-12 flex min-h-0 flex-col overflow-hidden rounded-2xl lg:col-span-8">
        <header className="flex h-10 shrink-0 items-center justify-between border-b border-white/[0.06] px-4">
          <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#A1A1AA]">
            <span>{activeLab.workspaceName}</span>
            <span className="font-mono rounded bg-white/[0.08] px-1.5 py-0.5 text-[10px] text-white">
              {activeLab.code}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex gap-1 rounded-full border border-white/10 bg-black/30 p-0.5 text-[10px]">
              {(['16:9', '9:16'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setAspect(m)}
                  className={`rounded-full px-2.5 py-0.5 font-medium transition ${
                    aspect === m ? 'bg-white text-[#050712]' : 'text-[#A1A1AA] hover:text-white'
                  }`}
                >
                  {m === '16:9' ? '16:9 Studio' : '9:16 Reels'}
                </button>
              ))}
            </div>
            {renderedEntry && (
              <a
                href={`.${renderedEntry.file}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/[0.06] px-2.5 py-1 text-[10px] text-white hover:bg-white/10"
              >
                <span>Standalone</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        </header>

        <div className="grid grid-cols-2 gap-3 border-b border-white/[0.05] px-4 py-2.5 sm:grid-cols-4">
          <div>
            <div className="text-[9px] uppercase tracking-widest text-[#A1A1AA]">Verification Gate</div>
            <div className="font-mono mt-0.5 text-sm font-semibold text-white">{activeStatus.status}</div>
          </div>
          <div>
            <div className="text-[9px] uppercase tracking-widest text-[#A1A1AA]">Zero Look-Ahead</div>
            <div
              className={`font-mono mt-0.5 text-sm font-semibold ${
                activeStatus.lookahead_ok ? 'text-emerald-300' : 'text-[#A1A1AA]'
              }`}
            >
              {activeStatus.lookahead_ok ? 'VERIFIED (0 LEAK)' : 'PENDING CHECK'}
            </div>
          </div>
          <div>
            <div className="text-[9px] uppercase tracking-widest text-[#A1A1AA]">OOS Sharpe / DD</div>
            <div className="font-mono mt-0.5 text-sm font-semibold tabular-nums text-white">
              {activeStatus.oos_sharpe !== undefined
                ? `${activeStatus.oos_sharpe} / ${activeStatus.oos_dd ?? 0}%`
                : 'AWAITING PASS'}
            </div>
          </div>
          <div>
            <div className="text-[9px] uppercase tracking-widest text-[#A1A1AA]">Real Data Source</div>
            <div className="font-mono mt-0.5 truncate text-xs text-[#A1A1AA]">
              {renderedEntry?.source_badge ?? activeStatus.src ?? 'MT5 / PAXG / YAHOO'}
            </div>
          </div>
        </div>

        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[#05070D]/90 p-4">
          {isUnlocked && renderedEntry ? (
            <div
              className={`h-full overflow-hidden rounded-xl border border-white/10 bg-[#05070D] transition-all ${
                aspect === '9:16' ? 'aspect-[9/16] max-w-[390px]' : 'w-full'
              }`}
            >
              <iframe
                title={`3D Studio ${activeLab.id}`}
                src={`.${renderedEntry.file}`}
                className="h-full w-full border-0"
              />
            </div>
          ) : (
            <div className="max-w-xl rounded-2xl border border-white/10 bg-white/[0.03] p-6 backdrop-blur-xl">
              <div className="flex items-center gap-2.5 text-amber-300">
                {activeStatus.status === 'PASSED' ? (
                  <CheckCircle2 className="h-5 w-5 text-emerald-300" />
                ) : activeStatus.status === 'FAILED' ? (
                  <ShieldAlert className="h-5 w-5 text-rose-400" />
                ) : (
                  <Lock className="h-5 w-5 text-amber-300" />
                )}
                <span className="font-mono text-xs font-semibold uppercase tracking-widest">
                  {activeStatus.status === 'PASSED'
                    ? 'LAB PASSED — READY TO RENDER 3D SCENE'
                    : '3D SCENE LOCKED · COMPLETE #TODO(KHOA) FIRST'}
                </span>
              </div>

              <h3 className="mt-3 text-base font-semibold text-white">{activeLab.title}</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#A1A1AA]">{activeLab.summary}</p>

              <div className="mt-4 rounded-xl border border-white/[0.08] bg-black/50 p-3">
                <div className="text-[9px] font-semibold uppercase tracking-widest text-[#A1A1AA]">
                  Mathematical Specification
                </div>
                <div className="font-mono mt-1 text-xs text-amber-300">{activeLab.formula}</div>
                <div className="font-mono mt-1.5 text-[10px] text-white/75">Target file: {activeLab.filePath}</div>
              </div>

              <div className="mt-4 rounded-xl border border-white/[0.08] bg-black/50 p-3">
                <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-widest text-[#A1A1AA]">
                  <Terminal className="h-3 w-3" />
                  <span>0-Token Verification &amp; 3D Studio Render Commands</span>
                </div>
                <pre className="font-mono mt-2 overflow-x-auto text-[11px] text-emerald-300">
{`python -m scripts.verify_mt5_lab --lab ${activeLab.id}
python -m scripts.render_quant_scene --lab ${activeLab.id}`}
                </pre>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
