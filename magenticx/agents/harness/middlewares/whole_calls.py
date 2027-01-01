"""A tool call that arrived cut never runs.

A model's arguments are JSON text that LangChain reads with a partial parser:
when the text stops in the middle it closes the open string and brackets and
hands over a normal-looking call. A ``write_file`` cut at the output limit would
so write half a file and report success. It can happen with every provider that
streams arguments, and Anthropic says it plainly for tools whose input is
streamed as it is written (``eager_input_streaming``, see
``harness.models.providers.anthropic``): the API no longer checks the JSON.

This middleware looks at each reply before anything acts on it and marks the
calls that are not whole, on the reply itself (:data:`CUT_CALLS_KEY`), so the
mark is in the checkpoint too and holds after a pause:

* the provider's own text of the arguments, where the reply keeps it
  (Anthropic, the OpenAI Responses API), must be a complete JSON object;
* where it does not, the last call of a reply that was stopped short is cut;
* a call LangChain could not read at all (``invalid_tool_calls``) is cut too.
  Left there, a reply with no other call would end the run without a word.

A marked call stays a call, so the history is as the model wrote it and every
hook sees a reply that goes on working. It is not run: its result says why and
what to do. Nobody is asked to approve it (``harness.tools.approval_policy``)
and the stream draws no plan, chart or file card from it (``harness.agui.normalizer``).
"""
from __future__ import annotations

import json
from collections.abc import Awaitable, Callable, Mapping
from typing import Any

from langchain.agents.middleware.types import AgentMiddleware, ToolCallRequest
from langchain_core.messages import AIMessage, ToolMessage
from langgraph.types import Command

from core.logging import get_logger
from harness.middlewares.usage_metrics import TRUNCATION_FINISH_REASONS, ai_messages, finish_reason

logger = get_logger(__name__)

#: Key on ``AIMessage.response_metadata``: the ids of the reply's calls that arrived cut.
CUT_CALLS_KEY = "mx_cut_calls"

#: Why a reply may stop in the middle of a call. Google's upper-case reasons are
#: left out on purpose: it sends each call whole.
_STOPPED_SHORT = TRUNCATION_FINISH_REASONS | {"model_context_window_exceeded", "refusal", "content_filter"}

_REFUSED = (
    "Not run: the arguments of this '{name}' call did not arrive whole ({why}), so nothing was done. "
    "Send the call again with complete, valid JSON. If the content is long, write it in parts: "
    "a first call with the beginning, then more calls that add the rest."
)


def cut_calls_of(message: Any) -> frozenset[str]:
    """The ids of ``message``'s calls that arrived cut."""
    metadata = getattr(message, "response_metadata", None)
    ids = metadata.get(CUT_CALLS_KEY) if isinstance(metadata, Mapping) else None
    return frozenset(str(call_id) for call_id in ids) if isinstance(ids, (list, tuple)) else frozenset()


def is_cut_call(state: Any, call_id: Any) -> bool:
    """Whether the call ``call_id`` of the state's last reply arrived cut."""
    messages = state.get("messages") if isinstance(state, Mapping) else getattr(state, "messages", None)
    reply = next((m for m in reversed(messages or []) if isinstance(m, AIMessage)), None)
    return reply is not None and str(call_id) in cut_calls_of(reply)


def _written_arguments(message: AIMessage) -> dict[str, str]:
    """Call id -> its arguments exactly as the provider streamed them, where the reply keeps them."""
    written: dict[str, str] = {}
    for block in message.content if isinstance(message.content, list) else []:
        if not isinstance(block, Mapping):
            continue
        kind = block.get("type")
        if kind == "tool_use":  # Anthropic
            call_id, text = block.get("id"), block.get("partial_json")
        elif kind == "function_call":  # OpenAI Responses
            call_id, text = block.get("call_id"), block.get("arguments")
        else:
            continue
        if call_id and isinstance(text, str) and text.strip():
            written[str(call_id)] = text
    return written


def _is_whole(text: str) -> bool:
    """Whether ``text`` is a complete JSON object. Not strict about raw line breaks
    inside a string, as LangChain is not: nothing is missing from such a call."""
    try:
        return isinstance(json.loads(text, strict=False), dict)
    except ValueError:
        return False


def mark_cut_calls(message: AIMessage) -> list[str]:
    """Mark ``message``'s cut calls on it, in place; returns their ids."""
    reason = finish_reason(message.response_metadata)
    stopped = reason in _STOPPED_SHORT
    written = _written_arguments(message)
    unreadable = [call for call in message.invalid_tool_calls if call.get("id") and call.get("name")]
    last = message.tool_calls[-1] if message.tool_calls and not unreadable else None
    cut = [
        str(call["id"]) for call in message.tool_calls
        if call.get("id") and not (
            _is_whole(written[str(call["id"])]) if str(call["id"]) in written else not (stopped and call is last)
        )
    ]
    if unreadable:
        message.tool_calls = [
            *message.tool_calls,
            *({"name": call["name"], "args": {}, "id": call["id"], "type": "tool_call"} for call in unreadable),
        ]
        message.invalid_tool_calls = [call for call in message.invalid_tool_calls if call not in unreadable]
        cut += [str(call["id"]) for call in unreadable]
    if cut:
        message.response_metadata = {**(message.response_metadata or {}), CUT_CALLS_KEY: cut}
        logger.warning("tool_calls_cut", "A reply's tool calls arrived cut and will not run",
                       calls=len(cut), of=len(message.tool_calls), finish_reason=reason)
    return cut


class WholeCallsMiddleware(AgentMiddleware):
    """Marks a reply's cut calls and answers them instead of running them (see the module doc)."""

    def wrap_model_call(self, request: Any, handler: Callable[[Any], Any]) -> Any:
        return self._marked(handler(request))

    async def awrap_model_call(self, request: Any, handler: Callable[[Any], Awaitable[Any]]) -> Any:
        return self._marked(await handler(request))

    @staticmethod
    def _marked(response: Any) -> Any:
        for message in ai_messages(response):
            mark_cut_calls(message)
        return response

    def wrap_tool_call(
        self, request: ToolCallRequest, handler: Callable[[ToolCallRequest], ToolMessage | Command],
    ) -> ToolMessage | Command:
        return self._refusal(request) or handler(request)

    async def awrap_tool_call(
        self, request: ToolCallRequest, handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        return self._refusal(request) or await handler(request)

    @staticmethod
    def _refusal(request: ToolCallRequest) -> ToolMessage | None:
        """The answer to a cut call, or None for a whole one."""
        call = request.tool_call
        if not is_cut_call(request.state, call.get("id")):
            return None
        reply = next(m for m in reversed(request.state["messages"]) if isinstance(m, AIMessage))
        limit = finish_reason(reply.response_metadata) in TRUNCATION_FINISH_REASONS
        why = "your reply reached its output limit" if limit else "they are not valid JSON"
        name = call.get("name") or "tool"
        return ToolMessage(
            content=_REFUSED.format(name=name, why=why), tool_call_id=str(call["id"]), name=name, status="error",
        )


__all__ = ["CUT_CALLS_KEY", "WholeCallsMiddleware", "cut_calls_of", "is_cut_call", "mark_cut_calls"]
