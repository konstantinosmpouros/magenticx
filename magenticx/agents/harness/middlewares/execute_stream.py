"""Where an ``execute`` call's live output goes: its tool call id and the stream writer.

deepagents' ``execute`` tool hands the sandbox backend only the command — not
the tool call it serves, and not LangGraph's stream writer. This middleware
wraps every ``execute`` tool call and, for its duration, puts both in a
context variable; ``RemoteSandboxBackend.aexecute`` (awaited inside the call,
so it sees the variable) reads it and writes each coalesced piece of output to
the writer as ``{TOOL_OUTPUT_KEY: {"tool_call_id", "stream", "text"}}``. The
deep agent streams the ``custom`` mode, so that payload reaches the AG-UI
normalizer, which turns it into a ``TOOL_OUTPUT_DELTA`` event.

Outside a graph (no writer), for any other tool, or on the sync path nothing
is set and the backend runs the call without live output. The live pieces are
for the user's eyes only: the model still reads the one final result.
"""
from __future__ import annotations

from collections.abc import Awaitable, Callable
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any

from langchain.agents.middleware.types import AgentMiddleware, ToolCallRequest
from langchain_core.messages import ToolMessage
from langgraph.types import Command

#: Key of the payload a backend writes to the stream writer; the normalizer reads it.
TOOL_OUTPUT_KEY = "mx_tool_output"

#: The deepagents tool whose output streams.
EXECUTE_TOOL_NAME = "execute"


@dataclass(frozen=True)
class ExecuteStreamTarget:
    """The running ``execute`` call: its id, and the writer its output goes to."""

    tool_call_id: str
    writer: Callable[[Any], None]

    def send(self, stream: str, text: str) -> None:
        """One piece of output, as the payload the normalizer knows."""
        self.writer({TOOL_OUTPUT_KEY: {"tool_call_id": self.tool_call_id, "stream": stream, "text": text}})


_current: ContextVar[ExecuteStreamTarget | None] = ContextVar("mx_execute_stream", default=None)


def current_execute_stream() -> ExecuteStreamTarget | None:
    """The ``execute`` call this code runs inside, or None (no live output then)."""
    return _current.get()


class ExecuteStreamMiddleware(AgentMiddleware):
    """Binds an ``execute`` call's id and stream writer for the backend that runs it."""

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        """Run the call with its stream target set (only ``execute`` inside a graph)."""
        call = request.tool_call or {}
        runtime = request.runtime
        writer = getattr(runtime, "stream_writer", None) if runtime is not None else None
        call_id = call.get("id")
        if call.get("name") != EXECUTE_TOOL_NAME or writer is None or not call_id:
            return await handler(request)
        token = _current.set(ExecuteStreamTarget(tool_call_id=str(call_id), writer=writer))
        try:
            return await handler(request)
        finally:
            _current.reset(token)
