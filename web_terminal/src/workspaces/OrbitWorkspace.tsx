import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Html, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { Clock, Compass, Sparkles } from 'lucide-react';
import { Glass, SegmentedControl, Stat } from '../components/Glass';
import { useTerminal, WATCHLIST } from '../store/useTerminal';
import { hubGet } from '../feeds/hub';
import { fallbackMarketOverview } from '../lib/fallbacks';
import { clamp, fmtCompact, fmtPct, fmtPrice, lerp } from '../lib/format';
import type { MarketAsset, MarketOverview } from '../types';

type OrbitMetric = 'mcap' | 'volatility' | 'session';

interface PlanetSpec {
  symbol: string;
  pair: string;
  name: string;
  price: number;
  marketCap: number;
  volume24h: number;
  change24h: number;
  orbitRadius: number;
  speed: number;
  phase: number;
  targetScale: number;
  hasRing: boolean;
}

function OrbitRing({ radius }: { radius: number }) {
  const geo = useMemo(() => {
    const pts: THREE.Vector3[] = [];
    const segs = 128;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius));
    }
    return new THREE.BufferGeometry().setFromPoints(pts);
  }, [radius]);

  return (
    <lineLoop geometry={geo}>
      <lineBasicMaterial color="#ffffff" transparent opacity={0.09} />
    </lineLoop>
  );
}

function PlanetNode({
  spec,
  selected,
  onSelect,
}: {
  spec: PlanetSpec;
  selected: boolean;
  onSelect: (p: PlanetSpec) => void;
}) {
  const groupRef = useRef<THREE.Group>(null);
  const meshRef = useRef<THREE.Mesh>(null);
  const scaleRef = useRef(spec.targetScale);

  const color = spec.change24h >= 0 ? '#d8e4ff' : '#d6b4c2';
  const accent = spec.change24h >= 0 ? '#2ee6a6' : '#ff4d6d';

  useFrame((state, dt) => {
    const t = state.clock.elapsedTime * spec.speed + spec.phase;
    if (groupRef.current) {
      groupRef.current.position.set(
        Math.cos(t) * spec.orbitRadius,
        Math.sin(t * 1.7 + spec.phase) * 0.22,
        Math.sin(t) * spec.orbitRadius,
      );
    }
    scaleRef.current = lerp(scaleRef.current, spec.targetScale, 1 - Math.exp(-dt * 5));
    if (meshRef.current) {
      meshRef.current.scale.setScalar(scaleRef.current);
      meshRef.current.rotation.y += dt * 0.45;
    }
  });

  return (
    <group>
      <OrbitRing radius={spec.orbitRadius} />
      <group ref={groupRef}>
        <mesh
          ref={meshRef}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(spec);
          }}
        >
          <sphereGeometry args={[1, 28, 28]} />
          <meshStandardMaterial
            color={color}
            emissive={selected ? '#ffffff' : accent}
            emissiveIntensity={selected ? 0.35 : 0.14}
            roughness={0.32}
            metalness={0.55}
          />
          {spec.hasRing && (
            <mesh rotation={[Math.PI / 2.4, 0.2, 0]}>
              <ringGeometry args={[1.35, 1.85, 48]} />
              <meshBasicMaterial color={accent} transparent opacity={0.32} side={THREE.DoubleSide} />
            </mesh>
          )}
        </mesh>

        <Html distanceFactor={15} position={[0, spec.targetScale + 0.38, 0]} center>
          <button
            onClick={() => onSelect(spec)}
            className={`num pointer-events-auto flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] backdrop-blur-md transition ${
              selected
                ? 'border-white/50 bg-white/20 text-white shadow-[0_0_15px_rgba(255,255,255,0.25)]'
                : 'border-white/15 bg-black/65 text-white/85 hover:border-white/35'
            }`}
          >
            <span className="font-semibold">{spec.symbol}</span>
            <span className={spec.change24h >= 0 ? 'text-bull' : 'text-bear'}>
              {fmtPct(spec.change24h, 1)}
            </span>
          </button>
        </Html>
      </group>
    </group>
  );
}

function LiquidityCore() {
  const coreRef = useRef<THREE.Mesh>(null);
  useFrame((_, dt) => {
    if (coreRef.current) coreRef.current.rotation.y += dt * 0.2;
  });
  return (
    <group>
      <mesh ref={coreRef}>
        <icosahedronGeometry args={[1.05, 3]} />
        <meshStandardMaterial
          color="#f4f6fb"
          emissive="#c9d6ff"
          emissiveIntensity={0.55}
          wireframe
        />
      </mesh>
      <mesh>
        <sphereGeometry args={[0.72, 32, 32]} />
        <meshBasicMaterial color="#e8edf8" transparent opacity={0.85} />
      </mesh>
      <pointLight intensity={2.4} distance={32} color="#dce6ff" />
    </group>
  );
}

function activeSessionLabel(): { name: string; weight: number } {
  const h = new Date().getUTCHours();
  if (h >= 13 && h < 17) return { name: 'LDN × NY OVERLAP', weight: 1.35 };
  if (h >= 13 && h < 22) return { name: 'NEW YORK SESSION', weight: 1.2 };
  if (h >= 7 && h < 16) return { name: 'LONDON SESSION', weight: 1.15 };
  return { name: 'ASIA-PACIFIC SESSION', weight: 1.0 };
}

export function OrbitWorkspace() {
  const activeSymbol = useTerminal((s) => s.symbol);
  const setSymbol = useTerminal((s) => s.setSymbol);
  const minis = useTerminal((s) => s.minis);

  const [metric, setMetric] = useState<OrbitMetric>('mcap');
  const [overview, setOverview] = useState<MarketOverview>(() => fallbackMarketOverview());

  useEffect(() => {
    let cancelled = false;
    void hubGet('/api/marketcap/overview?limit=20', fallbackMarketOverview).then((res) => {
      if (!cancelled) setOverview(res);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const session = activeSessionLabel();

  const planets = useMemo<PlanetSpec[]>(() => {
    const tradable: MarketAsset[] = overview.assets
      .filter((a) => !['USDT', 'USDC', 'DAI', 'FDUSD'].includes(a.symbol))
      .slice(0, 10);

    return tradable.map((a, idx) => {
      const pair = `${a.symbol}USDT`;
      const live = minis[pair];
      const price = live?.price ?? a.price;
      const change24h = live?.change ?? a.change_24h;
      const volume24h = live?.quoteVolume ? live.quoteVolume * 1.6 : a.volume_24h;

      let rawScore = 0.5;
      if (metric === 'mcap') {
        rawScore = Math.log10(Math.max(1e8, a.market_cap)) - 8.5; // ~1.5 .. 4.0
        rawScore = clamp(rawScore / 3.8, 0.18, 1.0);
      } else if (metric === 'volatility') {
        rawScore = clamp(Math.abs(change24h) / 9.0, 0.18, 1.0);
      } else {
        // Session turnover intensity (Vol / MCap velocity * session multiplier)
        const turnover = (volume24h / Math.max(1, a.market_cap)) * 12 * session.weight;
        rawScore = clamp(turnover, 0.18, 1.0);
      }

      return {
        symbol: a.symbol,
        pair,
        name: a.name,
        price,
        marketCap: a.market_cap,
        volume24h,
        change24h,
        orbitRadius: 2.6 + idx * 1.12,
        speed: (0.28 / Math.sqrt(1 + idx * 0.55)) * (1 + Math.min(0.6, Math.abs(change24h) * 0.05)),
        phase: idx * 1.93,
        targetScale: 0.22 + rawScore * 0.62,
        hasRing: idx < 3 || Math.abs(change24h) > 5,
      };
    });
  }, [overview.assets, minis, metric, session.weight]);

  const selectedPlanet =
    planets.find((p) => p.pair === activeSymbol) ?? planets[0];

  const handleSelect = (p: PlanetSpec) => {
    if ((WATCHLIST as readonly string[]).includes(p.pair)) {
      setSymbol(p.pair);
    }
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-12 gap-3">
      {/* 3D Solar System Canvas */}
      <Glass
        title={
          <>
            <Compass className="h-3.5 w-3.5 text-white/70" />
            <span>Market Orbit · 3D Liquidity Solar System</span>
          </>
        }
        right={
          <SegmentedControl
            value={metric}
            onChange={setMetric}
            options={[
              { id: 'mcap', label: 'Market Cap' },
              { id: 'volatility', label: 'Volatility' },
              { id: 'session', label: 'Session Flow' },
            ]}
          />
        }
        className="col-span-12 lg:col-span-9"
        bodyClassName="flex flex-col"
      >
        <div className="grid grid-cols-2 gap-4 border-b border-white/[0.05] px-4 py-2.5 sm:grid-cols-4">
          <Stat label="Global Crypto Cap" value={`$${fmtCompact(overview.global.total_market_cap)}`} />
          <Stat label="24h Global Volume" value={`$${fmtCompact(overview.global.total_volume_24h)}`} />
          <Stat label="BTC / ETH Dom" value={`${overview.global.btc_dominance.toFixed(1)}% / ${overview.global.eth_dominance.toFixed(1)}%`} />
          <Stat
            label="Active Session"
            value={session.name}
            sub={`Source: ${overview.provider.toUpperCase()}`}
          />
        </div>

        <div className="relative min-h-[340px] flex-1">
          <Canvas dpr={[1, 2]} camera={{ position: [0, 9.5, 15.5], fov: 45 }}>
            <ambientLight intensity={0.45} />
            <LiquidityCore />
            {planets.map((p) => (
              <PlanetNode
                key={p.symbol}
                spec={p}
                selected={selectedPlanet?.symbol === p.symbol}
                onSelect={handleSelect}
              />
            ))}
            <OrbitControls enablePan={false} minDistance={6} maxDistance={28} maxPolarAngle={Math.PI / 2.02} />
          </Canvas>

          <div className="pointer-events-none absolute bottom-3 left-4 flex items-center gap-2 text-[10px] text-haze">
            <span className="rounded-md border border-white/10 bg-black/55 px-2.5 py-1">
              Planet Radius ∝ {metric === 'mcap' ? 'Log Market Cap' : metric === 'volatility' ? '24h |Δ%| Realized Vol' : 'Session Volume / Cap Velocity'} · Orbital ω ∝ Momentum
            </span>
          </div>
        </div>
      </Glass>

      {/* Right Orbital Telemetry & Body Ranking */}
      <Glass
        delay={0.06}
        title={
          <>
            <Sparkles className="h-3.5 w-3.5 text-white/70" />
            <span>Orbital Inspector</span>
          </>
        }
        right={
          <span className="inline-flex items-center gap-1 text-[10px] text-haze">
            <Clock className="h-3 w-3" />
            UTC {new Date().getUTCHours().toString().padStart(2, '0')}:00
          </span>
        }
        className="col-span-12 lg:col-span-3"
        bodyClassName="flex flex-col"
      >
        {selectedPlanet && (
          <div className="border-b border-white/[0.06] bg-white/[0.02] p-3.5">
            <div className="flex items-baseline justify-between">
              <div>
                <div className="text-sm font-semibold text-white">{selectedPlanet.name}</div>
                <div className="num text-[10px] text-haze">{selectedPlanet.pair} · ORBIT R={selectedPlanet.orbitRadius.toFixed(1)} AU</div>
              </div>
              <div className="text-right">
                <div className="num text-sm font-semibold text-white">{fmtPrice(selectedPlanet.price)}</div>
                <div className={`num text-[11px] ${selectedPlanet.change24h >= 0 ? 'text-bull' : 'text-bear'}`}>
                  {fmtPct(selectedPlanet.change24h)}
                </div>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
              <div className="rounded-lg border border-white/[0.06] bg-black/30 p-2">
                <div className="text-[9px] text-haze">MARKET CAP</div>
                <div className="num font-medium text-white">${fmtCompact(selectedPlanet.marketCap)}</div>
              </div>
              <div className="rounded-lg border border-white/[0.06] bg-black/30 p-2">
                <div className="text-[9px] text-haze">24H TURNOVER</div>
                <div className="num font-medium text-white">${fmtCompact(selectedPlanet.volume24h)}</div>
              </div>
            </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto divide-y divide-white/[0.04]">
          {planets.map((p, i) => {
            const active = selectedPlanet?.symbol === p.symbol;
            return (
              <button
                key={p.symbol}
                onClick={() => handleSelect(p)}
                className={`flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs transition ${
                  active ? 'bg-white/[0.08] text-white' : 'text-white/80 hover:bg-white/[0.03]'
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <span className="num w-4 text-[10px] text-haze">#{i + 1}</span>
                  <div>
                    <div className="font-medium">{p.symbol}</div>
                    <div className="num text-[10px] text-haze">${fmtCompact(p.marketCap, 1)}</div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="num font-medium">{fmtPrice(p.price)}</div>
                  <div className={`num text-[10px] ${p.change24h >= 0 ? 'text-bull' : 'text-bear'}`}>
                    {fmtPct(p.change24h, 2)}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </Glass>
    </div>
  );
}
