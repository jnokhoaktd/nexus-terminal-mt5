"""Shared helpers: time stamps and a WebSocket lifecycle runner."""

from __future__ import annotations

import asyncio
import contextlib
import time
from collections.abc import Awaitable, Callable

from fastapi import WebSocket, WebSocketDisconnect


def now_ms() -> int:
    """Current wall-clock time in epoch milliseconds."""
    return int(time.time() * 1000)


def now_s() -> int:
    """Current wall-clock time in epoch seconds."""
    return int(time.time())


async def _drain_until_disconnect(ws: WebSocket, on_text: Callable[[str], Awaitable[None]] | None) -> None:
    """Consume inbound frames until the client goes away."""
    while True:
        message = await ws.receive()
        if message.get("type") == "websocket.disconnect":
            return
        text = message.get("text")
        if text is not None and on_text is not None:
            await on_text(text)


async def run_until_disconnect(
    ws: WebSocket,
    producer: Callable[[], Awaitable[None]],
    on_text: Callable[[str], Awaitable[None]] | None = None,
) -> None:
    """Run ``producer`` concurrently with a reader; stop both as soon as either ends.

    The reader detects client disconnects immediately (even while the producer is
    sleeping) and the producer ending (e.g. a failed send) closes the reader. All
    pending tasks are cancelled and awaited so nothing leaks.
    """
    prod_task = asyncio.create_task(producer())
    read_task = asyncio.create_task(_drain_until_disconnect(ws, on_text))
    try:
        done, _ = await asyncio.wait({prod_task, read_task}, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            exc = task.exception()
            if exc is not None and not isinstance(exc, (WebSocketDisconnect, RuntimeError, ConnectionError)):
                raise exc
    finally:
        for task in (prod_task, read_task):
            if not task.done():
                task.cancel()
        for task in (prod_task, read_task):
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task
        with contextlib.suppress(Exception):
            await ws.close()
