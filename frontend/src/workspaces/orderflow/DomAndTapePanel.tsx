import { useEffect, useState } from 'react';
import { SYMBOL_MAP } from '../../engine/catalog';
import { formatCompact, formatPrice, formatTimeShort, formatUsd } from '../../engine/format';
import { marketBuffers } from '../../engine/ringBuffer';
import { OrderBookSnapshot, TradeTick } from '../../engine/types';
import { useTerminalStore } from '../../store/useTerminalStore';

export function DomAndTapePanel() {
  const activeSymbol = useTerminalStore((s) => s.activeSymbol);
  const stats = useTerminalStore((s) => s.sessionStats);
  const livePrice = useTerminalStore((s) => s.livePrice);
  const watchlist = useTerminalStore((s) => s.watchlist);
  const paperPositions = useTerminalStore((s) => s.paperPositions);
  const placePaperOrder = useTerminalStore((s) => s.placePaperOrder);
  const closePaperPosition = useTerminalStore((s) => s.closePaperPosition);

  const accountEquity = useTerminalStore((s) => s.accountEquity);
  const journalTrades = useTerminalStore((s) => s.journalTrades);
  const showTape = useTerminalStore((s) => s.orderflowPanels.showTape);

  const meta = SYMBOL_MAP[activeSymbol] || SYMBOL_MAP.BTCUSDT;
  const [riskPct, setRiskPct] = useState<number>(0.5);
  const [rrRatio, setRrRatio] = useState<number>(3.5);
  const [slMultiplier, setSlMultiplier] = useState<number>(1.2);
  const [book, setBook] = useState<OrderBookSnapshot>(marketBuffers.orderBook);
  const [tape, setTape] = useState<TradeTick[]>(marketBuffers.trades.slice(0, 26));

  useEffect(() => {
    const id = window.setInterval(() => {
      setBook({
        bids: marketBuffers.orderBook.bids.slice(0, 8),
        asks: marketBuffers.orderBook.asks.slice(0, 8),
        midPrice: marketBuffers.orderBook.midPrice,
        spread: marketBuffers.orderBook.spread,
        ts: marketBuffers.orderBook.ts,
      });
      setTape(marketBuffers.trades.slice(0, 18));
    }, 150);
    return () => window.clearInterval(id);
  }, []);

  const maxDepth = Math.max(
    1,
    ...book.asks.map((a) => a.size),
    ...book.bids.map((b) => b.size),
  );
  const asksDisplay = [...book.asks].reverse();

  // Dynamic Position Sizer: auto-compute exact lot/contract size from equity, % risk & ATR-based SL distance
  const refPrice = livePrice || book.midPrice || 0;
  const slDist = Math.max(meta.tickSize * 5, (stats.atr || refPrice * 0.0025) * slMultiplier);
  const riskDollars = accountEquity * (riskPct / 100);
  const rewardDollars = riskDollars * rrRatio;
  const autoQty =
    slDist > 0 && refPrice > 0
      ? Number(Math.max(meta.defaultQty * 0.1, riskDollars / slDist).toFixed(meta.qtyDecimals))
      : meta.defaultQty;

  // Prop-Firm Daily Loss & Trailing Drawdown Kill-Switch Guardrail
  const todayStr = new Date().toISOString().slice(0, 10);
  const todayRealized = journalTrades
    .filter((t) => t.date === todayStr)
    .reduce((acc, t) => acc + t.pnl, 0);
  const openUnrealized = paperPositions.reduce((acc, pos) => {
    const cur =
      pos.symbol === activeSymbol ? livePrice || pos.entryPrice : watchlist[pos.symbol]?.price || pos.entryPrice;
    return acc + (cur - pos.entryPrice) * (pos.side === 'LONG' ? 1 : -1) * pos.qty;
  }, 0);
  const dailyLossPct = Math.max(0, (-(todayRealized + openUnrealized) / Math.max(1, accountEquity)) * 100);
  const dailyLimitPct = 3.0;
  const dailyUsagePct = Math.min(100, (dailyLossPct / dailyLimitPct) * 100);
  const killSwitchTripped = dailyLossPct >= dailyLimitPct;

  const handleOrder = (side: 'LONG' | 'SHORT') => {
    if (killSwitchTripped || autoQty <= 0) return;
    placePaperOrder(side, autoQty, `SmartRisk 1:${rrRatio}R`);
  };

  return (
    <aside className="glass-panel rounded-2xl flex flex-col h-full min-h-0 overflow-hidden">
      {/* Monochrome DOM Ladder */}
      <div className="p-3 border-b border-white/[0.06] flex-1 min-h-[190px] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between mb-2">
          <span className="text-[10px] uppercase tracking-[0.14em] text-[#71717A]">
            DOM Ladder · L2 Depth
          </span>
          <span className="mono-num text-[10px] text-[#A1A1AA]">
            SPR {formatPrice(book.spread, meta.priceDecimals)}
          </span>
        </div>

        <div className="grid grid-cols-3 text-[9px] font-mono uppercase text-[#52525B] px-1 mb-1">
          <span>Price</span>
          <span className="text-right">Size</span>
          <span className="text-right">Total</span>
        </div>

        <div className="flex-1 overflow-y-auto space-y-[1px] mono-num text-[10px]">
          {asksDisplay.map((lvl, idx) => {
            const pct = (lvl.size / maxDepth) * 100;
            return (
              <div key={`a-${idx}`} className="relative flex items-center px-1 h-[17px] rounded-sm overflow-hidden">
                <span
                  className="absolute right-0 inset-y-0 bg-[#F87171]/[0.12] transition-all duration-150"
                  style={{ width: `${pct}%` }}
                />
                <span className="relative z-10 w-1/3 text-[#F87171]">
                  {formatPrice(lvl.price, meta.priceDecimals)}
                </span>
                <span className="relative z-10 w-1/3 text-right text-[#E4E4E7]">
                  {formatCompact(lvl.size)}
                </span>
                <span className="relative z-10 w-1/3 text-right text-[#71717A]">
                  {formatCompact(lvl.total)}
                </span>
              </div>
            );
          })}

          <div className="my-1 py-1 px-1.5 rounded-md bg-white/[0.04] border border-white/[0.06] flex items-center justify-between">
            <span className="text-[#F4F4F6] font-medium text-[11px]">
              {formatPrice(book.midPrice || livePrice, meta.priceDecimals)}
            </span>
            <span className="text-[9px] text-[#71717A]">MID</span>
          </div>

          {book.bids.map((lvl, idx) => {
            const pct = (lvl.size / maxDepth) * 100;
            return (
              <div key={`b-${idx}`} className="relative flex items-center px-1 h-[17px] rounded-sm overflow-hidden">
                <span
                  className="absolute right-0 inset-y-0 bg-[#34D399]/[0.12] transition-all duration-150"
                  style={{ width: `${pct}%` }}
                />
                <span className="relative z-10 w-1/3 text-[#34D399]">
                  {formatPrice(lvl.price, meta.priceDecimals)}
                </span>
                <span className="relative z-10 w-1/3 text-right text-[#E4E4E7]">
                  {formatCompact(lvl.size)}
                </span>
                <span className="relative z-10 w-1/3 text-right text-[#71717A]">
                  {formatCompact(lvl.total)}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Live Time & Sales Tape */}
      {showTape && (
        <div className="p-3 border-b border-white/[0.06] h-[175px] flex flex-col overflow-hidden shrink-0">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[10px] uppercase tracking-[0.14em] text-[#71717A]">
              Time &amp; Sales Tape
            </span>
            <span className="mono-num text-[9px] text-[#52525B]">{tape.length} prints</span>
          </div>
          <div className="flex-1 overflow-y-auto mono-num text-[10px] space-y-0.5 pr-0.5">
            {tape.map((t) => {
              const isLarge = t.qty >= meta.defaultQty * 2.4;
              return (
                <div
                  key={t.id}
                  className={`grid grid-cols-3 px-1 py-0.5 rounded ${
                    isLarge ? 'bg-white/[0.06]' : ''
                  }`}
                >
                  <span className="text-[#52525B]">{formatTimeShort(t.time)}</span>
                  <span
                    className={`text-right ${
                      t.side === 'buy' ? 'text-[#34D399]' : 'text-[#F87171]'
                    }`}
                  >
                    {formatPrice(t.price, meta.priceDecimals)}
                  </span>
                  <span
                    className={`text-right ${
                      isLarge ? 'text-[#F4F4F6] font-medium' : 'text-[#A1A1AA]'
                    }`}
                  >
                    {formatCompact(t.qty)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Smart Risk Position Sizer + Prop-Firm Kill-Switch Guardrail */}
      <div className="p-3 shrink-0 bg-[#070a14]/70 border-t border-white/[0.06]">
        <div className="grid grid-cols-3 gap-1.5 text-[10px] mono-num mb-2">
          <div className="px-2 py-1 rounded-lg bg-white/[0.03] border border-white/[0.05]">
            <div className="text-[8px] uppercase text-[#71717A]">Bought</div>
            <div className="text-[#34D399]">{formatCompact(stats.boughtVol)}</div>
          </div>
          <div className="px-2 py-1 rounded-lg bg-white/[0.03] border border-white/[0.05]">
            <div className="text-[8px] uppercase text-[#71717A]">Sold</div>
            <div className="text-[#F87171]">{formatCompact(stats.soldVol)}</div>
          </div>
          <div className="px-2 py-1 rounded-lg bg-white/[0.03] border border-white/[0.05]">
            <div className="text-[8px] uppercase text-[#71717A]">Delta</div>
            <div className={stats.delta >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'}>
              {stats.delta >= 0 ? '+' : ''}
              {formatCompact(stats.delta)}
            </div>
          </div>
        </div>

        {/* Prop-Firm Daily DD Kill-Switch Meter */}
        <div className="mb-2 px-2 py-1.5 rounded-xl bg-white/[0.03] border border-white/[0.06]">
          <div className="flex items-center justify-between text-[9px] font-mono mb-1">
            <span className={killSwitchTripped ? 'text-[#F87171] font-semibold' : 'text-[#A1A1AA]'}>
              {killSwitchTripped ? 'KILL-SWITCH TRIPPED' : 'DAILY DD GUARDRAIL'}
            </span>
            <span className="text-[#F4F4F6]">
              {dailyLossPct.toFixed(2)}% / {dailyLimitPct.toFixed(1)}%
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-white/[0.08] overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                dailyUsagePct >= 80
                  ? 'bg-[#F87171]'
                  : dailyUsagePct >= 45
                    ? 'bg-[#F5A623]'
                    : 'bg-gradient-to-r from-[#38bdf8] to-[#34D399]'
              }`}
              style={{ width: `${Math.max(4, dailyUsagePct)}%` }}
            />
          </div>
        </div>

        {/* Dynamic Risk % & Asymmetric R:R Controls */}
        <div className="grid grid-cols-3 gap-1.5 mb-2 text-[9px] font-mono">
          <label className="px-2 py-1 rounded-lg bg-white/[0.03] border border-white/[0.06] flex flex-col">
            <span className="text-[#71717A]">RISK %</span>
            <select
              value={riskPct}
              onChange={(e) => setRiskPct(Number(e.target.value))}
              className="bg-transparent text-[#F4F4F6] text-[10px] focus:outline-none mt-0.5"
            >
              {[0.25, 0.5, 1.0, 1.5, 2.0].map((v) => (
                <option key={v} value={v} className="bg-[#090d1a]">
                  {v}% ({formatUsd(accountEquity * (v / 100))})
                </option>
              ))}
            </select>
          </label>
          <label className="px-2 py-1 rounded-lg bg-white/[0.03] border border-white/[0.06] flex flex-col">
            <span className="text-[#71717A]">SL ATR</span>
            <select
              value={slMultiplier}
              onChange={(e) => setSlMultiplier(Number(e.target.value))}
              className="bg-transparent text-[#F4F4F6] text-[10px] focus:outline-none mt-0.5"
            >
              {[0.8, 1.0, 1.2, 1.5, 2.0].map((v) => (
                <option key={v} value={v} className="bg-[#090d1a]">
                  {v.toFixed(1)}× ATR
                </option>
              ))}
            </select>
          </label>
          <label className="px-2 py-1 rounded-lg bg-white/[0.03] border border-white/[0.06] flex flex-col">
            <span className="text-[#71717A]">ASYM R:R</span>
            <select
              value={rrRatio}
              onChange={(e) => setRrRatio(Number(e.target.value))}
              className="bg-transparent text-[#7dd3fc] text-[10px] focus:outline-none mt-0.5"
            >
              {[3.0, 3.5, 4.0, 4.5, 5.0].map((v) => (
                <option key={v} value={v} className="bg-[#090d1a]">
                  1:{v.toFixed(1)}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex items-center justify-between text-[9px] font-mono text-[#A1A1AA] mb-2 px-1">
          <span>
            AUTO SIZE: <b className="text-[#F4F4F6]">{autoQty}</b>
          </span>
          <span>
            R/R: <b className="text-[#F87171]">-{formatUsd(riskDollars)}</b> /{' '}
            <b className="text-[#34D399]">+{formatUsd(rewardDollars)}</b>
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            id="quick-order-long"
            disabled={killSwitchTripped}
            onClick={() => handleOrder('LONG')}
            className="flex-1 h-9 rounded-xl bg-[#34D399]/15 border border-[#34D399]/45 text-[#34D399] text-xs font-medium hover:bg-[#34D399]/25 transition-colors disabled:opacity-40"
          >
            Long {autoQty}
          </button>
          <button
            type="button"
            id="quick-order-short"
            disabled={killSwitchTripped}
            onClick={() => handleOrder('SHORT')}
            className="flex-1 h-9 rounded-xl bg-[#F87171]/15 border border-[#F87171]/45 text-[#F87171] text-xs font-medium hover:bg-[#F87171]/25 transition-colors disabled:opacity-40"
          >
            Short {autoQty}
          </button>
        </div>

        {paperPositions.length > 0 && (
          <div className="mt-2.5 space-y-1.5 max-h-[82px] overflow-y-auto">
            {paperPositions.map((pos) => {
              const curPrice =
                pos.symbol === activeSymbol
                  ? livePrice
                  : watchlist[pos.symbol]?.price ?? pos.entryPrice;
              const uPnl = (curPrice - pos.entryPrice) * (pos.side === 'LONG' ? 1 : -1) * pos.qty;
              return (
                <div
                  key={pos.id}
                  className="px-2.5 py-1.5 rounded-xl bg-white/[0.04] border border-white/[0.08] flex items-center justify-between text-[10px] mono-num"
                >
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`px-1 py-0.5 rounded text-[8px] font-medium ${
                        pos.side === 'LONG'
                          ? 'bg-[#34D399]/20 text-[#34D399]'
                          : 'bg-[#F87171]/20 text-[#F87171]'
                      }`}
                    >
                      {pos.side}
                    </span>
                    <span className="text-[#E4E4E7]">{pos.qty}</span>
                    <span className="text-[#71717A]">{pos.symbol}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={uPnl >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'}>
                      {formatUsd(uPnl, true)}
                    </span>
                    <button
                      type="button"
                      onClick={() => closePaperPosition(pos.id)}
                      className="px-1.5 py-0.5 rounded bg-white/10 text-[#F4F4F6] hover:bg-white/20 transition-colors"
                    >
                      Close
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
