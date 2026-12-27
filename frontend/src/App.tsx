import { AnimatePresence, motion } from 'framer-motion';
import { useEffect } from 'react';
import { CosmicDustBg } from './components/CosmicDustBg';
import { FloatingDock } from './components/FloatingDock';
import { SignalToast } from './components/SignalToast';
import { TopBar } from './components/TopBar';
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

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#030305] text-[#F4F4F6]">
      <CosmicDustBg />
      <TopBar />
      <SignalToast />

      <main className="relative z-10 w-full h-full pt-[56px] pb-[72px] px-4 overflow-hidden">
        <AnimatePresence mode="wait">
          <motion.div
            key={activeWorkspace}
            initial={{ opacity: 0, y: 10, scale: 0.992 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.995 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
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
