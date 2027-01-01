"""A live page that changes shows its card again, and its next version, by itself.

The agent need not call ``start_page`` or ``present_page`` for a page the user
already has. Its card opens when the model starts to write one of its files:
that is sent from the stream (``harness.agui.normalizer``), which sees the
path long before a large file is written out. This middleware does the rest:

* **it remembers.** What this answer's cards show
  (``harness.conversation_files.page_cards``) is kept in the graph's state
  after each model call and with each page tool's result, so a run that goes on
  after an approval or a question knows it. The result carries it because the
  other calls of the step may be the ones that pause.
* **it finishes.** When the model has no more calls, a page with changes no
  version has is presented (``harness.tools.live_pages.ending``). One that
  would not work sends the model back once, with what to fix. The model writes
  its last words before that, so the first change of a page tells it.

The main agent only. A sub-agent's events do not reach the chat.
"""
from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
from typing import Annotated, Any, NotRequired

from langchain.agents.middleware import AgentMiddleware, AgentState, hook_config
from langchain.agents.middleware.types import PrivateStateAttr, ToolCallRequest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langgraph.types import Command

from harness.conversation_files import ConversationFiles
from harness.conversation_files.page_cards import newest
from harness.tools.live_pages import LIVE_PAGE_TOOL_NAMES
from harness.tools.live_pages.ending import finish_pages

#: ``additional_kwargs["lc_source"]`` of the note with what to fix: not the user's words.
PAGE_NOTE_SOURCE = "live_page_check"

#: Added after a write's own sentence, which the chat recognises by its beginning and does not show.
_SHOWN_BY_ITSELF = (
    " This page's card shows the new version by itself when you finish, with or without present_page."
)

_KEY = "live_pages"
#: A tracked sub-agent with one of these has nothing more to write.
_SETTLED = frozenset({"success", "error", "timeout", "cancelled"})


class LivePagesState(AgentState):
    """The agent's state with the newest snapshot of this answer's page cards."""

    # LangGraph takes the last annotation for the reducer.
    live_pages: NotRequired[Annotated[dict[str, Any], PrivateStateAttr, newest]]


def _others_working(state: Mapping[str, Any]) -> bool:
    tasks = (state.get("async_tasks") or {}).values()
    return any(task.get("status") not in _SETTLED for task in tasks)


class LivePagesMiddleware(AgentMiddleware):
    """See the module doc. ``files`` gives the run's files, or None outside a conversation."""

    state_schema = LivePagesState

    def __init__(self, files: Callable[[], ConversationFiles | None]) -> None:
        super().__init__()
        self._files = files
        self._informed: set[str] = set()  # the pages whose first change said so; again after a pause is harmless

    async def abefore_model(self, state: Mapping[str, Any], runtime: Any) -> None:
        """Take over what the run knew before a pause, before the stream shows the next call."""
        files = self._files()
        if files is not None:
            files.page_cards.adopt(state.get(_KEY))

    async def awrap_tool_call(
        self, request: ToolCallRequest, handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        """A page tool's result, saved together with what its card shows now; a changed page's, with what follows."""
        files = self._files()
        if files is None:
            return await handler(request)
        call = request.tool_call
        if call["name"] not in LIVE_PAGE_TOOL_NAMES:
            result = await handler(request)
            folder = files.page_cards.page_of(call["name"], call["args"].get("file_path"))
            if (folder is None or folder in self._informed or not isinstance(result, ToolMessage)
                    or result.status == "error" or not isinstance(result.content, str)):
                return result
            self._informed.add(folder)
            return result.model_copy(update={"content": result.content + _SHOWN_BY_ITSELF})
        files.page_cards.adopt(request.state.get(_KEY))
        result = await handler(request)
        if not isinstance(result, ToolMessage):
            return result
        return Command(update={"messages": [result], _KEY: files.page_cards.snapshot()})

    @hook_config(can_jump_to=["model"])
    async def aafter_model(self, state: Mapping[str, Any], runtime: Any) -> dict[str, Any] | None:
        """Remember the cards the model's calls opened; with no calls, finish the pages."""
        files = self._files()
        reply = next((m for m in reversed(state["messages"]) if isinstance(m, AIMessage)), None)
        if files is None or reply is None:
            return None
        cards = files.page_cards
        cards.adopt(state.get(_KEY))
        if reply.tool_calls:
            # The stream has sent these. Noted again for the run that went on
            # after an approval of this very call, before anything was saved.
            for call in reply.tool_calls:
                cards.change(call["name"], call["args"].get("file_path"))
            return {_KEY: cards.snapshot()}
        note = await finish_pages(files, runtime.stream_writer, others_working=_others_working(state))
        update: dict[str, Any] = {_KEY: cards.snapshot()}
        if note is not None:
            update |= {"messages": [HumanMessage(note, additional_kwargs={"lc_source": PAGE_NOTE_SOURCE})],
                       "jump_to": "model"}
        return update


__all__ = ["PAGE_NOTE_SOURCE", "LivePagesMiddleware"]
