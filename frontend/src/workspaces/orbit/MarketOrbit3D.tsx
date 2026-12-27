import { Html, Line, OrbitControls } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Bloom, EffectComposer, Vignette } from '@react-three/postprocessing';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';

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

const SUN_VERT = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vPos;
  varying vec3 vViewDir;
  void main() {
    vPos = position;
    vNormal = normalize(normalMatrix * normal);
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

// Animated GLSL Solar Corona & Plasma Turbulence Shader
const SUN_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vNormal;
  varying vec3 vPos;
  varying vec3 vViewDir;
  uniform float uTime;

  float hash(vec3 p) {
    return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
  }

  float noise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x),
          mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
          mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
      f.z
    );
  }

  float fbm(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = p * 2.08 + vec3(1.3, 2.1, 0.7);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    float n = fbm(vPos * 2.6 + vec3(uTime * 0.35, -uTime * 0.22, uTime * 0.18));
    float fresnel = pow(1.0 - max(0.0, dot(vNormal, vViewDir)), 2.2);

    vec3 deepCore = vec3(0.95, 0.36, 0.06);
    vec3 plasma   = vec3(1.35, 0.78, 0.18);
    vec3 corona   = vec3(1.65, 1.38, 0.78);

    vec3 col = mix(deepCore, plasma, smoothstep(0.22, 0.78, n));
    col = mix(col, corona, clamp(fresnel * 1.15 + pow(n, 2.5) * 0.55, 0.0, 1.0));
    gl_FragColor = vec4(col, 1.0);
  }
`;

const FRESNEL_VERT = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vViewDir;
  void main() {
    vNormal = normalize(normalMatrix * normal);
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const FRESNEL_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vNormal;
  varying vec3 vViewDir;
  uniform vec3 uColor;
  uniform float uStrength;
  void main() {
    float rim = pow(1.0 - max(0.0, dot(vNormal, vViewDir)), 2.6);
    gl_FragColor = vec4(uColor * (1.35 * uStrength), rim * 0.85 * uStrength);
  }
`;

function createPlanetTexture(tint: string, accent: string, seed: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, 256, 128);
    for (let y = 0; y < 128; y += 2) {
      const wave = Math.sin(y * 0.16 + seed) * 0.5 + 0.5;
      const band = Math.cos(y * 0.42 - seed * 1.7) * 0.5 + 0.5;
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.08 + wave * band * 0.24;
      ctx.fillRect(0, y, 256, 2);
    }
    ctx.globalAlpha = 0.2;
    for (let i = 0; i < 18; i++) {
      const rx = ((Math.sin(i * 19.3 + seed) * 0.5 + 0.5) * 256) | 0;
      const ry = ((Math.cos(i * 11.7 - seed) * 0.5 + 0.5) * 128) | 0;
      const rad = 4 + (i % 7) * 2.2;
      ctx.beginPath();
      ctx.arc(rx, ry, rad, 0, Math.PI * 2);
      ctx.fillStyle = i % 2 === 0 ? accent : '#ffffff';
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function SolarCoronaSun() {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const haloRef = useRef<THREE.Mesh | null>(null);
  const uniforms = useMemo(() => ({ uTime: { value: 0 } }), []);
  const coronaUniforms = useMemo(
    () => ({ uColor: { value: new THREE.Color('#ffbe55') }, uStrength: { value: 1.35 } }),
    [],
  );

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (matRef.current) matRef.current.uniforms.uTime.value = t;
    if (haloRef.current) {
      const s = 1.0 + Math.sin(t * 1.9) * 0.04;
      haloRef.current.scale.setScalar(s);
    }
  });

  return (
    <group>
      <mesh>
        <sphereGeometry args={[1.25, 48, 48]} />
        <shaderMaterial
          ref={matRef}
          vertexShader={SUN_VERT}
          fragmentShader={SUN_FRAG}
          uniforms={uniforms}
          toneMapped={false}
        />
      </mesh>
      <mesh ref={haloRef}>
        <sphereGeometry args={[1.65, 36, 36]} />
        <shaderMaterial
          vertexShader={FRESNEL_VERT}
          fragmentShader={FRESNEL_FRAG}
          uniforms={coronaUniforms}
          transparent
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>
      <mesh rotation={[Math.PI / 2.2, 0.15, 0]}>
        <ringGeometry args={[1.55, 2.25, 64]} />
        <meshBasicMaterial
          color="#f5a623"
          transparent
          opacity={0.14}
          side={THREE.DoubleSide}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </mesh>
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
  positionMapRef,
}: {
  planet: OrbitPlanetData;
  idx: number;
  paused: boolean;
  speedMult: number;
  selected: boolean;
  onSelect: (p: OrbitPlanetData) => void;
  positionMapRef: React.MutableRefObject<Record<string, THREE.Vector3>>;
}) {
  const groupRef = useRef<THREE.Group | null>(null);
  const sphereRef = useRef<THREE.Mesh | null>(null);
  const angleRef = useRef(planet.phase);

  const texture = useMemo(
    () => createPlanetTexture(planet.tint, planet.accent, idx * 3.7 + 1.1),
    [planet.tint, planet.accent, idx],
  );

  const atmosphereUniforms = useMemo(
    () => ({
      uColor: { value: new THREE.Color(selected ? '#f5a623' : planet.accent) },
      uStrength: { value: selected ? 1.5 : 1.05 },
    }),
    [planet.accent, selected],
  );

  const orbitPts = useMemo(() => {
    const pts: Array<[number, number, number]> = [];
    const steps = 96;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      pts.push([Math.cos(a) * planet.orbitX, 0, Math.sin(a) * planet.orbitZ]);
    }
    return pts;
  }, [planet.orbitX, planet.orbitZ]);

  const trailGeo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(24 * 3), 3));
    return g;
  }, []);

  const trailLine = useMemo(
    () =>
      new THREE.Line(
        trailGeo,
        new THREE.LineBasicMaterial({
          color: selected ? '#fde68a' : planet.accent,
          transparent: true,
          opacity: selected ? 0.8 : 0.45,
          blending: THREE.AdditiveBlending,
        }),
      ),
    [trailGeo, selected, planet.accent],
  );

  useFrame((_, dt) => {
    if (!paused) {
      angleRef.current += dt * planet.speed * speedMult;
    }
    const a = angleRef.current;
    const x = Math.cos(a) * planet.orbitX;
    const z = Math.sin(a) * planet.orbitZ;
    const y = Math.sin(a * 2 + idx) * 0.24;

    if (groupRef.current) {
      groupRef.current.position.set(x, y, z);
    }
    if (!positionMapRef.current[planet.id]) {
      positionMapRef.current[planet.id] = new THREE.Vector3(x, y, z);
    } else {
      positionMapRef.current[planet.id].set(x, y, z);
    }
    if (sphereRef.current) {
      sphereRef.current.rotation.y += dt * 0.42;
    }

    // Update curved comet wake trail
    const posAttr = trailGeo.attributes.position as THREE.BufferAttribute;
    for (let k = 0; k < 24; k++) {
      const backA = a - k * 0.035;
      posAttr.setXYZ(
        k,
        Math.cos(backA) * planet.orbitX,
        Math.sin(backA * 2 + idx) * 0.24,
        Math.sin(backA) * planet.orbitZ,
      );
    }
    posAttr.needsUpdate = true;
  });

  const hasSaturnRing = idx % 2 === 0 || planet.radius >= 0.42;

  return (
    <group>
      <Line
        points={orbitPts}
        color={selected ? '#f5a623' : '#7dd3fc'}
        transparent
        opacity={selected ? 0.55 : 0.16}
        lineWidth={selected ? 1.6 : 0.85}
      />

      {/* Luminous curved comet tail */}
      <primitive object={trailLine} />

      <group ref={groupRef}>
        {/* Textured Planet Core */}
        <mesh
          ref={sphereRef}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(planet);
          }}
        >
          <sphereGeometry args={[planet.radius, 36, 36]} />
          <meshStandardMaterial
            map={texture}
            roughness={0.48}
            metalness={0.28}
            emissive={selected ? '#f5a623' : planet.accent}
            emissiveIntensity={selected ? 0.48 : 0.18}
          />
        </mesh>

        {/* Fresnel Atmospheric Glow Rim */}
        <mesh scale={1.24}>
          <sphereGeometry args={[planet.radius, 28, 28]} />
          <shaderMaterial
            vertexShader={FRESNEL_VERT}
            fragmentShader={FRESNEL_FRAG}
            uniforms={atmosphereUniforms}
            transparent
            blending={THREE.AdditiveBlending}
            depthWrite={false}
            toneMapped={false}
          />
        </mesh>

        {/* Saturn-like Multi-Band Translucent Orbital Ring */}
        {hasSaturnRing && (
          <group rotation={[Math.PI * 0.42, 0.25, idx * 0.3]}>
            <mesh>
              <ringGeometry args={[planet.radius * 1.45, planet.radius * 2.08, 48]} />
              <meshBasicMaterial
                color={selected ? '#fde68a' : planet.accent}
                transparent
                opacity={selected ? 0.42 : 0.22}
                side={THREE.DoubleSide}
                blending={THREE.AdditiveBlending}
                depthWrite={false}
              />
            </mesh>
            <mesh>
              <ringGeometry args={[planet.radius * 2.18, planet.radius * 2.32, 48]} />
              <meshBasicMaterial
                color="#e0f2fe"
                transparent
                opacity={0.14}
                side={THREE.DoubleSide}
                blending={THREE.AdditiveBlending}
                depthWrite={false}
              />
            </mesh>
          </group>
        )}

        {/* Crisp Floating Glass Label */}
        <Html position={[0, planet.radius + 0.42, 0]} center distanceFactor={15}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect(planet);
            }}
            className={`px-2.5 py-0.5 rounded-full border backdrop-blur-md whitespace-nowrap transition-all ${
              selected
                ? 'bg-[#f5a623]/25 border-[#f5a623]/75 text-[#fef3c7] shadow-[0_0_16px_rgba(245,166,35,0.45)]'
                : 'bg-[#090d1a]/75 border-white/15 text-[#F4F4F6] hover:border-[#38bdf8]/60'
            }`}
          >
            <span className="text-[10px] font-medium tracking-wide">{planet.label}</span>
            <span className="ml-1.5 mono-num text-[9px] text-[#7dd3fc]">{planet.primaryMetric}</span>
          </button>
        </Html>
      </group>
    </group>
  );
}

// Click-to-Fly-To Camera Controller smoothly gliding onto the selected planet
function OrbitCameraFlyController({
  selectedId,
  positionMapRef,
  controlsRef,
}: {
  selectedId: string | null;
  positionMapRef: React.MutableRefObject<Record<string, THREE.Vector3>>;
  controlsRef: React.MutableRefObject<OrbitControlsImpl | null>;
}) {
  const { camera } = useThree();
  const desiredTarget = useMemo(() => new THREE.Vector3(0, 0, 0), []);
  const desiredCamPos = useMemo(() => new THREE.Vector3(0, 9.8, 16.5), []);
  const prevSelected = useRef<string | null>(null);
  const flyingRef = useRef<boolean>(false);

  useFrame((_, dt) => {
    if (selectedId !== prevSelected.current) {
      prevSelected.current = selectedId;
      flyingRef.current = true;
    }

    const ctrl = controlsRef.current;
    if (!ctrl) return;

    if (selectedId && positionMapRef.current[selectedId]) {
      const p = positionMapRef.current[selectedId];
      desiredTarget.copy(p);
      ctrl.target.lerp(desiredTarget, Math.min(1, dt * 4.5));
      if (flyingRef.current) {
        desiredCamPos.set(p.x + 3.2, p.y + 2.4, p.z + 4.8);
        camera.position.lerp(desiredCamPos, Math.min(1, dt * 3.0));
        if (camera.position.distanceTo(desiredCamPos) < 0.25) {
          flyingRef.current = false;
        }
      }
    } else if (flyingRef.current) {
      desiredTarget.set(0, 0, 0);
      desiredCamPos.set(0, 9.8, 16.5);
      ctrl.target.lerp(desiredTarget, Math.min(1, dt * 3.5));
      camera.position.lerp(desiredCamPos, Math.min(1, dt * 2.6));
      if (camera.position.distanceTo(desiredCamPos) < 0.35) {
        flyingRef.current = false;
      }
    }
    ctrl.update();
  });

  return null;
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
  const positionMapRef = useRef<Record<string, THREE.Vector3>>({});
  const controlsRef = useRef<OrbitControlsImpl | null>(null);

  return (
    <Canvas
      dpr={[1, 1.5]}
      camera={{ position: [0, 9.8, 16.5], fov: 40, near: 0.1, far: 140 }}
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      className="w-full h-full"
    >
      <ambientLight intensity={0.42} />
      <pointLight position={[0, 0, 0]} intensity={3.2} color="#ffcf80" distance={55} decay={1.1} />
      <directionalLight position={[-10, 12, 8]} intensity={0.6} color="#bae6fd" />

      <SolarCoronaSun />

      {planets.map((p, i) => (
        <PlanetNode
          key={p.id}
          planet={p}
          idx={i}
          paused={paused}
          speedMult={speedMult}
          selected={selectedId === p.id}
          onSelect={onSelect}
          positionMapRef={positionMapRef}
        />
      ))}

      <OrbitControls
        ref={controlsRef}
        enableDamping
        dampingFactor={0.05}
        minDistance={3.2}
        maxDistance={30}
        maxPolarAngle={Math.PI * 0.49}
      />

      <OrbitCameraFlyController
        selectedId={selectedId}
        positionMapRef={positionMapRef}
        controlsRef={controlsRef}
      />

      <EffectComposer multisampling={0}>
        <Bloom luminanceThreshold={0.65} mipmapBlur levels={4} intensity={0.85} radius={0.65} />
        <Vignette eskil={false} offset={0.22} darkness={0.38} />
      </EffectComposer>
    </Canvas>
  );
}
