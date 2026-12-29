import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useRef } from 'react';
import { agentBridgeClient } from './agent/agentBridgeClient';
import { AgentConnectModal } from './components/AgentConnectModal';
import { AiMarketBrainDrawer } from './components/AiMarketBrainDrawer';
import { CosmicGalaxyScene } from './components/CosmicGalaxyScene';
import { FloatingDock } from './components/FloatingDock';
import { LaunchIgnition } from './components/LaunchIgnition';
import { SignalToast } from './components/SignalToast';
import { TopBar } from './components/TopBar';
import { WebGLErrorBoundary } from './components/WebGLErrorBoundary';
import { dataFeedManager } from './engine/dataFeedManager';
import { WorkspaceId } from './engine/types';
import { useTerminalStore } from './store/useTerminalStore';
import { JournalWorkspace } from './workspaces/JournalWorkspace';
import { LiquidityMapWorkspace } from './workspaces/LiquidityMapWorkspace';
import { MacroWorkspace } from './workspaces/MacroWorkspace';
import { OrbitWorkspace } from './workspaces/OrbitWorkspace';
import { OrderFlowWorkspace } from './workspaces/OrderFlowWorkspace';
import { OverviewWorkspace } from './workspaces/OverviewWorkspace';
import { QuantLabWorkspace } from './workspaces/QuantLabWorkspace';

const WORKSPACE_ORDER: WorkspaceId[] = [
  'overview',
  'orbit',
  'orderflow',
  'liqmap',
  'macro',
  'journal',
  'quantlab',
];

const PAGE_VARIANTS = {
  enter: (dir: number) => ({
    opacity: 0,
    x: dir * 26,
    scale: 0.988,
  }),
  center: {
    opacity: 1,
    x: 0,
    scale: 1,
  },
  exit: (dir: number) => ({
    opacity: 0,
    x: -dir * 22,
    scale: 0.992,
  }),
};

const PAGE_TRANSITION = {
  duration: 0.34,
  ease: [0.16, 1, 0.3, 1] as const,
};

export function App() {
  const activeWorkspace = useTerminalStore((s) => s.activeWorkspace);
  const theme = useTerminalStore((s) => s.chartTheme.theme);
  const prevIdxRef = useRef<number>(WORKSPACE_ORDER.indexOf(activeWorkspace));
  const curIdx = WORKSPACE_ORDER.indexOf(activeWorkspace);
  const direction = curIdx >= prevIdxRef.current ? 1 : -1;

  useEffect(() => {
    prevIdxRef.current = curIdx;
  }, [curIdx]);

  useEffect(() => {
    dataFeedManager.start();
    agentBridgeClient.start();
    return () => {
      agentBridgeClient.stop();
      dataFeedManager.stop();
    };
  }, []);

  // rAF-throttled mouse-tracking specular glass border sheen (zero layout thrashing)
  useEffect(() => {
    let pendingEvent: PointerEvent | null = null;
    let rafId = 0;

    const flush = () => {
      rafId = 0;
      const e = pendingEvent;
      pendingEvent = null;
      if (!e) return;
      const target = (e.target as HTMLElement | null)?.closest?.('.glass-panel') as HTMLElement | null;
      if (!target) return;
      const rect = target.getBoundingClientRect();
      target.style.setProperty('--card-mx', `${e.clientX - rect.left}px`);
      target.style.setProperty('--card-my', `${e.clientY - rect.top}px`);
    };

    const onPointerMove = (e: PointerEvent) => {
      pendingEvent = e;
      if (!rafId) rafId = window.requestAnimationFrame(flush);
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  const bgClass =
    theme === 'midnight'
      ? 'bg-[#030a1c]'
      : theme === 'high_contrast'
        ? 'bg-[#000000]'
        : 'bg-[#050712]';

  return (
    <div className={`relative w-screen h-screen overflow-hidden ${bgClass} text-[#F4F4F6]`}>
      {/* Real Living 3D Deep-Space Galaxy & Volumetric Nebula Backdrop (starts at 20% focus mode) */}
      <WebGLErrorBoundary title="Cosmic Galaxy Backdrop">
        <CosmicGalaxyScene />
      </WebGLErrorBoundary>

      {/* Smooth Cinematic Particle Implosion -> Orbital Ignition Intro (Click to skip) */}
      <LaunchIgnition />

      <TopBar />
      <AgentConnectModal />
      <SignalToast />
      <AiMarketBrainDrawer />

      <main className="relative z-10 w-full h-full pt-[58px] pb-[74px] px-4 overflow-hidden">
        <AnimatePresence mode="popLayout" custom={direction} initial={false}>
          <motion.div
            key={activeWorkspace}
            custom={direction}
            variants={PAGE_VARIANTS}
            initial="enter"
            animate="center"
            exit="exit"
            transition={PAGE_TRANSITION}
            style={{ willChange: 'transform, opacity' }}
            className="w-full h-full transform-gpu"
          >
            {activeWorkspace === 'overview' && <OverviewWorkspace />}
            {activeWorkspace === 'orbit' && <OrbitWorkspace />}
            {activeWorkspace === 'orderflow' && <OrderFlowWorkspace />}
            {activeWorkspace === 'liqmap' && <LiquidityMapWorkspace />}
            {activeWorkspace === 'macro' && <MacroWorkspace />}
            {activeWorkspace === 'journal' && <JournalWorkspace />}
            {activeWorkspace === 'quantlab' && <QuantLabWorkspace />}
          </motion.div>
        </AnimatePresence>
      </main>

      <FloatingDock />
    </div>
  );
}
export default App;
