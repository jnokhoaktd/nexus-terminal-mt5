"""Zero-token morning digest generator -> ops/reports/morning_digest.md (STRICTLY <= 15 lines)."""

from __future__ import annotations

import argparse
from pathlib import Path

from ops.schemas import (
    MAX_DIGEST_LINES,
    MORNING_DIGEST_PATH,
    QUEUE_DIR,
    SNAPSHOT_PATH,
    WINNING_PATTERNS_PATH,
    TradeSnapshot,
    WinningPatternsState,
)
from ops.scripts.approval_and_dispatch import load_queue_items


def render_morning_digest(
    snapshot_path: Path = SNAPSHOT_PATH,
    patterns_path: Path = WINNING_PATTERNS_PATH,
    queue_dir: Path = QUEUE_DIR,
    output_path: Path | None = MORNING_DIGEST_PATH,
) -> str:
    if not snapshot_path.is_file():
        raise FileNotFoundError(
            f"Missing {snapshot_path}. Run `python -m ops.scripts.collect_trade_snapshot` first."
        )

    snap = TradeSnapshot.model_validate_json(snapshot_path.read_text(encoding="utf-8"))

    top_pat_line = "- **Top Pattern:** Chưa có dữ liệu chuyển đổi — chạy `trade-closed-loop` cuối tuần."
    if patterns_path.is_file():
        try:
            wp = WinningPatternsState.model_validate_json(patterns_path.read_text(encoding="utf-8"))
            if wp.top_patterns:
                best = wp.top_patterns[0]
                top_pat_line = (
                    f"- **Top Pattern:** `{best.topic}` ({best.format}/{best.channel}) — "
                    f"{best.signups} signups, {best.ib_clicks} IB clicks (score {best.score})"
                )
        except Exception:
            pass

    feed_summary = " | ".join(
        f"{f.name}:`{f.status}`" + (f"({f.latency_ms}ms)" if f.latency_ms is not None else "")
        for f in snap.feeds
    )
    mover_summary = (
        ", ".join(f"{m.symbol} ${m.price} ({m.chg_24h:+.2f}%)" for m in snap.live_movers[:3])
        if snap.live_movers
        else "Chưa có feed LIVE để trích giá (cấm dùng giá giả)"
    )

    m = snap.metrics_24h
    pending_items = load_queue_items("pending", queue_dir=queue_dir)

    lines: list[str] = [
        f"# NEXUS Morning Digest — {snap.vn_time} (`{snap.overall}`)",
        f"- **Feeds:** {feed_summary}",
        f"- **Live Movers:** {mover_summary}",
        f"- **24h Growth:** Active `{m.active_users}` | Signups `{m.new_signups}` | IB Clicks `{m.ib_clicks}` | Views `{m.page_views}`",
        f"- **24h Errors:** Frontend `{m.frontend_errors}` | API `{m.api_errors}`"
        + (f" — Top: `{snap.top_errors[0]}`" if snap.top_errors else " (Clean)"),
        top_pat_line,
        f"- **Queue:** Pending `{snap.queue.pending}` | Approved `{snap.queue.approved}` | Dispatched `{snap.queue.dispatched}`",
        "## Danh sách chờ duyệt (`ops/queue/pending/`)",
    ]

    if not pending_items:
        lines.append("- Không có mục nào đang chờ duyệt.")
    else:
        # Reserve 2 lines for overflow summary & CLI hint so total NEVER exceeds 15 lines
        max_show = MAX_DIGEST_LINES - len(lines) - 2
        for _, item in pending_items[: max(1, max_show)]:
            lines.append(f"- `{item.id}` [{item.kind}/{item.channel}] — {item.title[:65]}")
        if len(pending_items) > max_show:
            lines.append(f"- ... và `{len(pending_items) - max_show}` mục khác.")

    lines.append(
        "> Duyệt nhanh: `python -m ops.scripts.approval_and_dispatch list` → `approve <id>` → `dispatch`"
    )

    # Hard ceiling guarantee: <= 15 lines
    lines = lines[:MAX_DIGEST_LINES]
    content = "\n".join(lines) + "\n"

    if output_path is not None:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(content, encoding="utf-8")

    return content


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate <=15-line morning_digest.md (0 LLM tokens).")
    parser.add_argument("--print", dest="do_print", action="store_true", help="Print digest to stdout")
    args = parser.parse_args()

    digest = render_morning_digest()
    line_count = len(digest.strip().splitlines())
    print(f"[OK] Morning digest written -> {MORNING_DIGEST_PATH} ({line_count}/{MAX_DIGEST_LINES} lines)")
    if args.do_print:
        print("\n" + digest)


if __name__ == "__main__":
    main()
