"""Zero-cloud-token filter using local Ollama (http://localhost:11434) with rule-based fallback.

Filters macro/market news noise and classifies trader comments/questions without spending
any paid API tokens.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path
from typing import Literal

import httpx

from ops.schemas import FilterDecision, FilterItem

DEFAULT_OLLAMA_URL = "http://localhost:11434"
DEFAULT_OLLAMA_MODEL = "qwen2.5:3b"

HIGH_IMPACT_NEWS_RE = re.compile(
    r"\b(cpi|fomc|fed|powell|nfp|non-farm|payroll|gdp|ecb|boj|rate decision|interest rate|"
    r"inflation|tariff|etf|sec|xauusd|gold|nas100|us100|btc|bitcoin|liquidation|whale|"
    r"lãi suất|lạm phát|vàng|chính sách tiền tệ)\b",
    re.IGNORECASE,
)
SPAM_RE = re.compile(
    r"\b(airdrop|100x|guaranteed profit|whatsapp|dm me|free signals vip|click here|casino|"
    r"lãi chắc chắn|cam kết lợi nhuận|x100|kéo 1-1|inbox ngay)\b",
    re.IGNORECASE,
)
IB_RE = re.compile(
    r"\b(ib|rebate|backcom|commission|partner|mở tài khoản|link sàn|sàn nào|ref|affiliate|hoa hồng)\b",
    re.IGNORECASE,
)
BUG_RE = re.compile(
    r"\b(bug|error|crash|lag|freeze|ws disconnect|không load|lỗi|treo|không chạy|disconnect|404|500)\b",
    re.IGNORECASE,
)
FEATURE_RE = re.compile(
    r"\b(feature|thêm tính năng|gợi ý|suggest|add indicator|support|hỗ trợ thêm|cần thêm)\b",
    re.IGNORECASE,
)
SIGNAL_Q_RE = re.compile(
    r"\b(cvd|footprint|bookmap|poc|call wall|put wall|entry|sl|tp|xau|btc|eth|us100|mt5|setup|kèo|nhận định)\b",
    re.IGNORECASE,
)


def rule_classify(item: FilterItem, mode: Literal["news", "comments"]) -> FilterDecision:
    """Deterministic 0-token rule-based fallback used whenever Ollama is unavailable."""
    text = item.text.strip()
    if not text or len(text) < 4 or SPAM_RE.search(text):
        return FilterDecision(
            id=item.id,
            category="spam",
            keep=False,
            priority="low",
            reason="Matched spam/promotional or empty pattern",
            engine="rule_fallback",
        )

    if mode == "news":
        if HIGH_IMPACT_NEWS_RE.search(text):
            return FilterDecision(
                id=item.id,
                category="macro_high_impact",
                keep=True,
                priority="high",
                reason="High-impact macro/market catalyst keyword matched",
                engine="rule_fallback",
            )
        return FilterDecision(
            id=item.id,
            category="market_noise",
            keep=False,
            priority="low",
            reason="No high-impact macro/orderflow catalyst detected",
            engine="rule_fallback",
        )

    # mode == "comments"
    if BUG_RE.search(text):
        return FilterDecision(
            id=item.id,
            category="bug_report",
            keep=True,
            priority="high",
            reason="Potential platform/feed bug reported by trader",
            engine="rule_fallback",
        )
    if IB_RE.search(text):
        return FilterDecision(
            id=item.id,
            category="ib_inquiry",
            keep=True,
            priority="high",
            reason="High-intent IB/broker onboarding inquiry",
            engine="rule_fallback",
        )
    if FEATURE_RE.search(text):
        return FilterDecision(
            id=item.id,
            category="feature_request",
            keep=True,
            priority="medium",
            reason="Trader product feature suggestion",
            engine="rule_fallback",
        )
    if SIGNAL_Q_RE.search(text):
        return FilterDecision(
            id=item.id,
            category="signal_question",
            keep=True,
            priority="medium",
            reason="Trading/orderflow technical question",
            engine="rule_fallback",
        )
    return FilterDecision(
        id=item.id,
        category="market_noise",
        keep=False,
        priority="low",
        reason="General low-priority chatter",
        engine="rule_fallback",
    )


def ollama_classify(
    item: FilterItem,
    mode: Literal["news", "comments"],
    ollama_url: str = DEFAULT_OLLAMA_URL,
    model: str = DEFAULT_OLLAMA_MODEL,
    timeout_s: float = 5.0,
) -> FilterDecision | None:
    """Attempt local Ollama classification; return None on any network/parse error."""
    allowed = (
        "macro_high_impact, market_noise, spam"
        if mode == "news"
        else "ib_inquiry, signal_question, bug_report, feature_request, market_noise, spam"
    )
    prompt = (
        f"Classify this trader {mode} item into JSON with keys: "
        f'category (one of: {allowed}), keep (bool), priority ("high"|"medium"|"low"), reason (short <=12 words). '
        f"Return JSON ONLY.\nText: {item.text[:400]}"
    )
    try:
        resp = httpx.post(
            f"{ollama_url.rstrip('/')}/api/generate",
            json={"model": model, "prompt": prompt, "stream": False, "format": "json"},
            timeout=timeout_s,
        )
        if resp.status_code != 200:
            return None
        raw = str(resp.json().get("response") or "").strip()
        parsed = json.loads(raw)
        return FilterDecision(
            id=item.id,
            category=parsed["category"],
            keep=bool(parsed["keep"]),
            priority=parsed.get("priority", "medium"),
            reason=str(parsed.get("reason", "Ollama classified"))[:100],
            engine="ollama",
        )
    except Exception:
        return None


def filter_items(
    items: list[FilterItem],
    mode: Literal["news", "comments"] = "news",
    ollama_url: str | None = None,
    model: str | None = None,
    use_ollama: bool = True,
) -> list[FilterDecision]:
    url = ollama_url or os.environ.get("OLLAMA_URL", DEFAULT_OLLAMA_URL)
    mdl = model or os.environ.get("OLLAMA_MODEL", DEFAULT_OLLAMA_MODEL)
    ollama_alive = use_ollama
    results: list[FilterDecision] = []

    for item in items:
        decision: FilterDecision | None = None
        if ollama_alive:
            decision = ollama_classify(item, mode=mode, ollama_url=url, model=mdl)
            if decision is None:
                # Fail fast once Ollama is unreachable so batch runs stay instant
                ollama_alive = False
        if decision is None:
            decision = rule_classify(item, mode=mode)
        results.append(decision)
    return results


def main() -> None:
    try:
        from data_hub.config import load_env_file

        load_env_file()
    except Exception:
        pass
    parser = argparse.ArgumentParser(description="Filter market news or trader comments locally (Ollama + rule fallback).")
    parser.add_argument("--mode", choices=("news", "comments"), default="news")
    parser.add_argument("--input", type=Path, help="JSON file containing a list of {id, text, source} items")
    parser.add_argument("--text", type=str, help="Single text string to classify quickly")
    parser.add_argument("--no-ollama", action="store_true", help="Force deterministic rule-based fallback")
    args = parser.parse_args()

    items: list[FilterItem] = []
    if args.text:
        items = [FilterItem(id="cli-1", text=args.text, source="cli")]
    elif args.input:
        raw = json.loads(args.input.read_text(encoding="utf-8"))
        items = [FilterItem.model_validate(x) for x in raw]
    elif not sys.stdin.isatty():
        raw = json.loads(sys.stdin.read())
        items = [FilterItem.model_validate(x) for x in raw]
    else:
        parser.error("Provide --text, --input <file.json>, or pipe JSON via stdin.")

    decisions = filter_items(items, mode=args.mode, use_ollama=not args.no_ollama)
    print(json.dumps([d.model_dump() for d in decisions], ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
