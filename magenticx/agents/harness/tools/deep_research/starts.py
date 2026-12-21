"""Counting a research's start with the bridge (plan 06).

A research is counted against its command's hourly limit (``runs-per-hour``,
the bridge's) only when it really starts — the user starts the plan — never
for the conversation before it (clarifying, a plan proposal, a reply). The
bridge owns the limit and its Redis counter, so the agent asks it:
``POST /v1/internal/agent-commands/start`` with the owner, the agent and the
command. ``204`` = counted, start; ``429`` = past the limit, the bridge's
words; anything else fails closed — a research never starts uncounted.
"""
from __future__ import annotations

import httpx

from core.http.peers import peer_client
from core.logging import get_logger
from core.security.internal_trust import internal_service_headers
from core.settings import settings

logger = get_logger(__name__)

#: What the model is told when the bridge could not be asked.
UNAVAILABLE = "the research's start could not be checked right now. Try again in a moment."


def research_start_counter(*, user_id: str, agent_slug: str, command: str):
    """The ``count_start`` of :func:`harness.tools.deep_research.tool.build_research_tools` for one run."""

    async def count_start() -> str | None:
        if not command:
            return UNAVAILABLE
        timeout = httpx.Timeout(settings.bridge.request_timeout_seconds,
                                connect=settings.bridge.connect_timeout_seconds)
        try:
            async with peer_client("bridge", timeout) as client:
                response = await client.post(
                    settings.bridge.agent_command_start_url,
                    json={"user_id": user_id, "agent": agent_slug, "command": command},
                    headers=internal_service_headers(),
                )
        except httpx.HTTPError as exc:
            logger.warning("research_start_unchecked", "Could not count a research start with the bridge",
                           failure_reason=type(exc).__name__)
            return UNAVAILABLE
        if response.status_code == 204:
            return None
        if response.status_code == 429:
            detail = (response.json() if response.headers.get("content-type", "").startswith("application/json")
                      else {}).get("detail")
            message = detail.get("message") if isinstance(detail, dict) else None
            logger.info("research_start_limited", "A research start was refused by its hourly limit", command=command)
            return str(message or "the hourly limit of research runs is reached. Try again later.")
        logger.warning("research_start_unchecked", "The bridge refused to count a research start",
                       status_code=response.status_code)
        return UNAVAILABLE

    return count_start


__all__ = ["UNAVAILABLE", "research_start_counter"]
