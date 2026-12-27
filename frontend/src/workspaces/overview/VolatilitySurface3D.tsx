import { OrbitControls } from '@react-three/drei';
import { Canvas, useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { marketBuffers, VOL_GRID_SIZE } from '../../engine/ringBuffer';

function VolatilityMesh() {
  const solidRef = useRef<THREE.Mesh | null>(null);
  const wireRef = useRef<THREE.Mesh | null>(null);
  const pointsRef = useRef<THREE.Points | null>(null);
  const groupRef = useRef<THREE.Group | null>(null);
  const currentHeights = useRef<Float32Array>(new Float32Array(VOL_GRID_SIZE * VOL_GRID_SIZE));

  const { solidGeo, wireGeo, ptsGeo, colors } = useMemo(() => {
    const segs = VOL_GRID_SIZE - 1;
    const sGeo = new THREE.PlaneGeometry(7.8, 7.8, segs, segs);
    sGeo.rotateX(-Math.PI / 2);

    const wGeo = sGeo.clone();
    const pGeo = sGeo.clone();

    const vCount = VOL_GRID_SIZE * VOL_GRID_SIZE;
    const colArr = new Float32Array(vCount * 3);
    sGeo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    return { solidGeo: sGeo, wireGeo: wGeo, ptsGeo: pGeo, colors: colArr };
  }, []);

  useFrame(({ clock }) => {
    const target = marketBuffers.volatilityGrid;
    const cur = currentHeights.current;
    const sPos = solidGeo.attributes.position as THREE.BufferAttribute;
    const wPos = wireGeo.attributes.position as THREE.BufferAttribute;
    const pPos = ptsGeo.attributes.position as THREE.BufferAttribute;
    const colAttr = solidGeo.attributes.color as THREE.BufferAttribute;

    const breathe = Math.sin(clock.elapsedTime * 0.65) * 0.035;
    const n = VOL_GRID_SIZE * VOL_GRID_SIZE;

    for (let idx = 0; idx < n; idx++) {
      const nextH = cur[idx] + (target[idx] - cur[idx]) * 0.065;
      cur[idx] = nextH;
      const y = nextH + breathe;

      sPos.setY(idx, y);
      wPos.setY(idx, y + 0.015);
      pPos.setY(idx, y + 0.035);

      // Height-mapped monochrome obsidian -> silver -> subtle solar amber peak
      const norm = Math.max(0, Math.min(1, (nextH + 1.2) / 3.0));
      let r = 0.06 + norm * 0.68;
      let g = 0.07 + norm * 0.68;
      let b = 0.1 + norm * 0.7;
      if (norm > 0.72) {
        const hot = (norm - 0.72) / 0.28;
        r = r * (1 - hot * 0.45) + 0.96 * hot * 0.45;
        g = g * (1 - hot * 0.45) + 0.65 * hot * 0.45;
        b = b * (1 - hot * 0.65) + 0.14 * hot * 0.65;
      }
      colors[idx * 3] = r;
      colors[idx * 3 + 1] = g;
      colors[idx * 3 + 2] = b;
    }

    sPos.needsUpdate = true;
    wPos.needsUpdate = true;
    pPos.needsUpdate = true;
    colAttr.needsUpdate = true;
    solidGeo.computeVertexNormals();

    if (groupRef.current) {
      groupRef.current.position.y = -0.35 + Math.sin(clock.elapsedTime * 0.45) * 0.06;
    }
  });

  return (
    <group ref={groupRef}>
      {/* Base obsidian reference floor */}
      <gridHelper
        args={[9.5, 16, 'rgba(255,255,255,0.08)', 'rgba(255,255,255,0.03)']}
        position={[0, -1.75, 0]}
      />

      {/* Translucent shaded surface */}
      <mesh ref={solidRef} geometry={solidGeo}>
        <meshStandardMaterial
          vertexColors
          transparent
          opacity={0.58}
          roughness={0.35}
          metalness={0.25}
          side={THREE.DoubleSide}
        />
      </mesh>

      {/* Luminous silver wireframe overlay */}
      <mesh ref={wireRef} geometry={wireGeo}>
        <meshBasicMaterial
          color="#e4e4e7"
          wireframe
          transparent
          opacity={0.22}
        />
      </mesh>

      {/* Sparse luminous vertex nodes */}
      <points ref={pointsRef} geometry={ptsGeo}>
        <pointsMaterial
          color="#f4f4f6"
          size={0.055}
          transparent
          opacity={0.55}
          sizeAttenuation
        />
      </points>
    </group>
  );
}

export function VolatilitySurface3D() {
  return (
    <Canvas
      dpr={[1, 2]}
      camera={{ position: [6.8, 5.1, 7.2], fov: 38, near: 0.1, far: 100 }}
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      className="w-full h-full"
    >
      <fog attach="fog" args={['#050609', 11, 25]} />
      <ambientLight intensity={0.65} />
      <directionalLight position={[6, 10, 4]} intensity={1.35} color="#ffffff" />
      <pointLight position={[0, 4.5, 0]} intensity={1.1} color="#f5a623" distance={14} />
      <pointLight position={[-6, 2, -5]} intensity={0.55} color="#d4d4d8" distance={14} />
      <VolatilityMesh />
      <OrbitControls
        enableDamping
        dampingFactor={0.05}
        autoRotate
        autoRotateSpeed={0.38}
        minDistance={5.2}
        maxDistance={16}
        maxPolarAngle={Math.PI * 0.48}
        minPolarAngle={Math.PI * 0.12}
      />
    </Canvas>
  );
}
