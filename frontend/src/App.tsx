import { AnimatePresence, motion } from 'framer-motion';
import { useEffect } from 'react';
import { AiMarketBrainDrawer } from './components/AiMarketBrainDrawer';
import { CosmicGalaxyScene } from './components/CosmicGalaxyScene';
import { FloatingDock } from './components/FloatingDock';
import { LaunchIgnition } from './components/LaunchIgnition';
import { SignalToast } from './components/SignalToast';
import { TopBar } from './components/TopBar';
import { WebGLErrorBoundary } from './components/WebGLErrorBoundary';
import { dataFeedManager } from './engine/dataFeedManager';
import { useTerminalStore } from './store/useTerminalStore';
import { JournalWorkspace } from './workspaces/JournalWorkspace';
import { LiquidityMapWorkspace } from './workspaces/LiquidityMapWorkspace';
import { MacroWorkspace } from './workspaces/MacroWorkspace';
import { OrbitWorkspace } from './workspaces/OrbitWorkspace';
import { OrderFlowWorkspace } from './workspaces/OrderFlowWorkspace';
import { OverviewWorkspace } from './workspaces/OverviewWorkspace';

export function App() {
  const activeWorkspace = useTerminalStore((s) => s.activeWorkspace);

  useEffect(() => {
    dataFeedManager.start();
    return () => {
      dataFeedManager.stop();
    };
  }, []);

  // Mouse-tracking specular glass border sheen across all .glass-panel cards
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const target = (e.target as HTMLElement | null)?.closest?.('.glass-panel') as HTMLElement | null;
      if (!target) return;
      const rect = target.getBoundingClientRect();
      target.style.setProperty('--card-mx', `${e.clientX - rect.left}px`);
      target.style.setProperty('--card-my', `${e.clientY - rect.top}px`);
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, []);

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#050712] text-[#F4F4F6]">
      {/* Real Living 3D Deep-Space Galaxy & Volumetric Nebula Backdrop */}
      <WebGLErrorBoundary title="Cosmic Galaxy Backdrop">
        <CosmicGalaxyScene />
      </WebGLErrorBoundary>

      {/* 1.5s Cinematic Particle Implosion -> Orbital Ignition Intro (Click to skip) */}
      <LaunchIgnition />

      <TopBar />
      <SignalToast />
      <AiMarketBrainDrawer />

      <main className="relative z-10 w-full h-full pt-[58px] pb-[74px] px-4 overflow-hidden">
        <AnimatePresence mode="wait">
          <motion.div
            key={activeWorkspace}
            initial={{ opacity: 0, y: 14, scale: 0.988 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.992 }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
            className="w-full h-full"
          >
            {activeWorkspace === 'overview' && <OverviewWorkspace />}
            {activeWorkspace === 'orbit' && <OrbitWorkspace />}
            {activeWorkspace === 'orderflow' && <OrderFlowWorkspace />}
            {activeWorkspace === 'liqmap' && <LiquidityMapWorkspace />}
            {activeWorkspace === 'macro' && <MacroWorkspace />}
            {activeWorkspace === 'journal' && <JournalWorkspace />}
          </motion.div>
        </AnimatePresence>
      </main>

      <FloatingDock />
    </div>
  );
}
export default App;
