import { SYMBOL_MAP } from '../engine/catalog';
import { formatCompact, formatPrice, formatTimeShort } from '../engine/format';
import { marketBuffers } from '../engine/ringBuffer';
import { useTerminalStore } from '../store/useTerminalStore';
import { ScreenshotTarget } from './types';

let registeredChartCanvas: HTMLCanvasElement | null = null;

export function registerChartCanvas(canvas: HTMLCanvasElement | null): void {
  registeredChartCanvas = canvas;
}

function findActiveFallbackCanvas(): HTMLCanvasElement | null {
  if (registeredChartCanvas && registeredChartCanvas.isConnected && registeredChartCanvas.width > 0) {
    return registeredChartCanvas;
  }
  const all = Array.from(document.querySelectorAll('canvas'));
  // Prefer largest visible non-background canvas inside <main>
  const mainCanvases = all.filter((c) => Boolean(c.closest('main')) && c.width > 40 && c.height > 40);
  if (mainCanvases.length > 0) {
    mainCanvases.sort((a, b) => b.width * b.height - a.width * a.height);
    return mainCanvases[0];
  }
  return all[0] ?? null;
}

function drawHeaderBanner(
  ctx: CanvasRenderingContext2D,
  width: number,
  target: ScreenshotTarget,
): number {
  const headerH = 38;
  const state = useTerminalStore.getState();
  const meta = SYMBOL_MAP[state.activeSymbol] || SYMBOL_MAP.BTCUSDT;

  ctx.fillStyle = '#070a14';
  ctx.fillRect(0, 0, width, headerH);
  ctx.strokeStyle = 'rgba(125, 211, 252, 0.22)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, headerH - 0.5);
  ctx.lineTo(width, headerH - 0.5);
  ctx.stroke();

  ctx.font = '600 12px "JetBrains Mono", monospace';
  ctx.fillStyle = '#F4F4F6';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const pxText =
    state.livePrice > 0 ? formatPrice(state.livePrice, meta.priceDecimals) : 'OFFLINE';
  const leftSummary = `NEXUS // ${meta.label} [${state.activeTimeframe}] · ${pxText} · ${state.activeSourceBadge}`;
  ctx.fillText(leftSummary, 14, headerH / 2);

  const visibleAi = state.aiObjects.filter((o) => o.visible).length;
  const activeInds = state.indicators.filter((i) => i.enabled).map((i) => i.name);
  const rightSummary = `TARGET:${target.toUpperCase()} · THEME:${state.chartTheme.theme.toUpperCase()} · OBJS:${visibleAi} · INDS:${activeInds.join(',') || 'NONE'}`;

  ctx.font = '10px "JetBrains Mono", monospace';
  ctx.fillStyle = '#7dd3fc';
  ctx.textAlign = 'right';
  ctx.fillText(rightSummary, width - 14, headerH / 2);
  ctx.textAlign = 'left';

  return headerH;
}

function renderDomAndTapeToCtx(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  w: number,
  h: number,
): void {
  const state = useTerminalStore.getState();
  const meta = SYMBOL_MAP[state.activeSymbol] || SYMBOL_MAP.BTCUSDT;
  const book = marketBuffers.orderBook;
  const trades = marketBuffers.trades.slice(0, 18);
  const stats = state.sessionStats;

  ctx.save();
  ctx.fillStyle = '#080b15';
  ctx.fillRect(ox, oy, w, h);
  ctx.strokeStyle = 'rgba(255,255,255,0.09)';
  ctx.strokeRect(ox + 0.5, oy + 0.5, w - 1, h - 1);

  ctx.font = '600 11px "JetBrains Mono", monospace';
  ctx.fillStyle = '#A1A1AA';
  ctx.textBaseline = 'top';
  ctx.fillText(`SMART DOM L2 · SPR ${formatPrice(book.spread, meta.priceDecimals)}`, ox + 12, oy + 10);

  const asks = book.asks.slice(0, 10).reverse();
  const bids = book.bids.slice(0, 10);
  const maxSz = Math.max(1, ...asks.map((a) => a.size), ...bids.map((b) => b.size));

  let rowY = oy + 32;
  const rowH = 18;
  ctx.font = '10px "JetBrains Mono", monospace';

  for (const lvl of asks) {
    const barW = Math.min(w - 24, (lvl.size / maxSz) * (w - 24));
    ctx.fillStyle = 'rgba(248, 113, 113, 0.16)';
    ctx.fillRect(ox + w - 12 - barW, rowY, barW, rowH - 2);
    ctx.fillStyle = '#F87171';
    ctx.textAlign = 'left';
    ctx.fillText(formatPrice(lvl.price, meta.priceDecimals), ox + 12, rowY + 3);
    ctx.fillStyle = '#E4E4E7';
    ctx.textAlign = 'right';
    ctx.fillText(formatCompact(lvl.size), ox + w * 0.65, rowY + 3);
    ctx.fillStyle = '#71717A';
    ctx.fillText(formatCompact(lvl.total), ox + w - 14, rowY + 3);
    rowY += rowH;
  }

  // Mid bar
  ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
  ctx.fillRect(ox + 10, rowY + 1, w - 20, 22);
  ctx.fillStyle = '#F4F4F6';
  ctx.font = '600 11px "JetBrains Mono", monospace';
  ctx.textAlign = 'left';
  ctx.fillText(`MID ${formatPrice(book.midPrice || state.livePrice, meta.priceDecimals)}`, ox + 16, rowY + 6);
  ctx.fillStyle = stats.delta >= 0 ? '#34D399' : '#F87171';
  ctx.textAlign = 'right';
  ctx.fillText(`Δ ${stats.delta >= 0 ? '+' : ''}${formatCompact(stats.delta)}`, ox + w - 16, rowY + 6);
  rowY += 27;

  ctx.font = '10px "JetBrains Mono", monospace';
  for (const lvl of bids) {
    const barW = Math.min(w - 24, (lvl.size / maxSz) * (w - 24));
    ctx.fillStyle = 'rgba(52, 211, 153, 0.16)';
    ctx.fillRect(ox + w - 12 - barW, rowY, barW, rowH - 2);
    ctx.fillStyle = '#34D399';
    ctx.textAlign = 'left';
    ctx.fillText(formatPrice(lvl.price, meta.priceDecimals), ox + 12, rowY + 3);
    ctx.fillStyle = '#E4E4E7';
    ctx.textAlign = 'right';
    ctx.fillText(formatCompact(lvl.size), ox + w * 0.65, rowY + 3);
    ctx.fillStyle = '#71717A';
    ctx.fillText(formatCompact(lvl.total), ox + w - 14, rowY + 3);
    rowY += rowH;
  }

  // Time & Sales Tape section
  rowY += 10;
  if (rowY < oy + h - 40) {
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    ctx.moveTo(ox + 10, rowY);
    ctx.lineTo(ox + w - 10, rowY);
    ctx.stroke();
    rowY += 8;

    ctx.fillStyle = '#A1A1AA';
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText('TIME & SALES TAPE', ox + 12, rowY);
    rowY += 18;

    ctx.font = '10px "JetBrains Mono", monospace';
    for (const tr of trades) {
      if (rowY > oy + h - 16) break;
      ctx.fillStyle = '#71717A';
      ctx.textAlign = 'left';
      ctx.fillText(formatTimeShort(tr.time), ox + 12, rowY);
      ctx.fillStyle = tr.side === 'buy' ? '#34D399' : '#F87171';
      ctx.textAlign = 'right';
      ctx.fillText(formatPrice(tr.price, meta.priceDecimals), ox + w * 0.66, rowY);
      ctx.fillStyle = tr.qty >= meta.defaultQty * 2.4 ? '#F4F4F6' : '#A1A1AA';
      ctx.fillText(formatCompact(tr.qty), ox + w - 14, rowY);
      rowY += 15;
    }
  }

  ctx.restore();
}

export async function captureChartScreenshotDataUrl(
  target: ScreenshotTarget = 'chart',
): Promise<{ data_url: string; width: number; height: number; symbol: string }> {
  // Wait one animation frame so recent state mutations / drawings are flushed onto canvas
  await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));

  const state = useTerminalStore.getState();
  const chartCanvas = findActiveFallbackCanvas();

  const offscreen = document.createElement('canvas');
  const ctx = offscreen.getContext('2d');
  if (!ctx) {
    throw new Error('2D canvas context unavailable for screenshot capture.');
  }

  if (target === 'dom') {
    const width = 420;
    const height = 720;
    offscreen.width = width;
    offscreen.height = height;
    const headerH = drawHeaderBanner(ctx, width, target);
    renderDomAndTapeToCtx(ctx, 0, headerH, width, height - headerH);
    return {
      data_url: offscreen.toDataURL('image/png'),
      width,
      height,
      symbol: state.activeSymbol,
    };
  }

  const srcW = chartCanvas ? Math.max(640, Math.min(1600, chartCanvas.width)) : 960;
  const srcH = chartCanvas ? Math.max(420, Math.min(1000, chartCanvas.height)) : 600;
  const domW = target === 'workspace' ? 340 : 0;
  const width = srcW + domW;
  const height = srcH + 38;

  offscreen.width = width;
  offscreen.height = height;

  // Solid theme backdrop so translucent canvas layers render with true contrast
  ctx.fillStyle =
    state.chartTheme.theme === 'midnight'
      ? '#040b1a'
      : state.chartTheme.theme === 'high_contrast'
        ? '#000000'
        : '#050712';
  ctx.fillRect(0, 0, width, height);

  const headerH = drawHeaderBanner(ctx, width, target);

  if (chartCanvas && chartCanvas.width > 0 && chartCanvas.height > 0) {
    ctx.drawImage(chartCanvas, 0, headerH, srcW, srcH);
  } else {
    ctx.fillStyle = '#A1A1AA';
    ctx.font = '13px "JetBrains Mono", monospace';
    ctx.fillText(
      `Active workspace '${state.activeWorkspace}' has no 2D/WebGL chart canvas mounted. Switch workspace to 'orderflow' for full chart view.`,
      24,
      headerH + 48,
    );
  }

  if (target === 'workspace') {
    renderDomAndTapeToCtx(ctx, srcW, headerH, domW, srcH);
  }

  return {
    data_url: offscreen.toDataURL('image/png'),
    width,
    height,
    symbol: state.activeSymbol,
  };
}
