"""Static security & contract validator for custom sandboxed JS indicators.

Ensures custom indicator code deployed via ``deploy_custom_indicator`` defines
``calculate(bars, params)``, fits within size bounds, and contains no DOM,
storage, dynamic code-generation, or network exfiltration primitives before
reaching the browser's isolated Web Worker sandbox.
"""

from __future__ import annotations

import re

MAX_INDICATOR_CODE_BYTES = 24_000

FORBIDDEN_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"\bfetch\s*\("), "fetch() network access is forbidden"),
    (re.compile(r"\bXMLHttpRequest\b"), "XMLHttpRequest is forbidden"),
    (re.compile(r"\bWebSocket\b"), "WebSocket is forbidden"),
    (re.compile(r"\bEventSource\b"), "EventSource is forbidden"),
    (re.compile(r"\bimportScripts\b"), "importScripts is forbidden"),
    (re.compile(r"\bnavigator\b"), "navigator global is forbidden"),
    (re.compile(r"\bwindow\b"), "window global is forbidden"),
    (re.compile(r"\bdocument\b"), "document DOM access is forbidden"),
    (re.compile(r"\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b"), "browser storage access is forbidden"),
    (re.compile(r"\beval\s*\("), "eval() is forbidden"),
    (re.compile(r"\bnew\s+Function\b|\bFunction\s*\("), "Function() constructor is forbidden"),
    (re.compile(r"\bpostMessage\s*\("), "direct postMessage() is forbidden in indicator body"),
    (re.compile(r"\bglobalThis\b|\bself\s*\["), "globalThis/self bracket escape is forbidden"),
    (re.compile(r"__proto__|\bconstructor\s*\["), "prototype/constructor escape is forbidden"),
]

CALCULATE_FN_RE = re.compile(
    r"(?:function\s+calculate\s*\(|(?:const|let|var)\s+calculate\s*=\s*(?:function|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>))"
)


def strip_js_comments(code: str) -> str:
    """Removes JS single-line and block comments for safer token scanning."""
    no_block = re.sub(r"/\*[\s\S]*?\*/", " ", code)
    return re.sub(r"//[^\n]*", " ", no_block)


def validate_custom_indicator_code(name: str, code: str) -> str:
    """Validates ``name`` and ``code``, returning normalized JS source or raising ``ValueError``."""
    clean_name = name.strip()
    if not clean_name or len(clean_name) > 64:
        raise ValueError("Indicator name must be between 1 and 64 characters.")
    if not re.match(r"^[\w\s\-./():+]+$", clean_name):
        raise ValueError("Indicator name contains unsupported characters.")

    if not code or not code.strip():
        raise ValueError("Indicator code cannot be empty.")
    raw_bytes = len(code.encode("utf-8"))
    if raw_bytes > MAX_INDICATOR_CODE_BYTES:
        raise ValueError(f"Indicator code exceeds {MAX_INDICATOR_CODE_BYTES} byte limit ({raw_bytes} bytes).")

    scanned = strip_js_comments(code)
    for pattern, reason in FORBIDDEN_PATTERNS:
        if pattern.search(scanned):
            raise ValueError(f"Sandbox security rejection: {reason}.")

    if not CALCULATE_FN_RE.search(scanned):
        raise ValueError(
            "Custom indicator must define `function calculate(bars, params) { ... }` "
            "returning `{ plots, markers, boxes, hlines, barColors }`."
        )

    return code.strip()
