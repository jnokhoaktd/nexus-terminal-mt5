import { useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import * as THREE from 'three';

/** Very subtle drifting cosmic dust on the #040507 void. Low point count, additive, slow. */
function Dust({ count = 1400 }: { count?: number }) {
  const ref = useRef<THREE.Points>(null);
  const { positions, sizes } = useMemo(() => {
    const positions = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const r = 6 + Math.random() * 30;
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(2 * Math.random() - 1);
      positions[i * 3] = r * Math.sin(ph) * Math.cos(th);
      positions[i * 3 + 1] = r * Math.sin(ph) * Math.sin(th) * 0.6;
      positions[i * 3 + 2] = r * Math.cos(ph) - 10;
      sizes[i] = Math.random();
    }
    return { positions, sizes };
  }, [count]);

  useFrame((_, dt) => {
    if (!ref.current) return;
    ref.current.rotation.y += dt * 0.004;
    ref.current.rotation.x += dt * 0.0012;
  });

  return (
    <points ref={ref}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
        <bufferAttribute attach="attributes-size" args={[sizes, 1]} />
      </bufferGeometry>
      <pointsMaterial size={0.045} sizeAttenuation color="#c9d2e6" transparent opacity={0.38} depthWrite={false} blending={THREE.AdditiveBlending} />
    </points>
  );
}

export function CosmicBackground() {
  return (
    <div className="pointer-events-none fixed inset-0 -z-0">
      <Canvas dpr={[1, 2]} camera={{ position: [0, 0, 8], fov: 60 }} gl={{ antialias: false, alpha: true, powerPreference: 'low-power' }}>
        <Dust />
      </Canvas>
      {/* faint nebular vignette, monochrome */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_-10%,rgba(160,175,210,0.07),transparent_60%),radial-gradient(ellipse_at_100%_100%,rgba(120,130,160,0.05),transparent_55%)]" />
    </div>
  );
}
