import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  Copy,
  FileText,
  Lock,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Unlock,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { agentBridgeClient } from '../agent/agentBridgeClient';
import { useTerminalStore } from '../store/useTerminalStore';

export function AgentConnectModal() {
  const agentState = useTerminalStore((s) => s.agentState);
  const setConnectModalOpen = useTerminalStore((s) => s.setConnectModalOpen);
  const setAllowAiEdit = useTerminalStore((s) => s.setAllowAiEdit);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(Date.now());

  const open = agentState.connectModalOpen;
  const remainingSec = Math.max(0, Math.floor((agentState.expiresAtMs - nowMs) / 1000));
  const codeExpired = !agentState.pairingCode || remainingSec <= 0;

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    if (!agentState.pairingCode || agentState.expiresAtMs <= Date.now()) {
      void handleGenerateCode();
    }
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleGenerateCode = async () => {
    setLoading(true);
    setError(null);
    try {
      await agentBridgeClient.requestNewPairingCode();
      setNowMs(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach local NEXUS backend');
    } finally {
      setLoading(false);
    }
  };

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1600);
    } catch {
      // ignore clipboard restriction
    }
  };

  const toggleAiEdit = () => {
    const next = !agentState.allowAiEdit;
    setAllowAiEdit(next);
    window.setTimeout(() => agentBridgeClient.pushStateSync(), 0);
  };

  const mm = String(Math.floor(remainingSec / 60)).padStart(2, '0');
  const ss = String(remainingSec % 60).padStart(2, '0');

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => setConnectModalOpen(false)}
        >
          <motion.div
            initial={{ opacity: 0, y: 14, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.97 }}
            transition={{ type: 'spring', stiffness: 320, damping: 28 }}
            onClick={(e) => e.stopPropagation()}
            className="glass-panel-elevated w-full max-w-[470px] rounded-2xl p-5 text-[#F4F4F6] space-y-4"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-white/[0.08]">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#38bdf8]/15 border border-[#38bdf8]/40 flex items-center justify-center shadow-[0_0_20px_rgba(56,189,248,0.28)]">
                  <PlugZap className="w-4 h-4 text-[#7dd3fc]" />
                </div>
                <div>
                  <h2 className="text-sm font-medium tracking-wide flex items-center gap-2">
                    Connect MCP Co-Pilot Agent
                    <span
                      className={`text-[9px] font-mono px-2 py-0.5 rounded-full border ${
                        agentState.agentPaired
                          ? 'border-[#34D399]/40 bg-[#34D399]/15 text-[#6EE7B7]'
                          : agentState.wsConnected
                            ? 'border-[#38bdf8]/35 bg-[#38bdf8]/15 text-[#7dd3fc]'
                            : 'border-[#F5A623]/35 bg-[#F5A623]/15 text-[#FDE68A]'
                      }`}
                    >
                      {agentState.agentPaired
                        ? 'AGENT PAIRED'
                        : agentState.wsConnected
                          ? 'BUS READY'
                          : 'OFFLINE'}
                    </span>
                  </h2>
                  <p className="text-[11px] text-[#A1A1AA] mt-0.5">
                    Strictly non-executing visual chart, indicator &amp; screenshot bridge
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConnectModalOpen(false)}
                className="p-1.5 rounded-lg hover:bg-white/10 text-[#A1A1AA] hover:text-white transition-colors"
                aria-label="Close Connect Agent Modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* 8-Char Short-Lived Pairing Code Card */}
            <div className="rounded-xl bg-[#050814]/80 border border-white/[0.09] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-[10px] font-mono">
                <span className="uppercase tracking-[0.15em] text-[#7dd3fc]">
                  Short-Lived Pairing Code
                </span>
                <span className={codeExpired ? 'text-[#F87171]' : 'text-[#A1A1AA]'}>
                  {codeExpired ? 'EXPIRED' : `TTL ${mm}:${ss}`}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <div
                  id="agent-pairing-code-display"
                  className="flex-1 h-11 rounded-xl bg-white/[0.04] border border-white/[0.1] px-3.5 flex items-center justify-center mono-num text-lg font-semibold tracking-[0.28em] text-[#F4F4F6]"
                >
                  {loading ? '••••••••' : agentState.pairingCode || '--------'}
                </div>

                <button
                  type="button"
                  disabled={!agentState.pairingCode || loading}
                  onClick={() =>
                    agentState.pairingCode && void copyText('code', agentState.pairingCode)
                  }
                  className="h-11 px-3 rounded-xl bg-white/[0.06] border border-white/[0.1] hover:bg-white/[0.12] text-xs font-mono flex items-center gap-1.5 transition-colors disabled:opacity-40"
                >
                  {copiedKey === 'code' ? (
                    <Check className="w-3.5 h-3.5 text-[#34D399]" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-[#7dd3fc]" />
                  )}
                  <span>{copiedKey === 'code' ? 'Copied' : 'Copy'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleGenerateCode()}
                  disabled={loading}
                  title="Generate fresh 8-char code"
                  className="h-11 w-11 rounded-xl bg-white/[0.05] border border-white/[0.1] hover:bg-white/[0.12] flex items-center justify-center transition-colors disabled:opacity-40"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-[#A1A1AA] ${loading ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {error && (
                <div className="text-[11px] font-mono text-[#FCA5A5] bg-[#F87171]/10 border border-[#F87171]/30 rounded-lg px-2.5 py-1.5">
                  {error}
                </div>
              )}
            </div>

            {/* Local MCP URL & /llms.txt Endpoints */}
            <div className="space-y-2 text-[11px] font-mono">
              <div className="rounded-xl bg-white/[0.03] border border-white/[0.07] p-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[9px] uppercase tracking-wider text-[#71717A] flex items-center gap-1">
                    <Terminal className="w-3 h-3 text-[#38bdf8]" /> Local MCP Streamable HTTP URL
                  </div>
                  <div className="text-[#E4E4E7] truncate mt-0.5">{agentState.mcpUrl}</div>
                </div>
                <button
                  type="button"
                  onClick={() => void copyText('mcp', agentState.mcpUrl)}
                  className="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-[10px] shrink-0 flex items-center gap-1"
                >
                  {copiedKey === 'mcp' ? (
                    <Check className="w-3 h-3 text-[#34D399]" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  {copiedKey === 'mcp' ? 'Copied' : 'Copy'}
                </button>
              </div>

              <div className="rounded-xl bg-white/[0.03] border border-white/[0.07] p-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[9px] uppercase tracking-wider text-[#71717A] flex items-center gap-1">
                    <FileText className="w-3 h-3 text-[#F5A623]" /> Agent Instructions &amp; Schemas (/llms.txt)
                  </div>
                  <div className="text-[#E4E4E7] truncate mt-0.5">{agentState.llmsTxtUrl}</div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <a
                    href={agentState.llmsTxtUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="px-2 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.1] text-[10px] text-[#7dd3fc]"
                  >
                    Open
                  </a>
                  <button
                    type="button"
                    onClick={() => void copyText('llms', agentState.llmsTxtUrl)}
                    className="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-[10px] flex items-center gap-1"
                  >
                    {copiedKey === 'llms' ? (
                      <Check className="w-3 h-3 text-[#34D399]" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    {copiedKey === 'llms' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            </div>

            {/* User Permission Gate: Let AI edit chart */}
            <div className="rounded-xl bg-white/[0.035] border border-white/[0.08] p-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                {agentState.allowAiEdit ? (
                  <Unlock className="w-4 h-4 text-[#34D399] shrink-0" />
                ) : (
                  <Lock className="w-4 h-4 text-[#F5A623] shrink-0" />
                )}
                <div>
                  <div className="text-xs font-medium text-[#F4F4F6]">Let AI edit chart</div>
                  <div className="text-[10px] text-[#A1A1AA]">
                    {agentState.allowAiEdit
                      ? 'Agent may draw levels/boxes, switch layout & deploy sandboxed indicators'
                      : 'Read-only mode: agent can only read state & capture screenshots'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                id="modal-let-ai-edit-toggle"
                role="switch"
                aria-checked={agentState.allowAiEdit}
                onClick={toggleAiEdit}
                className={`w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
                  agentState.allowAiEdit ? 'bg-[#34D399]' : 'bg-white/15'
                }`}
              >
                <span
                  className={`block w-5 h-5 rounded-full bg-[#050712] transition-transform ${
                    agentState.allowAiEdit ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {/* Safety Footer */}
            <div className="flex items-center gap-2 text-[10px] font-mono text-[#71717A] pt-1">
              <ShieldCheck className="w-3.5 h-3.5 text-[#34D399] shrink-0" />
              <span>
                Zero order-execution policy: MT5 &amp; paper trade execution are physically isolated from MCP.
              </span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
