(function () {
  if (window.__NEXUS_SIGNAL_LAB_LOADED__) return;
  window.__NEXUS_SIGNAL_LAB_LOADED__ = true;

  const state = {
    initialized: false,
    loaded: false,
    loading: false,
    symbol: "XAUUSD",
    tf: "M15",
    horizon: "1h",
    dataMode: "live", // "live" | "random_walk" | "mean_reversion"
    viewMode: "oos",  // "oos" | "is" | "compare"
    selectedSignal: null,
    payload: null,
    error: null,
    hoverRatio: null,
    resizeObserver: null,
    rafId: null,
  };

  function el(id) {
    return document.getElementById(id);
  }

  function fmtPct(v, digits = 1) {
    return Number.isFinite(v) ? `${(v * 100).toFixed(digits)}%` : "--";
  }

  function fmtBps(v) {
    if (!Number.isFinite(v)) return "--";
    const sign = v > 0 ? "+" : "";
    return `${sign}${v.toFixed(2)} bp`;
  }

  function fmtQ(v) {
    if (!Number.isFinite(v)) return "--";
    return v < 0.001 ? "<0.001" : v.toFixed(3);
  }

  function getSelectedSignalObj() {
    if (!state.payload || !Array.isArray(state.payload.signals)) return null;
    if (state.selectedSignal) {
      const found = state.payload.signals.find((s) => s.name === state.selectedSignal);
      if (found) return found;
    }
    return state.payload.signals[0] || null;
  }

  function setStatus(msg, tone = "muted") {
    const node = el("sl-status-bar");
    if (!node) return;
    const colorMap = {
      muted: "#94a3b8",
      ok: "#e2e8f0",
      warn: "#f59e0b",
      err: "#fb7185",
      pass: "#34d399",
    };
    node.textContent = msg;
    node.style.color = colorMap[tone] || colorMap.muted;
  }

  function renderSignalTable() {
    const tbody = el("sl-signal-tbody");
    const summaryEl = el("sl-summary-pills");
    if (!tbody) return;

    if (!state.payload || !Array.isArray(state.payload.signals)) {
      tbody.innerHTML = `<tr><td colspan="6" class="sl-empty">${state.error ? state.error : "Click RUN AUDIT to evaluate all 8 canonical signals."}</td></tr>`;
      if (summaryEl) summaryEl.innerHTML = "";
      return;
    }

    const sum = state.payload.summary || {};
    if (summaryEl) {
      summaryEl.innerHTML = `
        <span class="sl-pill">SRC: ${state.payload.data_source}</span>
        <span class="sl-pill">COST: ${state.payload.costs.round_trip_cost_bps} bp RT</span>
        <span class="sl-pill">PERM: ${state.payload.validation.n_permutations}</span>
        <span class="sl-pill sl-pill-pass">PASS: ${sum.approved_count || 0}</span>
        <span class="sl-pill sl-pill-reject">REJECT: ${sum.rejected_count || 0}</span>
      `;
    }

    const sel = getSelectedSignalObj();
    tbody.innerHTML = state.payload.signals
      .map((s) => {
        const active = sel && sel.name === s.name ? "sl-row-active" : "";
        const badgeCls = s.passed ? "sl-badge-pass" : "sl-badge-reject";
        const expCls = s.net_expectancy_bps > 0 ? "sl-val-pos" : "sl-val-neg";
        const qCls = s.q_value < 0.05 ? "sl-val-pass" : "sl-val-muted";
        return `
          <tr class="sl-row ${active}" data-sig="${s.name}" onclick="window.NexusSignalLab.selectSignal('${s.name}')">
            <td class="sl-sig-name">
              <div>${s.name}</div>
              <small>${s.oos_event_count} OOS / ${s.is_event_count} IS</small>
            </td>
            <td class="sl-num">${fmtPct(s.oos_hit_rate)}</td>
            <td class="sl-num ${qCls}">${fmtQ(s.q_value)}</td>
            <td class="sl-num ${expCls}">${fmtBps(s.net_expectancy_bps)}</td>
            <td class="sl-num">${fmtPct(s.regime_stability_score, 0)}</td>
            <td class="sl-center"><span class="sl-badge ${badgeCls}">${s.badge}</span></td>
          </tr>
        `;
      })
      .join("");
  }

  function renderSelectedDetails() {
    const titleEl = el("sl-chart-title");
    const subEl = el("sl-chart-subtitle");
    const deltaEl = el("sl-is-oos-delta");
    const auditEl = el("sl-audit-panel");
    const regimeEl = el("sl-regime-grid");
    const horizEl = el("sl-horizon-strip");

    const s = getSelectedSignalObj();
    if (!s) {
      if (titleEl) titleEl.textContent = "COSMIC OBSIDIAN // SIGNAL TRAJECTORY FAN";
      if (subEl) subEl.textContent = "No signal loaded";
      if (deltaEl) deltaEl.textContent = "";
      if (auditEl) auditEl.innerHTML = "";
      if (regimeEl) regimeEl.innerHTML = "";
      if (horizEl) horizEl.innerHTML = "";
      return;
    }

    if (titleEl) {
      titleEl.innerHTML = `${s.label} <span class="sl-badge ${s.passed ? "sl-badge-pass" : "sl-badge-reject"}" style="margin-left:8px;">${s.badge}</span>`;
    }
    if (subEl) {
      const oosCount = s.out_of_sample.correct_paths.length + s.out_of_sample.wrong_paths.length;
      const isCount = s.in_sample.correct_paths.length + s.in_sample.wrong_paths.length;
      subEl.textContent = `${s.description} · Showing ${state.viewMode === "is" ? isCount : oosCount} trajectories (cap 300/view) · Horizon: ${s.primary_horizon}`;
    }
    if (deltaEl) {
      const hitDelta = (s.is_hit_rate - s.oos_hit_rate) * 100.0;
      const sign = hitDelta > 0 ? "+" : "";
      const overfitWarn = hitDelta > 8.0 ? "sl-val-neg" : "sl-val-muted";
      deltaEl.innerHTML = `IS Hit <b>${fmtPct(s.is_hit_rate)}</b> vs OOS Hit <b>${fmtPct(s.oos_hit_rate)}</b> · <span class="${overfitWarn}">IS−OOS Δ: ${sign}${hitDelta.toFixed(1)}pp</span>`;
    }

    if (horizEl) {
      const hMap = (state.viewMode === "is" ? s.in_sample.horizons : s.out_of_sample.horizons) || {};
      horizEl.innerHTML = Object.entries(hMap)
        .map(([lbl, stats]) => {
          const isPri = lbl === s.primary_horizon ? "sl-h-card-primary" : "";
          const cls = stats.net_expectancy_bps > 0 ? "sl-val-pos" : "sl-val-neg";
          return `
            <div class="sl-h-card ${isPri}">
              <div class="sl-h-lbl">${lbl.toUpperCase()} (${stats.bars}b)</div>
              <div class="sl-h-hit">${fmtPct(stats.hit_rate)}</div>
              <div class="sl-h-exp ${cls}">${fmtBps(stats.net_expectancy_bps)}</div>
            </div>
          `;
        })
        .join("");
    }

    if (auditEl) {
      const reasons = s.rejection_reasons.length
        ? s.rejection_reasons.map((r) => `<span class="sl-reason-tag">${r}</span>`).join(" ")
        : `<span class="sl-pass-tag">ALL ANTI-OVERFITTING GATES PASSED · EXPORTED TO ML_ENGINE</span>`;
      const invNote = s.inverse_flip_blocked
        ? `<div class="sl-inv-warn">NO INVERSE-FLIP GUARD: ${s.inverse_audit.reason || "AUTO_INVERSE_FORBIDDEN"}</div>`
        : "";
      auditEl.innerHTML = `
        <div class="sl-audit-metrics">
          <div><small>P-VALUE</small><b>${fmtQ(s.p_value)}</b></div>
          <div><small>BH Q-VALUE</small><b class="${s.q_value < 0.05 ? "sl-val-pass" : ""}">${fmtQ(s.q_value)}</b></div>
          <div><small>NULL MEAN</small><b>${fmtBps(s.null_mean_bps)}</b></div>
          <div><small>GROSS EXP</small><b>${fmtBps(s.gross_expectancy_bps)}</b></div>
          <div><small>NET EXP</small><b class="${s.net_expectancy_bps > 0 ? "sl-val-pos" : "sl-val-neg"}">${fmtBps(s.net_expectancy_bps)}</b></div>
          <div><small>COLLAPSED</small><b>${s.collapsed_regimes}/${s.evaluated_regimes} (${fmtPct(s.collapsed_regime_ratio, 0)})</b></div>
        </div>
        <div class="sl-reasons-row">${reasons}</div>
        ${invNote}
      `;
    }

    if (regimeEl) {
      regimeEl.innerHTML = (s.regimes || [])
        .map((r) => {
          const cls = !r.evaluated
            ? "sl-reg-na"
            : r.collapsed
            ? "sl-reg-collapse"
            : "sl-reg-ok";
          return `
            <div class="sl-reg-card ${cls}">
              <div class="sl-reg-name">${r.name.replace("_", " ").toUpperCase()}</div>
              <div class="sl-reg-val">${fmtPct(r.hit_rate, 0)} · ${fmtBps(r.net_expectancy_bps)}</div>
              <div class="sl-reg-cnt">n=${r.event_count}${r.collapsed ? " · COLLAPSE" : ""}</div>
            </div>
          `;
        })
        .join("");
    }
  }

  function computeSharedYBounds(slices) {
    let minY = -1.5;
    let maxY = 1.5;
    let found = false;
    slices.forEach((sl) => {
      if (!sl) return;
      const groups = [sl.correct_paths || [], sl.wrong_paths || []];
      groups.forEach((grp) => {
        for (let i = 0; i < grp.length; i++) {
          const p = grp[i];
          for (let k = 0; k < p.length; k++) {
            const v = p[k];
            if (!found) {
              minY = v;
              maxY = v;
              found = true;
            } else {
              if (v < minY) minY = v;
              if (v > maxY) maxY = v;
            }
          }
        }
      });
    });
    const absMax = Math.max(1.5, Math.abs(minY), Math.abs(maxY));
    const padded = Math.min(8.0, absMax * 1.08);
    return { minY: -padded, maxY: padded };
  }

  function drawSingleFanPanel(ctx, box, slice, title, yBounds, horizonBars, barMinutes) {
    const { x, y, w, h } = box;
    const padL = 44;
    const padR = 16;
    const padT = 28;
    const padB = 28;
    const pw = Math.max(10, w - padL - padR);
    const ph = Math.max(10, h - padT - padB);
    const px0 = x + padL;
    const py0 = y + padT;

    // Cosmic Obsidian radial panel backdrop
    const bgGrad = ctx.createRadialGradient(
      px0 + pw * 0.45,
      py0 + ph * 0.45,
      10,
      px0 + pw * 0.5,
      py0 + ph * 0.5,
      Math.max(pw, ph) * 0.85
    );
    bgGrad.addColorStop(0, "#0b1020");
    bgGrad.addColorStop(0.65, "#060811");
    bgGrad.addColorStop(1, "#030408");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(x, y, w, h);

    // Subtle hairline border
    ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

    const correctPaths = (slice && slice.correct_paths) || [];
    const wrongPaths = (slice && slice.wrong_paths) || [];
    const samplePath = correctPaths[0] || wrongPaths[0] || (slice && slice.median_all_path) || [];
    const pathLen = Math.max(2, samplePath.length);
    const maxStep = pathLen - 1;

    const toX = (step) => px0 + (step / maxStep) * pw;
    const toY = (val) => {
      const clamped = Math.max(yBounds.minY, Math.min(yBounds.maxY, val));
      const norm = (clamped - yBounds.minY) / (yBounds.maxY - yBounds.minY);
      return py0 + (1.0 - norm) * ph;
    };

    // Horizontal ATR grid lines
    const yTicks = 5;
    ctx.font = "10px Consolas, 'JetBrains Mono', monospace";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let i = 0; i < yTicks; i++) {
      const val = yBounds.minY + (i / (yTicks - 1)) * (yBounds.maxY - yBounds.minY);
      const gy = toY(val);
      ctx.strokeStyle = Math.abs(val) < 1e-6 ? "rgba(226, 232, 240, 0.35)" : "rgba(148, 163, 184, 0.09)";
      ctx.setLineDash(Math.abs(val) < 1e-6 ? [5, 4] : []);
      ctx.beginPath();
      ctx.moveTo(px0, gy);
      ctx.lineTo(px0 + pw, gy);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = Math.abs(val) < 1e-6 ? "#e2e8f0" : "#64748b";
      ctx.fillText(`${val >= 0 ? "+" : ""}${val.toFixed(1)}σ`, px0 - 6, gy);
    }

    // Horizon vertical reference lines (30m, 1h, 2h, 4h)
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    if (horizonBars) {
      Object.entries(horizonBars).forEach(([lbl, bars]) => {
        if (bars < 0 || bars > maxStep) return;
        const gx = toX(bars);
        ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
        ctx.setLineDash([2, 4]);
        ctx.beginPath();
        ctx.moveTo(gx, py0);
        ctx.lineTo(gx, py0 + ph);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "#94a3b8";
        ctx.fillText(lbl, gx, py0 + ph + 6);
      });
    }

    // Helper for drawing a bundle of trajectories cleanly at 60 FPS
    function strokeBundle(paths, strokeStyle, lineWidth) {
      if (!paths.length) return;
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      for (let i = 0; i < paths.length; i++) {
        const p = paths[i];
        if (!p || p.length < 2) continue;
        ctx.moveTo(toX(0), toY(p[0]));
        for (let k = 1; k < p.length; k++) {
          ctx.lineTo(toX(k), toY(p[k]));
        }
      }
      ctx.stroke();
    }

    // Dynamic alpha keeps dense 300-path fans luminous yet airy
    const total = correctPaths.length + wrongPaths.length;
    const wrongAlpha = Math.max(0.08, Math.min(0.32, 22 / Math.max(40, total)));
    const corrAlpha = Math.max(0.10, Math.min(0.38, 28 / Math.max(40, total)));

    // 1. Muted crimson losing trajectories
    strokeBundle(wrongPaths, `rgba(190, 45, 70, ${wrongAlpha.toFixed(3)})`, 0.9);
    // 2. Translucent silver/white winning trajectories
    strokeBundle(correctPaths, `rgba(226, 232, 240, ${corrAlpha.toFixed(3)})`, 0.95);

    // 3. Bold median curves
    function strokeMedian(med, color, width, glow) {
      if (!med || med.length < 2) return;
      ctx.save();
      if (glow) {
        ctx.shadowColor = color;
        ctx.shadowBlur = 10;
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(toX(0), toY(med[0]));
      for (let k = 1; k < med.length; k++) {
        ctx.lineTo(toX(k), toY(med[k]));
      }
      ctx.stroke();
      ctx.restore();
    }

    if (slice) {
      strokeMedian(slice.median_wrong_path, "#e11d48", 2.0, false);
      strokeMedian(slice.median_correct_path, "#f8fafc", 2.2, true);
      strokeMedian(slice.median_all_path, "#f59e0b", 1.7, true);
    }

    // Origin anchor node
    ctx.fillStyle = "#f8fafc";
    ctx.beginPath();
    ctx.arc(toX(0), toY(0), 3, 0, Math.PI * 2);
    ctx.fill();

    // Panel Header Overlay
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = "bold 10px Consolas, 'JetBrains Mono', monospace";
    ctx.fillStyle = "#cbd5e1";
    ctx.fillText(title, px0, y + 14);

    if (slice) {
      const meta = `HIT ${fmtPct(slice.hit_rate)} · NET ${fmtBps(slice.net_expectancy_bps)} · WIN ${slice.correct_count} / LOSS ${slice.wrong_count}`;
      ctx.textAlign = "right";
      ctx.font = "10px Consolas, 'JetBrains Mono', monospace";
      ctx.fillStyle = slice.net_expectancy_bps > 0 ? "#e2e8f0" : "#fb7185";
      ctx.fillText(meta, px0 + pw, y + 14);
    }

    // Hover crosshair readout
    if (state.hoverRatio !== null && slice && samplePath.length >= 2) {
      const stepIdx = Math.max(0, Math.min(maxStep, Math.round(state.hoverRatio * maxStep)));
      const hx = toX(stepIdx);
      ctx.strokeStyle = "rgba(248, 250, 252, 0.35)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, py0);
      ctx.lineTo(hx, py0 + ph);
      ctx.stroke();
      ctx.setLineDash([]);

      const mins = Math.round(stepIdx * (barMinutes || 15));
      const mWin = slice.median_correct_path && slice.median_correct_path[stepIdx];
      const mLoss = slice.median_wrong_path && slice.median_wrong_path[stepIdx];
      const mAll = slice.median_all_path && slice.median_all_path[stepIdx];
      const tip = `+${stepIdx}b (${mins}m) | W:${Number.isFinite(mWin) ? mWin.toFixed(2) : "--"}σ L:${Number.isFinite(mLoss) ? mLoss.toFixed(2) : "--"}σ NET:${Number.isFinite(mAll) ? mAll.toFixed(2) : "--"}σ`;

      const tipW = ctx.measureText(tip).width + 14;
      const tipX = Math.min(px0 + pw - tipW, Math.max(px0, hx + 8));
      ctx.fillStyle = "rgba(5, 7, 13, 0.92)";
      ctx.fillRect(tipX, py0 + 6, tipW, 18);
      ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
      ctx.strokeRect(tipX + 0.5, py0 + 6.5, tipW - 1, 17);
      ctx.textAlign = "left";
      ctx.fillStyle = "#e2e8f0";
      ctx.fillText(tip, tipX + 7, py0 + 15);
    }

    if (total === 0) {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = "11px Consolas, 'JetBrains Mono', monospace";
      ctx.fillStyle = "#64748b";
      ctx.fillText(
        state.loading ? "COMPUTING BOOTSTRAP PERMUTATIONS..." : (state.error || "NO TRAJECTORIES IN THIS SLICE"),
        px0 + pw / 2,
        py0 + ph / 2
      );
    }
  }

  function scheduleRender() {
    if (state.rafId !== null) return;
    state.rafId = window.requestAnimationFrame(() => {
      state.rafId = null;
      renderCanvas();
    });
  }

  function renderCanvas() {
    const canvas = el("sl-fan-canvas");
    const wrap = el("sl-fan-wrap");
    if (!canvas || !wrap) return;

    const width = wrap.clientWidth;
    const height = wrap.clientHeight;
    if (width < 20 || height < 20) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.floor(width * dpr);
    const targetH = Math.floor(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }

    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const s = getSelectedSignalObj();
    const hBars = state.payload ? state.payload.horizon_bars : null;
    const barMin = state.payload ? state.payload.bar_minutes : 15;

    if (state.viewMode === "compare") {
      const gap = 8;
      const halfW = Math.floor((width - gap) / 2);
      const isSlice = s ? s.in_sample : null;
      const oosSlice = s ? s.out_of_sample : null;
      const yBounds = computeSharedYBounds([isSlice, oosSlice]);
      drawSingleFanPanel(ctx, { x: 0, y: 0, w: halfW, h: height }, isSlice, "IN-SAMPLE (REFERENCE ONLY)", yBounds, hBars, barMin);
      drawSingleFanPanel(ctx, { x: halfW + gap, y: 0, w: width - halfW - gap, h: height }, oosSlice, "OUT-OF-SAMPLE (WALK-FORWARD)", yBounds, hBars, barMin);
    } else if (state.viewMode === "is") {
      const isSlice = s ? s.in_sample : null;
      const yBounds = computeSharedYBounds([isSlice, s ? s.out_of_sample : null]);
      drawSingleFanPanel(ctx, { x: 0, y: 0, w: width, h: height }, isSlice, "IN-SAMPLE TRAJECTORIES (POTENTIALLY OVERFIT)", yBounds, hBars, barMin);
    } else {
      const oosSlice = s ? s.out_of_sample : null;
      const yBounds = computeSharedYBounds([oosSlice, s ? s.in_sample : null]);
      drawSingleFanPanel(ctx, { x: 0, y: 0, w: width, h: height }, oosSlice, "OUT-OF-SAMPLE WALK-FORWARD TRAJECTORIES", yBounds, hBars, barMin);
    }
  }

  function updateToggleButtons() {
    ["oos", "is", "compare"].forEach((mode) => {
      const btn = el(`sl-view-${mode}`);
      if (btn) btn.classList.toggle("active", state.viewMode === mode);
    });
    ["live", "random_walk", "mean_reversion"].forEach((dm) => {
      const btn = el(`sl-data-${dm}`);
      if (btn) btn.classList.toggle("active", state.dataMode === dm);
    });
  }

  function init() {
    if (state.initialized) return;
    state.initialized = true;

    const wrap = el("sl-fan-wrap");
    if (wrap) {
      if (typeof ResizeObserver !== "undefined") {
        state.resizeObserver = new ResizeObserver(() => scheduleRender());
        state.resizeObserver.observe(wrap);
      }
      wrap.addEventListener("mousemove", (e) => {
        const rect = wrap.getBoundingClientRect();
        const relX = e.clientX - rect.left;
        if (state.viewMode === "compare") {
          const half = rect.width / 2;
          const localX = relX <= half ? relX : relX - half;
          state.hoverRatio = Math.max(0, Math.min(1, (localX - 44) / Math.max(10, half - 60)));
        } else {
          state.hoverRatio = Math.max(0, Math.min(1, (relX - 44) / Math.max(10, rect.width - 60)));
        }
        scheduleRender();
      });
      wrap.addEventListener("mouseleave", () => {
        state.hoverRatio = null;
        scheduleRender();
      });
    }

    updateToggleButtons();
    scheduleRender();
  }

  async function load(symbolOverride, tfOverride) {
    init();
    if (symbolOverride) state.symbol = String(symbolOverride).trim().toUpperCase();
    if (tfOverride) state.tf = String(tfOverride).trim().toUpperCase();

    const symEl = el("sl-symbol-label");
    if (symEl) symEl.textContent = `${state.symbol} [${state.tf}]`;

    const hSel = el("sl-horizon-select");
    if (hSel && hSel.value) state.horizon = hSel.value;

    state.loading = true;
    state.error = null;
    setStatus(`Running 1,000+ block-bootstrap permutations & BH FDR audit on ${state.symbol} [${state.tf}]...`, "warn");
    scheduleRender();

    const params = new URLSearchParams({
      tf: state.tf,
      horizon: state.horizon,
      bars: "2500",
      n_permutations: "1000",
      max_paths: "300",
    });
    if (state.dataMode !== "live") {
      params.set("demo_mode", state.dataMode);
    }

    try {
      const resp = await fetch(`/api/ml/signal-lab/${encodeURIComponent(state.symbol)}?${params.toString()}`);
      const data = await resp.json();
      if (!resp.ok) {
        state.payload = null;
        state.error = data.detail || `HTTP ${resp.status}`;
        setStatus(state.error, "err");
      } else {
        state.payload = data;
        state.loaded = true;
        if (!state.selectedSignal && Array.isArray(data.signals) && data.signals.length > 0) {
          const passedFirst = data.signals.find((s) => s.passed);
          state.selectedSignal = passedFirst ? passedFirst.name : data.signals[0].name;
        }
        const sum = data.summary || {};
        setStatus(
          `Audit complete: ${sum.approved_count || 0}/${sum.total_signals || 0} signals passed OOS + BH FDR (q<0.05) + Regime + Cost gates.`,
          (sum.approved_count || 0) > 0 ? "pass" : "ok"
        );
      }
    } catch (err) {
      state.payload = null;
      state.error = `Signal Lab request failed: ${err.message}`;
      setStatus(state.error, "err");
    } finally {
      state.loading = false;
      renderSignalTable();
      renderSelectedDetails();
      scheduleRender();
    }
  }

  function setViewMode(mode) {
    state.viewMode = mode;
    updateToggleButtons();
    renderSelectedDetails();
    scheduleRender();
  }

  function setDataMode(mode) {
    state.dataMode = mode;
    updateToggleButtons();
    load(state.symbol, state.tf);
  }

  function selectSignal(name) {
    state.selectedSignal = name;
    renderSignalTable();
    renderSelectedDetails();
    scheduleRender();
  }

  window.NexusSignalLab = {
    init,
    load,
    setViewMode,
    setDataMode,
    selectSignal,
    isLoaded: () => state.loaded,
  };
})();
