import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { WorkspaceId } from '../engine/types';
import { useTerminalStore } from '../store/useTerminalStore';

const NEBULA_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// GPU-optimized 3-octave Domain-Warped FBM Volumetric Nebula Shader (60+ FPS on iGPU)
const NEBULA_FRAG = /* glsl */ `
  precision mediump float;
  varying vec2 vUv;
  uniform float uTime;
  uniform float uIntensity;
  uniform vec2 uMouse;
  uniform vec3 uAccentA;
  uniform vec3 uAccentB;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float amp = 0.52;
    mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 3; i++) {
      v += amp * noise(p);
      p = rot * p * 2.04 + vec2(1.7, 9.2);
      amp *= 0.5;
    }
    return v;
  }

  void main() {
    vec2 uv = (vUv - 0.5) * 2.0;
    uv.x *= 1.65;
    uv += uMouse * 0.06;

    float t = uTime * 0.04;
    vec2 q = vec2(
      fbm(uv * 1.1 + vec2(t * 0.7, -t * 0.4)),
      fbm(uv * 1.1 + vec2(-t * 0.5, t * 0.8) + 4.3)
    );
    float f = fbm(uv * 1.35 + 1.85 * q + vec2(t * 0.25, -t * 0.2));

    float bandAngle = uv.y * 0.82 - uv.x * 0.36;
    float galacticBand = exp(-2.1 * bandAngle * bandAngle);
    float coreGlow = exp(-1.15 * dot(uv - vec2(0.1, -0.05), uv - vec2(0.1, -0.05)));

    // Deep luxury obsidian midnight base (never flat #000)
    vec3 col = vec3(0.020, 0.028, 0.068);
    vec3 indigo = vec3(0.055, 0.095, 0.25);
    vec3 violet = vec3(0.16, 0.072, 0.30);

    float cloud1 = smoothstep(0.20, 0.86, f);
    float cloud2 = smoothstep(0.30, 0.88, length(q));
    float filament = pow(smoothstep(0.46, 0.92, f * (0.65 + 0.65 * galacticBand)), 2.0);

    col = mix(col, indigo, cloud1 * 0.82);
    col = mix(col, violet, cloud2 * 0.50 * (0.45 + galacticBand));
    col += uAccentA * filament * 0.48;
    col += uAccentB * pow(coreGlow * cloud1, 1.5) * 0.38;

    // Smooth intensity scaling: 20% = subtle focused obsidian nebula, 100% = full vivid galaxy
    float normI = clamp((uIntensity - 0.2) / 0.8, 0.0, 1.0);
    float scale = mix(0.42, 1.24, normI);
    col *= scale;

    float vig = smoothstep(2.15, 0.35, length(uv * vec2(0.75, 1.0)));
    col *= mix(0.62, 1.06, vig);

    gl_FragColor = vec4(col, 1.0);
  }
`;

// 100% GPU-animated Starfield Shader (ZERO CPU matrix uploads per frame!)
const STAR_VERT = /* glsl */ `
  attribute float aScale;
  attribute float aPhase;
  attribute vec3 aColor;
  varying vec3 vColor;
  varying float vTwinkle;
  uniform float uTime;
  uniform float uIntensity;
  uniform float uPixelRatio;

  void main() {
    vColor = aColor;
    vTwinkle = 0.62 + 0.38 * sin(uTime * 1.9 + aPhase);

    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    float sizeFactor = mix(0.68, 1.18, clamp((uIntensity - 0.2) / 0.8, 0.0, 1.0));
    gl_PointSize = aScale * uPixelRatio * sizeFactor * (260.0 / max(8.0, -mvPosition.z));
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const STAR_FRAG = /* glsl */ `
  precision mediump float;
  varying vec3 vColor;
  varying float vTwinkle;
  uniform float uIntensity;

  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    if (d > 0.5) discard;
    float core = smoothstep(0.5, 0.05, d);
    float alpha = core * core * vTwinkle * mix(0.42, 0.96, clamp((uIntensity - 0.2) / 0.8, 0.0, 1.0));
    gl_FragColor = vec4(vColor, alpha);
  }
`;

const WORKSPACE_CAMERA: Record<
  WorkspaceId,
  { pos: [number, number, number]; look: [number, number, number]; accentA: [number, number, number]; accentB: [number, number, number] }
> = {
  overview: { pos: [0, 0.4, 24], look: [0, 0, 0], accentA: [0.10, 0.72, 0.92], accentB: [0.96, 0.65, 0.16] },
  orbit: { pos: [2.8, 1.8, 20], look: [0, 0.2, 0], accentA: [0.22, 0.64, 1.0], accentB: [0.98, 0.70, 0.22] },
  orderflow: { pos: [-2.0, -0.5, 22], look: [0.4, 0, 0], accentA: [0.08, 0.82, 0.78], accentB: [0.85, 0.45, 0.22] },
  liqmap: { pos: [1.6, -1.2, 21], look: [-0.3, 0.2, 0], accentA: [0.14, 0.85, 0.96], accentB: [0.62, 0.32, 0.95] },
  macro: { pos: [-1.2, 1.4, 25], look: [0, -0.2, 0], accentA: [0.18, 0.58, 0.95], accentB: [0.94, 0.62, 0.18] },
  journal: { pos: [1.8, 0.7, 22], look: [-0.2, 0, 0], accentA: [0.12, 0.80, 0.88], accentB: [0.95, 0.52, 0.32] },
  quantlab: { pos: [-1.5, 1.1, 21.5], look: [0.2, 0.1, 0], accentA: [0.22, 0.85, 0.98], accentB: [0.85, 0.42, 0.15] },
};

function VolumetricNebulaBackdrop({
  intensity,
  mouseRef,
  workspace,
}: {
  intensity: number;
  mouseRef: React.MutableRefObject<{ x: number; y: number }>;
  workspace: WorkspaceId;
}) {
  const matRef = useRef<THREE.ShaderMaterial | null>(null);
  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uIntensity: { value: intensity },
      uMouse: { value: new THREE.Vector2(0, 0) },
      uAccentA: { value: new THREE.Color(0.1, 0.72, 0.92) },
      uAccentB: { value: new THREE.Color(0.96, 0.65, 0.16) },
    }),
    [],
  );

  const targetA = useMemo(() => new THREE.Color(), []);
  const targetB = useMemo(() => new THREE.Color(), []);

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    if (!matRef.current) return;
    matRef.current.uniforms.uTime.value += dt;
    matRef.current.uniforms.uIntensity.value = THREE.MathUtils.lerp(
      matRef.current.uniforms.uIntensity.value,
      intensity,
      1 - Math.exp(-dt * 5),
    );
    matRef.current.uniforms.uMouse.value.x = THREE.MathUtils.lerp(
      matRef.current.uniforms.uMouse.value.x,
      mouseRef.current.x,
      1 - Math.exp(-dt * 4),
    );
    matRef.current.uniforms.uMouse.value.y = THREE.MathUtils.lerp(
      matRef.current.uniforms.uMouse.value.y,
      mouseRef.current.y,
      1 - Math.exp(-dt * 4),
    );

    const cfg = WORKSPACE_CAMERA[workspace] || WORKSPACE_CAMERA.overview;
    targetA.setRGB(cfg.accentA[0], cfg.accentA[1], cfg.accentA[2]);
    targetB.setRGB(cfg.accentB[0], cfg.accentB[1], cfg.accentB[2]);
    matRef.current.uniforms.uAccentA.value.lerp(targetA, 1 - Math.exp(-dt * 3));
    matRef.current.uniforms.uAccentB.value.lerp(targetB, 1 - Math.exp(-dt * 3));
  });

  return (
    <mesh position={[0, 0, -28]}>
      <planeGeometry args={[128, 76, 1, 1]} />
      <shaderMaterial
        ref={matRef}
        vertexShader={NEBULA_VERT}
        fragmentShader={NEBULA_FRAG}
        uniforms={uniforms}
        depthWrite={false}
      />
    </mesh>
  );
}

const STAR_COUNT = 3600;

function GpuStarfield({ intensity }: { intensity: number }) {
  const groupRef = useRef<THREE.Group | null>(null);
  const matRef = useRef<THREE.ShaderMaterial | null>(null);

  const geometry = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(STAR_COUNT * 3);
    const sc = new Float32Array(STAR_COUNT);
    const ph = new Float32Array(STAR_COUNT);
    const col = new Float32Array(STAR_COUNT * 3);

    const palette = [
      new THREE.Color('#c8e6ff'),
      new THREE.Color('#f4f7ff'),
      new THREE.Color('#7dd3fc'),
      new THREE.Color('#fde68a'),
      new THREE.Color('#c4b5fd'),
    ];

    for (let i = 0; i < STAR_COUNT; i++) {
      const inSpiral = i < 1500;
      let x: number;
      let y: number;
      let z: number;

      if (inSpiral) {
        const arm = i % 3;
        const r = 3.5 + Math.pow(Math.random(), 0.72) * 32;
        const angle = (arm * Math.PI * 2) / 3 + r * 0.24 + (Math.random() - 0.5) * 0.9;
        x = Math.cos(angle) * r;
        y = Math.sin(angle) * r * 0.42 + x * 0.22 + (Math.random() - 0.5) * 3.8;
        z = -18 + (Math.random() - 0.5) * 26;
      } else {
        const radius = 14 + Math.random() * 42;
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        x = radius * Math.sin(phi) * Math.cos(theta);
        y = radius * Math.sin(phi) * Math.sin(theta) * 0.65;
        z = -6 - Math.abs(radius * Math.cos(phi)) * 0.75;
      }

      pos[i * 3] = x;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = z;

      sc[i] = inSpiral ? 0.55 + Math.random() * 1.15 : 0.45 + Math.random() * 1.05;
      ph[i] = Math.random() * Math.PI * 2;

      const c = palette[Math.floor(Math.random() * palette.length)];
      col[i * 3] = c.r;
      col[i * 3 + 1] = c.g;
      col[i * 3 + 2] = c.b;
    }

    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aScale', new THREE.BufferAttribute(sc, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(ph, 1));
    geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    return geo;
  }, []);

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uIntensity: { value: intensity },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) },
    }),
    [],
  );

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    if (groupRef.current) {
      groupRef.current.rotation.z += dt * 0.009;
      groupRef.current.rotation.y += dt * 0.004;
    }
    if (matRef.current) {
      matRef.current.uniforms.uTime.value += dt;
      matRef.current.uniforms.uIntensity.value = THREE.MathUtils.lerp(
        matRef.current.uniforms.uIntensity.value,
        intensity,
        1 - Math.exp(-dt * 5),
      );
    }
  });

  return (
    <group ref={groupRef}>
      <points geometry={geometry} frustumCulled={false}>
        <shaderMaterial
          ref={matRef}
          vertexShader={STAR_VERT}
          fragmentShader={STAR_FRAG}
          uniforms={uniforms}
          transparent
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </points>
    </group>
  );
}

function OrbitalComets({ intensity }: { intensity: number }) {
  const cometARef = useRef<THREE.Mesh | null>(null);
  const cometBRef = useRef<THREE.Mesh | null>(null);
  const shootRef = useRef<THREE.Mesh | null>(null);

  const arcGeoA = useMemo(() => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 64; i++) {
      const a = (i / 64) * Math.PI * 1.4 - 0.7;
      pts.push(new THREE.Vector3(Math.cos(a) * 19, Math.sin(a) * 8.5 - 1.5, -14 + Math.sin(a * 2) * 3));
    }
    return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 64, 0.025, 5, false);
  }, []);

  const arcGeoB = useMemo(() => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 64; i++) {
      const a = (i / 64) * Math.PI * 1.3 + 2.2;
      pts.push(new THREE.Vector3(Math.cos(a) * 24, Math.sin(a) * 10 + 1.2, -17 + Math.cos(a) * 3));
    }
    return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 64, 0.02, 5, false);
  }, []);

  useFrame((state) => {
    const t = state.clock.elapsedTime;
    if (cometARef.current) {
      const u = (t * 0.085) % 1;
      const a = u * Math.PI * 1.4 - 0.7;
      cometARef.current.position.set(Math.cos(a) * 19, Math.sin(a) * 8.5 - 1.5, -14 + Math.sin(a * 2) * 3);
    }
    if (cometBRef.current) {
      const u = (t * 0.06 + 0.45) % 1;
      const a = u * Math.PI * 1.3 + 2.2;
      cometBRef.current.position.set(Math.cos(a) * 24, Math.sin(a) * 10 + 1.2, -17 + Math.cos(a) * 3);
    }
    if (shootRef.current) {
      const cycle = t % 8.0;
      if (cycle < 1.0) {
        const p = cycle / 1.0;
        shootRef.current.visible = true;
        shootRef.current.position.set(-22 + p * 44, 13 - p * 18, -12);
        shootRef.current.scale.set(1, 0.6 + (1 - p) * 2.0, 1);
      } else {
        shootRef.current.visible = false;
      }
    }
  });

  const normI = Math.max(0, Math.min(1, (intensity - 0.2) / 0.8));
  const arcOpacity = 0.05 + normI * 0.18;

  return (
    <group>
      <mesh geometry={arcGeoA}>
        <meshBasicMaterial
          color="#38bdf8"
          transparent
          opacity={arcOpacity}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </mesh>
      <mesh geometry={arcGeoB}>
        <meshBasicMaterial
          color="#f5a623"
          transparent
          opacity={arcOpacity * 0.85}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </mesh>
      <mesh ref={cometARef}>
        <sphereGeometry args={[0.13, 10, 10]} />
        <meshBasicMaterial color="#7dd3fc" transparent opacity={0.45 + normI * 0.45} blending={THREE.AdditiveBlending} />
      </mesh>
      <mesh ref={cometBRef}>
        <sphereGeometry args={[0.11, 10, 10]} />
        <meshBasicMaterial color="#fde68a" transparent opacity={0.42 + normI * 0.45} blending={THREE.AdditiveBlending} />
      </mesh>
      <mesh ref={shootRef} rotation={[0, 0, -Math.PI / 3.2]}>
        <cylinderGeometry args={[0.012, 0.05, 2.6, 5]} />
        <meshBasicMaterial color="#e0f2fe" transparent opacity={0.4 + normI * 0.42} blending={THREE.AdditiveBlending} />
      </mesh>
    </group>
  );
}

function SpatialCameraRig({
  mouseRef,
  workspace,
}: {
  mouseRef: React.MutableRefObject<{ x: number; y: number }>;
  workspace: WorkspaceId;
}) {
  const { camera } = useThree();
  const targetPos = useMemo(() => new THREE.Vector3(), []);
  const targetLook = useMemo(() => new THREE.Vector3(), []);

  useFrame((state, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    const cfg = WORKSPACE_CAMERA[workspace] || WORKSPACE_CAMERA.overview;
    const t = state.clock.elapsedTime;
    const driftX = Math.sin(t * 0.16) * 0.55 + mouseRef.current.x * 1.8;
    const driftY = Math.cos(t * 0.13) * 0.38 + mouseRef.current.y * 1.1;

    targetPos.set(cfg.pos[0] + driftX, cfg.pos[1] + driftY, cfg.pos[2]);
    targetLook.set(cfg.look[0], cfg.look[1], cfg.look[2]);

    const smooth = 1 - Math.exp(-dt * 3.2);
    camera.position.lerp(targetPos, smooth);
    camera.lookAt(targetLook);
  });

  return null;
}

export function CosmicGalaxyScene() {
  const activeWorkspace = useTerminalStore((s) => s.activeWorkspace);
  const galaxyIntensity = useTerminalStore((s) => s.galaxyIntensity);
  const mouseRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      mouseRef.current.x = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
      mouseRef.current.y = -(e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);

  return (
    <div className="fixed inset-0 z-0 pointer-events-none" aria-hidden="true">
      <Canvas
        dpr={[1, 1.25]}
        camera={{ position: [0, 0.4, 24], fov: 50, near: 0.1, far: 140 }}
        gl={{ antialias: false, powerPreference: 'high-performance', alpha: false }}
      >
        <color attach="background" args={['#050712']} />
        <VolumetricNebulaBackdrop
          intensity={galaxyIntensity}
          mouseRef={mouseRef}
          workspace={activeWorkspace}
        />
        <GpuStarfield intensity={galaxyIntensity} />
        <OrbitalComets intensity={galaxyIntensity} />
        <SpatialCameraRig mouseRef={mouseRef} workspace={activeWorkspace} />
      </Canvas>
    </div>
  );
}
