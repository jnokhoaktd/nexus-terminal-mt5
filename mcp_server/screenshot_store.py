"""PNG Screenshot Store for NEXUS Visual Self-Verification Loop.

Decodes base64/data-URL PNG captures sent by the frontend canvas compositor,
verifies PNG magic bytes and dimensions, writes timestamped files to a dedicated
scratch directory, prunes older captures, and returns raw PNG bytes + metadata.
"""

from __future__ import annotations

import base64
import os
import re
import struct
import time
from dataclasses import dataclass
from pathlib import Path

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
MAX_PNG_BYTES = 12 * 1024 * 1024  # 12 MB
MAX_RETAINED_SCREENSHOTS = 30

DEFAULT_SCRATCH_DIR = Path(
    os.environ.get(
        "NEXUS_SCRATCH_DIR",
        os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".nexus_scratch", "screenshots"),
    )
)


@dataclass
class SavedScreenshot:
    path: Path
    png_bytes: bytes
    width: int
    height: int
    target: str
    symbol: str
    captured_at_ms: int


def _extract_png_dimensions(png_bytes: bytes) -> tuple[int, int]:
    if len(png_bytes) < 24 or not png_bytes.startswith(PNG_MAGIC):
        raise ValueError("Invalid PNG image payload (missing PNG signature).")
    if png_bytes[12:16] != b"IHDR":
        raise ValueError("Invalid PNG image payload (missing IHDR chunk).")
    width, height = struct.unpack(">II", png_bytes[16:24])
    if width <= 0 or height <= 0:
        raise ValueError("Invalid PNG dimensions.")
    return int(width), int(height)


def decode_data_url_png(data_url_or_b64: str) -> bytes:
    raw = data_url_or_b64.strip()
    if raw.startswith("data:"):
        parts = raw.split(",", 1)
        if len(parts) != 2 or "image/png" not in parts[0]:
            raise ValueError("Expected data:image/png;base64,... payload from frontend.")
        raw = parts[1]
    try:
        png_bytes = base64.b64decode(raw, validate=True)
    except Exception as exc:
        raise ValueError(f"Malformed base64 PNG data: {exc}") from exc

    if len(png_bytes) > MAX_PNG_BYTES:
        raise ValueError(f"Screenshot exceeds {MAX_PNG_BYTES} byte limit.")
    _extract_png_dimensions(png_bytes)
    return png_bytes


class ScreenshotStore:
    """Persists chart/DOM screenshots on disk for AI visual self-verification."""

    def __init__(self, scratch_dir: Path | None = None, max_files: int = MAX_RETAINED_SCREENSHOTS) -> None:
        self.scratch_dir = Path(scratch_dir or DEFAULT_SCRATCH_DIR)
        self.max_files = max_files

    def save_capture(self, data_url_or_b64: str, symbol: str, target: str) -> SavedScreenshot:
        png_bytes = decode_data_url_png(data_url_or_b64)
        width, height = _extract_png_dimensions(png_bytes)
        self.scratch_dir.mkdir(parents=True, exist_ok=True)

        ts_ms = int(time.time() * 1000)
        safe_sym = re.sub(r"[^A-Za-z0-9_-]", "", symbol.upper()) or "CHART"
        safe_target = re.sub(r"[^a-z0-9_-]", "", target.lower()) or "chart"
        filename = f"nexus_{safe_sym}_{safe_target}_{ts_ms}.png"
        out_path = self.scratch_dir / filename
        out_path.write_bytes(png_bytes)
        self._prune()

        return SavedScreenshot(
            path=out_path.resolve(),
            png_bytes=png_bytes,
            width=width,
            height=height,
            target=safe_target,
            symbol=safe_sym,
            captured_at_ms=ts_ms,
        )

    def _prune(self) -> None:
        if not self.scratch_dir.is_dir():
            return
        files = sorted(self.scratch_dir.glob("nexus_*.png"), key=lambda p: p.stat().st_mtime)
        excess = len(files) - self.max_files
        for old in files[: max(0, excess)]:
            try:
                old.unlink()
            except OSError:
                pass
