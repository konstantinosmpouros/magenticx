"""Open a user's MCP sessions ahead of their next run.

The agents service keeps each user's MCP sessions open between runs (its warm
pool, ``agents/utils/mcp_sessions.py``), but the first run after a while still
pays seconds to open them. So the UI asks for them early — when voice mode
starts, when a conversation opens — and :func:`warm_mcp_sessions` builds the
user's access bundle here (their servers and credentials, as for a run) and
hands it to the agents service's ``POST /mcp/warm`` off the request: the
browser never waits, and a failure only means the next run opens them itself.
"""
from __future__ import annotations

import asyncio
from typing import Any

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from core.logging import get_context, get_logger
from core.security.internal_trust import internal_service_headers
from core.security.tls import get_httpx_verify
from core.settings import settings
from engine.agents.mcp_access import build_bundle

logger = get_logger(__name__)

_MCP_WARM_ENDPOINT = f"{settings.upstream.agents_service_url.rstrip('/')}/mcp/warm"
#: Opening a user's sessions: each server has its own connect deadline at the
#: agents service; this bounds the whole call.
_MCP_WARM_TIMEOUT_SECONDS = 30.0
#: Warm-ups in flight, held so the event loop keeps them.
_warming: set[asyncio.Task[None]] = set()


async def warm_mcp_sessions(db: AsyncSession, user_id: str) -> bool:
    """Start opening the user's MCP sessions at the agents service; ``False`` when they have none.

    The bundle carries plaintext credentials, so it travels in the request
    body only, once, and is never logged or stored.
    """
    bundle = await build_bundle(db, user_id)
    if bundle is None or not bundle.servers:
        return False
    body = {"user_id": user_id, "mcp_access": bundle.wire()}
    task = asyncio.create_task(_post_warm(body, get_context().get("request_id")))
    _warming.add(task)
    task.add_done_callback(_warming.discard)
    return True


async def _post_warm(body: dict[str, Any], request_id: str | None) -> None:
    """Ask the agents service to open the sessions; a failure is logged, never raised."""
    try:
        async with httpx.AsyncClient(timeout=_MCP_WARM_TIMEOUT_SECONDS, verify=get_httpx_verify()) as client:
            response = await client.post(_MCP_WARM_ENDPOINT, json=body, headers=internal_service_headers(request_id))
            response.raise_for_status()
    except httpx.HTTPError as exc:
        logger.info("mcp_warm_failed", "MCP sessions could not be opened ahead of a run",
                    error_type=type(exc).__name__)


__all__ = ["warm_mcp_sessions"]
