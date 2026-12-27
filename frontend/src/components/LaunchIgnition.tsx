import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';

interface LaunchIgnitionProps {
  onComplete?: () => void;
}

export function LaunchIgnition({ onComplete }: LaunchIgnitionProps) {
  const [visible, setVisible] = useState(true);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setVisible(false);
      onComplete?.();
    }, 1100);
    return () => window.clearTimeout(timer);
  }, [onComplete]);

  useEffect(() => {
    if (!visible) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = window.innerWidth;
    const h = window.innerHeight;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cx = w / 2;
    const cy = h / 2;
    const particles = Array.from({ length: 110 }, (_, i) => {
      const angle = (i / 110) * Math.PI * 2 + Math.random() * 0.4;
      const dist = Math.max(w, h) * (0.26 + Math.random() * 0.38);
      return {
        angle,
        dist,
        size: 1 + Math.random() * 2.0,
        hue: i % 3 === 0 ? '#38bdf8' : i % 3 === 1 ? '#f5a623' : '#f4f4f6',
      };
    });

    const start = performance.now();
    let raf = 0;

    const render = (now: number) => {
      const t = Math.min(1, (now - start) / 1020);
      ctx.clearRect(0, 0, w, h);

      // Phase 1 (0..0.55): particle implosion into singularity
      // Phase 2 (0.55..1.0): orbital ignition shockwave ring
      const implode = t < 0.58 ? 1 - Math.pow(t / 0.58, 2.1) : 0;
      const explode = t >= 0.58 ? (t - 0.58) / 0.42 : 0;

      for (const p of particles) {
        const curAngle = p.angle + t * 2.4;
        const r =
          t < 0.58
            ? p.dist * implode
            : explode * Math.max(w, h) * 0.55 * (0.4 + (p.size / 3.2) * 0.6);
        const px = cx + Math.cos(curAngle) * r;
        const py = cy + Math.sin(curAngle) * r;
        ctx.fillStyle = p.hue;
        ctx.globalAlpha = t < 0.58 ? 0.85 : Math.max(0, 1 - explode);
        ctx.beginPath();
        ctx.arc(px, py, p.size, 0, Math.PI * 2);
        ctx.fill();
      }

      // Singularity core + shockwave ring
      ctx.globalAlpha = 1;
      const coreR = t < 0.58 ? 4 + (1 - implode) * 18 : Math.max(0.5, 22 * (1 - explode));
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR * 3.5);
      grad.addColorStop(0, 'rgba(244, 244, 246, 0.95)');
      grad.addColorStop(0.35, 'rgba(56, 189, 248, 0.65)');
      grad.addColorStop(0.7, 'rgba(245, 166, 35, 0.25)');
      grad.addColorStop(1, 'rgba(5, 7, 18, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, coreR * 3.5, 0, Math.PI * 2);
      ctx.fill();

      if (explode > 0) {
        const ringR = explode * Math.max(w, h) * 0.46;
        ctx.strokeStyle = `rgba(125, 211, 252, ${(1 - explode) * 0.75})`;
        ctx.lineWidth = 2.2 * (1 - explode) + 0.5;
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
        ctx.stroke();
      }

      if (t < 1) raf = window.requestAnimationFrame(render);
    };

    raf = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(raf);
  }, [visible]);

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          initial={{ opacity: 1 }}
          exit={{ opacity: 0, scale: 1.04 }}
          transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
          onClick={() => {
            setVisible(false);
            onComplete?.();
          }}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#050712]/90 backdrop-blur-md cursor-pointer select-none"
        >
          <canvas ref={canvasRef} className="absolute inset-0 w-full h-full pointer-events-none" />
          <motion.div
            initial={{ opacity: 0, scale: 0.88 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
            className="relative z-10 text-center"
          >
            <div className="text-[10px] font-mono uppercase tracking-[0.38em] text-[#7dd3fc]">
              NEXUS // QUANT SPATIAL ENGINE
            </div>
            <div className="mt-2 text-2xl sm:text-3xl font-light tracking-[0.22em] text-[#F4F4F6] uppercase">
              FLOWSTATE IGNITION
            </div>
            <div className="mt-2 text-[10px] font-mono text-[#71717A] tracking-widest">
              CLICK ANYWHERE TO SKIP
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
