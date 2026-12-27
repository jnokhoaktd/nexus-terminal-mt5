import { AnimatePresence, motion } from 'framer-motion';
import { BellRing, X } from 'lucide-react';
import { useEffect } from 'react';
import { SYMBOL_MAP } from '../engine/catalog';
import { formatPrice } from '../engine/format';
import { useTerminalStore } from '../store/useTerminalStore';

export function SignalToast() {
  const toast = useTerminalStore((s) => s.latestToast);
  const dismiss = useTerminalStore((s) => s.dismissToast);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(dismiss, 5200);
    return () => window.clearTimeout(t);
  }, [toast, dismiss]);

  const decimals = toast ? SYMBOL_MAP[toast.symbol]?.priceDecimals ?? 2 : 2;
  const badgeColor =
    toast?.levelType === 'CALL_WALL'
      ? 'text-[#F87171] bg-[#F87171]/15'
      : toast?.levelType === 'PUT_WALL'
        ? 'text-[#34D399] bg-[#34D399]/15'
        : toast?.levelType === 'POC'
          ? 'text-[#F5A623] bg-[#F5A623]/15'
          : 'text-[#F4F4F6] bg-white/15';

  return (
    <div className="fixed top-14 right-4 z-50 pointer-events-none">
      <AnimatePresence>
        {toast && (
          <motion.div
            key={toast.id}
            initial={{ opacity: 0, x: 40, scale: 0.96 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: 30, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 280, damping: 26 }}
            className="glass-panel-elevated pointer-events-auto rounded-2xl p-3.5 w-[310px]"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <BellRing className="w-3.5 h-3.5 text-[#F5A623]" />
                <span className="text-[11px] font-medium text-[#F4F4F6] tracking-wide">
                  TV Webhook · {toast.symbol}
                </span>
              </div>
              <button
                type="button"
                onClick={dismiss}
                className="text-[#71717A] hover:text-white transition-colors"
                aria-label="Dismiss alert"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="mt-2 flex items-center gap-2">
              <span className={`mono-num text-[10px] px-1.5 py-0.5 rounded font-medium ${badgeColor}`}>
                {toast.levelType}
              </span>
              <span className="mono-num text-xs text-[#F4F4F6]">
                @ {formatPrice(toast.price, decimals)}
              </span>
            </div>
            <p className="mt-1.5 text-[11px] text-[#A1A1AA] leading-relaxed">{toast.message}</p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
