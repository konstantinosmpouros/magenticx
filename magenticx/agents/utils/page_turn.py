"""The live page part of a stream's start: the note of a message sent from a page's ask bar.

``router/inference.py`` asks for it before the canvas part, which puts all the
notes of a turn into its user message (``utils/canvas_turn.py``). An invalid
``page_ask``, or one for an agent that has no files, is refused (the route's
422). The newest version is looked up on the run's own branch, **fail-open**:
without it the note says only which version the user has on screen.

Logs carry no word of the page.
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import psycopg

from core.logging import get_logger
from harness.conversation_files import PageVersionStore
from harness.memory import get_memory_pool, has_memory_pool
from harness.tools.live_pages.ask import PageAsk, PageAskRefused, parse_page_ask, render_page_ask

logger = get_logger(__name__)


async def _latest(ask: PageAsk, context: Mapping[str, Any], branch: str | None) -> int | None:
    user_id, conversation_id = context.get("user_id"), context.get("conversation_id")
    if not (user_id and conversation_id and branch and has_memory_pool()):
        return None
    try:
        return await PageVersionStore(get_memory_pool(), branch=branch).latest_number(
            str(user_id), str(conversation_id), ask.folder)
    except (psycopg.Error, TimeoutError):
        logger.warning("page_ask_latest_failed", "Could not read the page's latest version for the turn note",
                       exc_info=True)
        return None


async def page_ask_note(context: Mapping[str, Any] | None, *, deep_agent: bool, branch: str | None) -> str:
    """The turn's note about the page the user was looking at, or "" when the message is not about one."""
    ctx = context or {}
    ask = parse_page_ask(ctx.get("page_ask"))
    if ask is None:
        return ""
    if not deep_agent:
        raise PageAskRefused("This agent cannot change live pages.")
    latest = await _latest(ask, ctx, branch)
    logger.info("page_ask_prepared", "Added the live page note to the turn", version=ask.version,
                latest_version=latest, picked=ask.element.kind if ask.element else None)
    return render_page_ask(ask, latest)


__all__ = ["PageAskRefused", "page_ask_note"]
