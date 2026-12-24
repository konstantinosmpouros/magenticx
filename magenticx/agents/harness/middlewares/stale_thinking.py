"""Go on when a conversation's earlier thinking no longer fits what comes before it.

Claude signs each thinking block over everything before it: the system prompt,
the tools and the earlier messages. Our history sends those blocks back every
turn, and what precedes them does change under a running conversation: the user
turns a connector on or off, adds an MCP server, edits the agent or its memory.
The newer models then refuse the whole request with a 400 ("The block is bound
to a different conversation"), and the chat would be dead for good.

So the refused call is sent once more, asking the provider to leave out the
thinking that no longer fits; the answers, tool calls and results all stay.
The provider refuses before anything streams, so nothing is ever repeated.
From then on the run's other calls ask for it at once. A later run tries
without it first: thinking produced after the change is valid, and dropping
costs the prompt cache, so it is never the default. Which error it is and what
to send are the provider's own business (``ProviderAdapter.stale_thinking_settings``).
"""
from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from langchain.agents.middleware.types import AgentMiddleware, ModelRequest, ModelResponse

from core.logging import get_logger
from harness.models.errors import UnknownProvider
from harness.models.factory import model_spec_of
from harness.models.providers import provider_adapter
from harness.models.spec import provider_of

logger = get_logger(__name__)


def _settings_for(request: ModelRequest, exc: Exception) -> dict[str, Any] | None:
    """What to add to the call so it passes, or None when ``exc`` is another failure."""
    provider = provider_of(model_spec_of(request.model) or "")
    if provider is None:
        return None
    try:
        return provider_adapter(provider).stale_thinking_settings(request.model_settings, exc)
    except UnknownProvider:
        return None


class StaleThinkingMiddleware(AgentMiddleware):
    """Repeat a call refused for its stale thinking, without that thinking.

    One instance per agent build, which is per run. Innermost, so the settings
    it adds to already hold the run's effort.
    """

    def __init__(self) -> None:
        super().__init__()
        self._settings: dict[str, Any] | None = None

    def _apply(self, request: ModelRequest) -> ModelRequest:
        if self._settings is None:
            return request
        return request.override(model_settings={**request.model_settings, **self._settings})

    def _recovered(self, request: ModelRequest, exc: Exception) -> bool:
        """Whether ``exc`` was stale thinking we have not yet asked to drop; remembers how."""
        if self._settings is not None:
            return False
        self._settings = _settings_for(request, exc)
        if self._settings is None:
            return False
        logger.warning("stale_thinking_dropped",
                       "Earlier thinking no longer fits the conversation (its tools or instructions changed); "
                       "repeating the call without it")
        return True

    def wrap_model_call(self, request: ModelRequest, handler: Callable[[ModelRequest], ModelResponse]) -> ModelResponse:
        """Call the model; once more without the stale thinking when that is what it refused."""
        try:
            return handler(self._apply(request))
        except Exception as exc:
            if not self._recovered(request, exc):
                raise
        return handler(self._apply(request))

    async def awrap_model_call(
        self, request: ModelRequest, handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
    ) -> ModelResponse:
        """Call the model; once more without the stale thinking when that is what it refused."""
        try:
            return await handler(self._apply(request))
        except Exception as exc:
            if not self._recovered(request, exc):
                raise
        return await handler(self._apply(request))


__all__ = ["StaleThinkingMiddleware"]
