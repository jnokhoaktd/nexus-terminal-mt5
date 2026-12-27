import { useEffect, useRef } from 'react';

interface DustMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  alpha: number;
  phase: number;
}

export function CosmicDustBg() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let width = window.innerWidth;
    let height = window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const count = 88;
    const motes: DustMote[] = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.14,
      vy: (Math.random() - 0.5) * 0.11 - 0.03,
      r: 0.55 + Math.random() * 1.45,
      alpha: 0.05 + Math.random() * 0.12,
      phase: Math.random() * Math.PI * 2,
    }));

    const render = (t: number) => {
      ctx.clearRect(0, 0, width, height);

      // Deep void base
      const base = ctx.createRadialGradient(
        width * 0.5,
        height * 0.38,
        0,
        width * 0.5,
        height * 0.5,
        Math.max(width, height) * 0.78,
      );
      base.addColorStop(0, '#0b0c12');
      base.addColorStop(0.45, '#050609');
      base.addColorStop(1, '#030305');
      ctx.fillStyle = base;
      ctx.fillRect(0, 0, width, height);

      // Very subtle monochrome cosmic haze + whisper of amber center glow
      const haze1 = ctx.createRadialGradient(
        width * 0.5 + Math.sin(t * 0.00018) * 60,
        height * 0.42 + Math.cos(t * 0.00014) * 35,
        10,
        width * 0.5,
        height * 0.45,
        Math.min(width, height) * 0.48,
      );
      haze1.addColorStop(0, 'rgba(244, 244, 246, 0.04)');
      haze1.addColorStop(0.55, 'rgba(245, 166, 35, 0.015)');
      haze1.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = haze1;
      ctx.fillRect(0, 0, width, height);

      // Slow drifting dust particles (5-12% opacity)
      for (const m of motes) {
        m.x += m.vx;
        m.y += m.vy;
        if (m.x < -10) m.x = width + 10;
        if (m.x > width + 10) m.x = -10;
        if (m.y < -10) m.y = height + 10;
        if (m.y > height + 10) m.y = -10;

        const twinkle = 0.65 + 0.35 * Math.sin(t * 0.001 + m.phase);
        ctx.fillStyle = `rgba(244, 244, 246, ${(m.alpha * twinkle).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
        ctx.fill();
      }

      rafId = window.requestAnimationFrame(render);
    };

    rafId = window.requestAnimationFrame(render);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 z-0 pointer-events-none"
    />
  );
}
