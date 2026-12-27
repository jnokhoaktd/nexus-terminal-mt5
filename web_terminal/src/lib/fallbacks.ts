import { hashString, mulberry32 } from './format';
import type { CalendarResponse, EconEvent, JournalResponse, JournalTrade, Level, MarketAsset, MarketOverview } from '../types';

/** Client-side fallbacks used ONLY when the Python data_hub (:8000) is completely unreachable. */

const STATIC_ASSETS: Array<[string, string, number, number, number, number, number]> = [
  ['BTC', 'Bitcoin', 97450, 1.93e12, 5.8e10, 0.24, 2.15],
  ['ETH', 'Ethereum', 3420, 4.12e11, 2.9e10, 0.18, 1.62],
  ['USDT', 'Tether', 1.0, 1.38e11, 8.4e10, 0.0, 0.01],
  ['XRP', 'XRP', 2.24, 1.28e11, 8.9e9, -0.35, 3.8],
  ['BNB', 'BNB', 692, 9.96e10, 2.4e9, 0.11, 0.94],
  ['SOL', 'Solana', 194.5, 9.31e10, 6.2e9, 0.52, 4.35],
  ['DOGE', 'Dogecoin', 0.324, 4.77e10, 3.8e9, -0.22, 2.9],
  ['USDC', 'USD Coin', 1.0, 4.35e10, 9.1e9, 0.0, 0.0],
  ['ADA', 'Cardano', 0.915, 3.21e10, 1.4e9, 0.14, 1.85],
  ['AVAX', 'Avalanche', 38.4, 1.57e10, 8.2e8, 0.41, 3.1],
  ['LINK', 'Chainlink', 22.6, 1.44e10, 7.9e8, 0.33, 2.65],
  ['TON', 'Toncoin', 5.65, 1.44e10, 3.9e8, -0.15, 1.1],
  ['SUI', 'Sui', 4.28, 1.25e10, 1.9e9, 0.68, 5.9],
  ['LTC', 'Litecoin', 106.5, 8.02e9, 6.4e8, 0.19, 1.95],
  ['UNI', 'Uniswap', 13.85, 8.31e9, 4.7e8, 0.29, 2.8],
  ['NEAR', 'NEAR Protocol', 5.42, 6.58e9, 4.1e8, 0.31, 2.55],
];

export function fallbackMarketOverview(): MarketOverview {
  const assets: MarketAsset[] = STATIC_ASSETS.map(([symbol, name, price, market_cap, volume_24h, change_1h, change_24h], i) => ({
    rank: i + 1,
    symbol,
    name,
    price,
    market_cap,
    volume_24h,
    change_1h,
    change_24h,
    change_7d: +(change_24h * 2.2).toFixed(2),
  }));
  return {
    provider: 'client-static',
    cached: false,
    ts: Date.now(),
    global: {
      total_market_cap: 3.38e12,
      total_volume_24h: 1.46e11,
      btc_dominance: 57.1,
      eth_dominance: 12.2,
      market_cap_change_24h: 1.92,
      active_cryptocurrencies: 10420,
    },
    assets,
  };
}

export function fallbackCalendar(): CalendarResponse {
  const base = Math.floor(Date.now() / 3600000) * 3600;
  const specs: Array<[number, string, string, EconEvent['impact'], string, string, string]> = [
    [-18, 'USD', 'ISM Manufacturing PMI', 'high', '48.6', '48.4', '49.2'],
    [-6, 'EUR', 'Core CPI Flash Estimate y/y', 'high', '2.7%', '2.7%', '2.7%'],
    [2, 'USD', 'Core CPI m/m', 'high', '0.3%', '0.3%', ''],
    [2, 'USD', 'CPI y/y', 'high', '2.7%', '2.6%', ''],
    [8, 'USD', 'FOMC Rate Decision & Statement', 'high', '4.50%', '4.50%', ''],
    [22, 'EUR', 'ECB Main Refinancing Rate', 'high', '3.15%', '3.15%', ''],
    [26, 'USD', 'Initial Jobless Claims', 'medium', '221K', '217K', ''],
    [48, 'USD', 'Non-Farm Payrolls', 'high', '185K', '227K', ''],
    [48, 'USD', 'Unemployment Rate', 'high', '4.2%', '4.2%', ''],
    [52, 'JPY', 'BOJ Tankan Manufacturing Index', 'medium', '13', '13', ''],
  ];
  return {
    provider: 'client-synthetic',
    ts: Date.now(),
    events: specs.map(([hOff, country, title, impact, forecast, previous, actual], i) => ({
      id: `CL-${i + 1}`,
      time: base + hOff * 3600,
      country,
      title,
      impact,
      forecast,
      previous,
      actual,
    })),
  };
}

export function fallbackJournal(days = 90): JournalResponse {
  const rng = mulberry32(hashString(`nexus-client-journal-${days}`));
  const symbols = ['XAUUSD', 'BTCUSD', 'EURUSD', 'NAS100'] as const;
  const setups = ['POC Reclaim', 'Call Wall Fade', 'Put Wall Bounce', 'Absorption', 'Liquidity Sweep'] as const;
  const bases: Record<string, number> = { XAUUSD: 2640, BTCUSD: 96500, EURUSD: 1.084, NAS100: 21100 };
  const nowS = Math.floor(Date.now() / 1000);
  const startS = nowS - days * 86400;
  const n = 108;
  const trades: JournalTrade[] = [];
  let eq = 10000;
  let peak = 10000;
  let maxDd = 0;
  let wins = 0;
  let gWin = 0;
  let gLoss = 0;

  for (let i = 0; i < n; i++) {
    const sym = symbols[Math.floor(rng() * symbols.length)];
    const setup = setups[Math.floor(rng() * setups.length)];
    const side = rng() > 0.48 ? 'BUY' : 'SELL';
    const openT = Math.floor(startS + ((i + rng() * 0.85) / n) * (days * 86400 - 7200));
    const closeT = openT + Math.floor(600 + rng() * 14400);
    const win = rng() < 0.55;
    const r = win ? +(0.75 + rng() * 2.35).toFixed(2) : +(-0.55 - rng() * 0.55).toFixed(2);
    const risk = 75 + rng() * 45;
    const pnl = +(r * risk).toFixed(2);
    const base = bases[sym] * (0.96 + rng() * 0.08);
    const move = base * 0.003 * r * (side === 'BUY' ? 1 : -1);
    const dec = sym === 'EURUSD' ? 5 : 2;
    trades.push({
      id: `SIM-${String(i + 1).padStart(4, '0')}`,
      symbol: sym,
      side,
      volume: +(0.1 + rng() * 0.9).toFixed(2),
      open_time: openT,
      close_time: closeT,
      open_price: +base.toFixed(dec),
      close_price: +(base + move).toFixed(dec),
      pnl,
      r_multiple: r,
      setup,
    });
    eq += pnl;
    peak = Math.max(peak, eq);
    maxDd = Math.max(maxDd, peak - eq);
    if (pnl > 0) {
      wins++;
      gWin += pnl;
    } else if (pnl < 0) {
      gLoss += -pnl;
    }
  }
  const net = +(eq - 10000).toFixed(2);
  const lossesCount = Math.max(1, n - wins);
  return {
    mode: 'client-mock',
    ts: Date.now(),
    starting_balance: 10000,
    trades,
    summary: {
      net_pnl: net,
      win_rate: +((wins / n) * 100).toFixed(2),
      profit_factor: +(gWin / Math.max(1, gLoss)).toFixed(2),
      max_drawdown: +maxDd.toFixed(2),
      expectancy: +(net / n).toFixed(2),
      avg_win: +(gWin / Math.max(1, wins)).toFixed(2),
      avg_loss: +(-gLoss / lossesCount).toFixed(2),
      trades: n,
    },
  };
}

export function synthesizeLocalLevels(symbol: string, anchor: number): Level[] {
  const px = isFinite(anchor) && anchor > 0 ? anchor : 97000;
  const dec = px >= 1000 ? 1 : px >= 10 ? 2 : 4;
  const now = Date.now();
  return [
    { id: `loc-cw-${now}`, symbol, kind: 'CALL_WALL', price: +(px * 1.0075).toFixed(dec), note: '0DTE Call Wall', timeframe: '1m', source: 'local-sim', ts: now },
    { id: `loc-poc-${now}`, symbol, kind: 'POC', price: +(px * 1.0003).toFixed(dec), note: 'Composite POC', timeframe: '1m', source: 'local-sim', ts: now + 1 },
    { id: `loc-pw-${now}`, symbol, kind: 'PUT_WALL', price: +(px * 0.9925).toFixed(dec), note: '0DTE Put Wall', timeframe: '1m', source: 'local-sim', ts: now + 2 },
    { id: `loc-st-${now}`, symbol, kind: 'SETUP', price: +(px * 0.9985).toFixed(dec), side: 'LONG', note: 'Absorption Reclaim', timeframe: '1m', source: 'local-sim', ts: now + 3 },
  ];
}
