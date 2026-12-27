import { useEffect, useRef } from 'react';
import { SYMBOL_MAP } from '../../engine/catalog';
import { useTerminalStore } from '../../store/useTerminalStore';

export function TradingViewEmbed() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const activeSymbol = useTerminalStore((s) => s.activeSymbol);
  const meta = SYMBOL_MAP[activeSymbol] || SYMBOL_MAP.BTCUSDT;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.innerHTML = '';

    const widgetContainer = document.createElement('div');
    widgetContainer.className = 'tradingview-widget-container__widget w-full h-full';
    el.appendChild(widgetContainer);

    const script = document.createElement('script');
    script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
    script.type = 'text/javascript';
    script.async = true;
    script.innerHTML = JSON.stringify({
      autosize: true,
      symbol: meta.tvSymbol,
      interval: '5',
      timezone: 'Etc/UTC',
      theme: 'dark',
      style: '1',
      locale: 'en',
      backgroundColor: '#050609',
      gridColor: 'rgba(255, 255, 255, 0.04)',
      allow_symbol_change: true,
      hide_side_toolbar: false,
      support_host: 'https://www.tradingview.com',
    });
    el.appendChild(script);

    return () => {
      el.innerHTML = '';
    };
  }, [meta.tvSymbol]);

  return (
    <div className="w-full h-full relative bg-[#050609]">
      <div ref={containerRef} className="tradingview-widget-container w-full h-full" />
    </div>
  );
}
