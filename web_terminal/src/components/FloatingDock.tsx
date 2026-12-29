import { motion } from 'framer-motion';
import { BarChart3, BookOpen, CalendarClock, FlaskConical, Globe2, Layers, Orbit } from 'lucide-react';
import { useTerminal } from '../store/useTerminal';
import type { WorkspaceId } from '../types';

const ITEMS: Array<{ id: WorkspaceId; label: string; short: string; keyHint: string; Icon: typeof Globe2 }> = [
  { id: 'markets', label: 'Markets & Vol Surface', short: 'Markets', keyHint: '1', Icon: Globe2 },
  { id: 'orbit', label: 'Market Orbit 3D', short: 'Orbit', keyHint: '2', Icon: Orbit },
  { id: 'orderflow', label: 'Order Flow & Footprint', short: 'Order Flow', keyHint: '3', Icon: BarChart3 },
  { id: 'liquidity', label: '3D Liq Map & Bookmap', short: 'Liq Map', keyHint: '4', Icon: Layers },
  { id: 'macro', label: 'Macro & CMC Feed', short: 'Macro', keyHint: '5', Icon: CalendarClock },
  { id: 'journal', label: 'Journal & What-If Sim', short: 'Journal', keyHint: '6', Icon: BookOpen },
  { id: 'quantlab', label: 'Quant Research Lab & 3D Studio', short: 'Quant Lab', keyHint: '7', Icon: FlaskConical },
];

export function FloatingDock() {
  const workspace = useTerminal((s) => s.workspace);
  const setWorkspace = useTerminal((s) => s.setWorkspace);

  return (
    <nav
      aria-label="Workspace Dock"
      className="pointer-events-none fixed inset-x-0 bottom-3 z-30 flex justify-center px-3"
    >
      <div className="glass-strong pointer-events-auto flex items-center gap-1 rounded-2xl px-2 py-1.5 shadow-glass">
        {ITEMS.map(({ id, label, short, keyHint, Icon }) => {
          const active = workspace === id;
          return (
            <button
              key={id}
              onClick={() => setWorkspace(id)}
              title={`${label} (Alt+${keyHint})`}
              className={`group relative flex items-center gap-2 rounded-xl px-3 py-1.5 text-[11px] font-medium transition ${
                active ? 'text-white' : 'text-haze hover:text-white/90'
              }`}
            >
              {active && (
                <motion.span
                  layoutId="dock-pill"
                  className="absolute inset-0 rounded-xl border border-white/20 bg-white/[0.09]"
                  transition={{ type: 'spring', stiffness: 460, damping: 36 }}
                />
              )}
              <Icon className={`relative h-3.5 w-3.5 transition ${active ? 'text-white' : 'text-haze group-hover:text-white'}`} />
              <span className="relative hidden sm:inline">{short}</span>
              <span className="num relative hidden rounded border border-white/10 bg-black/30 px-1 text-[9px] text-haze lg:inline">
                {keyHint}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
