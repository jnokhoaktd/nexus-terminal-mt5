# AGENTS.md — Nexus Terminal MT5 (Quant Lab + Ops/Growth Agent)

## 1. Architecture & Single-Orchestrator Mode
- **In-place only**: Legacy MT5 (`main.py`, `quant_modules/`), 4-Source Hub (`data_hub/`), Cosmic Obsidian UI (`web_terminal/`), Zero-Token Ops (`ops/`), Quant Research Lab (`quant_labs/`, `scripts/`, `state/`).
- **Local-first**: Build and verify locally (`127.0.0.1:8000`, `localhost:5173`, `localhost:11434`) before any online deploy.

## 2. Token-Efficiency Rules
- **NEVER** read raw logs (`*.log`, `ops/state/events.jsonl`) into LLM context.
- Read compressed JSON **ONLY**: `state/mt5_lab_status.json` (`< 500` tokens), `ops/state/trade_snapshot.json` (`<= 800` tokens), `ops/state/winning_patterns.json`.
- Repetitive checks, verification, 3D rendering, and digests run via 0-token Python (`scripts/*.py`, `ops/scripts/*.py`).
- Load at most one matching skill in `.agents/skills/<name>/SKILL.md` on demand.

## 3. Quant Research Lab & Strict `# TODO(KHOA)` Policy
1. **FORBIDDEN to solve `# TODO(KHOA)`**: AI MUST NEVER write or fill math implementations inside `# TODO(KHOA)` blocks in `quant_labs/lab_01..06/`. Only provide hints, LaTeX math intuition, or debugging clues when asked.
2. **Offline vs Live Separation**: All research, Copula, Sobol, and backtesting run strictly offline inside `quant_labs/`. Never connect unverified lab code to live MT5 order execution.
3. **Mandatory Verification Gates** (`python -m scripts.verify_mt5_lab --lab <id>`):
   - Ground-truth analytical/synthetic math check.
   - **Zero Look-Ahead Bias** check (1-bar future perturbation must produce `0` diff on past bars).
   - **Walk-Forward Out-of-Sample** Sharpe & Max Drawdown check on real historical data.
4. **Defense Gate**: Before unlocking the next Lab, rendering 3D scenes (`scripts/render_quant_scene.py`), or exporting weights/params to ONNX inference, `state/mt5_lab_status.json` MUST be `PASSED` AND the founder must pass a brief math/overfitting defense & give manual confirmation.

## 4. Real-Time Price Integrity (Zero Fabrication)
- **Live/real data ONLY**: Use real MT5 (broker suffix), Binance REST/WS (`PAXGUSDT`, `BTCUSDT`), or Yahoo (`GC=F`, `NQ=F`, `DX-Y.NYB`) with explicit source badges. NEVER hardcode mock price arrays or quote `standby`/`static`/`simulated` prices as real market data.
- **Weekend `MARKET_CLOSED`**: Classify TradFi (`XAUUSD`, `US100`, `NAS100`, `EURUSD`) on Fri 22:00 UTC → Sun 22:00 UTC as `MARKET_CLOSED`, never as `ERROR`.
- **Financial Disclaimer**: Every market-facing post, script, email, or SEO page MUST include a financial risk disclaimer.

## 5. Human-in-the-Loop (`Ask` Gate) & Diary
- Queue all external posts/emails/SEO/deploy proposals in `ops/queue/pending/` and **STOP** for approval. Never run `dispatch --live`, `git push`, ONNX live export, or online deploy without explicit confirmation (`.agents/rules/ops-permissions.md`).
- After every code/skill/config change, immediately prepend a dated bullet entry to the **top** of `CHANGELOG_DIARY.md`.
