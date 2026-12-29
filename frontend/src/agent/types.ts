import { ChartThemeId, TimeframeId, WorkspaceId } from '../engine/types';

export type LineStyleId = 'solid' | 'dashed' | 'dotted';
export type ScreenshotTarget = 'chart' | 'dom' | 'workspace';

export interface AiHLineSpec {
  id: string;
  type: 'hline';
  price: number;
  label?: string;
  color?: string;
  style?: LineStyleId;
  width?: number;
}

export interface AiZoneSpec {
  id: string;
  type: 'zone';
  subtype: 'fvg' | 'demand' | 'supply';
  price_high: number;
  price_low: number;
  t_start?: number | null;
  t_end?: number | null;
  label?: string;
  color?: string | null;
}

export interface AiAnchoredVPSpec {
  id: string;
  type: 'anchored_vp';
  t_start?: number | null;
  t_end?: number | null;
  bins?: number;
  show_poc?: boolean;
  show_va?: boolean;
  label?: string;
  color?: string;
}

export interface AiRRBoxSpec {
  id: string;
  type: 'rr_box';
  side: 'LONG' | 'SHORT';
  entry: number;
  sl: number;
  tp: number;
  r_multiple: number;
  t_start?: number | null;
  t_end?: number | null;
  label?: string;
}

export type AiObjectCore = AiHLineSpec | AiZoneSpec | AiAnchoredVPSpec | AiRRBoxSpec;

export type AiDrawingObject = AiObjectCore & {
  visible: boolean;
  origin: 'ai' | 'user';
  createdAt: number;
};

// ---------------------------------------------------------------------------
// Built-in & Custom Sandboxed Indicator Contract (including native barColors)
// ---------------------------------------------------------------------------

export interface IndicatorPlotPoint {
  time: number;
  value: number;
}

export interface IndicatorPlotSeries {
  name?: string;
  color?: string;
  width?: number;
  style?: LineStyleId;
  data: IndicatorPlotPoint[];
}

export interface IndicatorMarker {
  time: number;
  position?: 'aboveBar' | 'belowBar';
  shape?: 'arrowUp' | 'arrowDown' | 'circle';
  color?: string;
  text?: string;
}

export interface IndicatorBox {
  t1: number;
  t2: number;
  high: number;
  low: number;
  color?: string;
  borderColor?: string;
  label?: string;
}

export interface IndicatorHLine {
  price: number;
  color?: string;
  style?: LineStyleId;
  width?: number;
  label?: string;
}

export interface IndicatorBarColor {
  time: number;
  color: string;
  wickColor?: string;
  borderColor?: string;
}

export interface IndicatorEvalOutput {
  plots: IndicatorPlotSeries[];
  markers: IndicatorMarker[];
  boxes: IndicatorBox[];
  hlines: IndicatorHLine[];
  barColors: IndicatorBarColor[];
}

export interface IndicatorInputBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  delta: number;
  bidVol: number;
  askVol: number;
  pocPrice: number;
}

export interface ManagedIndicator {
  name: string;
  kind: 'builtin' | 'custom';
  enabled: boolean;
  params: Record<string, unknown>;
  code?: string;
  output?: IndicatorEvalOutput | null;
  lastError?: string | null;
}

// ---------------------------------------------------------------------------
// UI Theme, Panels & Agent Pairing State
// ---------------------------------------------------------------------------

export interface OrderFlowPanelsConfig {
  chartTab: 'orderflow' | 'tv';
  showDom: boolean;
  showTape: boolean;
  showFootprint: boolean;
  showBubbles: boolean;
  barWidth: number;
}

export interface ChartThemeState {
  theme: ChartThemeId;
  gridlines: boolean;
}

export interface AgentPairingState {
  wsConnected: boolean;
  clientId: string | null;
  pairingCode: string | null;
  expiresAtMs: number;
  mcpUrl: string;
  llmsTxtUrl: string;
  agentPaired: boolean;
  lastSessionId: string | null;
  allowAiEdit: boolean;
  connectModalOpen: boolean;
  controlsDrawerOpen: boolean;
  lastAgentAction: string | null;
}

export interface WorkspaceLayoutCommand {
  workspace?: WorkspaceId;
  symbol?: string;
  tf?: TimeframeId;
  show_dom?: boolean;
  show_footprint?: boolean;
  show_orderflow?: boolean;
  show_tape?: boolean;
  show_bubbles?: boolean;
  theme?: ChartThemeId;
  gridlines?: boolean;
}
