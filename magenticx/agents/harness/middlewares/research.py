"""Deep Research's two middlewares: the ledger and the format (plan 06).

They sit around the research agent's tool and model calls, all bound to the
run's :class:`harness.tools.deep_research.session.ResearchSession`:

``ResearchLedgerMiddleware`` — **outside** ``SourcesMiddleware``
    Refuses a search or page read until the plan is started (the guard of
    §3.4: never spend searches the user did not approve), notes the report
    file when ``write_file`` / ``edit_file`` wrote it, and after each search
    adds the sources ``SourcesMiddleware`` stamped on the result to the ledger
    and writes the card's log line ("Searched … · 8 results"). It never reads
    the search terms into a log: those are the user's; only the card shows
    them, to the user who asked.

``ResearchFormatMiddleware``
    Once the clarifying round has fixed the report format, appends that
    template's instructions to the system prompt of every model call, so the
    plan and the report are shaped by it even after a compaction summarised
    the tool result that announced it.
"""
from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from langchain.agents.middleware.types import (
    AgentMiddleware,
    ModelCallResult,
    ModelRequest,
    ToolCallRequest,
)
from langchain_core.messages import SystemMessage, ToolMessage
from langgraph.types import Command

from core.logging import get_logger
from harness.middlewares.sources import SOURCES_KEY
from harness.tools.deep_research.session import ResearchSession, gathering_kind

logger = get_logger(__name__)

#: deepagents' file tools that change the report (their path argument is ``file_path``).
_WRITE_TOOLS = frozenset({"write_file", "edit_file"})


def _refusal(request: ToolCallRequest, text: str) -> ToolMessage:
    call = request.tool_call
    return ToolMessage(content=text, tool_call_id=str(call.get("id") or ""), name=call.get("name"), status="error")


def _call(request: ToolCallRequest) -> tuple[str, dict[str, Any]]:
    call = getattr(request, "tool_call", None) or {}
    args = call.get("args")
    return str(call.get("name") or ""), args if isinstance(args, dict) else {}


# ------------------------------------------------------------------ ledger
class ResearchLedgerMiddleware(AgentMiddleware):
    """Gate the gathering calls on the plan and record what they found (module docstring)."""

    def __init__(self, session: ResearchSession) -> None:
        super().__init__()
        self.session = session

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        session = self.session
        name, args = _call(request)
        if name in _WRITE_TOOLS:
            result = await handler(request)
            if isinstance(result, ToolMessage) and result.status != "error":
                session.wrote(args.get("file_path"))
            elif isinstance(result, Command):
                session.wrote(args.get("file_path"))  # a state update is a successful write
            return result
        if name not in session.gathering_tools:
            return await handler(request)
        reason = session.gathering_allowed()
        if reason is not None:
            return _refusal(request, reason)
        # A call the budget will refuse (or a finished research) is not a search that ran.
        counted = not session.finished and session.soft_spent() is None
        if counted and session.stage not in ("searching", "reading"):
            session.emit("reading" if gathering_kind(name) == "read" else "searching")
        result = await handler(request)
        if not counted or not isinstance(result, ToolMessage):
            return result
        stamped = (result.response_metadata or {}).get(SOURCES_KEY) or []
        sources = [source for source in stamped if isinstance(source, dict)]
        new = session.record_sources(sources)
        session.gathered(name, args, results=len(sources), new_sources=new, error=result.status == "error")
        return result


# ------------------------------------------------------------------ format
class ResearchFormatMiddleware(AgentMiddleware):
    """Append the chosen report format to the system prompt (module docstring).

    ``sections`` maps a template key to its instructions (the agent's
    ``templates`` modules); nothing is added before the format is fixed.
    """

    def __init__(self, session: ResearchSession, sections: dict[str, str]) -> None:
        super().__init__()
        self.session = session
        self.sections = sections

    def _with_format(self, request: ModelRequest) -> ModelRequest:
        session = self.session
        if not (session.clarified or session.target_path):
            return request
        section = self.sections.get(session.template)
        if not section:
            return request
        current = request.system_message
        if current is None:
            return request.override(system_message=SystemMessage(content=section))
        if isinstance(current.content, str):
            content: Any = f"{current.content}\n\n{section}"
        else:
            content = [*current.content, {"type": "text", "text": section}]
        return request.override(system_message=SystemMessage(content=content))

    def wrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], ModelCallResult],
    ) -> ModelCallResult:
        return handler(self._with_format(request))

    async def awrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], Awaitable[ModelCallResult]],
    ) -> ModelCallResult:
        return await handler(self._with_format(request))


__all__ = [
    "ResearchFormatMiddleware",
    "ResearchLedgerMiddleware",
]
