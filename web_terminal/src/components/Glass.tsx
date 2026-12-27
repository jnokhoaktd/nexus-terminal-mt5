import type { ReactNode } from 'react';
import { motion } from 'framer-motion';

interface GlassProps {
  title?: ReactNode;
  right?: ReactNode;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
  delay?: number;
}

/** Monochrome obsidian glass panel (backdrop-filter: blur(20px)). */
export function Glass({ title, right, className = '', bodyClassName = '', children, delay = 0 }: GlassProps) {
  return (
    <motion.section
      initial={{ opacity: 0, y: 12, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.45, delay, ease: [0.22, 1, 0.36, 1] }}
      className={`glass relative flex min-h-0 min-w-0 flex-col overflow-hidden ${className}`}
    >
      {(title || right) && (
        <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-white/[0.05] px-3.5">
          <div className="panel-title flex items-center gap-2 truncate">{title}</div>
          <div className="flex items-center gap-1.5">{right}</div>
        </header>
      )}
      <div className={`relative min-h-0 flex-1 ${bodyClassName}`}>{children}</div>
    </motion.section>
  );
}

export function Stat({ label, value, tone, sub }: { label: string; value: ReactNode; tone?: 'bull' | 'bear' | 'muted'; sub?: ReactNode }) {
  const color = tone === 'bull' ? 'text-bull' : tone === 'bear' ? 'text-bear' : tone === 'muted' ? 'text-haze' : 'text-white';
  return (
    <div className="min-w-0">
      <div className="text-[9px] font-semibold uppercase tracking-[0.18em] text-haze">{label}</div>
      <div className={`num mt-0.5 truncate text-[15px] font-medium ${color}`}>{value}</div>
      {sub && <div className="num text-[10px] text-haze">{sub}</div>}
    </div>
  );
}

export function SegmentedControl<T extends string>({ value, options, onChange }: { value: T; options: Array<{ id: T; label: string }>; onChange: (v: T) => void }) {
  return (
    <div className="flex items-center gap-0.5 rounded-full border border-white/10 bg-black/30 p-0.5">
      {options.map((o) => (
        <button
          key={o.id}
          onClick={() => onChange(o.id)}
          className={`relative rounded-full px-2.5 py-0.5 text-[10px] font-medium uppercase tracking-wider transition ${value === o.id ? 'text-black' : 'text-haze hover:text-white'}`}
        >
          {value === o.id && (
            <motion.span layoutId={`seg-${options.map((x) => x.id).join('')}`} className="absolute inset-0 rounded-full bg-white/90" transition={{ type: 'spring', stiffness: 500, damping: 40 }} />
          )}
          <span className="relative">{o.label}</span>
        </button>
      ))}
    </div>
  );
}
