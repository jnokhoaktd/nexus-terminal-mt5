"""Hub configuration loaded from the repo-root ``.env`` file and the process environment.

All keys are optional. ``python-dotenv`` is used when installed; otherwise a tiny
built-in parser handles ``KEY=VALUE`` lines. A missing ``.env`` is not an error.
Real environment variables always win over values in ``.env``.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = REPO_ROOT / ".env"


def _manual_load_env(path: Path) -> None:
    """Minimal ``.env`` parser used when python-dotenv is unavailable."""
    try:
        text = path.read_text(encoding="utf-8-sig")
    except OSError:
        return
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[len("export "):]
        key, _, value = line.partition("=")
        key, value = key.strip(), value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        elif " #" in value:  # strip trailing inline comments on unquoted values
            value = value.split(" #", 1)[0].rstrip()
        if key and key not in os.environ:
            os.environ[key] = value


def load_env_file(path: Path = ENV_FILE) -> None:
    """Load ``path`` into ``os.environ`` without overriding existing variables."""
    if not path.is_file():
        return
    try:
        from dotenv import load_dotenv  # type: ignore[import-not-found]
    except ImportError:
        _manual_load_env(path)
        return
    try:
        load_dotenv(path, override=False)
    except Exception:  # pragma: no cover - malformed file; fall back to manual parsing
        _manual_load_env(path)


def _env_str(key: str, default: str = "") -> str:
    return os.environ.get(key, default).strip()


def _env_int(key: str, default: int) -> int:
    try:
        return int(_env_str(key, str(default)) or default)
    except ValueError:
        return default


def _env_float(key: str, default: float) -> float:
    try:
        return float(_env_str(key, str(default)) or default)
    except ValueError:
        return default


def _env_bool(key: str, default: bool) -> bool:
    raw = _env_str(key)
    if not raw:
        return default
    return raw.lower() in ("1", "true", "yes", "on")


def _env_origins(key: str, default: str = "*") -> list[str]:
    raw = _env_str(key, default) or default
    items = [part.strip().rstrip("/") for part in raw.split(",") if part.strip()]
    return items or ["*"]


@dataclass
class Settings:
    """Runtime settings. Mutable on purpose so tests can monkeypatch attributes."""

    cmc_api_key: str = ""
    tv_webhook_secret: str = ""
    hub_host: str = "127.0.0.1"
    hub_port: int = 8000
    cors_origins: list[str] = field(default_factory=lambda: ["*"])
    mt5_login: int | None = None
    mt5_password: str = ""
    mt5_server: str = ""
    mt5_path: str = ""
    mt5_stream_hz: float = 10.0
    #: Prefetch macro/calendar caches in the background on startup.
    warmup: bool = True


def load_settings() -> Settings:
    load_env_file()
    login_raw = _env_str("MT5_LOGIN")
    try:
        login = int(login_raw) if login_raw else None
    except ValueError:
        login = None
    hz = _env_float("MT5_STREAM_HZ", 10.0)
    return Settings(
        cmc_api_key=_env_str("CMC_API_KEY"),
        tv_webhook_secret=_env_str("TV_WEBHOOK_SECRET"),
        hub_host=_env_str("HUB_HOST", "127.0.0.1") or "127.0.0.1",
        hub_port=_env_int("HUB_PORT", 8000),
        cors_origins=_env_origins("HUB_CORS_ORIGINS", "*"),
        mt5_login=login,
        mt5_password=_env_str("MT5_PASSWORD"),
        mt5_server=_env_str("MT5_SERVER"),
        mt5_path=_env_str("MT5_PATH"),
        # Contract: ~5-20 Hz. Clamp to a sane range regardless of user input.
        mt5_stream_hz=min(max(hz, 1.0), 20.0),
        warmup=_env_bool("HUB_WARMUP", True),
    )


settings = load_settings()
