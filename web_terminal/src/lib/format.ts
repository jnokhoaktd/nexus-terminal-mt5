/** Number formatting helpers. All outputs are meant for `.num` (tabular-nums) elements. */

export function decimalsFor(price: number): number {
  if (!isFinite(price) || price === 0) return 2;
  const a = Math.abs(price);
  if (a >= 1000) return 1;
  if (a >= 100) return 2;
  if (a >= 1) return 3;
  if (a >= 0.01) return 5;
  return 7;
}

export function fmtPrice(p: number, d?: number): string {
  if (!isFinite(p)) return '—';
  const dec = d ?? decimalsFor(p);
  return p.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

export function fmtCompact(v: number, digits = 2): string {
  if (!isFinite(v)) return '—';
  const a = Math.abs(v);
  const s = v < 0 ? '-' : '';
  if (a >= 1e12) return `${s}${(a / 1e12).toFixed(digits)}T`;
  if (a >= 1e9) return `${s}${(a / 1e9).toFixed(digits)}B`;
  if (a >= 1e6) return `${s}${(a / 1e6).toFixed(digits)}M`;
  if (a >= 1e3) return `${s}${(a / 1e3).toFixed(digits)}K`;
  return `${s}${a.toFixed(digits)}`;
}

export function fmtQty(q: number): string {
  if (!isFinite(q)) return '—';
  const a = Math.abs(q);
  if (a >= 1000) return fmtCompact(q, 1);
  if (a >= 100) return q.toFixed(1);
  if (a >= 1) return q.toFixed(2);
  return q.toFixed(3);
}

export function fmtPct(v: number, digits = 2): string {
  if (!isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(digits)}%`;
}

export function fmtUsd(v: number, digits = 2): string {
  if (!isFinite(v)) return '—';
  const s = v < 0 ? '-' : '';
  return `${s}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function fmtTime(ms: number, withSec = true): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (!withSec) return `${hh}:${mm}`;
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Deterministic PRNG (mulberry32) so mock data is stable across reloads. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
