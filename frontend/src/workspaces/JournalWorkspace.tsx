import { Activity, BookOpen } from 'lucide-react';
import { useMemo, useState } from 'react';
import { SparklineSvg } from '../components/SparklineSvg';
import { formatUsd } from '../engine/format';
import { useTerminalStore } from '../store/useTerminalStore';
import { EquityCurveCanvas } from './journal/EquityCurveCanvas';
import { SignalLabPanel } from './journal/SignalLabPanel';
import { TradeReplayDrawer } from './journal/TradeReplayDrawer';

export function JournalWorkspace() {
  const trades = useTerminalStore((s) => s.journalTrades);
  const selectedDay = useTerminalStore((s) => s.selectedJournalDay);
  const setSelectedDay = useTerminalStore((s) => s.setSelectedJournalDay);

  const [journalTab, setJournalTab] = useState<'journal' | 'signal-lab'>('journal');
  const [showActual, setShowActual] = useState(true);
  const [showNoWorst, setShowNoWorst] = useState(true);
  const [showNoMistakes, setShowNoMistakes] = useState(true);
  const [activeTradeId, setActiveTradeId] = useState<string | null>(null);

  const activeTrade = useMemo(
    () => trades.find((t) => t.id === activeTradeId) ?? null,
    [trades, activeTradeId],
  );

  const metrics = useMemo(() => {
    const netPnl = trades.reduce((a, b) => a + b.pnl, 0);
    const wins = trades.filter((t) => t.pnl > 0);
    const losses = trades.filter((t) => t.pnl < 0);
    const grossWin = wins.reduce((a, b) => a + b.pnl, 0);
    const grossLoss = Math.abs(losses.reduce((a, b) => a + b.pnl, 0));
    const winRate = trades.length > 0 ? (wins.length / trades.length) * 100 : 0;
    const profitFactor = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 9.99 : 0;
    const expectancy = trades.length > 0 ? netPnl / trades.length : 0;

    let peak = 50_000;
    let eq = 50_000;
    let maxDD = 0;
    [...trades]
      .sort((a, b) => a.openedAt - b.openedAt)
      .forEach((t) => {
        eq += t.pnl;
        if (eq > peak) peak = eq;
        const dd = peak - eq;
        if (dd > maxDD) maxDD = dd;
      });

    return { netPnl, winRate, profitFactor, expectancy, maxDD, count: trades.length };
  }, [trades]);

  // Build current month PnL calendar with embedded daily sparklines
  const calendarDays = useMemo(() => {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const firstWeekday = new Date(year, month, 1).getDay();

    const byDate: Record<string, { pnl: number; count: number; curve: number[] }> = {};
    [...trades]
      .sort((a, b) => a.openedAt - b.openedAt)
      .forEach((t) => {
        if (!byDate[t.date]) byDate[t.date] = { pnl: 0, count: 0, curve: [0] };
        byDate[t.date].pnl += t.pnl;
        byDate[t.date].count += 1;
        const last = byDate[t.date].curve[byDate[t.date].curve.length - 1];
        byDate[t.date].curve.push(last + t.pnl);
      });

    const cells: Array<{ day: number | null; dateStr: string; pnl: number; count: number; curve: number[] }> = [];
    for (let i = 0; i < firstWeekday; i++) {
      cells.push({ day: null, dateStr: `empty-${i}`, pnl: 0, count: 0, curve: [] });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const ds = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const info = byDate[ds];
      cells.push({
        day: d,
        dateStr: ds,
        pnl: info?.pnl ?? 0,
        count: info?.count ?? 0,
        curve: info?.curve ?? [],
      });
    }
    return {
      monthLabel: now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
      cells,
    };
  }, [trades]);

  const visibleTrades = useMemo(() => {
    const list = selectedDay ? trades.filter((t) => t.date === selectedDay) : trades;
    return [...list].sort((a, b) => b.openedAt - a.openedAt);
  }, [trades, selectedDay]);

  return (
    <div className="w-full h-full flex flex-col gap-3 overflow-hidden">
      {/* Workspace Sub-Mode Bar: Trading Journal + What-If Simulator vs AI Signal Lab Spaghetti Chart */}
      <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1 p-1 rounded-full glass-panel">
          <button
            type="button"
            id="journal-tab-ledger"
            onClick={() => setJournalTab('journal')}
            className={`px-3.5 py-1.5 rounded-full text-[11px] font-medium flex items-center gap-1.5 transition-colors ${
              journalTab === 'journal'
                ? 'bg-[#F4F4F6] text-[#050608]'
                : 'text-[#A1A1AA] hover:text-white'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            Trading Journal & What-If
          </button>
          <button
            type="button"
            id="journal-tab-signal-lab"
            onClick={() => setJournalTab('signal-lab')}
            className={`px-3.5 py-1.5 rounded-full text-[11px] font-medium flex items-center gap-1.5 transition-colors ${
              journalTab === 'signal-lab'
                ? 'bg-[#F4F4F6] text-[#050608]'
                : 'text-[#A1A1AA] hover:text-white'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            Signal Lab · Spaghetti Chart
          </button>
        </div>

        <span className="hidden md:inline text-[10px] font-mono text-[#71717A] uppercase tracking-[0.14em]">
          {journalTab === 'journal'
            ? 'MT5 Sync · Equity Simulator · Spring Replay'
            : 'Purged OOS Event-Study · 1,000 Permutations · BH-FDR Gate'}
        </span>
      </div>

      {journalTab === 'signal-lab' ? (
        <div className="flex-1 min-h-0 overflow-hidden">
          <SignalLabPanel />
        </div>
      ) : (
        <>
          {/* Top KPI Strip */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5 shrink-0">
            {[
              {
                label: 'Net PnL',
                val: formatUsd(metrics.netPnl, true),
                cls: metrics.netPnl >= 0 ? 'text-[#34D399]' : 'text-[#F87171]',
              },
              { label: 'Win Rate', val: `${metrics.winRate.toFixed(1)}%`, cls: 'text-[#F4F4F6]' },
              { label: 'Profit Factor', val: metrics.profitFactor.toFixed(2), cls: 'text-[#F4F4F6]' },
              {
                label: 'Expectancy',
                val: formatUsd(metrics.expectancy, true),
                cls: metrics.expectancy >= 0 ? 'text-[#F4F4F6]' : 'text-[#F87171]',
              },
              { label: 'Max Drawdown', val: formatUsd(-metrics.maxDD), cls: 'text-[#F5A623]' },
              { label: 'Total Trades', val: String(metrics.count), cls: 'text-[#F4F4F6]' },
            ].map((k) => (
              <div key={k.label} className="glass-panel rounded-2xl px-3.5 py-2.5">
                <div className="text-[9px] uppercase tracking-[0.14em] text-[#71717A]">{k.label}</div>
                <div className={`mono-num text-base font-medium mt-0.5 ${k.cls}`}>{k.val}</div>
              </div>
            ))}
          </div>

      {/* Main Split: Equity Simulator + Monthly PnL Calendar */}
      <div className="flex-1 min-h-0 grid grid-cols-1 xl:grid-cols-[1.15fr_1fr] gap-3 overflow-hidden">
        <div className="flex flex-col gap-3 min-h-0 overflow-hidden">
          {/* Equity Growth & What-If Simulator */}
          <section className="glass-panel rounded-2xl p-4 flex flex-col flex-[1.15] min-h-[210px]">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2 shrink-0">
              <div>
                <h2 className="text-sm font-medium text-[#F4F4F6]">
                  Equity Growth & What-If Simulator
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                <button
                  type="button"
                  onClick={() => setShowActual((v) => !v)}
                  className={`px-2 py-0.5 rounded-full border transition-colors ${
                    showActual
                      ? 'border-white/30 bg-white/10 text-[#F4F4F6]'
                      : 'border-white/[0.06] text-[#71717A]'
                  }`}
                >
                  Your account
                </button>
                <button
                  type="button"
                  onClick={() => setShowNoWorst((v) => !v)}
                  className={`px-2 py-0.5 rounded-full border transition-colors ${
                    showNoWorst
                      ? 'border-[#F5A623]/40 bg-[#F5A623]/15 text-[#F5A623]'
                      : 'border-white/[0.06] text-[#71717A]'
                  }`}
                >
                  Without worst setup
                </button>
                <button
                  type="button"
                  onClick={() => setShowNoMistakes((v) => !v)}
                  className={`px-2 py-0.5 rounded-full border transition-colors ${
                    showNoMistakes
                      ? 'border-[#34D399]/40 bg-[#34D399]/15 text-[#34D399]'
                      : 'border-white/[0.06] text-[#71717A]'
                  }`}
                >
                  Without mistakes
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0">
              <EquityCurveCanvas
                trades={trades}
                showActual={showActual}
                showNoWorst={showNoWorst}
                showNoMistakes={showNoMistakes}
              />
            </div>
          </section>

          {/* Trade Ledger */}
          <section className="glass-panel rounded-2xl p-3.5 flex flex-col flex-1 min-h-[140px] overflow-hidden">
            <div className="flex items-center justify-between mb-2 shrink-0">
              <span className="text-[11px] font-medium text-[#F4F4F6]">
                Trade Ledger {selectedDay ? `· ${selectedDay}` : '· All Trades'}
              </span>
              {selectedDay && (
                <button
                  type="button"
                  onClick={() => setSelectedDay(null)}
                  className="text-[10px] font-mono text-[#F5A623] hover:underline"
                >
                  Clear filter
                </button>
              )}
            </div>
            <div className="flex-1 overflow-y-auto pr-1">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-[#0b0c11]/95">
                  <tr className="text-[9px] uppercase tracking-wider text-[#71717A] border-b border-white/[0.06]">
                    <th className="py-1.5 font-medium">Date</th>
                    <th className="py-1.5 font-medium">Symbol</th>
                    <th className="py-1.5 font-medium">Setup</th>
                    <th className="py-1.5 font-medium text-right">R</th>
                    <th className="py-1.5 font-medium text-right">PnL</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.04]">
                  {visibleTrades.map((t) => (
                    <tr
                      key={t.id}
                      onClick={() => setActiveTradeId(t.id)}
                      className="cursor-pointer hover:bg-white/[0.05] transition-colors"
                    >
                      <td className="py-2 mono-num text-[10px] text-[#71717A]">{t.date.slice(5)}</td>
                      <td className="py-2">
                        <span className="font-medium text-[#F4F4F6] text-[11px]">{t.symbol}</span>
                        <span
                          className={`ml-1.5 mono-num text-[9px] ${
                            t.side === 'LONG' ? 'text-[#34D399]' : 'text-[#F87171]'
                          }`}
                        >
                          {t.side}
                        </span>
                      </td>
                      <td className="py-2 text-[11px] text-[#A1A1AA]">{t.setup}</td>
                      <td className="py-2 text-right mono-num text-[10px] text-[#D4D4D8]">
                        {t.rMultiple >= 0 ? '+' : ''}
                        {t.rMultiple.toFixed(2)}R
                      </td>
                      <td
                        className={`py-2 text-right mono-num text-[11px] font-medium ${
                          t.pnl >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'
                        }`}
                      >
                        {formatUsd(t.pnl, true)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        {/* Monthly PnL Calendar with Embedded Sparklines */}
        <section className="glass-panel rounded-2xl p-4 flex flex-col min-h-0 overflow-hidden">
          <div className="flex items-center justify-between mb-3 shrink-0">
            <div>
              <h2 className="text-sm font-medium text-[#F4F4F6]">{calendarDays.monthLabel}</h2>
              <p className="text-[11px] text-[#71717A]">
                Click any day to filter ledger · click a trade to open Replay
              </p>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-1.5 text-center text-[9px] font-mono uppercase text-[#52525B] mb-1.5 shrink-0">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
              <div key={d}>{d}</div>
            ))}
          </div>

          <div className="flex-1 grid grid-cols-7 gap-1.5 auto-rows-fr min-h-0 overflow-y-auto">
            {calendarDays.cells.map((cell) => {
              if (cell.day === null) {
                return <div key={cell.dateStr} className="rounded-xl bg-white/[0.01]" />;
              }
              const active = cell.count > 0;
              const isSelected = selectedDay === cell.dateStr;
              const pos = cell.pnl >= 0;
              return (
                <button
                  key={cell.dateStr}
                  type="button"
                  onClick={() =>
                    setSelectedDay(isSelected ? null : active ? cell.dateStr : null)
                  }
                  className={`rounded-xl p-1.5 flex flex-col justify-between text-left border transition-all min-h-[58px] ${
                    isSelected
                      ? 'border-[#F5A623]/70 bg-[#F5A623]/10'
                      : active
                        ? pos
                          ? 'border-[#34D399]/20 bg-[#34D399]/[0.06] hover:border-[#34D399]/40'
                          : 'border-[#F87171]/20 bg-[#F87171]/[0.06] hover:border-[#F87171]/40'
                        : 'border-white/[0.04] bg-white/[0.015]'
                  }`}
                >
                  <div className="flex items-center justify-between w-full">
                    <span className="mono-num text-[10px] text-[#71717A]">{cell.day}</span>
                    {active && (
                      <span className="mono-num text-[8px] text-[#A1A1AA]">{cell.count}t</span>
                    )}
                  </div>
                  {active && (
                    <>
                      <div className="my-0.5 flex justify-center w-full overflow-hidden">
                        <SparklineSvg
                          data={cell.curve}
                          width={44}
                          height={14}
                          stroke={pos ? 'rgba(52,211,153,0.85)' : 'rgba(248,113,113,0.85)'}
                          strokeWidth={1.2}
                        />
                      </div>
                      <div
                        className={`mono-num text-[9px] font-medium truncate ${
                          pos ? 'text-[#34D399]' : 'text-[#F87171]'
                        }`}
                      >
                        {cell.pnl >= 0 ? '+' : '-'}${Math.abs(Math.round(cell.pnl))}
                      </div>
                    </>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      </div>

          {/* Spring-Animated Trade Replay Drawer */}
          <TradeReplayDrawer trade={activeTrade} onClose={() => setActiveTradeId(null)} />
        </>
      )}
    </div>
  );
}
