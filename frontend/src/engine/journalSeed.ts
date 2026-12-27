import { JournalTrade, MistakeTag, ReplayCandle } from './types';

function makeReplayCandles(
  entryPrice: number,
  exitPrice: number,
  slPrice: number,
  tpPrice: number,
  side: 'LONG' | 'SHORT',
  seed: number,
): { candles: ReplayCandle[]; entryIdx: number; exitIdx: number } {
  const total = 44;
  const entryIdx = 12;
  const exitIdx = 34;
  const stepVol = Math.max(entryPrice * 0.0014, Math.abs(exitPrice - entryPrice) * 0.28);
  const candles: ReplayCandle[] = [];

  let s = seed;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };

  let cur = entryPrice * (1 + (side === 'LONG' ? -0.0022 : 0.0022));
  for (let i = 0; i < total; i++) {
    let target = cur;
    if (i < entryIdx) {
      target = cur + ((entryPrice - cur) / (entryIdx - i + 1)) + (rand() - 0.5) * stepVol * 0.8;
    } else if (i === entryIdx) {
      target = entryPrice;
    } else if (i <= exitIdx) {
      const progress = (i - entryIdx) / (exitIdx - entryIdx);
      const wave = Math.sin(progress * Math.PI * 2.2) * stepVol * 0.65;
      target = entryPrice + (exitPrice - entryPrice) * progress + wave + (rand() - 0.5) * stepVol * 0.5;
      if (i === exitIdx) target = exitPrice;
    } else {
      target = cur + (rand() - 0.49) * stepVol * 0.9;
    }

    const open = cur;
    const close = target;
    const hiBound = Math.max(open, close) + rand() * stepVol * 0.65;
    const loBound = Math.min(open, close) - rand() * stepVol * 0.65;
    // Keep chart nicely framed near SL/TP
    const minRef = Math.min(entryPrice, exitPrice, slPrice, tpPrice) - stepVol * 1.4;
    const maxRef = Math.max(entryPrice, exitPrice, slPrice, tpPrice) + stepVol * 1.4;

    candles.push({
      idx: i,
      open,
      high: Math.min(maxRef, hiBound),
      low: Math.max(minRef, loBound),
      close,
      volume: Math.round(80 + rand() * 340),
    });
    cur = close;
  }

  return { candles, entryIdx, exitIdx };
}

export function buildSeedJournalTrades(): JournalTrade[] {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const today = now.getDate();

  const specs: Array<{
    dayOffset: number;
    symbol: string;
    side: 'LONG' | 'SHORT';
    qty: number;
    entry: number;
    exit: number;
    sl: number;
    tp: number;
    pnl: number;
    r: number;
    setup: string;
    tags: MistakeTag[];
    note: string;
  }> = [
    { dayOffset: 1, symbol: 'BTCUSDT', side: 'LONG', qty: 0.4, entry: 93840, exit: 95120, sl: 93320, tp: 95200, pnl: 512, r: 2.46, setup: 'POC Reclaim', tags: ['Clean Execution'], note: 'Strong bid absorption at session POC with rising CVD.' },
    { dayOffset: 1, symbol: 'XAUUSD', side: 'SHORT', qty: 0.8, entry: 2658.4, exit: 2647.2, sl: 2663.5, tp: 2646.0, pnl: 896, r: 2.19, setup: 'Call Wall Rejection', tags: ['Clean Execution'], note: 'Sweep above overnight high rejected cleanly on M5.' },
    { dayOffset: 2, symbol: 'ETHUSDT', side: 'LONG', qty: 3.0, entry: 3340, exit: 3294, sl: 3300, tp: 3425, pnl: -138, r: -1.15, setup: 'Breakout Chase', tags: ['FOMO', 'Chasing'], note: 'Entered mid-candle without waiting for pullback into value.' },
    { dayOffset: 3, symbol: 'US100', side: 'LONG', qty: 1.0, entry: 21240, exit: 21388, sl: 21170, tp: 21410, pnl: 740, r: 2.11, setup: 'NY Open Drive', tags: ['Clean Execution'], note: 'Clean delta flip after cash open sweep.' },
    { dayOffset: 4, symbol: 'SOLUSDT', side: 'SHORT', qty: 20, entry: 216.2, exit: 219.8, sl: 218.5, tp: 208.0, pnl: -72, r: -1.56, setup: 'Breakout Chase', tags: ['Moved SL'], note: 'Widened stop during liquidity squeeze. Avoid at all costs.' },
    { dayOffset: 5, symbol: 'BTCUSDT', side: 'LONG', qty: 0.35, entry: 94150, exit: 95480, sl: 93700, tp: 95600, pnl: 465.5, r: 2.95, setup: 'Delta Divergence', tags: ['Clean Execution'], note: 'Passive bids stacked 4x normal depth ahead of CPI fade.' },
    { dayOffset: 6, symbol: 'XAUUSD', side: 'LONG', qty: 0.5, entry: 2628.0, exit: 2633.2, sl: 2622.5, tp: 2646.0, pnl: 260, r: 0.94, setup: 'POC Reclaim', tags: ['Early Exit'], note: 'Closed too early before target expansion.' },
    { dayOffset: 7, symbol: 'ETHUSDT', side: 'SHORT', qty: 4.0, entry: 3465, exit: 3495, sl: 3488, tp: 3395, pnl: -120, r: -1.3, setup: 'Breakout Chase', tags: ['Oversized', 'FOMO'], note: 'Shorted directly into resting spot bids.' },
    { dayOffset: 8, symbol: 'BTCUSDT', side: 'SHORT', qty: 0.5, entry: 96980, exit: 95820, sl: 97420, tp: 95600, pnl: 580, r: 2.63, setup: 'Call Wall Rejection', tags: ['Clean Execution'], note: 'TV Call Wall aligned with 3D Liq Map sell ridge.' },
    { dayOffset: 9, symbol: 'NQ', side: 'LONG', qty: 1, entry: 21310, exit: 21415, sl: 21255, tp: 21440, pnl: 1050, r: 1.91, setup: 'NY Open Drive', tags: ['Clean Execution'], note: 'Held calmly through micro pullback; clean execution.' },
    { dayOffset: 10, symbol: 'SOLUSDT', side: 'LONG', qty: 25, entry: 204.5, exit: 212.1, sl: 201.8, tp: 212.8, pnl: 190, r: 2.81, setup: 'Delta Divergence', tags: ['Clean Execution'], note: 'Clean footprint imbalance stack at 205.' },
    { dayOffset: 11, symbol: 'EURUSD', side: 'SHORT', qty: 1.5, entry: 1.0492, exit: 1.0454, sl: 1.0512, tp: 1.045, pnl: 570, r: 1.9, setup: 'Put Wall Sweep', tags: ['Clean Execution'], note: 'Followed ECB yield divergence seamlessly.' },
    { dayOffset: 12, symbol: 'BTCUSDT', side: 'LONG', qty: 0.6, entry: 95600, exit: 95180, sl: 95220, tp: 96650, pnl: -252, r: -1.1, setup: 'Breakout Chase', tags: ['Oversized', 'Chasing'], note: 'Tried to front-run breakout without depth confirmation.' },
    { dayOffset: 13, symbol: 'XAUUSD', side: 'LONG', qty: 0.7, entry: 2631.4, exit: 2644.8, sl: 2626.2, tp: 2645.5, pnl: 938, r: 2.57, setup: 'POC Reclaim', tags: ['Clean Execution'], note: 'London close absorption confirmed on tape.' },
    { dayOffset: 14, symbol: 'ETHUSDT', side: 'LONG', qty: 3.5, entry: 3362, exit: 3428, sl: 3338, tp: 3440, pnl: 231, r: 2.75, setup: 'Delta Divergence', tags: ['Clean Execution'], note: 'Textbook volume bubble cluster flip.' },
    { dayOffset: 15, symbol: 'US100', side: 'SHORT', qty: 1.0, entry: 21610, exit: 21662, sl: 21655, tp: 21470, pnl: -260, r: -1.15, setup: 'Breakout Chase', tags: ['FOMO', 'Moved SL'], note: 'Counter-trend fade against strong positive delta.' },
    { dayOffset: 16, symbol: 'BTCUSDT', side: 'LONG', qty: 0.45, entry: 95240, exit: 96580, sl: 94780, tp: 96600, pnl: 603, r: 2.91, setup: 'POC Reclaim', tags: ['Clean Execution'], note: 'Respected structural higher low; trailed cleanly.' },
    { dayOffset: 17, symbol: 'SOLUSDT', side: 'LONG', qty: 30, entry: 208.2, exit: 211.0, sl: 205.8, tp: 216.5, pnl: 84, r: 1.16, setup: 'NY Open Drive', tags: ['Early Exit'], note: 'Cut runner early on minor 1m sell print.' },
    { dayOffset: 18, symbol: 'XAUUSD', side: 'SHORT', qty: 0.6, entry: 2655.0, exit: 2648.1, sl: 2659.5, tp: 2644.0, pnl: 414, r: 1.53, setup: 'Call Wall Rejection', tags: ['Clean Execution'], note: 'Repeated wicks into upper liquidity band.' },
    { dayOffset: 19, symbol: 'BTCUSDT', side: 'SHORT', qty: 0.3, entry: 96250, exit: 96710, sl: 96680, tp: 95150, pnl: -138, r: -1.06, setup: 'Put Wall Sweep', tags: ['Chasing'], note: 'Late entry after initial flush.' },
    { dayOffset: 20, symbol: 'ETHUSDT', side: 'LONG', qty: 2.5, entry: 3388, exit: 3452, sl: 3360, tp: 3460, pnl: 160, r: 2.28, setup: 'POC Reclaim', tags: ['Clean Execution'], note: 'Aligned with BTC dominance dip and strong ETH bids.' },
    { dayOffset: 21, symbol: 'US100', side: 'LONG', qty: 1.0, entry: 21412, exit: 21548, sl: 21355, tp: 21560, pnl: 680, r: 2.38, setup: 'NY Open Drive', tags: ['Clean Execution'], note: 'Followed macro momentum after soft yields.' },
    { dayOffset: 22, symbol: 'BTCUSDT', side: 'LONG', qty: 0.5, entry: 95820, exit: 96940, sl: 95400, tp: 97050, pnl: 560, r: 2.66, setup: 'Delta Divergence', tags: ['Clean Execution'], note: 'Clean sweep & reclaim of prior day low.' },
    { dayOffset: 23, symbol: 'XAUUSD', side: 'LONG', qty: 0.5, entry: 2642.0, exit: 2637.4, sl: 2638.0, tp: 2655.0, pnl: -230, r: -1.15, setup: 'Breakout Chase', tags: ['FOMO', 'Oversized'], note: 'Did not respect mid-session chop filter.' },
  ];

  return specs.map((sp, i) => {
    const safeDay = Math.max(1, Math.min(today, Math.round((sp.dayOffset / 24) * today) || 1));
    const dt = new Date(year, month, safeDay, 9 + (i % 8), (i * 17) % 60, 0);
    const dateStr = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    const replay = makeReplayCandles(sp.entry, sp.exit, sp.sl, sp.tp, sp.side, 1001 + i * 73);
    return {
      id: `seed-${i + 1}`,
      symbol: sp.symbol,
      side: sp.side,
      qty: sp.qty,
      entryPrice: sp.entry,
      exitPrice: sp.exit,
      slPrice: sp.sl,
      tpPrice: sp.tp,
      pnl: sp.pnl,
      rMultiple: sp.r,
      setup: sp.setup,
      date: dateStr,
      openedAt: dt.getTime(),
      closedAt: dt.getTime() + (22 + (i % 45)) * 60_000,
      entryBarIdx: replay.entryIdx,
      exitBarIdx: replay.exitIdx,
      tags: sp.tags,
      note: sp.note,
      replayCandles: replay.candles,
      source: 'SEED',
    };
  });
}

export function generatePaperReplay(
  entryPrice: number,
  exitPrice: number,
  slPrice: number,
  tpPrice: number,
  side: 'LONG' | 'SHORT',
): { candles: ReplayCandle[]; entryIdx: number; exitIdx: number } {
  return makeReplayCandles(entryPrice, exitPrice, slPrice, tpPrice, side, Date.now() & 0xfffffff);
}
