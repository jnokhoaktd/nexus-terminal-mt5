"""Run the NEXUS Data Hub via ``python -m data_hub``."""

from __future__ import annotations

import uvicorn

from .config import settings

if __name__ == "__main__":
    uvicorn.run(
        "data_hub.main:app",
        host=settings.hub_host,
        port=settings.hub_port,
        reload=False,
    )
