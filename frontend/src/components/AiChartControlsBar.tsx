import { AnimatePresence, motion } from 'framer-motion';
import {
  Eye,
  EyeOff,
  Layers,
  Lock,
  Plus,
  Sparkles,
  Trash2,
  Unlock,
} from 'lucide-react';
import { agentBridgeClient } from '../agent/agentBridgeClient';
import { AiDrawingObject } from '../agent/types';
import { SYMBOL_MAP } from '../engine/catalog';
import { formatPrice } from '../engine/format';
import { marketBuffers } from '../engine/ringBuffer';
import { useTerminalStore } from '../store/useTerminalStore';

function describeObject(obj: AiDrawingObject, decimals: number): string {
  if (obj.type === 'hline') {
    return `${obj.label || 'Level'} @ ${formatPrice(obj.price, decimals)}`;
  }
  if (obj.type === 'zone') {
    return `${(obj.label || obj.subtype).toUpperCase()} ${formatPrice(obj.price_low, decimals)}–${formatPrice(obj.price_high, decimals)}`;
  }
  if (obj.type === 'rr_box') {
    return `${obj.side} ${obj.r_multiple}R · E ${formatPrice(obj.entry, decimals)} / SL ${formatPrice(obj.sl, decimals)} / TP ${formatPrice(obj.tp, decimals)}`;
  }
  return `${obj.label || 'Anchored VP'} (${obj.bins ?? 20} bins)`;
}

export function AiChartControlsBar() {
  const activeSymbol = useTerminalStore((s) => s.activeSymbol);
  const livePrice = useTerminalStore((s) => s.livePrice);
  const sessionStats = useTerminalStore((s) => s.sessionStats);
  const agentState = useTerminalStore((s) => s.agentState);
  const aiObjects = useTerminalStore((s) => s.aiObjects);
  const indicators = useTerminalStore((s) => s.indicators);
  const setAllowAiEdit = useTerminalStore((s) => s.setAllowAiEdit);
  const setControlsDrawerOpen = useTerminalStore((s) => s.setControlsDrawerOpen);
  const upsertDrawingObjects = useTerminalStore((s) => s.upsertDrawingObjects);
  const toggleDrawingObjectVisible = useTerminalStore((s) => s.toggleDrawingObjectVisible);
  const removeDrawingObjects = useTerminalStore((s) => s.removeDrawingObjects);
  const removeIndicator = useTerminalStore((s) => s.removeIndicator);

  const meta = SYMBOL_MAP[activeSymbol] || SYMBOL_MAP.BTCUSDT;
  const aiOnlyCount = aiObjects.filter((o) => o.origin === 'ai').length;
  const open = agentState.controlsDrawerOpen;

  const syncAfterMutation = () => {
    window.setTimeout(() => agentBridgeClient.pushStateSync(), 0);
  };

  const handleToggleEdit = () => {
    setAllowAiEdit(!agentState.allowAiEdit);
    syncAfterMutation();
  };

  const handleQuickUserDraw = (preset: 'hline' | 'fvg' | 'long_rr' | 'vp') => {
    const px = livePrice || marketBuffers.lastTradePrice;
    if (!px || px <= 0) return;
    const atr = sessionStats.atr > 0 ? sessionStats.atr : px * 0.0025;
    const fps = marketBuffers.footprintCandles;
    const tStart = fps.length > 18 ? fps[fps.length - 18].time : undefined;

    if (preset === 'hline') {
      upsertDrawingObjects(
        [
          {
            id: `user-hl-${Date.now().toString(36)}`,
            type: 'hline',
            price: Number(px.toFixed(meta.priceDecimals)),
            label: 'Key Level',
            color: '#38bdf8',
            style: 'dashed',
            width: 1,
          },
        ],
        'user',
      );
    } else if (preset === 'fvg') {
      upsertDrawingObjects(
        [
          {
            id: `user-zn-${Date.now().toString(36)}`,
            type: 'zone',
            subtype: 'demand',
            price_high: Number((px - atr * 0.2).toFixed(meta.priceDecimals)),
            price_low: Number((px - atr * 0.9).toFixed(meta.priceDecimals)),
            t_start: tStart,
            label: 'Demand Zone',
          },
        ],
        'user',
      );
    } else if (preset === 'long_rr') {
      const sl = Number((px - atr * 1.2).toFixed(meta.priceDecimals));
      const tp = Number((px + atr * 3.0).toFixed(meta.priceDecimals));
      upsertDrawingObjects(
        [
          {
            id: `user-rr-${Date.now().toString(36)}`,
            type: 'rr_box',
            side: 'LONG',
            entry: Number(px.toFixed(meta.priceDecimals)),
            sl,
            tp,
            r_multiple: 2.5,
            t_start: tStart,
            label: 'LONG 2.5R',
          },
        ],
        'user',
      );
    } else {
      upsertDrawingObjects(
        [
          {
            id: `user-vp-${Date.now().toString(36)}`,
            type: 'anchored_vp',
            t_start: tStart,
            bins: 20,
            show_poc: true,
            show_va: true,
            label: 'Session AVP',
          },
        ],
        'user',
      );
    }
    syncAfterMutation();
  };

  return (
    <div className="relative flex items-center gap-1.5">
      {/* Inline "Let AI edit chart" Quick Toggle */}
      <button
        type="button"
        id="chart-let-ai-edit-btn"
        onClick={handleToggleEdit}
        title="Toggle whether paired MCP agents may modify chart objects, indicators, or layout"
        className={`px-2.5 py-1 rounded-full text-[10px] font-mono border flex items-center gap-1.5 transition-colors ${
          agentState.allowAiEdit
            ? 'border-[#34D399]/40 bg-[#34D399]/12 text-[#6EE7B7] hover:bg-[#34D399]/20'
            : 'border-[#F5A623]/40 bg-[#F5A623]/12 text-[#FDE68A] hover:bg-[#F5A623]/20'
        }`}
      >
        {agentState.allowAiEdit ? (
          <Unlock className="w-3 h-3" />
        ) : (
          <Lock className="w-3 h-3" />
        )}
        <span>Let AI edit chart: {agentState.allowAiEdit ? 'ON' : 'OFF'}</span>
      </button>

      {/* Objects & Indicators Manager Trigger */}
      <button
        type="button"
        id="ai-drawings-manager-btn"
        onClick={() => setControlsDrawerOpen(!open)}
        className={`px-2.5 py-1 rounded-full text-[10px] font-mono border flex items-center gap-1.5 transition-colors ${
          open || aiObjects.length > 0 || indicators.length > 0
            ? 'border-[#38bdf8]/40 bg-[#38bdf8]/12 text-[#e0f2fe]'
            : 'border-white/[0.08] bg-white/[0.04] text-[#A1A1AA] hover:text-white'
        }`}
      >
        <Layers className="w-3 h-3 text-[#7dd3fc]" />
        <span>
          AI Objects ({aiObjects.length})
          {indicators.length > 0 ? ` · Ind (${indicators.length})` : ''}
        </span>
      </button>

      {/* Inline "Remove all AI drawings" One-Click Purge */}
      {aiOnlyCount > 0 && (
        <button
          type="button"
          id="remove-all-ai-drawings-inline-btn"
          onClick={() => {
            removeDrawingObjects('all_ai');
            syncAfterMutation();
          }}
          className="px-2.5 py-1 rounded-full text-[10px] font-mono border border-[#F87171]/35 bg-[#F87171]/12 text-[#FCA5A5] hover:bg-[#F87171]/22 flex items-center gap-1 transition-colors"
        >
          <Trash2 className="w-3 h-3" />
          <span className="hidden xl:inline">Remove all AI drawings</span>
          <span className="xl:hidden">Clear AI ({aiOnlyCount})</span>
        </button>
      )}

      {/* Floating Per-Object Draw / Remove Manager Popover */}
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.97 }}
            transition={{ duration: 0.16 }}
            className="glass-panel-elevated absolute top-9 right-0 z-40 w-[380px] max-w-[92vw] rounded-2xl p-3.5 text-[#F4F4F6] space-y-3"
          >
            <div className="flex items-center justify-between pb-2 border-b border-white/[0.08]">
              <div className="flex items-center gap-1.5 text-xs font-medium">
                <Sparkles className="w-3.5 h-3.5 text-[#7dd3fc]" />
                <span>Chart Drawings &amp; Sandbox Indicators</span>
              </div>
              {aiOnlyCount > 0 && (
                <button
                  type="button"
                  id="remove-all-ai-drawings-btn"
                  onClick={() => {
                    removeDrawingObjects('all_ai');
                    syncAfterMutation();
                  }}
                  className="px-2 py-1 rounded-lg bg-[#F87171]/15 border border-[#F87171]/35 text-[#FCA5A5] hover:bg-[#F87171]/25 text-[10px] font-mono flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  Remove all AI drawings
                </button>
              )}
            </div>

            {/* Quick Draw Toolbar */}
            <div>
              <div className="text-[9px] font-mono uppercase tracking-wider text-[#71717A] mb-1.5">
                Quick Draw at Live Price
              </div>
              <div className="grid grid-cols-4 gap-1.5 text-[10px] font-mono">
                <button
                  type="button"
                  onClick={() => handleQuickUserDraw('hline')}
                  className="py-1.5 px-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.11] border border-white/[0.08] flex items-center justify-center gap-1"
                >
                  <Plus className="w-2.5 h-2.5 text-[#38bdf8]" /> Level
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickUserDraw('fvg')}
                  className="py-1.5 px-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.11] border border-white/[0.08] flex items-center justify-center gap-1"
                >
                  <Plus className="w-2.5 h-2.5 text-[#34D399]" /> Zone
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickUserDraw('long_rr')}
                  className="py-1.5 px-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.11] border border-white/[0.08] flex items-center justify-center gap-1"
                >
                  <Plus className="w-2.5 h-2.5 text-[#F5A623]" /> R:R Box
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickUserDraw('vp')}
                  className="py-1.5 px-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.11] border border-white/[0.08] flex items-center justify-center gap-1"
                >
                  <Plus className="w-2.5 h-2.5 text-[#a855f7]" /> AVP
                </button>
              </div>
            </div>

            {/* Per-Object Draw / Remove List */}
            <div className="space-y-1.5 max-h-[210px] overflow-y-auto pr-0.5">
              <div className="text-[9px] font-mono uppercase tracking-wider text-[#71717A]">
                Objects ({aiObjects.length})
              </div>
              {aiObjects.length === 0 ? (
                <div className="text-[11px] text-[#71717A] py-3 text-center rounded-xl bg-white/[0.02] border border-white/[0.05]">
                  No AI or manual drawings on chart.
                </div>
              ) : (
                aiObjects.map((obj) => (
                  <div
                    key={obj.id}
                    className="rounded-xl bg-white/[0.03] border border-white/[0.07] px-2.5 py-2 flex items-center justify-between gap-2 text-[10px] font-mono"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[8px] uppercase ${
                            obj.origin === 'ai'
                              ? 'bg-[#38bdf8]/20 text-[#7dd3fc]'
                              : 'bg-white/10 text-[#D4D4D8]'
                          }`}
                        >
                          {obj.origin} · {obj.type}
                        </span>
                        <span className="text-[#71717A] truncate">{obj.id}</span>
                      </div>
                      <div
                        className={`mt-1 truncate ${
                          obj.visible ? 'text-[#E4E4E7]' : 'text-[#71717A] line-through'
                        }`}
                      >
                        {describeObject(obj, meta.priceDecimals)}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          toggleDrawingObjectVisible(obj.id);
                          syncAfterMutation();
                        }}
                        className={`px-2 py-1 rounded-lg border flex items-center gap-1 transition-colors ${
                          obj.visible
                            ? 'border-[#34D399]/35 bg-[#34D399]/12 text-[#6EE7B7]'
                            : 'border-white/10 bg-white/[0.05] text-[#A1A1AA] hover:text-white'
                        }`}
                        title={obj.visible ? 'Drawn on chart (click to hide)' : 'Click to Draw on chart'}
                      >
                        {obj.visible ? (
                          <Eye className="w-3 h-3" />
                        ) : (
                          <EyeOff className="w-3 h-3" />
                        )}
                        <span>Draw</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          removeDrawingObjects([obj.id]);
                          syncAfterMutation();
                        }}
                        className="px-2 py-1 rounded-lg border border-[#F87171]/30 bg-[#F87171]/10 text-[#FCA5A5] hover:bg-[#F87171]/22 transition-colors"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Active Indicators & Custom Sandbox List */}
            {indicators.length > 0 && (
              <div className="space-y-1.5 pt-1 border-t border-white/[0.07]">
                <div className="text-[9px] font-mono uppercase tracking-wider text-[#71717A]">
                  Active Indicators ({indicators.length})
                </div>
                {indicators.map((ind) => (
                  <div
                    key={ind.name}
                    className="rounded-xl bg-white/[0.03] border border-white/[0.07] px-2.5 py-1.5 flex items-center justify-between gap-2 text-[10px] font-mono"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[#F4F4F6] font-medium truncate">{ind.name}</span>
                        <span className="px-1.5 py-0.5 rounded bg-white/[0.07] text-[8px] uppercase text-[#7dd3fc]">
                          {ind.kind}
                        </span>
                        {ind.output && ind.output.barColors.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-[#34D399]/15 text-[8px] text-[#6EE7B7]">
                            barColors
                          </span>
                        )}
                      </div>
                      {ind.lastError && (
                        <div className="text-[9px] text-[#FCA5A5] truncate mt-0.5">
                          {ind.lastError}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        removeIndicator(ind.name);
                        syncAfterMutation();
                      }}
                      className="px-2 py-1 rounded-lg border border-[#F87171]/30 bg-[#F87171]/10 text-[#FCA5A5] hover:bg-[#F87171]/22 shrink-0"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
