import { OrbitControls } from '@react-three/drei';
import { Canvas, useFrame } from '@react-three/fiber';
import { Bloom, EffectComposer, Vignette } from '@react-three/postprocessing';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { marketBuffers, VOL_GRID_SIZE } from '../../engine/ringBuffer';

const SURFACE_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uShockTime;
  uniform vec2 uShockOrigin;
  varying float vElev;
  varying vec2 vUv;
  varying float vShockWave;

  void main() {
    vUv = uv;
    vec3 pos = position;

    // Expanding shockwave ripple when a volume spike hits
    float age = max(0.0, uTime - uShockTime);
    float dist = distance(uv, uShockOrigin);
    float radius = age * 0.72;
    float ring = exp(-pow((dist - radius) * 16.0, 2.0)) * exp(-age * 1.15);
    float shockAmp = ring * 0.36;
    pos.y += shockAmp;

    vElev = pos.y;
    vShockWave = ring;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const SURFACE_FRAG = /* glsl */ `
  precision highp float;
  varying float vElev;
  varying vec2 vUv;
  varying float vShockWave;
  uniform float uTime;

  void main() {
    float normH = clamp((vElev + 1.15) / 2.65, 0.0, 1.0);

    // Calibrated luxury topographic palette: deep sapphire -> teal-cyan -> electric ridge -> warm gold peak
    vec3 colValley = vec3(0.035, 0.055, 0.16);
    vec3 colMid    = vec3(0.06, 0.24, 0.46);
    vec3 colRidge  = vec3(0.11, 0.58, 0.76);
    vec3 colPeak   = vec3(0.86, 0.56, 0.16);

    vec3 col = mix(colValley, colMid, smoothstep(0.0, 0.42, normH));
    col = mix(col, colRidge, smoothstep(0.38, 0.76, normH));
    col = mix(col, colPeak, smoothstep(0.74, 1.0, normH));

    // Razor-sharp glowing elevation contour lines
    float contourFreq = 12.0;
    float cFrac = abs(fract(vElev * contourFreq) - 0.5);
    float contourLine = smoothstep(0.065, 0.012, cFrac);
    col += vec3(0.28, 0.76, 0.92) * contourLine * (0.28 + normH * 0.42);

    // Subtle procedural coordinate grid
    vec2 gUv = abs(fract(vUv * 16.0 - 0.5) - 0.5) / fwidth(vUv * 16.0);
    float gridLine = 1.0 - min(min(gUv.x, gUv.y), 1.0);
    col += vec3(0.14, 0.42, 0.65) * gridLine * 0.14;

    // Volume-spike luminous shockwave ripple (controlled peak so Bloom stays jewel-like)
    col += vec3(0.95, 0.72, 0.24) * vShockWave * 0.68;

    float edgeFade = smoothstep(0.52, 0.34, max(abs(vUv.x - 0.5), abs(vUv.y - 0.5)));
    float alpha = (0.78 + normH * 0.18) * mix(0.24, 1.0, edgeFade);

    gl_FragColor = vec4(col, alpha);
  }
`;

function VolatilityMesh() {
  const groupRef = useRef<THREE.Group | null>(null);
  const shaderRef = useRef<THREE.ShaderMaterial | null>(null);
  const currentHeights = useRef<Float32Array>(new Float32Array(VOL_GRID_SIZE * VOL_GRID_SIZE));
  const lastVolRef = useRef<number>(0);
  const lastShockTrigger = useRef<number>(0);

  const { solidGeo, wireGeo, ptsGeo } = useMemo(() => {
    const segs = VOL_GRID_SIZE - 1;
    const sGeo = new THREE.PlaneGeometry(8.2, 8.2, segs, segs);
    sGeo.rotateX(-Math.PI / 2);
    const wGeo = sGeo.clone();
    const pGeo = sGeo.clone();
    return { solidGeo: sGeo, wireGeo: wGeo, ptsGeo: pGeo };
  }, []);

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uShockTime: { value: -10 },
      uShockOrigin: { value: new THREE.Vector2(0.5, 0.5) },
    }),
    [],
  );

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    const target = marketBuffers.volatilityGrid;
    const cur = currentHeights.current;
    const sPos = solidGeo.attributes.position as THREE.BufferAttribute;
    const wPos = wireGeo.attributes.position as THREE.BufferAttribute;
    const pPos = ptsGeo.attributes.position as THREE.BufferAttribute;

    const totalVol = marketBuffers.sessionStats.boughtVol + marketBuffers.sessionStats.soldVol;
    const volDelta = Math.abs(totalVol - lastVolRef.current);
    lastVolRef.current = totalVol;
    const shouldShock =
      (volDelta > 0.001 && t - lastShockTrigger.current > 2.5) ||
      t - lastShockTrigger.current > 6.0;

    if (shouldShock && shaderRef.current) {
      lastShockTrigger.current = t;
      shaderRef.current.uniforms.uShockTime.value = t;
      shaderRef.current.uniforms.uShockOrigin.value.set(
        0.3 + Math.sin(t * 1.7) * 0.2,
        0.3 + Math.cos(t * 1.3) * 0.2,
      );
    }

    if (shaderRef.current) {
      shaderRef.current.uniforms.uTime.value = t;
    }

    for (let i = 0; i < cur.length; i++) {
      const ix = i % VOL_GRID_SIZE;
      const iz = Math.floor(i / VOL_GRID_SIZE);
      const wave = Math.sin(t * 0.95 + ix * 0.28 + iz * 0.22) * 0.08;
      const desired = (target[i] ?? 0) * 0.95 + wave;
      cur[i] += (desired - cur[i]) * 0.085;
      const h = cur[i];
      sPos.setY(i, h);
      wPos.setY(i, h + 0.012);
      pPos.setY(i, h + 0.026);
    }

    sPos.needsUpdate = true;
    wPos.needsUpdate = true;
    pPos.needsUpdate = true;
    solidGeo.computeVertexNormals();

    if (groupRef.current) {
      groupRef.current.rotation.y = Math.sin(t * 0.14) * 0.16;
    }
  });

  return (
    <group ref={groupRef} position={[0, -0.45, 0]}>
      <mesh geometry={solidGeo}>
        <shaderMaterial
          ref={shaderRef}
          vertexShader={SURFACE_VERT}
          fragmentShader={SURFACE_FRAG}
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

      <points geometry={ptsGeo}>
        <pointsMaterial
          color="#fbbf24"
          size={0.036}
          transparent
          opacity={0.55}
          sizeAttenuation
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </points>

      <gridHelper
        args={[9.2, 22, '#22d3ee', '#1e293b']}
        position={[0, -1.35, 0]}
        material-opacity={0.2}
        material-transparent
      />
    </group>
  );
}

export function VolatilitySurface3D() {
  return (
    <Canvas
      dpr={[1, 2]}
      camera={{ position: [6.5, 4.8, 7.8], fov: 37, near: 0.1, far: 100 }}
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      className="w-full h-full"
    >
      <ambientLight intensity={0.45} />
      <directionalLight position={[6, 10, 6]} intensity={1.1} color="#e0f2fe" />
      <pointLight position={[-5, 5, -4]} intensity={0.85} color="#38bdf8" distance={22} />
      <pointLight position={[4, 3, 5]} intensity={0.65} color="#f5a623" distance={18} />
      <VolatilityMesh />
      <OrbitControls
        enableDamping
        dampingFactor={0.05}
        minDistance={4.8}
        maxDistance={15}
        maxPolarAngle={Math.PI * 0.48}
        minPolarAngle={0.22}
      />
      <EffectComposer multisampling={0}>
        <Bloom luminanceThreshold={0.78} mipmapBlur intensity={0.42} radius={0.55} />
        <Vignette eskil={false} offset={0.24} darkness={0.38} />
      </EffectComposer>
    </Canvas>
  );
}
