"""Short-lived local pairing code manager for NEXUS MCP Agent Bridge.

Generates unambiguous 8-character pairing codes (TTL 300s default) from the
frontend status bar and binds incoming MCP agent sessions to the active
browser workspace client.
"""

from __future__ import annotations

import secrets
import time
from dataclasses import dataclass, field

PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
DEFAULT_PAIRING_TTL_SEC = 300


def _now_ms() -> int:
    return int(time.time() * 1000)


def normalize_pairing_code(raw: str) -> str:
    return "".join(ch for ch in raw.strip().upper() if ch.isalnum())


@dataclass
class PairingTicket:
    code: str
    created_at_ms: int
    expires_at_ms: int
    ttl_sec: int
    client_id: str | None = None
    bound_sessions: set[str] = field(default_factory=set)

    @property
    def expired(self) -> bool:
        return _now_ms() > self.expires_at_ms


class PairingRegistry:
    """In-memory short-lived pairing ticket & MCP session -> workspace binder."""

    def __init__(self) -> None:
        self._tickets: dict[str, PairingTicket] = {}
        self._session_to_client: dict[str, str] = {}
        self._session_to_code: dict[str, str] = {}
        self._default_bound_client_id: str | None = None
        self._default_bound_code: str | None = None

    def prune_expired(self) -> None:
        expired_codes = [code for code, t in self._tickets.items() if t.expired]
        for code in expired_codes:
            self._tickets.pop(code, None)

    def create_ticket(
        self,
        client_id: str | None = None,
        ttl_sec: int = DEFAULT_PAIRING_TTL_SEC,
    ) -> PairingTicket:
        self.prune_expired()
        code = "".join(secrets.choice(PAIRING_ALPHABET) for _ in range(8))
        while code in self._tickets:
            code = "".join(secrets.choice(PAIRING_ALPHABET) for _ in range(8))

        now = _now_ms()
        ticket = PairingTicket(
            code=code,
            created_at_ms=now,
            expires_at_ms=now + ttl_sec * 1000,
            ttl_sec=ttl_sec,
            client_id=client_id,
        )
        self._tickets[code] = ticket
        return ticket

    def attach_browser_client(self, code: str, client_id: str) -> bool:
        """Associates a browser WebSocket ``client_id`` with an active pairing code."""
        self.prune_expired()
        clean = normalize_pairing_code(code)
        ticket = self._tickets.get(clean)
        if ticket is None or ticket.expired:
            return False
        ticket.client_id = client_id
        for sid in list(ticket.bound_sessions):
            self._session_to_client[sid] = client_id
        if self._default_bound_code == clean:
            self._default_bound_client_id = client_id
        return True

    def bind_mcp_session(
        self,
        raw_code: str,
        mcp_session_id: str,
        fallback_active_client_id: str | None = None,
    ) -> tuple[PairingTicket, str | None]:
        """Validates ``raw_code`` and binds ``mcp_session_id`` to the paired browser workspace."""
        self.prune_expired()
        clean = normalize_pairing_code(raw_code)
        if len(clean) != 8:
            raise ValueError("Invalid pairing code format (expected 8 alphanumeric characters).")

        ticket = self._tickets.get(clean)
        if ticket is None:
            raise PermissionError("Pairing code not found or expired. Click 'Connect agent' in the status bar to generate a fresh code.")
        if ticket.expired:
            self._tickets.pop(clean, None)
            raise PermissionError("Pairing code expired. Click 'Connect agent' in the status bar to generate a fresh code.")

        resolved_client_id = ticket.client_id or fallback_active_client_id
        if resolved_client_id:
            ticket.client_id = resolved_client_id
            self._session_to_client[mcp_session_id] = resolved_client_id

        ticket.bound_sessions.add(mcp_session_id)
        self._session_to_code[mcp_session_id] = clean
        self._default_bound_code = clean
        if resolved_client_id:
            self._default_bound_client_id = resolved_client_id
        return ticket, resolved_client_id

    def resolve_client_for_session(
        self,
        mcp_session_id: str | None,
        active_client_ids: list[str],
    ) -> tuple[bool, str | None]:
        """Returns ``(is_paired, client_id)`` for a given MCP session."""
        if mcp_session_id and mcp_session_id in self._session_to_code:
            cid = self._session_to_client.get(mcp_session_id)
            if cid and cid in active_client_ids:
                return True, cid
            code = self._session_to_code[mcp_session_id]
            ticket = self._tickets.get(code)
            if ticket and ticket.client_id and ticket.client_id in active_client_ids:
                self._session_to_client[mcp_session_id] = ticket.client_id
                return True, ticket.client_id
            if active_client_ids:
                return True, active_client_ids[-1]
            return True, cid

        if self._default_bound_code is not None:
            if self._default_bound_client_id and self._default_bound_client_id in active_client_ids:
                return True, self._default_bound_client_id
            if active_client_ids:
                return True, active_client_ids[-1]
            return True, self._default_bound_client_id

        return False, None

    def on_client_disconnect(self, client_id: str) -> None:
        for sid, cid in list(self._session_to_client.items()):
            if cid == client_id:
                self._session_to_client.pop(sid, None)
        if self._default_bound_client_id == client_id:
            self._default_bound_client_id = None

    def status_summary(self, active_client_ids: list[str]) -> dict[str, object]:
        self.prune_expired()
        return {
            "active_tickets": len(self._tickets),
            "bound_sessions": len(self._session_to_code),
            "paired": self._default_bound_code is not None,
            "connected_workspaces": len(active_client_ids),
        }
