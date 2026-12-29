import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ExternalLink, FlaskConical, Lock, RefreshCw, ShieldAlert, Terminal } from 'lucide-react';
import { Glass, SegmentedControl, Stat } from '../components/Glass';
import { hubGet } from '../feeds/hub';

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
      hubGet<QuantLabStatusPayload>('/api/quant-lab/status', () => EMPTY_STATUS, 4000),
      fetch('/quant_studio/manifest.json')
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
    if (st === 'PASSED') return 'border-bull/40 bg-bull/15 text-bull';
    if (st === 'FAILED' || st === 'ERROR') return 'border-bear/40 bg-bear/15 text-bear';
    return 'border-amber/35 bg-amber/10 text-amber';
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-12 gap-3">
      {/* Left: 6 Quant Research Labs Selector + Gates */}
      <Glass
        title={
          <>
            <FlaskConical className="h-3.5 w-3.5 text-white/75" />
            <span>Quant Research Labs (#TODO KHOA)</span>
          </>
        }
        right={
          <button onClick={() => void refresh()} className="btn px-2 py-1 text-[10px]" title="Refresh Lab Status">
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          </button>
        }
        className="col-span-12 lg:col-span-4"
        bodyClassName="flex flex-col"
      >
        <div className="flex items-center justify-between border-b border-white/[0.05] px-3.5 py-2">
          <SegmentedControl
            value={track}
            onChange={(v) => setTrack(v)}
            options={[
              { id: 'all', label: 'All 6' },
              { id: 'signal_lab', label: 'Signal Lab' },
              { id: 'vol_terrain', label: '3D Terrain' },
            ]}
          />
          <span className="num text-[10px] text-haze">{statusData.passed} PASSED</span>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-white/[0.04]">
          {visibleLabs.map((lab) => {
            const st = statusData.labs[lab.id]?.status ?? (manifest[lab.id] ? 'PASSED' : 'TODO_KHOA');
            const active = lab.id === activeLab.id;
            return (
              <button
                key={lab.id}
                onClick={() => setSelectedId(lab.id)}
                className={`flex w-full flex-col gap-1 px-3.5 py-2.5 text-left transition ${
                  active ? 'bg-white/[0.08] text-white' : 'text-white/80 hover:bg-white/[0.03]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="num text-[10px] font-semibold tracking-wider text-haze">{lab.code}</span>
                  <span className={`num rounded border px-1.5 py-0.5 text-[9px] font-semibold ${badgeClass(st)}`}>
                    {st}
                  </span>
                </div>
                <div className="text-xs font-medium text-white">{lab.title}</div>
                <div className="flex items-center justify-between text-[10px] text-haze">
                  <span>{lab.assets}</span>
                  <span className="truncate pl-2 text-[9px] opacity-80">{lab.workspaceName}</span>
                </div>
              </button>
            );
          })}
        </div>

        {/* Strict Separation & Defense Gate Footer */}
        <div className="border-t border-white/[0.06] bg-black/30 p-3 text-[10px] text-haze">
          <div className="flex items-center justify-between">
            <span>DEFENSE GATE</span>
            <span className="num font-semibold text-amber">{statusData.defense_gate}</span>
          </div>
          <div className="mt-1 flex items-center justify-between">
            <span>ONNX LIVE EXPORT</span>
            <span className="num font-semibold text-bear">{statusData.onnx_export}</span>
          </div>
          <div className="mt-1.5 text-[9px] opacity-80">
            Offline Research strictly isolated from Live MT5 execution. Real data only (MT5 / PAXGUSDT / Yahoo).
          </div>
        </div>
      </Glass>

      {/* Right: Visual 3D Studio Viewport (Anti-Overfitting Signal Lab & 3D Volatility Terrain) */}
      <Glass
        delay={0.05}
        title={
          <>
            <span>{activeLab.workspaceName}</span>
            <span className="num rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-white">
              {activeLab.code}
            </span>
          </>
        }
        right={
          <div className="flex items-center gap-2">
            <SegmentedControl
              value={aspect}
              onChange={setAspect}
              options={[
                { id: '16:9', label: '16:9 Studio' },
                { id: '9:16', label: '9:16 Reels' },
              ]}
            />
            {renderedEntry && (
              <a
                href={renderedEntry.file}
                target="_blank"
                rel="noreferrer"
                className="btn py-1 text-[10px]"
              >
                <span>Standalone</span>
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        }
        className="col-span-12 lg:col-span-8"
        bodyClassName="flex flex-col"
      >
        {/* Top Metrics Ribbon */}
        <div className="grid grid-cols-2 gap-3 border-b border-white/[0.05] px-4 py-2.5 sm:grid-cols-4">
          <Stat
            label="Verification Gate"
            value={activeStatus.status}
            tone={activeStatus.status === 'PASSED' ? 'bull' : activeStatus.status === 'FAILED' ? 'bear' : 'muted'}
          />
          <Stat
            label="Zero Look-Ahead"
            value={activeStatus.lookahead_ok ? 'VERIFIED (0 LEAK)' : 'PENDING CHECK'}
            tone={activeStatus.lookahead_ok ? 'bull' : 'muted'}
          />
          <Stat
            label="OOS Sharpe / DD"
            value={
              activeStatus.oos_sharpe !== undefined
                ? `${activeStatus.oos_sharpe} / ${activeStatus.oos_dd ?? 0}%`
                : 'AWAITING PASS'
            }
          />
          <Stat
            label="Real Data Source"
            value={renderedEntry?.source_badge ?? activeStatus.src ?? 'MT5 / PAXG / YAHOO'}
            tone="muted"
          />
        </div>

        {/* Center 3D Studio Stage or Locked #TODO(KHOA) Card */}
        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[#05070D] p-4">
          {isUnlocked && renderedEntry ? (
            <div
              className={`h-full overflow-hidden rounded-xl border border-white/10 bg-[#05070D] transition-all ${
                aspect === '9:16' ? 'aspect-[9/16] max-w-[390px]' : 'w-full'
              }`}
            >
              <iframe
                title={`3D Studio ${activeLab.id}`}
                src={renderedEntry.file}
                className="h-full w-full border-0"
              />
            </div>
          ) : (
            <div className="max-w-xl rounded-2xl border border-white/10 bg-white/[0.025] p-6 backdrop-blur-xl">
              <div className="flex items-center gap-2.5 text-amber">
                {activeStatus.status === 'PASSED' ? (
                  <CheckCircle2 className="h-5 w-5 text-bull" />
                ) : activeStatus.status === 'FAILED' ? (
                  <ShieldAlert className="h-5 w-5 text-bear" />
                ) : (
                  <Lock className="h-5 w-5 text-amber" />
                )}
                <span className="num text-xs font-semibold uppercase tracking-widest">
                  {activeStatus.status === 'PASSED'
                    ? 'LAB PASSED — READY TO RENDER 3D SCENE'
                    : '3D SCENE LOCKED · COMPLETE #TODO(KHOA) FIRST'}
                </span>
              </div>

              <h3 className="mt-3 text-base font-semibold text-white">{activeLab.title}</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-haze">{activeLab.summary}</p>

              <div className="mt-4 rounded-xl border border-white/[0.08] bg-black/50 p-3">
                <div className="text-[9px] font-semibold uppercase tracking-widest text-haze">
                  Mathematical Specification
                </div>
                <div className="num mt-1 text-xs text-amber">{activeLab.formula}</div>
                <div className="num mt-1.5 text-[10px] text-white/70">Target file: {activeLab.filePath}</div>
              </div>

              <div className="mt-4 rounded-xl border border-white/[0.08] bg-black/50 p-3">
                <div className="flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-widest text-haze">
                  <Terminal className="h-3 w-3" />
                  <span>0-Token Verification &amp; 3D Studio Render Commands</span>
                </div>
                <pre className="num mt-2 overflow-x-auto text-[11px] text-bull">
{`python -m scripts.verify_mt5_lab --lab ${activeLab.id}
python -m scripts.render_quant_scene --lab ${activeLab.id}`}
                </pre>
              </div>
            </div>
          )}
        </div>
      </Glass>
    </div>
  );
}
