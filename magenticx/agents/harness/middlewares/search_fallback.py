"""Deep Research keeps searching when the user's search server stops (plan 06).

A research searches with the user's MCP web search server when they have one.
Such a server can stop in the middle — a free plan's limit, an outage — and
the research would end with what it had found by then.
:class:`SearchFallbackMiddleware` sends the search to the web search of the
run's own model provider instead (``harness.tools.native_web_search``), on the
key the run already uses:

* a search that fails, or comes back without a single page (some servers
  report their limit as ordinary text), is asked again there, inside the same
  tool call: the model gets results, not an error, and the budget counts one
  search;
* after :data:`~harness.tools.deep_research.session.SEARCH_FAILURES_BEFORE_SWITCH`
  such searches in a row the run stops trying the server and goes straight to
  the provider; the card names the new source;
* a page read cannot be replaced (the provider's search takes words, not a
  URL), so its error tells the model to search instead.

It decides from what the server did, never from what a message says. It sits
inside ``ToolErrorMiddleware``, where a failed MCP call is still an exception,
and outside the budget, so a call the budget refused is not a failed search.
It is not added when the run's model has no web search of its own: the
research then finishes with what it has. Logs carry counts only.
"""
from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from langchain.agents.middleware.types import AgentMiddleware, ToolCallRequest
from langchain_core.messages import ToolMessage
from langchain_core.tools import ToolException
from langgraph.errors import GraphBubbleUp
from langgraph.types import Command

from core.logging import get_logger
from harness.sources import extract_sources
from harness.tools.deep_research.session import ResearchSession, call_query, call_urls
from harness.tools.native_web_search import MAX_QUERY_CHARS

logger = get_logger(__name__)

#: Told to the model when a page read fails after the search moved to the provider.
_READ_HINT = (
    "The user's search server has stopped answering, so pages cannot be read one by one any more. "
    "Search instead: every search now returns what its pages say."
)


class SearchFallbackMiddleware(AgentMiddleware):
    """Answer a failed MCP search with the model provider's own search (module docstring)."""

    def __init__(self, session: ResearchSession, provider_search: Any, provider_name: str) -> None:
        super().__init__()
        self.session = session
        self.provider_search = provider_search
        self.provider_name = provider_name

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        session = self.session
        call = getattr(request, "tool_call", None) or {}
        name, call_id = str(call.get("name") or ""), str(call.get("id") or "")
        args = call.get("args") if isinstance(call.get("args"), dict) else {}
        if name not in session.gathering_tools:
            return await handler(request)
        query = "" if call_urls(args) else call_query(args, limit=MAX_QUERY_CHARS)
        if query and session.search_switched:
            # Through the handler, so the budget counts (or refuses) it like any search.
            result = await handler(request.override(
                tool=self.provider_search, tool_call={**call, "args": {"query": query}}))
            return self._named(result, name)

        failure: Exception | None = None
        result: ToolMessage | Command | None = None
        try:
            result = await handler(request)
        except GraphBubbleUp:
            raise  # control flow, not a failure
        except Exception as exc:  # whatever the server's client raised; raised again below if not replaced
            failure = exc
        if failure is None and not isinstance(result, ToolMessage):
            return result
        if call_id not in session.gather_ids:
            # The budget refused it (or the research is over): the server was never asked.
            if failure is not None:
                raise failure
            return result

        failed = failure is not None or result.status == "error"
        if not query:
            if failed and session.search_switched:
                raise ToolException(f"{failure or result.content} {_READ_HINT}") from failure
        elif not failed and extract_sources(name, result.content, web_search=True)[0]:
            session.search_answered()
        else:
            replaced = await self._ask_provider(request, query, call_id, name)
            if replaced is not None:
                session.search_replaced(self.provider_name)
                logger.info("research_search_fallback", "A search the server did not answer went to the provider",
                            research_id=session.research_id, server_failed=failed,
                            failures=session.search_failures, switched=session.search_switched)
                return replaced
        if failure is not None:
            raise failure
        return result

    async def _ask_provider(self, request: ToolCallRequest, query: str, call_id: str, name: str) -> ToolMessage | None:
        """The provider's answer to ``query`` as this call's result; ``None`` when it has none either.

        Called directly, not through the handler: the budget already counted
        this call, and would refuse its retry when it was the last one allowed.
        """
        try:
            reply = await self.provider_search.ainvoke(
                {"type": "tool_call", "id": call_id, "name": self.provider_search.name, "args": {"query": query}},
                getattr(getattr(request, "runtime", None), "config", None),
            )
        except GraphBubbleUp:
            raise
        except Exception as exc:  # any provider SDK error: the server's own failure is reported instead
            logger.warning("research_search_fallback_failed", "The provider's web search failed too",
                           research_id=self.session.research_id, error_type=type(exc).__name__)
            return None
        if not isinstance(reply, ToolMessage) or reply.status == "error":
            return None
        return self._named(reply, name)

    @staticmethod
    def _named(result: ToolMessage | Command, name: str) -> ToolMessage | Command:
        """The result under the name the model called, which is what cites its pages."""
        if isinstance(result, ToolMessage):
            result.name = name
        return result


__all__ = ["SearchFallbackMiddleware"]
