import { useEffect, useRef } from 'react';

export type DrawFn = (ctx: CanvasRenderingContext2D, w: number, h: number, now: number) => void;

/** Same clamp as the R3F canvases: dpr={[1, 2]}. */
export const clampDpr = () => Math.min(2, Math.max(1, window.devicePixelRatio || 1));

/**
 * 60 FPS Canvas 2D loop with HiDPI sizing (DPR clamped to [1, 2]).
 * `draw` is read through a ref so callers can pass inline closures without restarting the loop.
 * The loop pauses automatically while the tab is hidden (rAF does this natively).
 */
export function useCanvasLoop(draw: DrawFn) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawRef = useRef(draw);
  drawRef.current = draw;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;
    let w = 0;
    let h = 0;
    let dpr = clampDpr();
    const resize = () => {
      const r = canvas.getBoundingClientRect();
      dpr = clampDpr();
      w = Math.max(1, Math.floor(r.width));
      h = Math.max(1, Math.floor(r.height));
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    let raf = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      drawRef.current(ctx, w, h, now);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  return canvasRef;
}
