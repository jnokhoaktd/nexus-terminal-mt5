import { SYMBOL_MAP } from '../engine/catalog';
import { dataFeedManager } from '../engine/dataFeedManager';
import { marketBuffers } from '../engine/ringBuffer';
import { FootprintCandle } from '../engine/types';
import { useTerminalStore } from '../store/useTerminalStore';
import {
  evaluateBuiltinIndicator,
  evaluateCustomIndicatorInWorker,
} from './indicatorSandbox';
import { captureChartScreenshotDataUrl } from './screenshotCapture';
import {
  AiObjectCore,
  IndicatorInputBar,
  ScreenshotTarget,
  WorkspaceLayoutCommand,
} from './types';

const EXPLICIT_BACKEND = (import.meta.env.VITE_BACKEND_URL as string | undefined) || '';
const BACKEND_HTTP = EXPLICIT_BACKEND ? EXPLICIT_BACKEND.replace(/\/$/, '') : '';
const BACKEND_WS = BACKEND_HTTP
  ? BACKEND_HTTP.replace(/^http/i, 'ws')
  : typeof window !== 'undefined'
    ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`
    : 'ws://127.0.0.1:8000';

function toInputBars(fps: FootprintCandle[]): IndicatorInputBar[] {
  return fps.map((c) => {
    let bidVol = 0;
    let askVol = 0;
    for (const lv of c.levels) {
      bidVol += lv.bidVol;
      askVol += lv.askVol;
    }
    return {
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
      delta: c.delta,
      bidVol,
      askVol,
      pocPrice: c.pocPrice,
    };
  });
}

function computeSessionVolumeProfile(fps: FootprintCandle[]): {
  poc: number;
  vah: number;
  val: number;
} {
  if (fps.length === 0) return { poc: 0, vah: 0, val: 0 };
  const bucketMap = new Map<number, number>();
  for (const c of fps) {
    if (c.levels.length > 0) {
      for (const lv of c.levels) {
        bucketMap.set(lv.price, (bucketMap.get(lv.price) ?? 0) + lv.totalVol);
      }
    } else {
      bucketMap.set(c.close, (bucketMap.get(c.close) ?? 0) + Math.max(1e-6, c.volume));
    }
  }
  const entries = Array.from(bucketMap.entries()).sort((a, b) => a[0] - b[0]);
  if (entries.length === 0) {
    const px = fps[fps.length - 1].close;
    return { poc: px, vah: px, val: px };
  }

  let pocIdx = 0;
  let totalVol = 0;
  for (let i = 0; i < entries.length; i++) {
    totalVol += entries[i][1];
    if (entries[i][1] > entries[pocIdx][1]) pocIdx = i;
  }

  let accVol = entries[pocIdx][1];
  let loIdx = pocIdx;
  let hiIdx = pocIdx;
  const target = totalVol * 0.7;

  while (accVol < target && (loIdx > 0 || hiIdx < entries.length - 1)) {
    const upV = hiIdx + 1 < entries.length ? entries[hiIdx + 1][1] : -1;
    const dnV = loIdx - 1 >= 0 ? entries[loIdx - 1][1] : -1;
    if (upV >= dnV && hiIdx + 1 < entries.length) {
      hiIdx++;
      accVol += entries[hiIdx][1];
    } else if (loIdx - 1 >= 0) {
      loIdx--;
      accVol += entries[loIdx][1];
    } else {
      break;
    }
  }

  return {
    poc: entries[pocIdx][0],
    vah: entries[hiIdx][0],
    val: entries[loIdx][0],
  };
}

class AgentBridgeClient {
  private ws: WebSocket | null = null;
  private started = false;
  private reconnectTimer: number | null = null;
  private syncTimer: number | null = null;
  private indicatorTimer: number | null = null;
  private unsubBuffers: (() => void) | null = null;
  private clientId = `nexus-ui-${Math.random().toString(36).slice(2, 10)}`;
  private evalInFlight = false;
  private lastBarSig = '';

  start(): void {
    if (this.started) return;
    this.started = true;
    this.connect();

    this.syncTimer = window.setInterval(() => {
      this.pushStateSync();
    }, 1200);

    // Keep active indicators evaluated against live footprint bars (~1.5 Hz throttled)
    this.indicatorTimer = window.setInterval(() => {
      void this.recomputeActiveIndicators(false);
    }, 750);

    this.unsubBuffers = marketBuffers.subscribe(() => {
      const last = marketBuffers.footprintCandles[marketBuffers.footprintCandles.length - 1];
      const sig = last ? `${marketBuffers.symbol}:${marketBuffers.footprintCandles.length}:${last.time}` : '';
      if (sig && sig !== this.lastBarSig) {
        this.lastBarSig = sig;
        void this.recomputeActiveIndicators(false);
      }
    });
  }

  stop(): void {
    this.started = false;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.syncTimer !== null) {
      window.clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.indicatorTimer !== null) {
      window.clearInterval(this.indicatorTimer);
      this.indicatorTimer = null;
    }
    this.unsubBuffers?.();
    this.unsubBuffers = null;
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
  }

  private connect(): void {
    if (!this.started) return;
    try {
      const socket = new WebSocket(`${BACKEND_WS}/ws/agent-bridge`);
      this.ws = socket;

      socket.onopen = () => {
        const st = useTerminalStore.getState();
        st.updateAgentState({ wsConnected: true, clientId: this.clientId });
        this.sendJson({
          type: 'client.hello',
          client_id: this.clientId,
          pairing_code: st.agentState.pairingCode,
          allow_ai_edit: st.agentState.allowAiEdit,
          snapshot: this.buildSnapshot(),
        });
      };

      socket.onmessage = (ev: MessageEvent<string>) => {
        try {
          const msg = JSON.parse(ev.data) as Record<string, unknown>;
          void this.handleMessage(msg);
        } catch {
          // ignore malformed frames
        }
      };

      socket.onclose = () => {
        useTerminalStore.getState().updateAgentState({ wsConnected: false });
        if (this.started) {
          this.reconnectTimer = window.setTimeout(() => this.connect(), 2200);
        }
      };

      socket.onerror = () => {
        socket.close();
      };
    } catch {
      if (this.started) {
        this.reconnectTimer = window.setTimeout(() => this.connect(), 2800);
      }
    }
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  pushStateSync(): void {
    const st = useTerminalStore.getState();
    this.sendJson({
      type: 'client.state_sync',
      allow_ai_edit: st.agentState.allowAiEdit,
      snapshot: this.buildSnapshot(),
    });
  }

  async requestNewPairingCode(): Promise<void> {
    const res = await fetch(`${BACKEND_HTTP}/api/agent/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: this.clientId, ttl_sec: 300 }),
    });
    if (!res.ok) {
      throw new Error(`Failed to generate pairing code (HTTP ${res.status})`);
    }
    const data = (await res.json()) as {
      pairing_code: string;
      expires_at_ms: number;
      mcp_url: string;
      llms_txt_url: string;
    };
    useTerminalStore.getState().updateAgentState({
      pairingCode: data.pairing_code,
      expiresAtMs: data.expires_at_ms,
      mcpUrl: data.mcp_url,
      llmsTxtUrl: data.llms_txt_url,
    });
    this.sendJson({
      type: 'client.bind_code',
      pairing_code: data.pairing_code,
      allow_ai_edit: useTerminalStore.getState().agentState.allowAiEdit,
    });
  }

  buildSnapshot(): Record<string, unknown> {
    const st = useTerminalStore.getState();
    const meta = SYMBOL_MAP[st.activeSymbol] || SYMBOL_MAP.BTCUSDT;
    const fps = marketBuffers.footprintCandles;
    const vp = computeSessionVolumeProfile(fps);
    const recentBars = fps.slice(-10);
    const recentDelta = recentBars.reduce((acc, b) => acc + b.delta, 0);

    const bigThreshold = meta.defaultQty * 2.4;
    const bigTrades = marketBuffers.trades
      .filter((t) => t.qty >= bigThreshold)
      .slice(0, 6)
      .map((t) => ({
        time: t.time,
        price: Number(t.price.toFixed(meta.priceDecimals)),
        qty: Number(t.qty.toFixed(meta.qtyDecimals)),
        side: t.side,
      }));

    return {
      symbol: st.activeSymbol,
      tf: st.activeTimeframe,
      last_price: st.livePrice > 0 ? Number(st.livePrice.toFixed(meta.priceDecimals)) : null,
      bid: st.liveBid > 0 ? Number(st.liveBid.toFixed(meta.priceDecimals)) : null,
      ask: st.liveAsk > 0 ? Number(st.liveAsk.toFixed(meta.priceDecimals)) : null,
      spread: Number(st.liveSpread.toFixed(meta.priceDecimals)),
      data_source: st.activeSourceBadge,
      offline: st.activeOffline,
      quote_ts: st.activeQuoteTs,
      levels: {
        high: Number(st.sessionStats.high.toFixed(meta.priceDecimals)),
        low: Number(st.sessionStats.low.toFixed(meta.priceDecimals)),
        vwap: Number(st.sessionStats.vwap.toFixed(meta.priceDecimals)),
        poc: Number(vp.poc.toFixed(meta.priceDecimals)),
        vah: Number(vp.vah.toFixed(meta.priceDecimals)),
        val: Number(vp.val.toFixed(meta.priceDecimals)),
      },
      orderflow: {
        session_delta: Number(st.sessionStats.delta.toFixed(2)),
        recent_delta: Number(recentDelta.toFixed(2)),
        cvd: Number(st.sessionStats.cvd.toFixed(2)),
        bought_vol: Number(st.sessionStats.boughtVol.toFixed(2)),
        sold_vol: Number(st.sessionStats.soldVol.toFixed(2)),
        big_trades: bigTrades,
      },
      ui: {
        workspace: st.activeWorkspace,
        panels: {
          dom: st.orderflowPanels.showDom,
          footprint: st.orderflowPanels.showFootprint || st.orderflowPanels.barWidth >= 42,
          orderflow: st.orderflowPanels.chartTab === 'orderflow',
          tape: st.orderflowPanels.showTape,
        },
        theme: st.chartTheme.theme,
        gridlines: st.chartTheme.gridlines,
        allow_ai_edit: st.agentState.allowAiEdit,
      },
      indicators: st.indicators.map((ind) => ({
        name: ind.name,
        kind: ind.kind,
        enabled: ind.enabled,
        params: ind.params,
        has_bar_colors: Boolean(ind.output && ind.output.barColors.length > 0),
        last_error: ind.lastError ?? null,
      })),
      ai_objects: st.aiObjects.map((o) => ({
        id: o.id,
        type: o.type,
        label: o.label ?? '',
        visible: o.visible,
        origin: o.origin,
        meta:
          o.type === 'hline'
            ? { price: o.price }
            : o.type === 'zone'
              ? { subtype: o.subtype, price_high: o.price_high, price_low: o.price_low }
              : o.type === 'rr_box'
                ? { side: o.side, entry: o.entry, sl: o.sl, tp: o.tp, r_multiple: o.r_multiple }
                : { bins: o.bins ?? 20 },
      })),
    };
  }

  async recomputeActiveIndicators(forceCustom: boolean): Promise<void> {
    if (this.evalInFlight) return;
    const st = useTerminalStore.getState();
    const active = st.indicators.filter((i) => i.enabled);
    if (active.length === 0) return;

    const bars = toInputBars(marketBuffers.footprintCandles);
    if (bars.length < 2) return;

    this.evalInFlight = true;
    try {
      for (const ind of active) {
        try {
          if (ind.kind === 'builtin') {
            const out = evaluateBuiltinIndicator(ind.name, bars, ind.params);
            useTerminalStore.getState().setIndicatorEvalResult(ind.name, out, null);
          } else if (ind.code && (forceCustom || !ind.lastError)) {
            const out = await evaluateCustomIndicatorInWorker(ind.code, bars, ind.params);
            useTerminalStore.getState().setIndicatorEvalResult(ind.name, out, null);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          useTerminalStore.getState().setIndicatorEvalResult(ind.name, null, msg);
        }
      }
    } finally {
      this.evalInFlight = false;
    }
  }

  private async handleMessage(msg: Record<string, unknown>): Promise<void> {
    const type = String(msg.type ?? '');
    if (type === 'bus.welcome' || type === 'bus.hello_ack') {
      const cid = typeof msg.client_id === 'string' ? msg.client_id : this.clientId;
      this.clientId = cid;
      useTerminalStore.getState().updateAgentState({
        clientId: cid,
        wsConnected: true,
        ...(typeof msg.paired === 'boolean' ? { agentPaired: msg.paired } : {}),
      });
      return;
    }

    if (type === 'bus.paired') {
      useTerminalStore.getState().updateAgentState({
        agentPaired: true,
        lastSessionId: typeof msg.session_id === 'string' ? msg.session_id : null,
        lastAgentAction: 'Agent connected to workspace',
      });
      this.pushStateSync();
      return;
    }

    if (type === 'bus.rpc_request') {
      const reqId = String(msg.request_id ?? '');
      const command = String(msg.command ?? '');
      const payload = (msg.payload as Record<string, unknown>) || {};
      try {
        const data = await this.executeRpcCommand(command, payload);
        this.sendJson({
          type: 'client.rpc_result',
          request_id: reqId,
          ok: true,
          data,
          snapshot: this.buildSnapshot(),
        });
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        this.sendJson({
          type: 'client.rpc_result',
          request_id: reqId,
          ok: false,
          error,
          snapshot: this.buildSnapshot(),
        });
      }
    }
  }

  private assertEditAllowed(command: string): void {
    if (command === 'capture_screenshot') return;
    const allow = useTerminalStore.getState().agentState.allowAiEdit;
    if (!allow) {
      throw new Error(
        "USER_EDIT_LOCKED: 'Let AI edit chart' is currently disabled by the user in NEXUS UI.",
      );
    }
  }

  private async executeRpcCommand(
    command: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    this.assertEditAllowed(command);
    const st = useTerminalStore.getState();

    if (command === 'set_layout') {
      const cfg = payload as WorkspaceLayoutCommand;
      if (cfg.symbol && SYMBOL_MAP[cfg.symbol.toUpperCase()]) {
        dataFeedManager.switchSymbol(cfg.symbol.toUpperCase());
      }
      if (cfg.tf) {
        st.setTimeframe(cfg.tf);
      }
      if (cfg.workspace) {
        st.setWorkspace(cfg.workspace);
      }
      if (cfg.theme !== undefined || cfg.gridlines !== undefined) {
        st.setChartTheme({
          ...(cfg.theme !== undefined ? { theme: cfg.theme } : {}),
          ...(cfg.gridlines !== undefined ? { gridlines: cfg.gridlines } : {}),
        });
      }
      const panelPatch: Record<string, unknown> = {};
      if (typeof cfg.show_dom === 'boolean') panelPatch.showDom = cfg.show_dom;
      if (typeof cfg.show_tape === 'boolean') panelPatch.showTape = cfg.show_tape;
      if (typeof cfg.show_bubbles === 'boolean') panelPatch.showBubbles = cfg.show_bubbles;
      if (typeof cfg.show_orderflow === 'boolean') {
        panelPatch.chartTab = cfg.show_orderflow ? 'orderflow' : 'tv';
      }
      if (typeof cfg.show_footprint === 'boolean') {
        panelPatch.showFootprint = cfg.show_footprint;
        panelPatch.barWidth = cfg.show_footprint ? Math.max(58, st.orderflowPanels.barWidth) : 22;
      }
      if (Object.keys(panelPatch).length > 0) {
        st.setOrderflowPanels(panelPatch);
      }
      st.updateAgentState({ lastAgentAction: 'Updated workspace / theme layout' });
      return { workspace: useTerminalStore.getState().activeWorkspace };
    }

    if (command === 'draw_objects') {
      const list = Array.isArray(payload.objects) ? (payload.objects as AiObjectCore[]) : [];
      // Switch to orderflow chart view automatically if not already viewing a chart so visual loop works cleanly
      const ids = st.upsertDrawingObjects(list, 'ai');
      st.updateAgentState({ lastAgentAction: `Drew ${ids.length} object(s)` });
      return { drawn_ids: ids, total_objects: useTerminalStore.getState().aiObjects.length };
    }

    if (command === 'remove_objects') {
      const target = payload.target as string[] | 'all_ai';
      const removed = st.removeDrawingObjects(target);
      st.updateAgentState({ lastAgentAction: `Removed ${removed.length} object(s)` });
      return {
        removed_ids: removed,
        remaining_count: useTerminalStore.getState().aiObjects.length,
      };
    }

    if (command === 'manage_indicators') {
      const action = String(payload.action ?? 'add');
      const name = String(payload.name ?? '').trim().toLowerCase();
      const params = (payload.params as Record<string, unknown>) || {};

      if (action === 'clear') {
        st.clearIndicators();
        st.updateAgentState({ lastAgentAction: 'Cleared all indicators' });
        return { active_indicators: [] };
      }
      if (action === 'remove') {
        const removed = st.removeIndicator(name);
        st.updateAgentState({ lastAgentAction: `Removed indicator ${name}` });
        return {
          removed,
          active_indicators: useTerminalStore.getState().indicators.map((i) => i.name),
        };
      }

      const bars = toInputBars(marketBuffers.footprintCandles);
      const out = bars.length >= 2 ? evaluateBuiltinIndicator(name, bars, params) : null;
      st.upsertIndicator({
        name,
        kind: 'builtin',
        enabled: true,
        params,
        output: out,
        lastError: null,
      });
      st.updateAgentState({ lastAgentAction: `${action === 'update' ? 'Updated' : 'Added'} ${name}` });
      return {
        active_indicators: useTerminalStore.getState().indicators.map((i) => i.name),
      };
    }

    if (command === 'deploy_custom_indicator') {
      const name = String(payload.name ?? 'Custom Indicator').trim();
      const code = String(payload.code ?? '');
      const params = (payload.params as Record<string, unknown>) || {};
      const bars = toInputBars(marketBuffers.footprintCandles);
      const sampleBars: IndicatorInputBar[] =
        bars.length >= 2
          ? bars
          : [
              {
                time: Math.floor(Date.now() / 1000) - 60,
                open: st.livePrice || 100,
                high: (st.livePrice || 100) * 1.001,
                low: (st.livePrice || 100) * 0.999,
                close: st.livePrice || 100,
                volume: 10,
                delta: 2,
                bidVol: 4,
                askVol: 6,
                pocPrice: st.livePrice || 100,
              },
              {
                time: Math.floor(Date.now() / 1000),
                open: st.livePrice || 100,
                high: (st.livePrice || 100) * 1.002,
                low: (st.livePrice || 100) * 0.998,
                close: st.livePrice || 100,
                volume: 14,
                delta: -3,
                bidVol: 8.5,
                askVol: 5.5,
                pocPrice: st.livePrice || 100,
              },
            ];

      const out = await evaluateCustomIndicatorInWorker(code, sampleBars, params);
      st.upsertIndicator({
        name,
        kind: 'custom',
        enabled: true,
        params,
        code,
        output: bars.length >= 2 ? out : null,
        lastError: null,
      });
      st.updateAgentState({ lastAgentAction: `Deployed custom indicator '${name}'` });
      return {
        deployed: true,
        plots: out.plots.length,
        markers: out.markers.length,
        boxes: out.boxes.length,
        hlines: out.hlines.length,
        bar_colors: out.barColors.length,
      };
    }

    if (command === 'capture_screenshot') {
      const target = (payload.target as ScreenshotTarget) || 'chart';
      const snap = await captureChartScreenshotDataUrl(target);
      return snap;
    }

    throw new Error(`Unknown agent bridge RPC command: ${command}`);
  }
}

export const agentBridgeClient = new AgentBridgeClient();
