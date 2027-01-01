"""The model sees a fixed tool list; every other tool is found, loaded and used through three (plan 59).

A provider caches a request from its beginning: the tools, the system prompt,
then the conversation. One tool added or removed changes the beginning and
throws away the cache of everything behind it, and with eleven connectors the
definitions alone were 56,000 of the 87,000 tokens of a one-line question. So
the run's connector tools and the built-in groups never reach the model as
tools. It has ``discover_tools``, ``load_tools`` and ``use_tool``
(``harness.tools.on_demand``), the same in every run.

This middleware is the one place that knows. At the model's boundary it

* takes the tools behind the catalogue out of the request's tool list;
* writes every earlier call of such a tool back as the ``use_tool`` call the
  model made, so the history reads to it exactly as it wrote it;
* turns a ``use_tool`` call in the reply into the call it stands for.

Everything after it sees an ordinary call of the real tool: the approval mode
and card, the tool node, sources, metrics, the stream and the records. A call
whose arguments do not fit is left as ``use_tool``, whose own answer explains
it: nobody is asked to approve a call that cannot run.

**What is connected** is told where it can change without cost: in the
``<context>`` line of the run's new message, and only when it differs from what
the conversation was last told.
"""
from __future__ import annotations

from collections.abc import Awaitable, Callable, Sequence
from typing import Any

from langchain.agents.middleware.types import AgentMiddleware, ExtendedModelResponse, ModelRequest, ModelResponse
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage

from core.logging import get_logger
from harness.prompt_engineering.local_time import context_text, with_context_note
from harness.tools.on_demand import USE_TOOL_NAME, real_call
from harness.tools.on_demand.catalogue import ToolCatalogue
from harness.tools.on_demand.tools import build_on_demand_tools

logger = get_logger(__name__)

_CONNECTED = "Connected services: "
_NONE = "none"


def _note(catalogue: ToolCatalogue) -> str:
    """What the context line says: ``Connected services: GitHub, Gmail.``"""
    return f"{_CONNECTED}{', '.join(catalogue.connectors) or _NONE}."


def _last_note(messages: Sequence[Any]) -> str | None:
    """What the conversation was last told is connected."""
    for message in reversed(messages):
        text = context_text(message)
        if text and _CONNECTED in text:
            return _CONNECTED + text.split(_CONNECTED, 1)[1]
    return None


class ToolsOnDemandMiddleware(AgentMiddleware):
    """Keeps the model's tool list fixed and translates its calls (see the module doc).

    One instance per agent build, over that run's own tools.
    """

    def __init__(self, catalogue: ToolCatalogue) -> None:
        super().__init__()
        self.catalogue = catalogue
        self.tools = build_on_demand_tools(catalogue)

    # ------------------------------------------------------------ the context line
    async def abefore_agent(self, state: Any, runtime: Any) -> dict[str, Any] | None:
        """Tell the run's new message what is connected, when that is news."""
        messages = list(state.get("messages") or [])
        if not messages or not isinstance(messages[-1], HumanMessage):
            return None
        note, told = _note(self.catalogue), _last_note(messages[:-1])
        if told == note or (told is None and not self.catalogue.connectors):
            return None
        stamped = with_context_note(messages[-1], note)
        # Same id, so it replaces the message in the state and in every later turn.
        return {"messages": [stamped]} if stamped is not messages[-1] else None

    # ---------------------------------------------------------- the model boundary
    def _hidden(self, name: Any) -> bool:
        return self.catalogue.get(str(name or "")) is not None

    def _as_written(self, message: BaseMessage, listed: frozenset[str]) -> BaseMessage:
        """``message`` as the model knows it: a call of a tool it does not see is a ``use_tool`` call.

        A name that is neither listed nor in the catalogue (a connector removed
        since, a conversation from before this) is written the same way: a call
        of a tool the request does not define can be refused.
        """
        if isinstance(message, ToolMessage):
            return message.model_copy(update={"name": USE_TOOL_NAME}) if message.name and message.name not in listed else message
        if not isinstance(message, AIMessage) or not any(call["name"] not in listed for call in message.tool_calls):
            return message
        calls = [
            call if call["name"] in listed
            else {**call, "name": USE_TOOL_NAME, "args": {"name": call["name"], "arguments": call["args"]}}
            for call in message.tool_calls
        ]
        return message.model_copy(update={"tool_calls": calls})

    def _request(self, request: ModelRequest) -> ModelRequest:
        tools = [tool for tool in request.tools if not self._hidden(getattr(tool, "name", None))]
        listed = frozenset(
            str(tool.get("name") if isinstance(tool, dict) else getattr(tool, "name", "")) for tool in tools)
        return request.override(tools=tools, messages=[self._as_written(m, listed) for m in request.messages])

    def _reply(self, message: Any) -> None:
        """Turn the reply's ``use_tool`` calls into the calls they stand for, in place.

        Only ``tool_calls``: a provider's own copy of the call in ``content``
        stays as the model wrote it, which is what goes back to that provider.
        """
        if not isinstance(message, AIMessage):
            return
        for call in message.tool_calls:
            name, args = real_call(call["name"], call["args"])
            if name == call["name"]:
                continue
            args = self.catalogue.readable(name, args)
            problems = self.catalogue.problems(name, args) if self._hidden(name) else ["unknown"]
            if problems:
                logger.info("tool_call_refused", "A call through use_tool does not fit its tool", tool=name,
                            known=self._hidden(name), problems=len(problems))
                continue
            call["name"], call["args"] = name, args

    def _response(self, response: Any) -> Any:
        inner = response.model_response if isinstance(response, ExtendedModelResponse) else response
        for message in [inner] if isinstance(inner, AIMessage) else getattr(inner, "result", None) or []:
            self._reply(message)
        return response

    def wrap_model_call(self, request: ModelRequest, handler: Callable[[ModelRequest], ModelResponse]) -> Any:
        return self._response(handler(self._request(request)))

    async def awrap_model_call(
        self, request: ModelRequest, handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
    ) -> Any:
        return self._response(await handler(self._request(request)))


__all__ = ["ToolsOnDemandMiddleware"]
