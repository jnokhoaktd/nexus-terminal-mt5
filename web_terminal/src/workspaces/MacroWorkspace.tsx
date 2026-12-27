import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarClock, Globe, RefreshCw, Search } from 'lucide-react';
import { Glass, Stat } from '../components/Glass';
import { hubGet } from '../feeds/hub';
import { fallbackCalendar, fallbackMarketOverview } from '../lib/fallbacks';
import { useTerminal, WATCHLIST } from '../store/useTerminal';
import { fmtCompact, fmtPct, fmtPrice } from '../lib/format';
import type { CalendarResponse, EconEvent, MarketOverview } from '../types';

function formatCountdown(targetEpochS: number, nowMs: number): string {
  const diff = Math.max(0, Math.floor(targetEpochS - nowMs / 1000));
  const d = Math.floor(diff / 86400);
  const h = Math.floor((diff % 86400) / 3600);
  const m = Math.floor((diff % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m`;
}

function impactBadge(impact: EconEvent['impact']) {
  if (impact === 'high') return 'bg-bear/15 text-bear border-bear/30';
  if (impact === 'medium') return 'bg-amber/15 text-amber border-amber/30';
  return 'bg-white/[0.05] text-haze border-white/10';
}

export function MacroWorkspace() {
  const setSymbol = useTerminal((s) => s.setSymbol);
  const minis = useTerminal((s) => s.minis);

  const [overview, setOverview] = useState<MarketOverview>(() => fallbackMarketOverview());
  const [calendar, setCalendar] = useState<CalendarResponse>(() => fallbackCalendar());
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [country, setCountry] = useState<string>('ALL');
  const [highOnly, setHighOnly] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const refresh = useCallback(async () => {
    setLoading(true);
    const [mc, cal] = await Promise.all([
      hubGet('/api/marketcap/overview?limit=30', fallbackMarketOverview),
      hubGet('/api/calendar/economic', fallbackCalendar),
    ]);
    setOverview(mc);
    setCalendar(cal);
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh();
    const pollIv = window.setInterval(() => void refresh(), 60_000);
    const clockIv = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => {
      window.clearInterval(pollIv);
      window.clearInterval(clockIv);
    };
  }, [refresh]);

  const filteredAssets = useMemo(() => {
    const q = query.trim().toLowerCase();
    return overview.assets.filter(
      (a) => !q || a.symbol.toLowerCase().includes(q) || a.name.toLowerCase().includes(q),
    );
  }, [overview.assets, query]);

  const filteredEvents = useMemo(() => {
    return calendar.events.filter((ev) => {
      if (country !== 'ALL' && ev.country !== country) return false;
      if (highOnly && ev.impact !== 'high') return false;
      return true;
    });
  }, [calendar.events, country, highOnly]);

  const nextHighEvent = useMemo(() => {
    const nowS = nowMs / 1000;
    return calendar.events.find((e) => e.impact === 'high' && e.time > nowS) ?? null;
  }, [calendar.events, nowMs]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {/* Top Global Macro Ribbon */}
      <Glass className="shrink-0" bodyClassName="px-4 py-2.5">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          <Stat
            label="Global Market Cap"
            value={`$${fmtCompact(overview.global.total_market_cap)}`}
            sub={fmtPct(overview.global.market_cap_change_24h)}
            tone={overview.global.market_cap_change_24h >= 0 ? 'bull' : 'bear'}
          />
          <Stat label="24h Global Volume" value={`$${fmtCompact(overview.global.total_volume_24h)}`} />
          <Stat label="BTC Dominance" value={`${overview.global.btc_dominance.toFixed(2)}%`} />
          <Stat label="ETH Dominance" value={`${overview.global.eth_dominance.toFixed(2)}%`} />
          <Stat
            label="Data Feed Provider"
            value={overview.provider.toUpperCase()}
            sub={overview.cached ? '60s TTL Cache Hit' : 'Live Snapshot'}
          />
          <Stat
            label="Next High-Impact Macro"
            value={nextHighEvent ? `T-${formatCountdown(nextHighEvent.time, nowMs)}` : 'CLEAR'}
            sub={nextHighEvent ? `${nextHighEvent.country} · ${nextHighEvent.title}` : 'No pending high-impact'}
          />
        </div>
      </Glass>

      {/* Main Two-Column Grid: CoinMarketCap Macro Table + Economic Calendar */}
      <div className="grid min-h-0 flex-1 grid-cols-12 gap-3">
        {/* CoinMarketCap Feed */}
        <Glass
          delay={0.03}
          title={
            <>
              <Globe className="h-3.5 w-3.5 text-white/70" />
              <span>CoinMarketCap Macro Rankings</span>
              <span className="num rounded bg-white/[0.06] px-1.5 py-0.5 text-[9px] text-white/80">
                {overview.provider.toUpperCase()}
              </span>
            </>
          }
          right={
            <div className="flex items-center gap-2">
              <div className="relative flex items-center">
                <Search className="pointer-events-none absolute left-2 h-3 w-3 text-haze" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Filter asset..."
                  className="w-32 rounded-md border border-white/10 bg-black/35 py-1 pl-6 pr-2 text-[11px] text-white placeholder-haze outline-none focus:border-white/25"
                />
              </div>
              <button onClick={() => void refresh()} className="btn px-2 py-1 text-[10px]">
                <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          }
          className="col-span-12 lg:col-span-7"
          bodyClassName="flex flex-col"
        >
          <div className="grid grid-cols-12 border-b border-white/[0.05] px-3.5 py-1.5 text-[9px] font-semibold uppercase tracking-wider text-haze">
            <div className="col-span-1">#</div>
            <div className="col-span-3">Asset</div>
            <div className="col-span-2 text-right">Price</div>
            <div className="col-span-2 text-right">24h %</div>
            <div className="col-span-2 text-right">Market Cap</div>
            <div className="col-span-2 text-right">24h Vol</div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-white/[0.03]">
            {filteredAssets.map((a) => {
              const pair = `${a.symbol}USDT`;
              const live = minis[pair];
              const px = live?.price ?? a.price;
              const ch24 = live?.change ?? a.change_24h;
              const selectable = (WATCHLIST as readonly string[]).includes(pair);
              return (
                <div
                  key={a.symbol}
                  onClick={() => selectable && setSymbol(pair)}
                  className={`grid grid-cols-12 items-center px-3.5 py-2 text-xs transition ${
                    selectable ? 'cursor-pointer hover:bg-white/[0.04]' : 'opacity-85'
                  }`}
                >
                  <div className="num col-span-1 text-[10px] text-haze">{a.rank}</div>
                  <div className="col-span-3 flex items-center gap-2 truncate">
                    <span className="font-semibold text-white">{a.symbol}</span>
                    <span className="truncate text-[11px] text-haze">{a.name}</span>
                  </div>
                  <div className="num col-span-2 text-right font-medium text-white">
                    ${fmtPrice(px)}
                  </div>
                  <div className={`num col-span-2 text-right ${ch24 >= 0 ? 'text-bull' : 'text-bear'}`}>
                    {fmtPct(ch24)}
                  </div>
                  <div className="num col-span-2 text-right text-white/85">
                    ${fmtCompact(a.market_cap)}
                  </div>
                  <div className="num col-span-2 text-right text-haze">
                    ${fmtCompact(a.volume_24h)}
                  </div>
                </div>
              );
            })}
          </div>
        </Glass>

        {/* Economic Calendar */}
        <Glass
          delay={0.06}
          title={
            <>
              <CalendarClock className="h-3.5 w-3.5 text-white/70" />
              <span>Global Economic Calendar</span>
            </>
          }
          right={
            <div className="flex items-center gap-1">
              {(['ALL', 'USD', 'EUR', 'GBP', 'JPY'] as const).map((c) => (
                <button
                  key={c}
                  onClick={() => setCountry(c)}
                  className={`num rounded px-1.5 py-0.5 text-[9px] transition ${
                    country === c ? 'bg-white/15 text-white' : 'text-haze hover:text-white'
                  }`}
                >
                  {c}
                </button>
              ))}
              <button
                onClick={() => setHighOnly((v) => !v)}
                className={`ml-1 rounded border px-1.5 py-0.5 text-[9px] font-medium transition ${
                  highOnly
                    ? 'border-bear/40 bg-bear/15 text-bear'
                    : 'border-white/10 text-haze hover:text-white'
                }`}
              >
                HIGH
              </button>
            </div>
          }
          className="col-span-12 lg:col-span-5"
          bodyClassName="flex flex-col"
        >
          <div className="grid grid-cols-12 border-b border-white/[0.05] px-3.5 py-1.5 text-[9px] font-semibold uppercase tracking-wider text-haze">
            <div className="col-span-3">Time (UTC)</div>
            <div className="col-span-5">Release</div>
            <div className="col-span-2 text-right">Fcst / Prev</div>
            <div className="col-span-2 text-right">Actual</div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-white/[0.04]">
            {filteredEvents.map((ev) => {
              const dt = new Date(ev.time * 1000);
              const past = ev.time * 1000 <= nowMs;
              const dateLabel = dt.toLocaleDateString('en-US', {
                weekday: 'short',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
                timeZone: 'UTC',
              });
              return (
                <div
                  key={ev.id}
                  className={`grid grid-cols-12 items-center gap-1 px-3.5 py-2.5 text-xs ${
                    past ? 'opacity-70' : 'bg-white/[0.015]'
                  }`}
                >
                  <div className="col-span-3 flex flex-col gap-0.5">
                    <span className="num text-[10px] text-white/85">{dateLabel}</span>
                    <div className="flex items-center gap-1">
                      <span className="num rounded bg-white/[0.06] px-1 text-[9px] font-semibold text-white">
                        {ev.country}
                      </span>
                      <span className={`rounded border px-1 text-[8px] uppercase ${impactBadge(ev.impact)}`}>
                        {ev.impact}
                      </span>
                    </div>
                  </div>
                  <div className="col-span-5 pr-1 text-[11px] font-medium text-white/90">
                    {ev.title}
                  </div>
                  <div className="num col-span-2 text-right text-[10px] text-haze">
                    <div>{ev.forecast || '—'}</div>
                    <div className="text-[9px] opacity-75">{ev.previous || '—'}</div>
                  </div>
                  <div className="num col-span-2 text-right text-[11px] font-semibold text-white">
                    {ev.actual || (past ? '—' : 'PENDING')}
                  </div>
                </div>
              );
            })}
          </div>
        </Glass>
      </div>
    </div>
  );
}
