import { OrbitControls } from '@react-three/drei';
import { Canvas, useFrame } from '@react-three/fiber';
import { Bloom, EffectComposer, Vignette } from '@react-three/postprocessing';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { marketBuffers } from '../../engine/ringBuffer';

const COLS = 44; // time window slices
const ROWS = 34; // price buckets

const LIQ_VERT = /* glsl */ `
  varying float vHeight;
  varying vec2 vUv;
  void main() {
    vHeight = position.y;
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const LIQ_FRAG = /* glsl */ `
  precision highp float;
  varying float vHeight;
  varying vec2 vUv;
  uniform float uTime;

  void main() {
    float h = clamp(vHeight / 2.6, 0.0, 1.0);

    vec3 baseCol   = vec3(0.04, 0.06, 0.15);
    vec3 silverCol = vec3(0.28, 0.42, 0.58);
    vec3 cyanCol   = vec3(0.10, 0.68, 0.86);
    vec3 whaleCol  = vec3(0.92, 0.62, 0.18);

    vec3 col = mix(baseCol, silverCol, smoothstep(0.02, 0.36, h));
    col = mix(col, cyanCol, smoothstep(0.32, 0.74, h));
    col = mix(col, whaleCol, smoothstep(0.74, 1.0, h));

    float band = smoothstep(0.075, 0.015, abs(fract(vHeight * 4.5) - 0.5));
    col += vec3(0.22, 0.78, 0.96) * band * h * 0.42;

    float shimmer = 0.94 + 0.06 * sin(uTime * 2.2 + vUv.x * 10.0 + vUv.y * 7.0);
    col *= shimmer;

    float alpha = 0.24 + smoothstep(0.02, 0.65, h) * 0.64;
    gl_FragColor = vec4(col, alpha);
  }
`;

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
  const shaderRef = useRef<THREE.ShaderMaterial | null>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const uniforms = useMemo(() => ({ uTime: { value: 0 } }), []);

  const { solidGeo, wireGeo } = useMemo(() => {
    const sGeo = new THREE.PlaneGeometry(11.8, 7.4, COLS - 1, ROWS - 1);
    sGeo.rotateX(-Math.PI / 2);
    const wGeo = sGeo.clone();
    return { solidGeo: sGeo, wireGeo: wGeo };
  }, []);

  const lastBuildKeyRef = useRef<string>('');
  const rawH = useMemo(() => new Float32Array(COLS * ROWS), []);

  useFrame(({ clock }) => {
    if (shaderRef.current) {
      shaderRef.current.uniforms.uTime.value = clock.getElapsedTime();
    }

    const histAll = marketBuffers.depthHistory;
    if (histAll.length < 2) return;
    const latestTs = histAll[histAll.length - 1]?.ts ?? 0;
    const buildKey = `${latestTs}:${histAll.length}:${depthLevels}:${historyWindow}:${intensity.toFixed(2)}`;
    if (buildKey === lastBuildKeyRef.current) return;
    lastBuildKeyRef.current = buildKey;

    const hist = histAll.slice(-historyWindow);

    let minP = Infinity;
    let maxP = -Infinity;
    let maxVol = 0.001;
    for (const f of hist) {
      if (f.minPrice < minP) minP = f.minPrice;
      if (f.maxPrice > maxP) maxP = f.maxPrice;
      for (const b of f.bids.slice(0, depthLevels)) {
        if (b.size > maxVol) maxVol = b.size;
      }
      for (const a of f.asks.slice(0, depthLevels)) {
        if (a.size > maxVol) maxVol = a.size;
      }
    }
    const span = maxP - minP || 1;

    for (let r = 0; r < ROWS; r++) {
      const priceNorm = 1 - r / (ROWS - 1);
      const bucketPrice = minP + priceNorm * span;

      for (let c = 0; c < COLS; c++) {
        const idx = r * COLS + c;
        const frameIdx = Math.min(hist.length - 1, Math.floor((c / (COLS - 1)) * hist.length));
        const frame = hist[frameIdx];

        let vol = 0;
        const tolerance = span / ROWS;
        for (const b of frame.bids.slice(0, depthLevels)) {
          if (Math.abs(b.price - bucketPrice) <= tolerance * 0.9) vol += b.size;
        }
        for (const a of frame.asks.slice(0, depthLevels)) {
          if (Math.abs(a.price - bucketPrice) <= tolerance * 0.9) vol += a.size;
        }

        const norm = Math.min(1, (vol / maxVol) * intensity * 0.85);
        rawH[idx] = Math.pow(norm, 0.82) * 2.45;
      }
    }

    const sPos = solidGeo.attributes.position as THREE.BufferAttribute;
    const wPos = wireGeo.attributes.position as THREE.BufferAttribute;
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const idx = r * COLS + c;
        let sum = rawH[idx] * 2;
        let weight = 2;
        if (r > 0) { sum += rawH[(r - 1) * COLS + c]; weight += 1; }
        if (r < ROWS - 1) { sum += rawH[(r + 1) * COLS + c]; weight += 1; }
        if (c > 0) { sum += rawH[r * COLS + (c - 1)]; weight += 1; }
        if (c < COLS - 1) { sum += rawH[r * COLS + (c + 1)]; weight += 1; }
        const h = sum / weight;
        sPos.setY(idx, h);
        wPos.setY(idx, h + 0.015);
      }
    }

    sPos.needsUpdate = true;
    wPos.needsUpdate = true;

    const trail = trailRef.current;
    if (trail) {
      for (let c = 0; c < COLS; c++) {
        const frameIdx = Math.min(hist.length - 1, Math.floor((c / (COLS - 1)) * hist.length));
        const frame = hist[frameIdx];
        const x = -5.9 + (c / (COLS - 1)) * 11.8;
        const pNorm = (frame.midPrice - minP) / span;
        const z = (0.5 - pNorm) * 7.4;
        const isLast = c === COLS - 1;
        dummy.position.set(x, isLast ? 0.5 : 0.32, z);
        dummy.scale.setScalar(isLast ? 1.7 : 0.78);
        dummy.updateMatrix();
        trail.setMatrixAt(c, dummy.matrix);
      }
      trail.instanceMatrix.needsUpdate = true;
    }
  });

  return (
    <group position={[0, -1.0, 0]}>
      <mesh geometry={solidGeo}>
        <shaderMaterial
          ref={shaderRef}
          vertexShader={LIQ_VERT}
          fragmentShader={LIQ_FRAG}
          uniforms={uniforms}
          transparent
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>

      <mesh geometry={wireGeo}>
        <meshBasicMaterial
          color="#38bdf8"
          wireframe
          transparent
          opacity={0.14}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </mesh>

      <instancedMesh ref={trailRef} args={[undefined, undefined, COLS]}>
        <sphereGeometry args={[0.08, 12, 12]} />
        <meshBasicMaterial color="#fbbf24" toneMapped={false} />
      </instancedMesh>

      <gridHelper
        args={[12.4, 24, '#22d3ee', '#1e293b']}
        position={[0, -0.02, 0]}
        material-opacity={0.2}
        material-transparent
      />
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
      dpr={[1, 1.5]}
      camera={{ position: [0, 6.2, 10.6], fov: 38, near: 0.1, far: 90 }}
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      className="w-full h-full"
    >
      <ambientLight intensity={0.5} />
      <directionalLight position={[6, 10, 8]} intensity={1.1} color="#e0f2fe" />
      <pointLight position={[-6, 4, -4]} intensity={0.8} color="#38bdf8" distance={22} />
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
      <EffectComposer multisampling={0}>
        <Bloom luminanceThreshold={0.76} mipmapBlur levels={4} intensity={0.42} radius={0.52} />
        <Vignette eskil={false} offset={0.24} darkness={0.38} />
      </EffectComposer>
    </Canvas>
  );
}
