import { motion } from 'framer-motion';
import {
  Activity,
  BookOpen,
  FlaskConical,
  Globe,
  Layers,
  LayoutGrid,
  Orbit,
} from 'lucide-react';
import { useEffect } from 'react';
import { WorkspaceId } from '../engine/types';
import { useTerminalStore } from '../store/useTerminalStore';

interface DockItem {
  id: WorkspaceId;
  label: string;
  keyHint: string;
  icon: typeof LayoutGrid;
}

const DOCK_ITEMS: DockItem[] = [
  { id: 'overview', label: 'Markets', keyHint: '1', icon: LayoutGrid },
  { id: 'orbit', label: 'Market Orbit', keyHint: '2', icon: Orbit },
  { id: 'orderflow', label: 'Order Flow', keyHint: '3', icon: Activity },
  { id: 'liqmap', label: 'Liq Map', keyHint: '4', icon: Layers },
  { id: 'macro', label: 'Macro', keyHint: '5', icon: Globe },
  { id: 'journal', label: 'Journal & Lab', keyHint: '6', icon: BookOpen },
  { id: 'quantlab', label: 'Quant 3D Studio', keyHint: '7', icon: FlaskConical },
];

export function FloatingDock() {
  const active = useTerminalStore((s) => s.activeWorkspace);
  const setWorkspace = useTerminalStore((s) => s.setWorkspace);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      const found = DOCK_ITEMS.find((item) => item.keyHint === e.key);
      if (found) setWorkspace(found.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setWorkspace]);

  return (
    <nav
      aria-label="Primary Workspace Navigation"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 glass-dock rounded-full p-1.5 flex items-center gap-1 max-w-[96vw] overflow-x-auto"
    >
      {DOCK_ITEMS.map((item) => {
        const Icon = item.icon;
        const isActive = active === item.id;
        return (
          <motion.button
            key={item.id}
            id={`dock-${item.id}`}
            type="button"
            whileHover={{ y: -2 }}
            whileTap={{ scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 460, damping: 30, mass: 0.55 }}
            onClick={() => setWorkspace(item.id)}
            className={`relative rounded-full px-3.5 py-2 flex items-center gap-2 text-xs font-medium transition-colors whitespace-nowrap transform-gpu ${
              isActive ? 'text-[#050712]' : 'text-[#A1A1AA] hover:text-[#F4F4F6]'
            }`}
          >
            {isActive && (
              <motion.span
                layoutId="dock-active-pill"
                transition={{ type: 'spring', stiffness: 390, damping: 32, mass: 0.65 }}
                className="absolute inset-0 rounded-full bg-gradient-to-r from-[#e0f2fe] via-[#f4f4f6] to-[#fef3c7] shadow-[0_0_24px_rgba(56,189,248,0.48)]"
              />
            )}
            <Icon className="relative z-10 w-3.5 h-3.5" />
            <span className="relative z-10 tracking-tight hidden sm:inline">{item.label}</span>
          </motion.button>
        );
      })}
    </nav>
  );
}
