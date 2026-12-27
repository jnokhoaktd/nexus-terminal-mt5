import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { ArrowUpRight, Cpu, TrendingUp } from 'lucide-react';
import { Glass, SegmentedControl, Stat } from '../components/Glass';
import { useTerminal, WATCHLIST } from '../store/useTerminal';
import { market } from '../feeds/market';
import { connectMt5 } from '../feeds/hub';
import { fmtCompact, fmtPct, fmtPrice, hashString, lerp } from '../lib/format';

type SurfaceModel = 'smile' | 'term' | 'flow';

const GRID_N = 34;

/** Compute target height field [GRID_N * GRID_N] for a symbol + surface regime. */
function computeTargetSurface(
  out: Float32Array,
  symbol: string,
  model: SurfaceModel,
  changePct: number,
  cvdBias: number,
): void {
  const h = hashString(symbol);
  const baseAtm = 0.35 + ((h % 100) / 100) * 0.45 + Math.min(0.6, Math.abs(changePct) * 0.045);
  const skew = (((h >> 8) % 100) / 50 - 1) * 0.35 - Math.tanh(changePct * 0.18) * 0.28 + cvdBias * 0.22;
  const smileCurv = 0.85 + (((h >> 16) % 100) / 100) * 0.95;
  const wingFreq = 2.0 + ((h % 7) * 0.35);
  const termSlope = (((h >> 4) % 100) / 100 - 0.42) * 0.55;

  let idx = 0;
  for (let iz = 0; iz < GRID_N; iz++) {
    // v: expiry tenor 0 (front 0DTE) -> 1 (180D)
    const v = iz / (GRID_N - 1);
    const tenorDamp = 1 / Math.sqrt(0.35 + v * 1.65);
    for (let ix = 0; ix < GRID_N; ix++) {
      // u: moneyness -1 (0.80 Put wing) -> +1 (1.20 Call wing)
      const u = (ix / (GRID_N - 1)) * 2 - 1;
      let y = 0;
      if (model === 'smile') {
        const smile = smileCurv * u * u * tenorDamp;
        const putCallSkew = skew * u * tenorDamp;
        const term = termSlope * Math.log(1 + v * 2.4);
        const micro = Math.cos(u * wingFreq + v * 3.1) * 0.07;
        y = baseAtm + smile + putCallSkew + term + micro;
      } else if (model === 'term') {
        const frontSpike = Math.exp(-v * 3.4) * (0.45 + Math.abs(changePct) * 0.06);
        const tailWings = u * u * (0.55 + (1 - v) * 0.7);
        const humps = Math.sin(v * Math.PI * 2.2 + (h % 5)) * 0.16;
        y = baseAtm * 0.85 + frontSpike + tailWings + humps + skew * u * 0.5;
      } else {
        // Orderflow / Gamma pressure pocket
        const pocket = Math.exp(-3.1 * u * u) * (0.55 + Math.abs(cvdBias) * 0.8);
        const ridge = Math.tanh(u * 2.4) * cvdBias * 0.65 * (1 - v * 0.5);
        const wave = Math.sin(u * 4.2 - v * 3.6 + (h % 11)) * 0.14;
        y = baseAtm * 0.7 + pocket + ridge + wave + u * u * 0.35;
      }
      out[idx++] = y * 1.35 - 0.75;
    }
  }
}

function VolatilitySurfaceMesh({
  symbol,
  model,
  changePct,
}: {
  symbol: string;
  model: SurfaceModel;
  changePct: number;
}) {
  const solidRef = useRef<THREE.Mesh>(null);
  const wireRef = useRef<THREE.LineSegments>(null);
  const targetHeights = useMemo(() => new Float32Array(GRID_N * GRID_N), []);
  const currentHeights = useMemo(() => new Float32Array(GRID_N * GRID_N), []);

  const { solidGeo, wireGeo } = useMemo(() => {
    const geo = new THREE.PlaneGeometry(5.6, 5.6, GRID_N - 1, GRID_N - 1);
    geo.rotateX(-Math.PI / 2);
    const count = geo.attributes.position.count;
    const colors = new Float32Array(count * 3);
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    // Build explicit grid line index pairs so wireframe morphs identically with zero extra allocations.
    const lineIndices: number[] = [];
    for (let z = 0; z < GRID_N; z++) {
      for (let x = 0; x < GRID_N; x++) {
        const i = z * GRID_N + x;
        if (x + 1 < GRID_N) lineIndices.push(i, i + 1);
        if (z + 1 < GRID_N) lineIndices.push(i, i + GRID_N);
      }
    }
    const wGeo = new THREE.BufferGeometry();
    wGeo.setAttribute('position', geo.attributes.position);
    wGeo.setAttribute('color', geo.attributes.color);
    wGeo.setIndex(lineIndices);
    return { solidGeo: geo, wireGeo: wGeo };
  }, []);

  // Recompute target field whenever symbol, model, or 24h change updates.
  useEffect(() => {
    const tot = market.buyVol + market.sellVol;
    const cvdBias = tot > 0 ? (market.buyVol - market.sellVol) / tot : 0;
    computeTargetSurface(targetHeights, symbol, model, changePct, cvdBias);
  }, [symbol, model, changePct, targetHeights]);

  useFrame((state, dt) => {
    const pos = solidGeo.attributes.position as THREE.BufferAttribute;
    const col = solidGeo.attributes.color as THREE.BufferAttribute;
    const alpha = 1 - Math.exp(-dt * 6.5); // smooth exponential vertex morphing
    const t = state.clock.elapsedTime;
    const tot = market.buyVol + market.sellVol;
    const liveBias = tot > 0 ? (market.buyVol - market.sellVol) / tot : 0;

    for (let i = 0; i < currentHeights.length; i++) {
      const ix = i % GRID_N;
      const iz = (i / GRID_N) | 0;
      const breathe = Math.sin(t * 1.35 + ix * 0.22 + iz * 0.18) * 0.028 + liveBias * 0.03 * (ix / GRID_N - 0.5);
      const next = lerp(currentHeights[i], targetHeights[i] + breathe, alpha);
      currentHeights[i] = next;
      pos.setY(i, next);

      // Monochrome obsidian -> silver-ion elevation ramp with subtle emerald/crimson wing tint
      const norm = THREE.MathUtils.clamp((next + 0.75) / 2.2, 0, 1);
      const r = 0.18 + norm * 0.66;
      const g = 0.21 + norm * 0.71;
      const b = 0.28 + norm * 0.72;
      col.setXYZ(i, r, g, b);
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
    solidGeo.computeVertexNormals();

    if (solidRef.current && wireRef.current) {
      const rot = Math.sin(t * 0.16) * 0.08;
      solidRef.current.rotation.y = rot;
      wireRef.current.rotation.y = rot;
    }
  });

  return (
    <group position={[0, -0.15, 0]}>
      {/* Base reference floor grid */}
      <gridHelper args={[6.4, 16, '#232834', '#131720']} position={[0, -0.95, 0]} />
      <mesh ref={solidRef} geometry={solidGeo}>
        <meshStandardMaterial
          vertexColors
          transparent
          opacity={0.22}
          roughness={0.35}
          metalness={0.5}
          side={THREE.DoubleSide}
        />
      </mesh>
      <lineSegments ref={wireRef} geometry={wireGeo}>
        <lineBasicMaterial vertexColors transparent opacity={0.82} />
      </lineSegments>
    </group>
  );
}

const MT5_SYMBOLS = ['XAUUSD', 'BTCUSD', 'EURUSD', 'NAS100'] as const;

export function MarketsWorkspace() {
  const symbol = useTerminal((s) => s.symbol);
  const setSymbol = useTerminal((s) => s.setSymbol);
  const setWorkspace = useTerminal((s) => s.setWorkspace);
  const minis = useTerminal((s) => s.minis);
  const ticker = useTerminal((s) => s.ticker);
  const mt5 = useTerminal((s) => s.mt5);

  const [model, setModel] = useState<SurfaceModel>('smile');
  const [mt5Sym, setMt5Sym] = useState<string>('XAUUSD');

  useEffect(() => {
    return connectMt5(mt5Sym);
  }, [mt5Sym]);

  const skewMetric = useMemo(() => {
    const tot = ticker.buyVol + ticker.sellVol;
    if (tot <= 0) return 0;
    return ((ticker.buyVol - ticker.sellVol) / tot) * 25;
  }, [ticker.buyVol, ticker.sellVol]);

  const atmIv = useMemo(() => {
    const h = hashString(symbol);
    return 38 + (h % 28) + Math.min(24, Math.abs(ticker.change) * 2.1);
  }, [symbol, ticker.change]);

  return (
    <div className="grid h-full min-h-0 grid-cols-12 gap-3">
      {/* Left: Perpetuals Watchlist Matrix */}
      <Glass
        title={
          <>
            <TrendingUp className="h-3.5 w-3.5 text-white/70" />
            <span>USD-M Perpetuals Matrix</span>
          </>
        }
        right={<span className="num text-[10px] text-haze">{WATCHLIST.length} PAIRS</span>}
        className="col-span-12 lg:col-span-4"
        bodyClassName="flex flex-col"
      >
        <div className="grid grid-cols-12 border-b border-white/[0.05] px-3.5 py-1.5 text-[9px] font-semibold uppercase tracking-wider text-haze">
          <div className="col-span-4">Ticker</div>
          <div className="col-span-4 text-right">Last</div>
          <div className="col-span-2 text-right">24h</div>
          <div className="col-span-2 text-right">Vol</div>
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-white/[0.03]">
          {WATCHLIST.map((sym) => {
            const m = minis[sym];
            const active = sym === symbol;
            const chg = m?.change ?? 0;
            const isUp = chg >= 0;
            return (
              <button
                key={sym}
                onClick={() => setSymbol(sym)}
                className={`grid w-full grid-cols-12 items-center px-3.5 py-2.5 text-left text-xs transition ${
                  active ? 'bg-white/[0.08] text-white' : 'hover:bg-white/[0.03] text-white/85'
                }`}
              >
                <div className="col-span-4 flex items-center gap-2">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      active ? 'bg-white shadow-[0_0_8px_#fff]' : isUp ? 'bg-bull/70' : 'bg-bear/70'
                    }`}
                  />
                  <span className="font-medium">{sym.replace('USDT', '')}</span>
                  <span className="text-[9px] text-haze">PERP</span>
                </div>
                <div className="num col-span-4 text-right font-medium">
                  {m ? fmtPrice(m.price) : '—'}
                </div>
                <div className={`num col-span-2 text-right text-[11px] ${isUp ? 'text-bull' : 'text-bear'}`}>
                  {m ? fmtPct(chg, 1) : '—'}
                </div>
                <div className="num col-span-2 text-right text-[10px] text-haze">
                  {m ? fmtCompact(m.quoteVolume, 1) : '—'}
                </div>
              </button>
            );
          })}
        </div>

        {/* Bottom MT5 Live/Standby Bridge Card */}
        <div className="border-t border-white/[0.06] bg-black/25 p-3">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-haze">
              <Cpu className="h-3 w-3 text-white/70" />
              <span>MT5 Bridge Stream</span>
              <span
                className={`rounded px-1.5 py-0.5 text-[9px] ${
                  mt5?.mode === 'live' ? 'bg-bull/15 text-bull' : 'bg-white/10 text-white/80'
                }`}
              >
                {mt5 ? mt5.mode.toUpperCase() : 'CONNECTING'}
              </span>
            </div>
            <div className="flex gap-1">
              {MT5_SYMBOLS.map((s) => (
                <button
                  key={s}
                  onClick={() => setMt5Sym(s)}
                  className={`num rounded px-1.5 py-0.5 text-[9px] transition ${
                    mt5Sym === s ? 'bg-white/15 text-white' : 'text-haze hover:text-white'
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-4 gap-2 text-[11px]">
            <div>
              <div className="text-[9px] text-haze">BID</div>
              <div className="num font-medium text-white">{mt5 ? fmtPrice(mt5.bid) : '—'}</div>
            </div>
            <div>
              <div className="text-[9px] text-haze">ASK</div>
              <div className="num font-medium text-white">{mt5 ? fmtPrice(mt5.ask) : '—'}</div>
            </div>
            <div>
              <div className="text-[9px] text-haze">MT5 CVD</div>
              <div className={`num font-medium ${(mt5?.orderflow.cvd ?? 0) >= 0 ? 'text-bull' : 'text-bear'}`}>
                {mt5 ? `${mt5.orderflow.cvd >= 0 ? '+' : ''}${mt5.orderflow.cvd.toFixed(1)}` : '—'}
              </div>
            </div>
            <div>
              <div className="text-[9px] text-haze">EQUITY</div>
              <div className="num font-medium text-white">
                {mt5 ? `$${fmtCompact(mt5.account.equity, 2)}` : '—'}
              </div>
            </div>
          </div>
        </div>
      </Glass>

      {/* Right: 3D Wireframe Volatility Surface */}
      <Glass
        delay={0.05}
        title={
          <>
            <span>3D Wireframe Volatility Surface</span>
            <span className="num rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-white/90">{symbol}</span>
          </>
        }
        right={
          <div className="flex items-center gap-2">
            <SegmentedControl
              value={model}
              onChange={setModel}
              options={[
                { id: 'smile', label: 'Smile & Skew' },
                { id: 'term', label: 'Term GARCH' },
                { id: 'flow', label: 'Flow Surface' },
              ]}
            />
            <button onClick={() => setWorkspace('orderflow')} className="btn py-1 text-[10px]">
              <span>Footprint</span>
              <ArrowUpRight className="h-3 w-3" />
            </button>
          </div>
        }
        className="col-span-12 lg:col-span-8"
        bodyClassName="flex flex-col"
      >
        {/* Top KPI strip */}
        <div className="grid grid-cols-2 gap-4 border-b border-white/[0.05] px-4 py-2.5 sm:grid-cols-5">
          <Stat label="Spot Mark" value={fmtPrice(ticker.price)} />
          <Stat
            label="24h Change"
            value={fmtPct(ticker.change)}
            tone={ticker.change >= 0 ? 'bull' : 'bear'}
          />
          <Stat label="Implied ATM IV" value={`${atmIv.toFixed(1)}%`} />
          <Stat
            label="25Δ RR Skew"
            value={`${skewMetric >= 0 ? '+' : ''}${skewMetric.toFixed(2)}v`}
            tone={skewMetric >= 0 ? 'bull' : 'bear'}
          />
          <Stat
            label="24h Range"
            value={
              isFinite(ticker.high) && isFinite(ticker.low)
                ? `${fmtPrice(ticker.low)} – ${fmtPrice(ticker.high)}`
                : '—'
            }
            tone="muted"
          />
        </div>

        {/* R3F 3D Canvas (dpr={[1, 2]}) */}
        <div className="relative min-h-[320px] flex-1">
          <Canvas dpr={[1, 2]} camera={{ position: [4.9, 3.3, 5.4], fov: 42 }}>
            <ambientLight intensity={0.75} />
            <directionalLight position={[5, 8, 4]} intensity={1.1} color="#e2e8f8" />
            <pointLight position={[-4, 3, -4]} intensity={0.6} color="#9fb4ff" />
            <VolatilitySurfaceMesh symbol={symbol} model={model} changePct={ticker.change} />
            <OrbitControls
              enablePan={false}
              minDistance={4.2}
              maxDistance={11}
              maxPolarAngle={Math.PI / 2.05}
            />
          </Canvas>

          {/* Spatial Axis Legend Overlay */}
          <div className="pointer-events-none absolute bottom-3 left-4 flex flex-wrap items-center gap-3 text-[10px] text-haze">
            <span className="rounded-md border border-white/10 bg-black/50 px-2 py-1">
              X · Strike Moneyness (0.80P → 1.20C)
            </span>
            <span className="rounded-md border border-white/10 bg-black/50 px-2 py-1">
              Z · Expiry Tenor (0DTE → 180D)
            </span>
            <span className="rounded-md border border-white/10 bg-black/50 px-2 py-1">
              Y · Implied Volatility σ (click any pair on left to morph vertices)
            </span>
          </div>
        </div>
      </Glass>
    </div>
  );
}
