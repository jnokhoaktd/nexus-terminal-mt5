import { useMemo, useRef, useState } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { Flame, Layers } from 'lucide-react';
import { Glass, SegmentedControl } from '../components/Glass';
import { useCanvasLoop } from '../hooks/useCanvasLoop';
import { useTerminal } from '../store/useTerminal';
import { market } from '../feeds/market';
import { clamp, decimalsFor, fmtCompact, fmtPrice, fmtQty, lerp } from '../lib/format';

type LiqViewMode = 'split' | '3d' | '2d';

const TIME_COLS = 54;
const PRICE_BINS = 42;

/** 3D Topographic Order-Book Depth Mesh driven live by `market.depthHistory` snapshots. */
function LiquiditySurface3D() {
  const solidRef = useRef<THREE.Mesh>(null);
  const smoothed = useMemo(() => new Float32Array(TIME_COLS * PRICE_BINS), []);

  const { solidGeo, wireGeo } = useMemo(() => {
    const geo = new THREE.PlaneGeometry(6.8, 4.8, TIME_COLS - 1, PRICE_BINS - 1);
    geo.rotateX(-Math.PI / 2);
    const count = geo.attributes.position.count;
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3), 3));

    const indices: number[] = [];
    for (let z = 0; z < PRICE_BINS; z++) {
      for (let x = 0; x < TIME_COLS; x++) {
        const i = z * TIME_COLS + x;
        if (x + 1 < TIME_COLS) indices.push(i, i + 1);
        if (z + 1 < PRICE_BINS) indices.push(i, i + TIME_COLS);
      }
    }
    const wGeo = new THREE.BufferGeometry();
    wGeo.setAttribute('position', geo.attributes.position);
    wGeo.setAttribute('color', geo.attributes.color);
    wGeo.setIndex(indices);
    return { solidGeo: geo, wireGeo: wGeo };
  }, []);

  useFrame((_, dt) => {
    const hist = market.depthHistory;
    const pos = solidGeo.attributes.position as THREE.BufferAttribute;
    const col = solidGeo.attributes.color as THREE.BufferAttribute;
    const alpha = 1 - Math.exp(-dt * 9);

    const anchorMid = hist.length ? hist[hist.length - 1].mid : market.lastPrice || 100;
    const step = Math.max(market.step, anchorMid * 0.00008);
    const halfSpan = (PRICE_BINS / 2) * step;

    // Sample up to TIME_COLS snapshots evenly across recent depthHistory
    let globalMaxQ = 1e-6;
    for (let tx = 0; tx < TIME_COLS; tx++) {
      const hIdx = hist.length
        ? Math.max(0, hist.length - TIME_COLS + tx)
        : -1;
      if (hIdx < 0) continue;
      const snap = hist[hIdx];
      for (let k = 1; k < snap.bids.length; k += 2) if (snap.bids[k] > globalMaxQ) globalMaxQ = snap.bids[k];
      for (let k = 1; k < snap.asks.length; k += 2) if (snap.asks[k] > globalMaxQ) globalMaxQ = snap.asks[k];
    }

    for (let pz = 0; pz < PRICE_BINS; pz++) {
      const priceLevel = anchorMid - halfSpan + (pz + 0.5) * ((halfSpan * 2) / PRICE_BINS);
      const isAskSide = priceLevel >= anchorMid;

      for (let tx = 0; tx < TIME_COLS; tx++) {
        const vIdx = pz * TIME_COLS + tx;
        let qty = 0;
        if (hist.length) {
          const hIdx = clamp(hist.length - TIME_COLS + tx, 0, hist.length - 1);
          const snap = hist[hIdx];
          const arr = priceLevel >= snap.mid ? snap.asks : snap.bids;
          const bucketWidth = (halfSpan * 2) / PRICE_BINS;
          for (let k = 0; k < arr.length; k += 2) {
            if (Math.abs(arr[k] - priceLevel) <= bucketWidth * 0.85) {
              qty += arr[k + 1];
            }
          }
        }
        const norm = clamp(qty / globalMaxQ, 0, 1.35);
        const targetY = norm * 1.9 - 0.55;
        const y = lerp(smoothed[vIdx], targetY, alpha);
        smoothed[vIdx] = y;
        pos.setY(vIdx, y);

        const intensity = clamp((y + 0.55) / 1.9, 0, 1);
        if (Math.abs(pz - PRICE_BINS / 2) <= 1) {
          // Mid-price canyon glow
          col.setXYZ(vIdx, 0.88, 0.91, 0.98);
        } else if (isAskSide) {
          // Ask liquidity ridges (obsidian -> crimson/silver)
          col.setXYZ(
            vIdx,
            0.16 + intensity * 0.82,
            0.14 + intensity * 0.24,
            0.2 + intensity * 0.34,
          );
        } else {
          // Bid liquidity ridges (obsidian -> emerald/silver)
          col.setXYZ(
            vIdx,
            0.12 + intensity * 0.2,
            0.18 + intensity * 0.74,
            0.2 + intensity * 0.52,
          );
        }
      }
    }

    pos.needsUpdate = true;
    col.needsUpdate = true;
    solidGeo.computeVertexNormals();
  });

  return (
    <group position={[0, -0.1, 0]}>
      <gridHelper args={[7.4, 18, '#232834', '#12161f']} position={[0, -0.62, 0]} />
      <mesh ref={solidRef} geometry={solidGeo}>
        <meshStandardMaterial
          vertexColors
          transparent
          opacity={0.42}
          roughness={0.32}
          metalness={0.45}
          side={THREE.DoubleSide}
        />
      </mesh>
      <lineSegments geometry={wireGeo}>
        <lineBasicMaterial vertexColors transparent opacity={0.85} />
      </lineSegments>
    </group>
  );
}

/** Thermal LUT for 2D Bookmap Liquidity Heatmap: void -> indigo slate -> silver -> bright amber wall. */
function bookmapColor(norm: number, isAsk: boolean): string {
  const t = clamp(norm, 0, 1);
  if (t < 0.04) return 'rgba(7,9,14,0)';
  if (t < 0.35) {
    const k = t / 0.35;
    return isAsk
      ? `rgba(${Math.round(35 + k * 75)}, ${Math.round(24 + k * 25)}, ${Math.round(45 + k * 45)}, ${0.18 + k * 0.32})`
      : `rgba(${Math.round(20 + k * 28)}, ${Math.round(42 + k * 72)}, ${Math.round(48 + k * 60)}, ${0.18 + k * 0.32})`;
  }
  if (t < 0.75) {
    const k = (t - 0.35) / 0.4;
    return isAsk
      ? `rgba(${Math.round(110 + k * 125)}, ${Math.round(49 + k * 55)}, ${Math.round(90 + k * 40)}, ${0.5 + k * 0.3})`
      : `rgba(${Math.round(48 + k * 50)}, ${Math.round(114 + k * 116)}, ${Math.round(108 + k * 75)}, ${0.5 + k * 0.3})`;
  }
  const k = (t - 0.75) / 0.25;
  return `rgba(${Math.round(220 + k * 35)}, ${Math.round(190 + k * 55)}, ${Math.round(120 + k * 95)}, ${0.82 + k * 0.16})`;
}

function BookmapCanvas() {
  const canvasRef = useCanvasLoop((ctx, w, h) => {
    ctx.fillStyle = '#05070a';
    ctx.fillRect(0, 0, w, h);

    const hist = market.depthHistory;
    const axisW = 72;
    const plotW = Math.max(40, w - axisW);
    const plotH = Math.max(40, h - 18);

    if (hist.length < 2) {
      ctx.fillStyle = '#8a93a6';
      ctx.font = '11px "JetBrains Mono", monospace';
      ctx.fillText('ACCUMULATING LIVE @depth20@100ms SNAPSHOTS FOR BOOKMAP...', 18, 28);
      return;
    }

    // Determine price range across visible snapshots
    let minP = Infinity;
    let maxP = -Infinity;
    let maxQ = 1e-6;
    for (const snap of hist) {
      for (let i = 0; i < snap.bids.length; i += 2) {
        if (snap.bids[i] < minP) minP = snap.bids[i];
        if (snap.bids[i + 1] > maxQ) maxQ = snap.bids[i + 1];
      }
      for (let i = 0; i < snap.asks.length; i += 2) {
        if (snap.asks[i] > maxP) maxP = snap.asks[i];
        if (snap.asks[i + 1] > maxQ) maxQ = snap.asks[i + 1];
      }
    }
    if (!isFinite(minP) || !isFinite(maxP) || maxP <= minP) return;
    const pad = (maxP - minP) * 0.06;
    minP -= pad;
    maxP += pad;
    const spanP = maxP - minP;
    const yOf = (p: number) => plotH - ((p - minP) / spanP) * plotH;

    const cols = hist.length;
    const colW = plotW / cols;
    const rows = 56;
    const rowH = plotH / rows;
    const bucketStep = spanP / rows;

    // Paint depth heatmap columns
    for (let c = 0; c < cols; c++) {
      const snap = hist[c];
      const x = c * colW;

      for (let k = 0; k < snap.bids.length; k += 2) {
        const p = snap.bids[k];
        const q = snap.bids[k + 1];
        const ry = yOf(p + bucketStep * 0.5);
        ctx.fillStyle = bookmapColor(q / maxQ, false);
        ctx.fillRect(x, ry, Math.ceil(colW) + 0.5, Math.max(2, rowH * 1.15));
      }
      for (let k = 0; k < snap.asks.length; k += 2) {
        const p = snap.asks[k];
        const q = snap.asks[k + 1];
        const ry = yOf(p + bucketStep * 0.5);
        ctx.fillStyle = bookmapColor(q / maxQ, true);
        ctx.fillRect(x, ry, Math.ceil(colW) + 0.5, Math.max(2, rowH * 1.15));
      }
    }

    // Best Bid & Best Ask trace lines
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = '#2ee6a6';
    ctx.beginPath();
    for (let c = 0; c < cols; c++) {
      const p = hist[c].bids[0] ?? hist[c].mid;
      const x = (c + 0.5) * colW;
      const y = yOf(p);
      if (c === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.strokeStyle = '#ff4d6d';
    ctx.beginPath();
    for (let c = 0; c < cols; c++) {
      const p = hist[c].asks[0] ?? hist[c].mid;
      const x = (c + 0.5) * colW;
      const y = yOf(p);
      if (c === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Overlay recent aggressor trade bubbles inside the depth history time window
    const tStart = hist[0].t;
    const tEnd = Math.max(tStart + 1, hist[hist.length - 1].t);
    const tr = market.trades;
    const scan = Math.min(tr.length, 900);
    let maxTradeQ = 1e-6;
    for (let i = 0; i < scan; i++) {
      const q = tr.cols.q[tr.idxFromEnd(i)];
      if (q > maxTradeQ) maxTradeQ = q;
    }
    for (let i = 0; i < scan; i++) {
      const idx = tr.idxFromEnd(i);
      const tt = tr.cols.t[idx];
      if (tt < tStart) break;
      const q = tr.cols.q[idx];
      if (q < maxTradeQ * 0.08) continue;
      const x = ((tt - tStart) / (tEnd - tStart)) * plotW;
      const y = yOf(tr.cols.p[idx]);
      const s = tr.cols.s[idx];
      const r = clamp(2.5 + Math.sqrt(q / maxTradeQ) * 14, 2.5, 16);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = s > 0 ? 'rgba(46,230,166,0.35)' : 'rgba(255,77,109,0.35)';
      ctx.fill();
      ctx.strokeStyle = s > 0 ? '#2ee6a6' : '#ff4d6d';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Price scale on right
    const dec = decimalsFor(hist[hist.length - 1].mid);
    ctx.fillStyle = 'rgba(7,9,14,0.92)';
    ctx.fillRect(plotW, 0, axisW, h);
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    ctx.moveTo(plotW + 0.5, 0);
    ctx.lineTo(plotW + 0.5, h);
    ctx.stroke();

    ctx.fillStyle = '#8a93a6';
    ctx.font = '10px "JetBrains Mono", monospace';
    for (let i = 0; i <= 6; i++) {
      const y = (plotH / 6) * i;
      const p = maxP - (i / 6) * spanP;
      ctx.fillText(fmtPrice(p, dec), plotW + 6, Math.max(10, y + 3));
    }

    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.font = '9px "JetBrains Mono", monospace';
    ctx.fillText(`BOOKMAP THERMAL · ${hist.length} SNAPSHOTS (100ms)`, 10, h - 5);
  });

  return <canvas ref={canvasRef} className="h-full w-full" />;
}

export function LiquidityWorkspace() {
  const symbol = useTerminal((s) => s.symbol);
  const ticker = useTerminal((s) => s.ticker);
  const [mode, setMode] = useState<LiqViewMode>('split');

  // Recompute top resting walls whenever ticker refreshes (~4 Hz)
  const walls = useMemo(() => {
    void ticker;
    const askWalls: Array<{ price: number; qty: number }> = [];
    const bidWalls: Array<{ price: number; qty: number }> = [];
    for (let i = 0; i < market.asks.length; i += 2) {
      askWalls.push({ price: market.asks[i], qty: market.asks[i + 1] });
    }
    for (let i = 0; i < market.bids.length; i += 2) {
      bidWalls.push({ price: market.bids[i], qty: market.bids[i + 1] });
    }
    const sumAsk = askWalls.reduce((a, x) => a + x.qty, 0);
    const sumBid = bidWalls.reduce((a, x) => a + x.qty, 0);
    askWalls.sort((a, b) => b.qty - a.qty);
    bidWalls.sort((a, b) => b.qty - a.qty);
    return {
      topAsks: askWalls.slice(0, 4),
      topBids: bidWalls.slice(0, 4),
      sumAsk,
      sumBid,
      magnet:
        (askWalls[0]?.qty ?? 0) > (bidWalls[0]?.qty ?? 0)
          ? askWalls[0]?.price
          : bidWalls[0]?.price,
    };
  }, [ticker]);

  const dec = decimalsFor(ticker.price);

  return (
    <div className="grid h-full min-h-0 grid-cols-12 gap-3">
      {/* Spatial Canvases */}
      <div className="col-span-12 flex min-h-0 flex-col gap-3 lg:col-span-9">
        <div
          className={`grid min-h-0 flex-1 gap-3 ${
            mode === 'split' ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'
          }`}
        >
          {(mode === 'split' || mode === '3d') && (
            <Glass
              title={
                <>
                  <Layers className="h-3.5 w-3.5 text-white/70" />
                  <span>3D Liquidity Map · Resting Depth Canyon</span>
                </>
              }
              right={
                mode !== 'split' ? (
                  <SegmentedControl
                    value={mode}
                    onChange={setMode}
                    options={[
                      { id: 'split', label: 'Split' },
                      { id: '3d', label: '3D Liq' },
                      { id: '2d', label: 'Bookmap' },
                    ]}
                  />
                ) : (
                  <span className="num text-[10px] text-haze">{symbol}</span>
                )
              }
            >
              <Canvas dpr={[1, 2]} camera={{ position: [4.6, 3.8, 5.6], fov: 43 }}>
                <ambientLight intensity={0.7} />
                <directionalLight position={[5, 9, 4]} intensity={1.15} color="#e8eefc" />
                <pointLight position={[-4, 2, 3]} intensity={0.65} color="#2ee6a6" />
                <pointLight position={[4, 2, -3]} intensity={0.65} color="#ff4d6d" />
                <LiquiditySurface3D />
                <OrbitControls enablePan={false} minDistance={4} maxDistance={12} maxPolarAngle={Math.PI / 2.04} />
              </Canvas>
              <div className="pointer-events-none absolute bottom-2.5 left-3 rounded border border-white/10 bg-black/55 px-2 py-0.5 text-[9px] text-haze">
                Emerald Ridges = Resting Bid Walls · Crimson Ridges = Resting Ask Walls
              </div>
            </Glass>
          )}

          {(mode === 'split' || mode === '2d') && (
            <Glass
              delay={0.04}
              title={
                <>
                  <Flame className="h-3.5 w-3.5 text-amber" />
                  <span>2D Bookmap Liquidity Heatmap</span>
                </>
              }
              right={
                <SegmentedControl
                  value={mode}
                  onChange={setMode}
                  options={[
                    { id: 'split', label: 'Split' },
                    { id: '3d', label: '3D Liq' },
                    { id: '2d', label: 'Bookmap' },
                  ]}
                />
              }
            >
              <BookmapCanvas />
            </Glass>
          )}
        </div>
      </div>

      {/* Right Liquidity Wall Scanner */}
      <Glass
        delay={0.07}
        title="Resting Wall Scanner"
        right={<span className="num text-[10px] text-haze">TOP20 BOOK</span>}
        className="col-span-12 lg:col-span-3"
        bodyClassName="flex flex-col justify-between p-3.5 overflow-y-auto"
      >
        <div className="space-y-4">
          <div className="rounded-xl border border-white/[0.06] bg-black/30 p-3">
            <div className="text-[9px] font-semibold uppercase tracking-wider text-haze">
              Magnetic Liquidity Pull
            </div>
            <div className="num mt-1 text-lg font-semibold text-amber">
              {walls.magnet ? fmtPrice(walls.magnet, dec) : '—'}
            </div>
            <div className="num mt-1 text-[10px] text-haze">
              Book Skew:{' '}
              <span className={walls.sumBid >= walls.sumAsk ? 'text-bull' : 'text-bear'}>
                {walls.sumBid + walls.sumAsk > 0
                  ? `${((walls.sumBid / (walls.sumBid + walls.sumAsk)) * 100).toFixed(1)}% BID`
                  : '—'}
              </span>
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex justify-between text-[9px] font-semibold uppercase tracking-wider text-bear">
              <span>Largest Ask Walls (Supply)</span>
              <span className="num">{fmtQty(walls.sumAsk)}</span>
            </div>
            <div className="space-y-1.5">
              {walls.topAsks.map((w, i) => (
                <div
                  key={i}
                  className="flex items-center justify-between rounded-lg border border-bear/15 bg-bear/[0.06] px-2.5 py-1.5 text-xs"
                >
                  <span className="num font-medium text-bear">{fmtPrice(w.price, dec)}</span>
                  <span className="num text-white/90">
                    {fmtQty(w.qty)}{' '}
                    <span className="text-[10px] text-haze">(${fmtCompact(w.price * w.qty, 1)})</span>
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex justify-between text-[9px] font-semibold uppercase tracking-wider text-bull">
              <span>Largest Bid Walls (Demand)</span>
              <span className="num">{fmtQty(walls.sumBid)}</span>
            </div>
            <div className="space-y-1.5">
              {walls.topBids.map((w, i) => (
                <div
                  key={i}
                  className="flex items-center justify-between rounded-lg border border-bull/15 bg-bull/[0.06] px-2.5 py-1.5 text-xs"
                >
                  <span className="num font-medium text-bull">{fmtPrice(w.price, dec)}</span>
                  <span className="num text-white/90">
                    {fmtQty(w.qty)}{' '}
                    <span className="text-[10px] text-haze">(${fmtCompact(w.price * w.qty, 1)})</span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-4 border-t border-white/[0.06] pt-2.5 text-[10px] text-haze">
          Driven directly by 100ms `@depth20` snapshots + `@aggTrade` execution bubbles.
        </div>
      </Glass>
    </div>
  );
}
