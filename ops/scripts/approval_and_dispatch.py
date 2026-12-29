"""Human-in-the-loop approval & safe dispatch CLI for ops/queue/.

Strict safety gates:
1. Only items inside ``ops/queue/approved/`` can be dispatched.
2. Market-facing items (market_post, video_script, newsletter, community_alert) MUST pass
   financial disclaimer validation and MUST NOT reference synthetic/mock/static price sources.
3. Dispatch defaults to ``--dry-run`` (local preview). External HTTP/SMTP calls require ``--live``.
"""

from __future__ import annotations

import argparse
import json
import os
import smtplib
from datetime import datetime, timezone
from email.message import EmailMessage
from pathlib import Path
from typing import Any

import httpx

from ops.schemas import (
    QUEUE_DIR,
    QueueItem,
    has_valid_disclaimer,
)

MARKET_KINDS = {"market_post", "video_script", "newsletter", "community_alert"}
FORBIDDEN_SOURCES = {"standby", "mock", "static", "simulated", "client-static", "client-mock"}


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _dir(queue_dir: Path, status: str) -> Path:
    d = queue_dir / status
    d.mkdir(parents=True, exist_ok=True)
    return d


def load_queue_items(status: str = "pending", queue_dir: Path = QUEUE_DIR) -> list[tuple[Path, QueueItem]]:
    statuses = ["pending", "approved", "dispatched", "rejected"] if status == "all" else [status]
    out: list[tuple[Path, QueueItem]] = []
    for st in statuses:
        folder = _dir(queue_dir, st)
        for path in sorted(folder.glob("*.json")):
            try:
                item = QueueItem.model_validate_json(path.read_text(encoding="utf-8"))
                out.append((path, item))
            except Exception:
                continue
    return out


def find_item(item_id: str, queue_dir: Path = QUEUE_DIR) -> tuple[Path, QueueItem] | None:
    for path, item in load_queue_items("all", queue_dir=queue_dir):
        if item.id == item_id or path.stem == item_id:
            return path, item
    return None


def validate_item_integrity(item: QueueItem) -> list[str]:
    """Return list of integrity errors blocking approval/dispatch."""
    errors: list[str] = []
    bad_sources = [s for s in item.data_sources if s.strip().lower() in FORBIDDEN_SOURCES]
    if bad_sources:
        errors.append(f"Forbidden non-live data sources detected: {', '.join(bad_sources)}")
    if item.kind in MARKET_KINDS:
        if not (item.has_disclaimer and has_valid_disclaimer(item.body)):
            errors.append("Missing mandatory financial risk disclaimer in market content")
    return errors


def approve_item(item_id: str, queue_dir: Path = QUEUE_DIR) -> QueueItem:
    found = find_item(item_id, queue_dir=queue_dir)
    if not found:
        raise FileNotFoundError(f"Queue item '{item_id}' not found")
    src_path, item = found
    if item.status != "pending":
        raise ValueError(f"Item '{item.id}' is in status '{item.status}', expected 'pending'")

    errs = validate_item_integrity(item)
    if errs:
        raise ValueError("Integrity check failed: " + "; ".join(errs))

    updated = item.model_copy(update={"status": "approved", "approved_utc": _utc_now()})
    dst_path = _dir(queue_dir, "approved") / src_path.name
    dst_path.write_text(json.dumps(updated.model_dump(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    src_path.unlink()
    return updated


def reject_item(item_id: str, reason: str, queue_dir: Path = QUEUE_DIR) -> QueueItem:
    found = find_item(item_id, queue_dir=queue_dir)
    if not found:
        raise FileNotFoundError(f"Queue item '{item_id}' not found")
    src_path, item = found
    if item.status not in ("pending", "approved"):
        raise ValueError(f"Cannot reject item in status '{item.status}'")

    updated = item.model_copy(update={"status": "rejected", "rejected_reason": reason.strip() or "Rejected by owner"})
    dst_path = _dir(queue_dir, "rejected") / src_path.name
    dst_path.write_text(json.dumps(updated.model_dump(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    src_path.unlink()
    return updated


def _send_webhook(item: QueueItem) -> dict[str, Any]:
    webhook_url = os.environ.get("OPS_WEBHOOK_SOCIAL_URL", "").strip()
    if not webhook_url:
        raise RuntimeError("OPS_WEBHOOK_SOCIAL_URL is not configured in .env")
    payload = {
        "id": item.id,
        "kind": item.kind,
        "channel": item.channel,
        "title": item.title,
        "body": item.body,
        "campaign": item.campaign,
        "symbols": item.symbols,
    }
    resp = httpx.post(webhook_url, json=payload, timeout=10.0)
    resp.raise_for_status()
    return {"transport": "webhook", "http_status": resp.status_code}


def _send_email(item: QueueItem) -> dict[str, Any]:
    host = os.environ.get("OPS_SMTP_HOST", "").strip()
    port = int(os.environ.get("OPS_SMTP_PORT", "587") or 587)
    user = os.environ.get("OPS_SMTP_USER", "").strip()
    password = os.environ.get("OPS_SMTP_PASSWORD", "").strip()
    recipient = os.environ.get("OPS_EMAIL_TO", "").strip()
    if not (host and user and password and recipient):
        raise RuntimeError("OPS_SMTP_* / OPS_EMAIL_TO environment variables are incomplete")

    msg = EmailMessage()
    msg["From"] = user
    msg["To"] = recipient
    msg["Subject"] = item.subject or item.title
    msg.set_content(item.body)

    with smtplib.SMTP(host, port, timeout=10) as smtp:
        smtp.starttls()
        smtp.login(user, password)
        smtp.send_message(msg)
    return {"transport": "smtp", "to": recipient}


def dispatch_approved(
    item_id: str | None = None,
    live: bool = False,
    queue_dir: Path = QUEUE_DIR,
) -> list[dict[str, Any]]:
    """Dispatch ONLY approved items. Defaults to dry-run unless ``live=True``."""
    items = load_queue_items("approved", queue_dir=queue_dir)
    if item_id:
        items = [(p, it) for p, it in items if it.id == item_id or p.stem == item_id]
        if not items:
            # Explicitly check if item exists in pending to give a clear security error
            existing = find_item(item_id, queue_dir=queue_dir)
            if existing:
                raise PermissionError(
                    f"Blocked dispatch: item '{item_id}' is '{existing[1].status}', not 'approved'."
                )
            raise FileNotFoundError(f"Approved item '{item_id}' not found")

    results: list[dict[str, Any]] = []
    for src_path, item in items:
        errs = validate_item_integrity(item)
        if errs:
            raise ValueError(f"Blocked dispatch for '{item.id}': " + "; ".join(errs))

        if not live:
            results.append(
                {
                    "id": item.id,
                    "kind": item.kind,
                    "channel": item.channel,
                    "mode": "dry_run",
                    "status": "ready_to_dispatch",
                    "title": item.title,
                }
            )
            continue

        if item.kind == "newsletter":
            receipt = _send_email(item)
        else:
            receipt = _send_webhook(item)

        updated = item.model_copy(
            update={
                "status": "dispatched",
                "dispatched_utc": _utc_now(),
                "metadata": {**item.metadata, "dispatch_receipt": receipt},
            }
        )
        dst_path = _dir(queue_dir, "dispatched") / src_path.name
        dst_path.write_text(json.dumps(updated.model_dump(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        src_path.unlink()
        results.append(
            {
                "id": item.id,
                "kind": item.kind,
                "mode": "live",
                "status": "dispatched",
                "receipt": receipt,
            }
        )
    return results


def main() -> None:
    try:
        from data_hub.config import load_env_file

        load_env_file()
    except Exception:
        pass
    parser = argparse.ArgumentParser(description="Human-in-the-loop queue approval and safe dispatch CLI.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_list = sub.add_parser("list", help="List items in queue")
    p_list.add_argument("--status", choices=("pending", "approved", "dispatched", "rejected", "all"), default="pending")

    p_show = sub.add_parser("show", help="Inspect full content of one queue item")
    p_show.add_argument("id")

    p_approve = sub.add_parser("approve", help="Approve a pending item")
    p_approve.add_argument("id")

    p_reject = sub.add_parser("reject", help="Reject a pending/approved item")
    p_reject.add_argument("id")
    p_reject.add_argument("--reason", default="Rejected during manual review")

    p_disp = sub.add_parser("dispatch", help="Dispatch approved items (dry-run by default; pass --live to send)")
    p_disp.add_argument("--id", default=None, help="Dispatch only a single approved item ID")
    p_disp.add_argument("--live", action="store_true", help="Actually send webhook/email (requires explicit approval)")

    args = parser.parse_args()
    if args.cmd == "list":
        rows = load_queue_items(args.status)
        if not rows:
            print(f"[EMPTY] No items in '{args.status}'.")
            return
        for _, it in rows:
            print(f"- [{it.status.upper()}] {it.id} | {it.kind} ({it.channel}) | {it.title}")
    elif args.cmd == "show":
        found = find_item(args.id)
        if not found:
            raise SystemExit(f"Item '{args.id}' not found.")
        print(json.dumps(found[1].model_dump(), ensure_ascii=False, indent=2))
    elif args.cmd == "approve":
        approved = approve_item(args.id)
        print(f"[APPROVED] {approved.id} -> ops/queue/approved/ (run 'dispatch --id {approved.id}' to preview)")
    elif args.cmd == "reject":
        rejected = reject_item(args.id, reason=args.reason)
        print(f"[REJECTED] {rejected.id}: {rejected.rejected_reason}")
    elif args.cmd == "dispatch":
        res = dispatch_approved(item_id=args.id, live=args.live)
        print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
