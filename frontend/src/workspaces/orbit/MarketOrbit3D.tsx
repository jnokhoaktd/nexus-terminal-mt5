import { Html, Line, OrbitControls } from '@react-three/drei';
import { Canvas, useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';

export interface OrbitPlanetData {
  id: string;
  label: string;
  subtitle: string;
  radius: number;
  orbitX: number;
  orbitZ: number;
  speed: number;
  phase: number;
  tint: string;
  accent: string;
  primaryMetric: string;
  secondaryMetric: string;
  changePct?: number;
  details: Array<{ label: string; value: string }>;
  tradableSymbol?: string;
}

function createPlanetTexture(tint: string, accent: string, seed: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, 256, 128);
    // Subtle mineral / atmospheric bands
    for (let y = 0; y < 128; y += 2) {
      const wave = Math.sin(y * 0.14 + seed) * 0.5 + 0.5;
      const noise = Math.cos(y * 0.43 - seed * 2) * 0.5 + 0.5;
      ctx.fillStyle = wave > 0.55 ? accent : 'rgba(255,255,255,0.08)';
      ctx.globalAlpha = 0.08 + noise * 0.18;
      ctx.fillRect(0, y, 256, 2 + (wave > 0.7 ? 3 : 0));
    }
    // Crater / cloud wisps
    ctx.globalAlpha = 0.14;
    for (let i = 0; i < 24; i++) {
      const cx = ((i * 53 + seed * 31) % 256);
      const cy = ((i * 37 + seed * 17) % 128);
      const rx = 6 + (i % 5) * 5;
      const ry = 2 + (i % 3) * 2;
      ctx.fillStyle = i % 2 === 0 ? '#ffffff' : '#000000';
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

const SUN_VERTEX = `
  varying vec3 vNormal;
  varying vec3 vPos;
  void main() {
    vNormal = normalize(normalMatrix * normal);
    vPos = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SUN_FRAGMENT = `
  uniform float uTime;
  varying vec3 vNormal;
  varying vec3 vPos;
  void main() {
    float n1 = sin(vPos.x * 4.0 + uTime * 1.1) * cos(vPos.y * 4.0 - uTime * 0.8) * sin(vPos.z * 4.0 + uTime * 0.6);
    float n2 = sin(vPos.x * 9.0 - uTime * 1.8) * sin(vPos.z * 8.0 + uTime * 1.4) * 0.4;
    float plasma = clamp(0.55 + (n1 + n2) * 0.45, 0.0, 1.0);
    float fresnel = pow(1.0 - max(dot(vNormal, vec3(0.0, 0.0, 1.0)), 0.0), 2.2);
    vec3 core = vec3(1.0, 0.93, 0.72);
    vec3 amber = vec3(0.96, 0.62, 0.14);
    vec3 deep = vec3(0.65, 0.28, 0.05);
    vec3 col = mix(deep, amber, plasma);
    col = mix(col, core, smoothstep(0.55, 1.0, plasma) + fresnel * 0.45);
    gl_FragColor = vec4(col, 1.0);
  }
`;

function GlowingSun() {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const uniforms = useMemo(() => ({ uTime: { value: 0 } }), []);

  useFrame(({ clock }) => {
    if (matRef.current) matRef.current.uniforms.uTime.value = clock.elapsedTime;
  });

  return (
    <group>
      <mesh>
        <sphereGeometry args={[1.15, 48, 48]} />
        <shaderMaterial
          ref={matRef}
          uniforms={uniforms}
          vertexShader={SUN_VERTEX}
          fragmentShader={SUN_FRAGMENT}
        />
      </mesh>
      {/* Inner soft corona */}
      <mesh scale={1.32}>
        <sphereGeometry args={[1.15, 32, 32]} />
        <meshBasicMaterial color="#F5A623" transparent opacity={0.14} depthWrite={false} />
      </mesh>
      {/* Outer wide atmospheric halo */}
      <mesh scale={1.75}>
        <sphereGeometry args={[1.15, 24, 24]} />
        <meshBasicMaterial color="#F5A623" transparent opacity={0.055} depthWrite={false} />
      </mesh>
    </group>
  );
}

function CosmicStarfieldAndMeteors() {
  const meteorRef = useRef<THREE.Group | null>(null);
  const starsGeo = useMemo(() => {
    const count = 700;
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const r = 20 + Math.random() * 40;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      pos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      pos[i * 3 + 1] = r * Math.cos(phi) * 0.65;
      pos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    return geo;
  }, []);

  const meteorSeeds = useMemo(
    () =>
      Array.from({ length: 4 }, (_, i) => ({
        offset: i * 3.1,
        y: 3.5 + i * 1.1,
        z: -9 - i * 2.2,
      })),
    [],
  );

  useFrame(({ clock }) => {
    if (!meteorRef.current) return;
    meteorRef.current.children.forEach((child, i) => {
      const s = meteorSeeds[i];
      const t = ((clock.elapsedTime * 0.55 + s.offset) % 10) / 10;
      child.position.set(-22 + t * 44, s.y - t * 6, s.z);
    });
  });

  return (
    <group>
      <points geometry={starsGeo}>
        <pointsMaterial color="#F4F4F6" size={0.09} transparent opacity={0.45} sizeAttenuation />
      </points>
      <group ref={meteorRef}>
        {meteorSeeds.map((_, i) => (
          <mesh key={i} rotation={[0, 0, -0.14]}>
            <boxGeometry args={[2.2, 0.018, 0.018]} />
            <meshBasicMaterial color="#F4F4F6" transparent opacity={0.35} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

function PlanetNode({
  planet,
  idx,
  paused,
  speedMult,
  selected,
  onSelect,
}: {
  planet: OrbitPlanetData;
  idx: number;
  paused: boolean;
  speedMult: number;
  selected: boolean;
  onSelect: (p: OrbitPlanetData) => void;
}) {
  const angleRef = useRef(planet.phase);
  const groupRef = useRef<THREE.Group | null>(null);
  const meshRef = useRef<THREE.Mesh | null>(null);

  const texture = useMemo(
    () => createPlanetTexture(planet.tint, planet.accent, idx + 1),
    [planet.tint, planet.accent, idx],
  );

  const orbitPoints = useMemo(() => {
    const pts: Array<[number, number, number]> = [];
    const segs = 96;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push([Math.cos(a) * planet.orbitX, 0, Math.sin(a) * planet.orbitZ]);
    }
    return pts;
  }, [planet.orbitX, planet.orbitZ]);

  useFrame((_, delta) => {
    if (!paused) {
      angleRef.current += delta * planet.speed * speedMult;
    }
    const x = Math.cos(angleRef.current) * planet.orbitX;
    const z = Math.sin(angleRef.current) * planet.orbitZ;
    if (groupRef.current) {
      groupRef.current.position.set(x, 0, z);
    }
    if (meshRef.current) {
      meshRef.current.rotation.y += delta * 0.25;
    }
  });

  return (
    <group>
      <Line
        points={orbitPoints}
        color={selected ? 'rgba(245,166,35,0.65)' : 'rgba(255,255,255,0.12)'}
        lineWidth={selected ? 1.5 : 0.8}
        transparent
        opacity={selected ? 0.8 : 0.4}
      />

      <group ref={groupRef} position={[Math.cos(planet.phase) * planet.orbitX, 0, Math.sin(planet.phase) * planet.orbitZ]}>
        <mesh
          ref={meshRef}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(planet);
          }}
        >
          <sphereGeometry args={[planet.radius, 36, 36]} />
          <meshStandardMaterial
            map={texture}
            roughness={0.55}
            metalness={0.22}
            emissive={selected ? '#F5A623' : '#111318'}
            emissiveIntensity={selected ? 0.25 : 0.12}
          />
        </mesh>

        {/* Selection ring */}
        {selected && (
          <mesh rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[planet.radius * 1.32, planet.radius * 1.44, 48]} />
            <meshBasicMaterial color="#F5A623" side={THREE.DoubleSide} transparent opacity={0.85} />
          </mesh>
        )}

        {/* Minimal Floating Glass Pill Label */}
        <Html position={[0, planet.radius + 0.42, 0]} center distanceFactor={14} zIndexRange={[10, 0]}>
          <button
            type="button"
            onClick={() => onSelect(planet)}
            className={`px-2 py-0.5 rounded-full border backdrop-blur-md whitespace-nowrap transition-all ${
              selected
                ? 'bg-[#F5A623]/20 border-[#F5A623]/60 text-white'
                : 'bg-[#090a0f]/75 border-white/[0.12] text-[#E4E4E7] hover:border-white/30'
            }`}
          >
            <span className="text-[10px] font-medium tracking-wide">{planet.label}</span>
            <span className="ml-1.5 mono-num text-[9px] text-[#A1A1AA]">{planet.primaryMetric}</span>
          </button>
        </Html>
      </group>
    </group>
  );
}

export function MarketOrbit3D({
  planets,
  paused,
  speedMult,
  selectedId,
  onSelect,
}: {
  planets: OrbitPlanetData[];
  paused: boolean;
  speedMult: number;
  selectedId: string | null;
  onSelect: (p: OrbitPlanetData) => void;
}) {
  return (
    <Canvas
      dpr={[1, 2]}
      camera={{ position: [0, 9.8, 16.5], fov: 40, near: 0.1, far: 120 }}
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      className="w-full h-full"
    >
      <ambientLight intensity={0.35} />
      <pointLight position={[0, 0, 0]} intensity={2.6} color="#ffcf80" distance={45} decay={1.2} />
      <directionalLight position={[-10, 12, 8]} intensity={0.45} color="#cbd5e1" />

      <CosmicStarfieldAndMeteors />
      <GlowingSun />

      {planets.map((p, i) => (
        <PlanetNode
          key={p.id}
          planet={p}
          idx={i}
          paused={paused}
          speedMult={speedMult}
          selected={selectedId === p.id}
          onSelect={onSelect}
        />
      ))}

      <OrbitControls
        enableDamping
        dampingFactor={0.05}
        minDistance={6.5}
        maxDistance={28}
        maxPolarAngle={Math.PI * 0.49}
      />
    </Canvas>
  );
}
