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

// Multi-octave FBM Volumetric Deep-Space Nebula Shader
const NEBULA_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform float uTime;
  uniform float uIntensity;
  uniform vec2 uMouse;
  uniform vec3 uAccentA;
  uniform vec3 uAccentB;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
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
    float amp = 0.5;
    mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 5; i++) {
      v += amp * noise(p);
      p = rot * p * 2.02 + vec2(1.7, 9.2);
      amp *= 0.52;
    }
    return v;
  }

  void main() {
    vec2 uv = (vUv - 0.5) * 2.0;
    uv.x *= 1.65;
    uv += uMouse * 0.08;

    float t = uTime * 0.045;

    // Domain warping for organic swirling galactic gas clouds
    vec2 q = vec2(
      fbm(uv * 1.15 + vec2(t * 0.7, -t * 0.4)),
      fbm(uv * 1.15 + vec2(-t * 0.5, t * 0.8) + 4.3)
    );
    vec2 r = vec2(
      fbm(uv * 1.45 + 2.2 * q + vec2(1.4, 7.1) + t * 0.35),
      fbm(uv * 1.45 + 2.2 * q + vec2(8.3, 2.8) - t * 0.30)
    );
    float f = fbm(uv * 1.35 + 1.9 * r);

    // Diagonal galactic core band
    float bandAngle = uv.y * 0.82 - uv.x * 0.36;
    float galacticBand = exp(-2.2 * bandAngle * bandAngle);
    float coreGlow = exp(-1.1 * dot(uv - vec2(0.12, -0.05), uv - vec2(0.12, -0.05)));

    // Deep obsidian midnight base (never flat #000)
    vec3 col = vec3(0.018, 0.025, 0.062);

    // Layered midnight indigo + obsidian violet nebula volumes
    vec3 indigo = vec3(0.055, 0.095, 0.26);
    vec3 violet = vec3(0.18, 0.075, 0.32);
    vec3 cyanFilament = uAccentA;
    vec3 goldDust = uAccentB;

    float cloud1 = smoothstep(0.22, 0.85, f);
    float cloud2 = smoothstep(0.32, 0.88, length(q));
    float filament = pow(smoothstep(0.48, 0.92, f * (0.65 + 0.65 * galacticBand)), 2.2);

    col = mix(col, indigo, cloud1 * 0.85);
    col = mix(col, violet, cloud2 * 0.55 * (0.45 + galacticBand));
    col += cyanFilament * filament * 0.52;
    col += goldDust * pow(coreGlow * cloud1, 1.55) * 0.42;

    // Subtle luminous nebula wisps
    float wisp = smoothstep(0.62, 0.96, r.x * r.y * 1.9);
    col += mix(cyanFilament, goldDust, 0.45) * wisp * 0.35 * galacticBand;

    // Scale with user's Galaxy Intensity slider while preserving deep-space richness
    float scale = mix(0.28, 1.28, clamp(uIntensity, 0.2, 1.0));
    col *= scale;

    // Gentle radial edge vignette
    float vig = smoothstep(2.15, 0.35, length(uv * vec2(0.75, 1.0)));
    col *= mix(0.55, 1.08, vig);

    gl_FragColor = vec4(col, 1.0);
  }
`;

const WORKSPACE_CAMERA: Record<
  WorkspaceId,
  { pos: [number, number, number]; look: [number, number, number]; accentA: [number, number, number]; accentB: [number, number, number] }
> = {
  overview: { pos: [0, 0.4, 24], look: [0, 0, 0], accentA: [0.10, 0.72, 0.92], accentB: [0.96, 0.65, 0.16] },
  orbit: { pos: [3.2, 2.2, 19], look: [0, 0.2, 0], accentA: [0.22, 0.64, 1.0], accentB: [0.98, 0.70, 0.22] },
  orderflow: { pos: [-2.4, -0.6, 22], look: [0.5, 0, 0], accentA: [0.08, 0.82, 0.78], accentB: [0.85, 0.45, 0.22] },
  liqmap: { pos: [1.8, -1.5, 20], look: [-0.4, 0.3, 0], accentA: [0.14, 0.85, 0.96], accentB: [0.62, 0.32, 0.95] },
  macro: { pos: [-1.4, 1.6, 25], look: [0, -0.2, 0], accentA: [0.18, 0.58, 0.95], accentB: [0.94, 0.62, 0.18] },
  journal: { pos: [2.2, 0.8, 21], look: [-0.2, 0, 0], accentA: [0.12, 0.80, 0.88], accentB: [0.95, 0.52, 0.32] },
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

  useFrame((_, dt) => {
    if (!matRef.current) return;
    matRef.current.uniforms.uTime.value += dt;
    matRef.current.uniforms.uIntensity.value = THREE.MathUtils.lerp(
      matRef.current.uniforms.uIntensity.value,
      intensity,
      Math.min(1, dt * 4),
    );
    matRef.current.uniforms.uMouse.value.x = THREE.MathUtils.lerp(
      matRef.current.uniforms.uMouse.value.x,
      mouseRef.current.x,
      Math.min(1, dt * 3),
    );
    matRef.current.uniforms.uMouse.value.y = THREE.MathUtils.lerp(
      matRef.current.uniforms.uMouse.value.y,
      mouseRef.current.y,
      Math.min(1, dt * 3),
    );

    const cfg = WORKSPACE_CAMERA[workspace] || WORKSPACE_CAMERA.overview;
    targetA.setRGB(cfg.accentA[0], cfg.accentA[1], cfg.accentA[2]);
    targetB.setRGB(cfg.accentB[0], cfg.accentB[1], cfg.accentB[2]);
    matRef.current.uniforms.uAccentA.value.lerp(targetA, Math.min(1, dt * 2.5));
    matRef.current.uniforms.uAccentB.value.lerp(targetB, Math.min(1, dt * 2.5));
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

const STAR_COUNT = 3800;

function InstancedStarfield({ intensity }: { intensity: number }) {
  const meshRef = useRef<THREE.InstancedMesh | null>(null);
  const groupRef = useRef<THREE.Group | null>(null);

  const { positions, scales, phases, colors } = useMemo(() => {
    const pos = new Float32Array(STAR_COUNT * 3);
    const sc = new Float32Array(STAR_COUNT);
    const ph = new Float32Array(STAR_COUNT);
    const col = new Float32Array(STAR_COUNT * 3);

    const palette = [
      new THREE.Color('#c8e6ff'), // O/B blue-white
      new THREE.Color('#f4f7ff'), // A pure white
      new THREE.Color('#7dd3fc'), // luminous cyan
      new THREE.Color('#fde68a'), // G/K warm gold
      new THREE.Color('#c4b5fd'), // subtle violet star
    ];

    for (let i = 0; i < STAR_COUNT; i++) {
      const inSpiral = i < 1600;
      let x: number;
      let y: number;
      let z: number;

      if (inSpiral) {
        // Logarithmic galactic spiral arm distribution
        const arm = i % 3;
        const r = 3.5 + Math.pow(Math.random(), 0.72) * 32;
        const angle = (arm * Math.PI * 2) / 3 + r * 0.24 + (Math.random() - 0.5) * 0.9;
        x = Math.cos(angle) * r;
        y = Math.sin(angle) * r * 0.42 + x * 0.22 + (Math.random() - 0.5) * 3.8;
        z = -18 + (Math.random() - 0.5) * 26;
      } else {
        // Deep 3D spherical starfield
        const radius = 14 + Math.random() * 44;
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        x = radius * Math.sin(phi) * Math.cos(theta);
        y = radius * Math.sin(phi) * Math.sin(theta) * 0.65;
        z = -6 - Math.abs(radius * Math.cos(phi)) * 0.75;
      }

      pos[i * 3] = x;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = z;

      sc[i] = inSpiral ? 0.035 + Math.random() * 0.075 : 0.028 + Math.random() * 0.068;
      ph[i] = Math.random() * Math.PI * 2;

      const c = palette[Math.floor(Math.random() * palette.length)];
      col[i * 3] = c.r;
      col[i * 3 + 1] = c.g;
      col[i * 3 + 2] = c.b;
    }

    return { positions: pos, scales: sc, phases: ph, colors: col };
  }, []);

  const dummy = useMemo(() => new THREE.Object3D(), []);
  const tmpColor = useMemo(() => new THREE.Color(), []);

  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    for (let i = 0; i < STAR_COUNT; i++) {
      dummy.position.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
      dummy.scale.setScalar(scales[i]);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      tmpColor.setRGB(colors[i * 3], colors[i * 3 + 1], colors[i * 3 + 2]);
      mesh.setColorAt(i, tmpColor);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [positions, scales, colors, dummy, tmpColor]);

  useFrame((state, dt) => {
    if (groupRef.current) {
      groupRef.current.rotation.z += dt * 0.011;
      groupRef.current.rotation.y += dt * 0.005;
    }
    const mesh = meshRef.current;
    if (!mesh) return;
    const t = state.clock.elapsedTime;
    // Twinkle a rolling slice each frame for ultra-smooth 60 FPS on iGPU
    const stride = 8;
    const offset = Math.floor(t * 60) % stride;
    for (let i = offset; i < STAR_COUNT; i += stride) {
      const twinkle = 0.65 + 0.55 * Math.sin(t * 2.2 + phases[i]);
      dummy.position.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
      dummy.scale.setScalar(scales[i] * twinkle * (0.6 + intensity * 0.65));
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  });

  return (
    <group ref={groupRef}>
      <instancedMesh ref={meshRef} args={[undefined, undefined, STAR_COUNT]} frustumCulled={false}>
        <icosahedronGeometry args={[1, 0]} />
        <meshBasicMaterial
          color="#ffffff"
          transparent
          opacity={Math.min(0.95, 0.35 + intensity * 0.65)}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </instancedMesh>
    </group>
  );
}

function OrbitalComets({ intensity }: { intensity: number }) {
  const cometARef = useRef<THREE.Mesh | null>(null);
  const cometBRef = useRef<THREE.Mesh | null>(null);
  const shootRef = useRef<THREE.Mesh | null>(null);

  const arcGeoA = useMemo(() => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 90; i++) {
      const a = (i / 90) * Math.PI * 1.4 - 0.7;
      pts.push(new THREE.Vector3(Math.cos(a) * 19, Math.sin(a) * 8.5 - 1.5, -14 + Math.sin(a * 2) * 3));
    }
    return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 90, 0.028, 6, false);
  }, []);

  const arcGeoB = useMemo(() => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 90; i++) {
      const a = (i / 90) * Math.PI * 1.3 + 2.2;
      pts.push(new THREE.Vector3(Math.cos(a) * 24, Math.sin(a) * 10 + 1.2, -17 + Math.cos(a) * 3));
    }
    return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 90, 0.022, 6, false);
  }, []);

  useFrame((state) => {
    const t = state.clock.elapsedTime;
    if (cometARef.current) {
      const u = (t * 0.09) % 1;
      const a = u * Math.PI * 1.4 - 0.7;
      cometARef.current.position.set(Math.cos(a) * 19, Math.sin(a) * 8.5 - 1.5, -14 + Math.sin(a * 2) * 3);
    }
    if (cometBRef.current) {
      const u = (t * 0.065 + 0.45) % 1;
      const a = u * Math.PI * 1.3 + 2.2;
      cometBRef.current.position.set(Math.cos(a) * 24, Math.sin(a) * 10 + 1.2, -17 + Math.cos(a) * 3);
    }
    if (shootRef.current) {
      const cycle = t % 7.5;
      if (cycle < 1.1) {
        const p = cycle / 1.1;
        shootRef.current.visible = true;
        shootRef.current.position.set(-22 + p * 44, 13 - p * 18, -12);
        shootRef.current.scale.set(1, 0.6 + (1 - p) * 2.2, 1);
      } else {
        shootRef.current.visible = false;
      }
    }
  });

  const arcOpacity = Math.max(0.06, intensity * 0.24);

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
        <sphereGeometry args={[0.14, 12, 12]} />
        <meshBasicMaterial color="#7dd3fc" transparent opacity={0.9 * intensity} blending={THREE.AdditiveBlending} />
      </mesh>
      <mesh ref={cometBRef}>
        <sphereGeometry args={[0.12, 12, 12]} />
        <meshBasicMaterial color="#fde68a" transparent opacity={0.85 * intensity} blending={THREE.AdditiveBlending} />
      </mesh>
      <mesh ref={shootRef} rotation={[0, 0, -Math.PI / 3.2]}>
        <cylinderGeometry args={[0.012, 0.055, 2.8, 6]} />
        <meshBasicMaterial color="#e0f2fe" transparent opacity={0.78 * intensity} blending={THREE.AdditiveBlending} />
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

  useFrame((state, dt) => {
    const cfg = WORKSPACE_CAMERA[workspace] || WORKSPACE_CAMERA.overview;
    const t = state.clock.elapsedTime;
    const driftX = Math.sin(t * 0.18) * 0.65 + mouseRef.current.x * 2.2;
    const driftY = Math.cos(t * 0.14) * 0.45 + mouseRef.current.y * 1.4;

    targetPos.set(cfg.pos[0] + driftX, cfg.pos[1] + driftY, cfg.pos[2]);
    targetLook.set(cfg.look[0], cfg.look[1], cfg.look[2]);

    camera.position.lerp(targetPos, Math.min(1, dt * 2.4));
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
        dpr={[1, 2]}
        camera={{ position: [0, 0.4, 24], fov: 50, near: 0.1, far: 140 }}
        gl={{ antialias: true, powerPreference: 'high-performance', alpha: false }}
      >
        <color attach="background" args={['#050712']} />
        <VolumetricNebulaBackdrop
          intensity={galaxyIntensity}
          mouseRef={mouseRef}
          workspace={activeWorkspace}
        />
        <InstancedStarfield intensity={galaxyIntensity} />
        <OrbitalComets intensity={galaxyIntensity} />
        <SpatialCameraRig mouseRef={mouseRef} workspace={activeWorkspace} />
      </Canvas>
    </div>
  );
}
