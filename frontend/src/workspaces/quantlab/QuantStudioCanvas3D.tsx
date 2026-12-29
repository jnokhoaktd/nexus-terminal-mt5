import { OrbitControls } from '@react-three/drei';
import { Canvas, useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';

export interface LiveStudioMetrics {
  sourceBadge: string;
  spot: number | null;
  corr: number;
  volPct: number;
}

interface RealFeedBundle {
  klines: Array<{ o: number; h: number; l: number; c: number; v: number; tb: number }>;
  btcCloses: number[];
  bids: Array<[number, number]>;
  asks: Array<[number, number]>;
  sourceBadge: string;
  spot: number;
  corr: number;
  volPct: number;
}

/** Fetch real live market data directly from Binance public REST (PAXGUSDT gold proxy + BTCUSDT). */
async function fetchLiveStudioData(): Promise<RealFeedBundle | null> {
  const hosts = ['https://data-api.binance.vision', 'https://api.binance.com'];
  for (const host of hosts) {
    try {
      const [kRes, bRes, dRes] = await Promise.all([
        fetch(`${host}/api/v3/klines?symbol=PAXGUSDT&interval=1m&limit=64`),
        fetch(`${host}/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=64`),
        fetch(`${host}/api/v3/depth?symbol=PAXGUSDT&limit=20`),
      ]);
      if (!kRes.ok || !bRes.ok || !dRes.ok) continue;
      const kRaw = (await kRes.json()) as Array<Array<string | number>>;
      const bRaw = (await bRes.json()) as Array<Array<string | number>>;
      const dRaw = (await dRes.json()) as { bids: Array<[string, string]>; asks: Array<[string, string]> };
      if (!kRaw.length || !bRaw.length) continue;

      const klines = kRaw.map((r) => ({
        o: +r[1],
        h: +r[2],
        l: +r[3],
        c: +r[4],
        v: +r[5],
        tb: +r[9],
      }));
      const btcCloses = bRaw.map((r) => +r[4]);
      const bids: Array<[number, number]> = (dRaw.bids || []).map(([p, q]) => [+p, +q]);
      const asks: Array<[number, number]> = (dRaw.asks || []).map(([p, q]) => [+p, +q]);

      // Compute real Pearson correlation between PAXGUSDT & BTCUSDT M1 log returns
      const n = Math.min(klines.length, btcCloses.length);
      const rA: number[] = [];
      const rB: number[] = [];
      for (let i = 1; i < n; i++) {
        rA.push(Math.log(Math.max(1e-9, klines[i].c / klines[i - 1].c)));
        rB.push(Math.log(Math.max(1e-9, btcCloses[i] / btcCloses[i - 1])));
      }
      const meanA = rA.reduce((a, b) => a + b, 0) / Math.max(1, rA.length);
      const meanB = rB.reduce((a, b) => a + b, 0) / Math.max(1, rB.length);
      let num = 0;
      let denA = 0;
      let denB = 0;
      for (let i = 0; i < rA.length; i++) {
        const da = rA[i] - meanA;
        const db = rB[i] - meanB;
        num += da * db;
        denA += da * da;
        denB += db * db;
      }
      const corr = denA > 0 && denB > 0 ? Math.max(-0.92, Math.min(0.92, num / Math.sqrt(denA * denB))) : 0.35;
      const volPct = Math.sqrt(denA / Math.max(1, rA.length)) * Math.sqrt(1440) * 100;

      return {
        klines,
        btcCloses,
        bids,
        asks,
        sourceBadge: 'BINANCE_LIVE:PAXGUSDT × BTCUSDT',
        spot: klines[klines.length - 1].c,
        corr,
        volPct,
      };
    } catch {
      continue;
    }
  }
  return null;
}

/** Lab 01: 3D Orderbook / Liquidity Voxels (Orange-Copper Bid/Buy vs Cyan-Violet Ask/Sell). */
function VoxelsScene({ data }: { data: RealFeedBundle | null }) {
  const groupRef = useRef<THREE.Group>(null);
  const voxels = useMemo(() => {
    const out: Array<{ pos: [number, number, number]; scale: [number, number, number]; color: string }> = [];
    if (!data || !data.klines.length) return out;
    const bars = data.klines.slice(-36);
    const minP = Math.min(...bars.map((b) => b.l));
    const maxP = Math.max(...bars.map((b) => b.h));
    const spanP = Math.max(1e-6, maxP - minP);
    const maxV = Math.max(1e-6, ...bars.map((b) => b.v));

    bars.forEach((b, idx) => {
      const x = (idx / Math.max(1, bars.length - 1) - 0.5) * 5.6;
      const midNorm = ((b.c - minP) / spanP - 0.5) * 3.4;
      const buyShare = b.v > 0 ? b.tb / b.v : 0.5;
      const buyH = Math.max(0.08, (b.v * buyShare) / maxV * 2.1);
      const sellH = Math.max(0.08, (b.v * (1 - buyShare)) / maxV * 2.1);

      out.push({
        pos: [x, buyH / 2 - 0.65, midNorm - 0.16],
        scale: [0.11, buyH, 0.16],
        color: buyShare > 0.55 ? '#ff9f43' : '#d96b27',
      });
      out.push({
        pos: [x, sellH / 2 - 0.65, midNorm + 0.16],
        scale: [0.11, sellH, 0.16],
        color: buyShare < 0.45 ? '#38e8ff' : '#6c5ce7',
      });
    });
    return out;
  }, [data]);

  useFrame((s) => {
    if (groupRef.current) groupRef.current.position.y = Math.sin(s.clock.elapsedTime * 0.9) * 0.04;
  });

  return (
    <group ref={groupRef}>
      <gridHelper args={[6.8, 18, '#283044', '#131824']} position={[0, -0.68, 0]} />
      {voxels.map((v, i) => (
        <mesh key={i} position={v.pos} scale={v.scale}>
          <boxGeometry args={[1, 1, 1]} />
          <meshStandardMaterial color={v.color} emissive={v.color} emissiveIntensity={0.35} roughness={0.28} metalness={0.45} />
        </mesh>
      ))}
    </group>
  );
}

/** Shared Parametric 3D Surface for Labs 02, 04, 05, 06 with Cosmic Obsidian glowing wireframe. */
function ParametricTerrainScene({ labId, data }: { labId: string; data: RealFeedBundle | null }) {
  const N = 34;
  const { solidGeo, wireGeo } = useMemo(() => {
    const geo = new THREE.PlaneGeometry(5.6, 5.6, N - 1, N - 1);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const cols = new Float32Array(pos.count * 3);

    const rho = Math.abs(data?.corr ?? 0.58);
    const volScale = Math.min(2.2, Math.max(0.5, (data?.volPct ?? 1.0) * 0.65));

    for (let iz = 0; iz < N; iz++) {
      const v = iz / (N - 1); // 0..1
      for (let ix = 0; ix < N; ix++) {
        const u = ix / (N - 1); // 0..1
        const idx = iz * N + ix;
        let y = 0;
        let r = 0.2;
        let g = 0.6;
        let b = 0.9;

        if (labId === 'lab_02_tail_copula') {
          // Glowing Student-t Copula twin tail peaks at (0,0) and (1,1)
          const dLow = u * u + v * v;
          const dHigh = (1 - u) * (1 - u) + (1 - v) * (1 - v);
          const ridge = Math.exp(-6.5 * (u - v) * (u - v)) * (0.4 + rho * 0.8);
          const peaks = 2.1 * (Math.exp(-16 * dLow) + Math.exp(-16 * dHigh));
          y = ridge + peaks - 0.65;
          const hot = Math.min(1, peaks / 1.8);
          r = 0.16 + hot * 0.84;
          g = 0.24 + hot * 0.56;
          b = 0.45 + (1 - hot) * 0.45;
        } else if (labId === 'lab_04_market_impact') {
          // Square-Root Law of Market Impact waterfall decaying over time u
          const q = 0.1 + v * 0.9;
          const impact = Math.sqrt(q) * (0.35 + 0.65 * Math.exp(-u * 3.8)) * (1.2 + volScale * 0.45);
          y = impact - 0.55;
          const k = Math.min(1, impact / 1.8);
          r = 0.22 + k * 0.78;
          g = 0.18 + k * 0.48;
          b = 0.38 - k * 0.22;
        } else if (labId === 'lab_05_regime_slices') {
          // Evolving Return/Volatility Density Slices across Asian / London / NY sessions
          const shift = Math.sin(v * Math.PI * 2) * 0.12;
          const width = 0.08 + 0.06 * (1 + Math.sin(v * Math.PI * 3));
          const x = u * 2 - 1;
          const density = Math.exp(-((x - shift) ** 2) / (2 * width * width)) * (1.35 + volScale * 0.3);
          y = density - 0.55;
          const sess = v < 0.33 ? 0 : v < 0.66 ? 1 : 2;
          r = sess === 2 ? 0.95 : sess === 1 ? 0.25 : 0.48;
          g = sess === 1 ? 0.9 : 0.62;
          b = sess === 0 ? 0.98 : 0.72;
        } else {
          // Lab 06: Orderbook Reaction-Diffusion PDE Stability Surface
          const x = (u - 0.5) * 2;
          const spread = 0.22 + v * 0.85;
          const bidWall = Math.exp(-((x + 0.42) ** 2) / (2 * spread * spread));
          const askWall = Math.exp(-((x - 0.42) ** 2) / (2 * spread * spread));
          const decay = Math.exp(-v * 0.65);
          y = (bidWall + askWall) * 1.45 * decay - 0.55;
          const k = Math.min(1, (y + 0.55) / 1.6);
          r = x < 0 ? 0.15 + k * 0.2 : 0.28 + k * 0.68;
          g = x < 0 ? 0.35 + k * 0.62 : 0.22 + k * 0.35;
          b = 0.42 + k * 0.48;
        }

        pos.setY(idx, y);
        cols[idx * 3] = r;
        cols[idx * 3 + 1] = g;
        cols[idx * 3 + 2] = b;
      }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    geo.computeVertexNormals();

    const lineIndices: number[] = [];
    for (let z = 0; z < N; z++) {
      for (let x = 0; x < N; x++) {
        const i = z * N + x;
        if (x + 1 < N) lineIndices.push(i, i + 1);
        if (z + 1 < N) lineIndices.push(i, i + N);
      }
    }
    const wGeo = new THREE.BufferGeometry();
    wGeo.setAttribute('position', geo.attributes.position);
    wGeo.setAttribute('color', geo.attributes.color);
    wGeo.setIndex(lineIndices);
    return { solidGeo: geo, wireGeo: wGeo };
  }, [labId, data]);

  return (
    <group>
      <gridHelper args={[6.4, 16, '#232b3e', '#111622']} position={[0, -0.72, 0]} />
      <mesh geometry={solidGeo}>
        <meshStandardMaterial vertexColors transparent opacity={0.34} roughness={0.3} metalness={0.45} side={THREE.DoubleSide} />
      </mesh>
      <lineSegments geometry={wireGeo}>
        <lineBasicMaterial vertexColors transparent opacity={0.88} />
      </lineSegments>
    </group>
  );
}

/** Lab 03: Random vs Halton/Sobol-style Low-Discrepancy 3D Cloud. */
function SobolCloudScene() {
  const { rndPos, qmcPos } = useMemo(() => {
    const count = 512;
    const rndPos = new Float32Array(count * 3);
    const qmcPos = new Float32Array(count * 3);
    const vanDerCorput = (n: number, base: number) => {
      let v = 0;
      let f = 1 / base;
      let i = n;
      while (i > 0) {
        v += f * (i % base);
        i = Math.floor(i / base);
        f /= base;
      }
      return v;
    };
    let seed = 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < count; i++) {
      rndPos[i * 3] = (rand() - 0.5) * 4.4 - 1.5;
      rndPos[i * 3 + 1] = (rand() - 0.5) * 3.0;
      rndPos[i * 3 + 2] = (rand() - 0.5) * 3.6;

      qmcPos[i * 3] = (vanDerCorput(i + 1, 2) - 0.5) * 4.4 + 1.5;
      qmcPos[i * 3 + 1] = (vanDerCorput(i + 1, 3) - 0.5) * 3.0;
      qmcPos[i * 3 + 2] = (vanDerCorput(i + 1, 5) - 0.5) * 3.6;
    }
    return { rndPos, qmcPos };
  }, []);

  return (
    <group>
      <gridHelper args={[7.4, 18, '#232b3e', '#111622']} position={[0, -1.65, 0]} />
      <points>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[rndPos, 3]} />
        </bufferGeometry>
        <pointsMaterial size={0.08} color="#ff4d6d" transparent opacity={0.68} />
      </points>
      <points>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[qmcPos, 3]} />
        </bufferGeometry>
        <pointsMaterial size={0.09} color="#2ee6a6" transparent opacity={0.92} />
      </points>
    </group>
  );
}

export function QuantStudioCanvas3D({
  labId,
  autoRotate,
  onMetrics,
}: {
  labId: string;
  autoRotate: boolean;
  onMetrics: (m: LiveStudioMetrics) => void;
}) {
  const [data, setData] = useState<RealFeedBundle | null>(null);

  useEffect(() => {
    let alive = true;
    void fetchLiveStudioData().then((bundle) => {
      if (!alive || !bundle) return;
      setData(bundle);
      onMetrics({
        sourceBadge: bundle.sourceBadge,
        spot: bundle.spot,
        corr: bundle.corr,
        volPct: bundle.volPct,
      });
    });
    return () => {
      alive = false;
    };
  }, [onMetrics]);

  return (
    <Canvas dpr={[1, 2]} camera={{ position: [4.8, 3.3, 5.2], fov: 44 }}>
      <color attach="background" args={['#05070D']} />
      <ambientLight intensity={0.75} />
      <directionalLight position={[5, 8, 5]} intensity={1.15} color="#e2ecff" />
      <pointLight position={[-4, 3, -3]} intensity={0.75} color="#ff9f43" />
      <pointLight position={[4, 2, 4]} intensity={0.7} color="#38e8ff" />

      {labId === 'lab_01_dom_voxels' && <VoxelsScene data={data} />}
      {labId === 'lab_03_sobol_stress' && <SobolCloudScene />}
      {labId !== 'lab_01_dom_voxels' && labId !== 'lab_03_sobol_stress' && (
        <ParametricTerrainScene labId={labId} data={data} />
      )}

      <OrbitControls
        autoRotate={autoRotate}
        autoRotateSpeed={1.6}
        enablePan={false}
        minDistance={3.8}
        maxDistance={12}
      />
    </Canvas>
  );
}
