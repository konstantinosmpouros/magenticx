"""The workflow an agent builds while it talks: its limits, its state and its end.

The tools (``harness.tools.workflow_builder``) do the work. This middleware does
what no single tool can:

* **it remembers.** Where the build stands is kept in the graph's state with
  each tool's result, so a run that goes on after an approval or a question, in
  another process too, goes on with the same build and the same card.
* **it hands over the user's yes.** What a call was approved with is pinned in the
  state (``harness.tools.approval_policy``) and given to that call alone, in
  :data:`~harness.tools.workflow_builder.approval.APPROVED`. A tool that gets none
  does nothing that needs one.
* **it sees the user's no.** A declined tool never runs, so its result is read here.
* **it limits.** Past ``MAX_CALLS`` the build ends as it is, and every further
  call but an approved one is refused: no other bound holds an ordinary agent's run.
* **it finishes.** When the model has no more calls and the build is still open,
  it ends. One with errors, or never asked about, sends the model back once.

The main agent only: a background task never builds.
"""
from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping, Sequence
from typing import Annotated, Any, NotRequired

import psycopg
from langchain.agents.middleware import AgentMiddleware, AgentState, hook_config
from langchain.agents.middleware.types import PrivateStateAttr, ToolCallRequest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langgraph.types import Command

from harness.conversation_files.page_cards import newest
from harness.tools.approval_policy import ITEMS_KEY
from harness.tools.ask_user import ASK_USER_TOOL_NAME
from harness.tools.workflow_builder.approval import APPROVED, begin_if_needed
from harness.tools.workflow_builder.names import ASKING_TOOL_NAMES, FINISH_TOOL_NAME, WORKFLOW_TOOL_NAMES
from harness.tools.workflow_builder.session import MAX_CALLS, STATE_KEY, EditedMeanwhile, WorkflowBuilds

#: ``additional_kwargs["lc_source"]`` of the note with what to fix: not the user's words.
WORKFLOW_NOTE_SOURCE = "workflow_check"

_AT_LIMIT = "No more workflow calls in this answer. Reply to the user now; they can ask you to go on."


def _user_answered(messages: Sequence[Any]) -> bool:
    """Whether the user answered questions since their own last message."""
    for message in reversed(messages):
        if isinstance(message, HumanMessage) and not message.additional_kwargs.get("lc_source"):
            return False
        if isinstance(message, ToolMessage) and message.name == ASK_USER_TOOL_NAME and message.status != "error":
            return True
    return False


def _approval_of(call_id: str | None, state: Mapping[str, Any]) -> dict[str, Any] | None:
    """What the user was asked about this call with, or None when they were not."""
    return (state.get(ITEMS_KEY) or {}).get(call_id)


class WorkflowBuildsState(AgentState):
    """The agent's state with the newest snapshot of this answer's builds."""

    # LangGraph takes the last annotation for the reducer.
    workflow_builds: NotRequired[Annotated[dict[str, Any], PrivateStateAttr, newest]]


class WorkflowBuildsMiddleware(AgentMiddleware):
    """See the module doc. ``builds`` is None where the run may not build."""

    state_schema = WorkflowBuildsState

    def __init__(self, builds: WorkflowBuilds | None) -> None:
        super().__init__()
        self._builds = builds

    async def awrap_tool_call(
        self, request: ToolCallRequest, handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        """A workflow tool's result, saved together with where the build stands now."""
        builds, call = self._builds, request.tool_call
        if builds is None or (call["name"] not in WORKFLOW_TOOL_NAMES and call["name"] != ASK_USER_TOOL_NAME):
            return await handler(request)
        builds.adopt(request.state.get(STATE_KEY))
        builds.writer = request.runtime.stream_writer
        if call["name"] == ASK_USER_TOOL_NAME:
            result = await handler(request)  # pauses here until the user answers
            if builds.open:
                builds.emit_build("planning", "Got your answers.")
            return result
        builds.asked = _user_answered(request.state.get("messages") or [])
        builds.build.calls += 1
        approved = _approval_of(call["id"], request.state)
        if approved is not None:
            builds.build.answered = call["id"]
        refused = None
        if approved is None and builds.build.calls > MAX_CALLS:
            refused = await builds.stop() if builds.open else _AT_LIMIT
        token = APPROVED.set(approved)
        try:
            result = (await handler(request) if refused is None
                      else ToolMessage(refused, tool_call_id=call["id"], name=call["name"], status="error"))
        finally:
            APPROVED.reset(token)
        if not isinstance(result, ToolMessage):
            return result
        return Command(update={"messages": [result], STATE_KEY: builds.snapshot()})

    async def abefore_model(self, state: Mapping[str, Any], runtime: Any) -> dict[str, Any] | None:
        """Show on the card that the user declined what they were asked."""
        builds = self._builds
        if builds is None:
            return None
        declined = []
        for message in reversed(state["messages"]):
            if not isinstance(message, ToolMessage):
                break
            if message.name in ASKING_TOOL_NAMES and _approval_of(message.tool_call_id, state) is not None:
                declined.append(message)
        if not declined:
            return None
        builds.adopt(state.get(STATE_KEY))
        builds.writer = runtime.stream_writer
        declined = [message for message in declined if message.tool_call_id != builds.build.answered]
        if not declined or not begin_if_needed(builds):
            return None
        builds.build.answered = declined[0].tool_call_id
        if declined[0].name == FINISH_TOOL_NAME:
            try:
                await builds.unsaved("declined", "You did not approve it. Nothing was saved.")
            except (psycopg.Error, EditedMeanwhile):
                builds.build.approval = "declined"  # the answer goes on; only the card's details are missing
        else:
            builds.emit_build("building", "You did not allow the test.")
        return {STATE_KEY: builds.snapshot()}

    @hook_config(can_jump_to=["model"])
    async def aafter_model(self, state: Mapping[str, Any], runtime: Any) -> dict[str, Any] | None:
        """Show that the user is being asked; with no more calls, end the open build."""
        builds = self._builds
        reply = next((m for m in reversed(state["messages"]) if isinstance(m, AIMessage)), None)
        if builds is None or reply is None:
            return None
        builds.adopt(state.get(STATE_KEY))
        builds.writer = runtime.stream_writer
        if not builds.open:
            return None
        if reply.tool_calls:
            # Here and not around the question, which runs again with the user's answer.
            if any(call["name"] == ASK_USER_TOOL_NAME for call in reply.tool_calls):
                builds.emit_build("asking", "Asking you a few questions.")
            return None
        note = await builds.end()
        update: dict[str, Any] = {STATE_KEY: builds.snapshot()}
        if note is not None:
            update |= {"messages": [HumanMessage(note, additional_kwargs={"lc_source": WORKFLOW_NOTE_SOURCE})],
                       "jump_to": "model"}
        return update


__all__ = ["WORKFLOW_NOTE_SOURCE", "WorkflowBuildsMiddleware"]
