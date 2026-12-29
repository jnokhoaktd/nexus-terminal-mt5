import { useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CosmicBackground } from './components/CosmicBackground';
import { TopBar } from './components/TopBar';
import { FloatingDock } from './components/FloatingDock';
import { useTerminal } from './store/useTerminal';
import { binanceFeed } from './feeds/binance';
import { connectMt5, startHubServices } from './feeds/hub';
import { initLocalOpsTelemetry } from './lib/opsTelemetry';
import { MarketsWorkspace } from './workspaces/MarketsWorkspace';
import { OrbitWorkspace } from './workspaces/OrbitWorkspace';
import { OrderFlowWorkspace } from './workspaces/OrderFlowWorkspace';
import { LiquidityWorkspace } from './workspaces/LiquidityWorkspace';
import { MacroWorkspace } from './workspaces/MacroWorkspace';
import { JournalWorkspace } from './workspaces/JournalWorkspace';
import { QuantLabWorkspace } from './workspaces/QuantLabWorkspace';
import type { WorkspaceId } from './types';

const HOTKEY_MAP: Record<string, WorkspaceId> = {
  '1': 'markets',
  '2': 'orbit',
  '3': 'orderflow',
  '4': 'liquidity',
  '5': 'macro',
  '6': 'journal',
  '7': 'quantlab',
};

export function App() {
  const workspace = useTerminal((s) => s.workspace);
  const symbol = useTerminal((s) => s.symbol);
  const setWorkspace = useTerminal((s) => s.setWorkspace);

  // Boot direct Binance Futures feed + Data Hub health/signal bus + background MT5 & local ops telemetry
  useEffect(() => {
    binanceFeed.start(useTerminal.getState().symbol);
    const stopHub = startHubServices();
    const stopDefaultMt5 = connectMt5('XAUUSD');
    const stopOpsTelemetry = initLocalOpsTelemetry();
    return () => {
      stopHub();
      stopDefaultMt5();
      stopOpsTelemetry();
    };
  }, []);

  // Live-subscribe when active symbol changes
  useEffect(() => {
    binanceFeed.switchSymbol(symbol);
  }, [symbol]);

  // Alt+1..7 spatial workspace hotkeys
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && HOTKEY_MAP[e.key]) {
        e.preventDefault();
        setWorkspace(HOTKEY_MAP[e.key]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setWorkspace]);

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden bg-void text-[#e8ebf2]">
      <CosmicBackground />
      <TopBar />

      <main className="relative z-10 min-h-0 flex-1 px-3 pb-16 pt-3">
        <AnimatePresence mode="wait">
          <motion.div
            key={workspace}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="h-full w-full"
          >
            {workspace === 'markets' && <MarketsWorkspace />}
            {workspace === 'orbit' && <OrbitWorkspace />}
            {workspace === 'orderflow' && <OrderFlowWorkspace />}
            {workspace === 'liquidity' && <LiquidityWorkspace />}
            {workspace === 'macro' && <MacroWorkspace />}
            {workspace === 'journal' && <JournalWorkspace />}
            {workspace === 'quantlab' && <QuantLabWorkspace />}
          </motion.div>
        </AnimatePresence>
      </main>

      <FloatingDock />
    </div>
  );
}
