import { OrbitControls } from '@react-three/drei';
import { Canvas, useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { marketBuffers } from '../../engine/ringBuffer';

const COLS = 44; // time window slices
const ROWS = 34; // price buckets

function LiquidityMountains({
  depthLevels,
  historyWindow,
  intensity,
}: {
  depthLevels: number;
  historyWindow: number;
  intensity: number;
}) {
  const trailRef = useRef<THREE.InstancedMesh | null>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);

  const { solidGeo, wireGeo, colors } = useMemo(() => {
    const sGeo = new THREE.PlaneGeometry(11.5, 7.2, COLS - 1, ROWS - 1);
    sGeo.rotateX(-Math.PI / 2);
    const wGeo = sGeo.clone();
    const colArr = new Float32Array(COLS * ROWS * 3);
    sGeo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    return { solidGeo: sGeo, wireGeo: wGeo, colors: colArr };
  }, []);

  useFrame(() => {
    const histAll = marketBuffers.depthHistory;
    if (histAll.length < 2) return;
    const hist = histAll.slice(-historyWindow);

    let minP = Infinity;
    let maxP = -Infinity;
    let maxSz = 0.001;
    for (const f of hist) {
      if (f.minPrice < minP) minP = f.minPrice;
      if (f.maxPrice > maxP) maxP = f.maxPrice;
      const bLim = f.bids.slice(0, depthLevels);
      const aLim = f.asks.slice(0, depthLevels);
      for (const b of bLim) if (b.size > maxSz) maxSz = b.size;
      for (const a of aLim) if (a.size > maxSz) maxSz = a.size;
    }
    const spanP = Math.max(1e-9, maxP - minP);

    const sPos = solidGeo.attributes.position as THREE.BufferAttribute;
    const wPos = wireGeo.attributes.position as THREE.BufferAttribute;
    const colAttr = solidGeo.attributes.color as THREE.BufferAttribute;

    for (let r = 0; r < ROWS; r++) {
      // Price row (0 = high ask, ROWS-1 = low bid)
      const rowPrice = maxP - (r / (ROWS - 1)) * spanP;
      for (let c = 0; c < COLS; c++) {
        const idx = r * COLS + c;
        const hIdx = Math.min(hist.length - 1, Math.floor((c / (COLS - 1)) * (hist.length - 1)));
        const frame = hist[hIdx];

        let accum = 0;
        let isAsk = rowPrice >= frame.midPrice;
        const levels = isAsk ? frame.asks.slice(0, depthLevels) : frame.bids.slice(0, depthLevels);
        const bandwidth = spanP / (ROWS * 0.65);

        for (const lv of levels) {
          const d = (lv.price - rowPrice) / bandwidth;
          if (Math.abs(d) < 2.2) {
            accum += lv.size * Math.exp(-d * d * 0.9);
          }
        }

        const norm = Math.min(1, (accum / maxSz) * intensity * 0.72);
        const y = norm * 2.85;

        sPos.setY(idx, y);
        wPos.setY(idx, y + 0.015);

        // Volumetric silver/white mountain shading with subtle warm highlight on thickest walls
        let red = 0.06 + norm * 0.84;
        let grn = 0.065 + norm * 0.84;
        let blu = 0.08 + norm * 0.86;
        if (norm > 0.76) {
          const hot = (norm - 0.76) / 0.24;
          red = red * (1 - hot * 0.3) + 0.96 * hot * 0.3;
          grn = grn * (1 - hot * 0.3) + 0.68 * hot * 0.3;
          blu = blu * (1 - hot * 0.5) + 0.2 * hot * 0.5;
        }
        colors[idx * 3] = red;
        colors[idx * 3 + 1] = grn;
        colors[idx * 3 + 2] = blu;
      }
    }

    sPos.needsUpdate = true;
    wPos.needsUpdate = true;
    colAttr.needsUpdate = true;
    solidGeo.computeVertexNormals();

    // Update glowing live trail of mid-price spheres
    if (trailRef.current) {
      for (let i = 0; i < COLS; i++) {
        const hIdx = Math.min(hist.length - 1, Math.floor((i / (COLS - 1)) * (hist.length - 1)));
        const frame = hist[hIdx];
        const x = -5.75 + (i / (COLS - 1)) * 11.5;
        const z = -3.6 + (1 - (frame.midPrice - minP) / spanP) * 7.2;
        const isLast = i === COLS - 1;
        dummy.position.set(x, isLast ? 1.05 : 0.78, z);
        const s = isLast ? 0.16 : 0.065;
        dummy.scale.set(s, s, s);
        dummy.updateMatrix();
        trailRef.current.setMatrixAt(i, dummy.matrix);
      }
      trailRef.current.instanceMatrix.needsUpdate = true;
    }
  });

  return (
    <group position={[0, -0.8, 0]}>
      <gridHelper
        args={[12.5, 18, 'rgba(255,255,255,0.08)', 'rgba(255,255,255,0.025)']}
        position={[0, -0.02, 0]}
      />
      <mesh geometry={solidGeo}>
        <meshStandardMaterial
          vertexColors
          roughness={0.32}
          metalness={0.35}
          transparent
          opacity={0.82}
          side={THREE.DoubleSide}
        />
      </mesh>
      <mesh geometry={wireGeo}>
        <meshBasicMaterial color="#ffffff" wireframe transparent opacity={0.1} />
      </mesh>
      <instancedMesh ref={trailRef} args={[undefined, undefined, COLS]}>
        <sphereGeometry args={[1, 14, 14]} />
        <meshBasicMaterial color="#F5A623" />
      </instancedMesh>
    </group>
  );
}

export function LiquidityMap3D({
  depthLevels,
  historyWindow,
  intensity,
}: {
  depthLevels: number;
  historyWindow: number;
  intensity: number;
}) {
  return (
    <Canvas
      dpr={[1, 2]}
      camera={{ position: [0, 6.2, 10.6], fov: 38, near: 0.1, far: 80 }}
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      className="w-full h-full"
    >
      <fog attach="fog" args={['#050609', 13, 30]} />
      <ambientLight intensity={0.6} />
      <directionalLight position={[6, 10, 8]} intensity={1.3} color="#ffffff" />
      <pointLight position={[-6, 4, -4]} intensity={0.75} color="#f4f4f6" distance={18} />
      <LiquidityMountains
        depthLevels={depthLevels}
        historyWindow={historyWindow}
        intensity={intensity}
      />
      <OrbitControls
        enableDamping
        dampingFactor={0.05}
        minDistance={5}
        maxDistance={19}
        maxPolarAngle={Math.PI * 0.48}
      />
    </Canvas>
  );
}
