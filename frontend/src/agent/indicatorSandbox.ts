import {
  IndicatorBarColor,
  IndicatorBox,
  IndicatorEvalOutput,
  IndicatorHLine,
  IndicatorInputBar,
  IndicatorMarker,
  IndicatorPlotSeries,
  LineStyleId,
} from './types';

const MAX_WORKER_TIMEOUT_MS = 250;

const FORBIDDEN_CLIENT_TOKENS: Array<[RegExp, string]> = [
  [/\bfetch\s*\(/, 'fetch() is forbidden'],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest is forbidden'],
  [/\bWebSocket\b/, 'WebSocket is forbidden'],
  [/\bEventSource\b/, 'EventSource is forbidden'],
  [/\bimportScripts\b/, 'importScripts is forbidden'],
  [/\bwindow\b|\bdocument\b/, 'DOM globals are forbidden'],
  [/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/, 'Storage access is forbidden'],
  [/\beval\s*\(|\bFunction\s*\(/, 'Dynamic code generation is forbidden'],
];

function normalizeStyle(v: unknown): LineStyleId {
  return v === 'dashed' || v === 'dotted' ? v : 'solid';
}

export function normalizeIndicatorOutput(raw: unknown): IndicatorEvalOutput {
  if (!raw || typeof raw !== 'object') {
    return { plots: [], markers: [], boxes: [], hlines: [], barColors: [] };
  }
  const obj = raw as Record<string, unknown>;

  const rawPlots = Array.isArray(obj.plots)
    ? obj.plots
    : Array.isArray(obj.lines)
      ? obj.lines
      : [];
  const plots: IndicatorPlotSeries[] = rawPlots
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
    .map((p, idx) => ({
      name: typeof p.name === 'string' ? p.name : `Plot ${idx + 1}`,
      color: typeof p.color === 'string' ? p.color : '#38bdf8',
      width: typeof p.width === 'number' ? Math.max(1, Math.min(5, p.width)) : 1.8,
      style: normalizeStyle(p.style),
      data: Array.isArray(p.data)
        ? p.data
            .filter(
              (pt): pt is Record<string, unknown> =>
                Boolean(
                  pt &&
                    typeof pt === 'object' &&
                    typeof (pt as Record<string, unknown>).time === 'number' &&
                    typeof (pt as Record<string, unknown>).value === 'number' &&
                    Number.isFinite((pt as Record<string, unknown>).value),
                ),
            )
            .map((pt) => ({ time: Number(pt.time), value: Number(pt.value) }))
        : [],
    }));

  const markers: IndicatorMarker[] = Array.isArray(obj.markers)
    ? obj.markers
        .filter(
          (m): m is Record<string, unknown> =>
            Boolean(m && typeof m === 'object' && typeof (m as Record<string, unknown>).time === 'number'),
        )
        .map((m) => ({
          time: Number(m.time),
          position: m.position === 'aboveBar' ? 'aboveBar' : 'belowBar',
          shape:
            m.shape === 'arrowDown' || m.shape === 'circle' ? m.shape : 'arrowUp',
          color: typeof m.color === 'string' ? m.color : '#38bdf8',
          text: typeof m.text === 'string' ? m.text.slice(0, 24) : '',
        }))
    : [];

  const boxes: IndicatorBox[] = Array.isArray(obj.boxes)
    ? obj.boxes
        .filter(
          (b): b is Record<string, unknown> =>
            Boolean(
              b &&
                typeof b === 'object' &&
                typeof (b as Record<string, unknown>).high === 'number' &&
                typeof (b as Record<string, unknown>).low === 'number',
            ),
        )
        .map((b) => ({
          t1: typeof b.t1 === 'number' ? b.t1 : 0,
          t2: typeof b.t2 === 'number' ? b.t2 : Number.MAX_SAFE_INTEGER,
          high: Math.max(Number(b.high), Number(b.low)),
          low: Math.min(Number(b.high), Number(b.low)),
          color: typeof b.color === 'string' ? b.color : 'rgba(56, 189, 248, 0.14)',
          borderColor: typeof b.borderColor === 'string' ? b.borderColor : 'rgba(56, 189, 248, 0.55)',
          label: typeof b.label === 'string' ? b.label.slice(0, 32) : '',
        }))
    : [];

  const hlines: IndicatorHLine[] = Array.isArray(obj.hlines)
    ? obj.hlines
        .filter(
          (h): h is Record<string, unknown> =>
            Boolean(
              h &&
                typeof h === 'object' &&
                typeof (h as Record<string, unknown>).price === 'number' &&
                Number.isFinite((h as Record<string, unknown>).price),
            ),
        )
        .map((h) => ({
          price: Number(h.price),
          color: typeof h.color === 'string' ? h.color : '#F5A623',
          style: normalizeStyle(h.style ?? 'dashed'),
          width: typeof h.width === 'number' ? Math.max(1, Math.min(4, h.width)) : 1.2,
          label: typeof h.label === 'string' ? h.label.slice(0, 36) : '',
        }))
    : [];

  const barColors: IndicatorBarColor[] = [];
  if (Array.isArray(obj.barColors)) {
    for (const item of obj.barColors) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        if (typeof rec.time === 'number' && typeof rec.color === 'string') {
          barColors.push({
            time: Number(rec.time),
            color: rec.color,
            wickColor: typeof rec.wickColor === 'string' ? rec.wickColor : undefined,
            borderColor: typeof rec.borderColor === 'string' ? rec.borderColor : undefined,
          });
        }
      }
    }
  } else if (obj.barColors && typeof obj.barColors === 'object') {
    for (const [k, val] of Object.entries(obj.barColors as Record<string, unknown>)) {
      const t = Number(k);
      if (!Number.isFinite(t)) continue;
      if (typeof val === 'string') {
        barColors.push({ time: t, color: val });
      } else if (val && typeof val === 'object') {
        const rec = val as Record<string, unknown>;
        if (typeof rec.color === 'string') {
          barColors.push({
            time: t,
            color: rec.color,
            wickColor: typeof rec.wickColor === 'string' ? rec.wickColor : undefined,
            borderColor: typeof rec.borderColor === 'string' ? rec.borderColor : undefined,
          });
        }
      }
    }
  }

  return { plots, markers, boxes, hlines, barColors };
}

// ---------------------------------------------------------------------------
// Built-in Quantitative & Order-Flow Indicators
// ---------------------------------------------------------------------------

function calcEMA(bars: IndicatorInputBar[], period: number): Array<{ time: number; value: number }> {
  if (bars.length === 0) return [];
  const p = Math.max(2, Math.round(period));
  const k = 2 / (p + 1);
  let ema = bars[0].close;
  return bars.map((b, i) => {
    ema = i === 0 ? b.close : b.close * k + ema * (1 - k);
    return { time: b.time, value: ema };
  });
}

export function evaluateBuiltinIndicator(
  name: string,
  bars: IndicatorInputBar[],
  params: Record<string, unknown> = {},
): IndicatorEvalOutput {
  if (bars.length < 2) {
    return { plots: [], markers: [], boxes: [], hlines: [], barColors: [] };
  }
  const key = name.trim().toLowerCase();

  if (key === 'ema_ribbon') {
    const fast = Number(params.fast ?? 9);
    const mid = Number(params.mid ?? 21);
    const slow = Number(params.slow ?? 55);
    return {
      plots: [
        { name: `EMA ${fast}`, color: '#38bdf8', width: 1.6, data: calcEMA(bars, fast) },
        { name: `EMA ${mid}`, color: '#f59e0b', width: 1.6, data: calcEMA(bars, mid) },
        { name: `EMA ${slow}`, color: '#a855f7', width: 1.8, data: calcEMA(bars, slow) },
      ],
      markers: [],
      boxes: [],
      hlines: [],
      barColors: [],
    };
  }

  if (key === 'vwap_bands') {
    const stdevMult = Number(params.stdev ?? 2.0);
    let pvSum = 0;
    let p2vSum = 0;
    let vSum = 0;
    const vwapData: Array<{ time: number; value: number }> = [];
    const upData: Array<{ time: number; value: number }> = [];
    const dnData: Array<{ time: number; value: number }> = [];

    for (const b of bars) {
      const tp = (b.high + b.low + b.close) / 3;
      const v = Math.max(1e-6, b.volume);
      pvSum += tp * v;
      p2vSum += tp * tp * v;
      vSum += v;
      const mean = pvSum / vSum;
      const variance = Math.max(0, p2vSum / vSum - mean * mean);
      const sd = Math.sqrt(variance);
      vwapData.push({ time: b.time, value: mean });
      upData.push({ time: b.time, value: mean + stdevMult * sd });
      dnData.push({ time: b.time, value: mean - stdevMult * sd });
    }
    return {
      plots: [
        { name: 'VWAP', color: '#F5A623', width: 2.0, data: vwapData },
        { name: `VWAP +${stdevMult}σ`, color: 'rgba(56, 189, 248, 0.72)', width: 1.2, style: 'dashed', data: upData },
        { name: `VWAP -${stdevMult}σ`, color: 'rgba(56, 189, 248, 0.72)', width: 1.2, style: 'dashed', data: dnData },
      ],
      markers: [],
      boxes: [],
      hlines: [],
      barColors: [],
    };
  }

  if (key === 'supertrend') {
    const period = Math.max(3, Number(params.period ?? 10));
    const mult = Math.max(0.5, Number(params.mult ?? 3.0));
    const tr: number[] = [];
    const atr: number[] = [];
    const stLine: Array<{ time: number; value: number }> = [];
    const markers: IndicatorMarker[] = [];
    let upPrev = 0;
    let dnPrev = 0;
    let trend = 1;

    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const prevC = i > 0 ? bars[i - 1].close : b.close;
      const curTr = Math.max(b.high - b.low, Math.abs(b.high - prevC), Math.abs(b.low - prevC));
      tr.push(curTr);
      if (i < period) {
        atr.push(tr.reduce((a, x) => a + x, 0) / (i + 1));
      } else {
        atr.push((atr[i - 1] * (period - 1) + curTr) / period);
      }
      const hl2 = (b.high + b.low) / 2;
      let up = hl2 - mult * atr[i];
      let dn = hl2 + mult * atr[i];
      const prevTrend = trend;
      if (i > 0) {
        up = bars[i - 1].close > upPrev ? Math.max(up, upPrev) : up;
        dn = bars[i - 1].close < dnPrev ? Math.min(dn, dnPrev) : dn;
        if (trend === -1 && b.close > dnPrev) trend = 1;
        else if (trend === 1 && b.close < upPrev) trend = -1;
      }
      upPrev = up;
      dnPrev = dn;
      stLine.push({ time: b.time, value: trend === 1 ? up : dn });
      if (i > 0 && trend !== prevTrend) {
        markers.push({
          time: b.time,
          position: trend === 1 ? 'belowBar' : 'aboveBar',
          shape: trend === 1 ? 'arrowUp' : 'arrowDown',
          color: trend === 1 ? '#34D399' : '#F87171',
          text: trend === 1 ? 'ST↑' : 'ST↓',
        });
      }
    }
    return {
      plots: [{ name: 'Supertrend', color: '#22d3ee', width: 1.8, data: stLine }],
      markers,
      boxes: [],
      hlines: [],
      barColors: [],
    };
  }

  if (key === 'delta_heatmap') {
    const maxAbsDelta = Math.max(1e-6, ...bars.map((b) => Math.abs(b.delta)));
    const surgeThreshold = Number(params.surge_ratio ?? 0.72);
    const barColors: IndicatorBarColor[] = [];
    const markers: IndicatorMarker[] = [];

    for (const b of bars) {
      const ratio = Math.min(1, Math.abs(b.delta) / maxAbsDelta);
      let color: string;
      let border: string;
      if (ratio < 0.18) {
        color = 'rgba(148, 163, 184, 0.45)';
        border = 'rgba(148, 163, 184, 0.7)';
      } else if (b.delta >= 0) {
        color = ratio >= surgeThreshold ? '#22d3ee' : `rgba(52, 211, 153, ${(0.45 + ratio * 0.55).toFixed(2)})`;
        border = ratio >= surgeThreshold ? '#67e8f9' : '#34D399';
      } else {
        color = ratio >= surgeThreshold ? '#f43f5e' : `rgba(248, 113, 113, ${(0.45 + ratio * 0.55).toFixed(2)})`;
        border = ratio >= surgeThreshold ? '#fda4af' : '#F87171';
      }
      barColors.push({ time: b.time, color, wickColor: border, borderColor: border });
      if (ratio >= surgeThreshold) {
        markers.push({
          time: b.time,
          position: b.delta >= 0 ? 'belowBar' : 'aboveBar',
          shape: 'circle',
          color: border,
          text: b.delta >= 0 ? 'Δ+' : 'Δ-',
        });
      }
    }
    return { plots: [], markers, boxes: [], hlines: [], barColors };
  }

  if (key === 'session_vp') {
    const bins = Math.max(10, Math.min(48, Number(params.bins ?? 24)));
    let lo = Infinity;
    let hi = -Infinity;
    for (const b of bars) {
      if (b.low < lo) lo = b.low;
      if (b.high > hi) hi = b.high;
    }
    if (hi <= lo) return { plots: [], markers: [], boxes: [], hlines: [], barColors: [] };
    const step = (hi - lo) / bins;
    const vols = new Array<number>(bins).fill(0);
    for (const b of bars) {
      const tp = (b.high + b.low + b.close) / 3;
      const idx = Math.min(bins - 1, Math.max(0, Math.floor((tp - lo) / step)));
      vols[idx] += Math.max(0, b.volume);
    }
    let pocIdx = 0;
    for (let i = 1; i < bins; i++) if (vols[i] > vols[pocIdx]) pocIdx = i;
    const total = vols.reduce((a, x) => a + x, 0);
    let acc = vols[pocIdx];
    let lIdx = pocIdx;
    let hIdx = pocIdx;
    while (acc < total * 0.7 && (lIdx > 0 || hIdx < bins - 1)) {
      const upV = hIdx + 1 < bins ? vols[hIdx + 1] : -1;
      const dnV = lIdx - 1 >= 0 ? vols[lIdx - 1] : -1;
      if (upV >= dnV && hIdx + 1 < bins) {
        hIdx++;
        acc += vols[hIdx];
      } else if (lIdx - 1 >= 0) {
        lIdx--;
        acc += vols[lIdx];
      } else break;
    }
    const poc = lo + (pocIdx + 0.5) * step;
    const vah = lo + (hIdx + 1) * step;
    const val = lo + lIdx * step;
    return {
      plots: [],
      markers: [],
      boxes: [],
      hlines: [
        { price: poc, color: '#F5A623', style: 'solid', width: 1.6, label: 'VP POC' },
        { price: vah, color: '#38bdf8', style: 'dashed', width: 1.2, label: 'VP VAH' },
        { price: val, color: '#38bdf8', style: 'dashed', width: 1.2, label: 'VP VAL' },
      ],
      barColors: [],
    };
  }

  throw new Error(`Unsupported built-in indicator: ${name}`);
}

// ---------------------------------------------------------------------------
// Isolated Web Worker Sandbox for Custom JS Indicators
// ---------------------------------------------------------------------------

export async function evaluateCustomIndicatorInWorker(
  code: string,
  bars: IndicatorInputBar[],
  params: Record<string, unknown> = {},
  timeoutMs: number = MAX_WORKER_TIMEOUT_MS,
): Promise<IndicatorEvalOutput> {
  const cleanCode = code.trim();
  if (!cleanCode) {
    throw new Error('Indicator code cannot be empty.');
  }
  for (const [pattern, reason] of FORBIDDEN_CLIENT_TOKENS) {
    if (pattern.test(cleanCode)) {
      throw new Error(`Sandbox security rejection: ${reason}`);
    }
  }

  const workerScript = `'use strict';
self.fetch = undefined;
self.XMLHttpRequest = undefined;
self.WebSocket = undefined;
self.EventSource = undefined;
self.importScripts = undefined;
self.indexedDB = undefined;
self.caches = undefined;
self.BroadcastChannel = undefined;

self.onmessage = function(ev) {
  var payload = ev.data || {};
  var bars = Object.freeze(payload.bars || []);
  var params = Object.freeze(payload.params || {});
  try {
    ${cleanCode}
    if (typeof calculate !== 'function') {
      throw new Error('Custom indicator must define calculate(bars, params).');
    }
    var out = calculate(bars, params);
    self.postMessage({ ok: true, output: out });
  } catch (err) {
    self.postMessage({ ok: false, error: err && err.message ? String(err.message) : String(err) });
  }
};
`;

  const blob = new Blob([workerScript], { type: 'application/javascript' });
  const blobUrl = URL.createObjectURL(blob);

  return new Promise<IndicatorEvalOutput>((resolve, reject) => {
    let settled = false;
    const worker = new Worker(blobUrl);

    const cleanup = () => {
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
    };

    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`Sandbox watchdog: calculate(bars, params) timed out after ${timeoutMs}ms.`));
    }, timeoutMs);

    worker.onmessage = (ev: MessageEvent<{ ok: boolean; output?: unknown; error?: string }>) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      cleanup();
      if (!ev.data?.ok) {
        reject(new Error(ev.data?.error || 'Custom indicator runtime error.'));
        return;
      }
      resolve(normalizeIndicatorOutput(ev.data.output));
    };

    worker.onerror = (ev: ErrorEvent) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      cleanup();
      reject(new Error(ev.message || 'Custom indicator syntax/worker error.'));
    };

    worker.postMessage({ bars, params });
  });
}
