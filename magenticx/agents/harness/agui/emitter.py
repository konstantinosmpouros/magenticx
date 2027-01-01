"""AG-UI events as JSON-ready dicts, and their SSE encoding.

Every method returns one event (``dict``; ``thought`` returns its three);
:func:`encode` turns one into its SSE frame, and :func:`send` writes events to a
LangGraph stream writer (:func:`is_agui_events` recognises events a node wrote
there unencoded). Events stay dicts until the edge.
"""

import json
import time
from collections.abc import Callable, Sequence
from typing import Any

from ag_ui.core import (
    BaseEvent,
    CustomEvent,
    EventType,
    RunStartedEvent,
    TextMessageChunkEvent,
    TextMessageContentEvent,
    TextMessageEndEvent,
    TextMessageStartEvent,
    ThinkingEndEvent,
    ThinkingStartEvent,
    ThinkingTextMessageContentEvent,
    ThinkingTextMessageEndEvent,
    ThinkingTextMessageStartEvent,
    ToolCallArgsEvent,
    ToolCallEndEvent,
    ToolCallResultEvent,
    ToolCallStartEvent,
)
from pydantic import BaseModel

from harness.agui.events import (
    CHECKPOINT_COMMITTED_EVENT_TYPE,
    CONTEXT_COMPACTION_EVENT_TYPE,
    HITL_INTERRUPT_EVENT_TYPE,
    PLAN_SNAPSHOT_EVENT_TYPE,
    PRESENT_ARTIFACT_EVENT_TYPE,
    RENDER_CHART_EVENT_TYPE,
    SOURCES_EVENT_TYPE,
    TASK_LAUNCHED_EVENT_TYPE,
    TASK_MESSAGE_EVENT_TYPE,
    TASK_SETTLED_INLINE_EVENT_TYPE,
    TOKEN_USAGE_EVENT_TYPE,
    TOOL_DRAFT_EVENT_TYPE,
    TOOL_DRAFT_MAX_CHARS,
    TOOL_OUTPUT_DELTA_EVENT_TYPE,
    TOOL_USAGE_EVENT_TYPE,
    USER_INTERJECTION_EVENT_TYPE,
    CheckpointCommittedEvent,
    ContextCompactionEvent,
    HITLInterruptEvent,
    PlanItem,
    PlanSnapshot,
    PresentArtifactEvent,
    RenderChartEvent,
    SourcesEvent,
    TaskLaunchedEvent,
    TaskMessageEvent,
    TaskSettledInlineEvent,
    TokenUsageEvent,
    ToolDraftEvent,
    ToolOutputDeltaEvent,
    ToolUsageEvent,
    UserInterjectionEvent,
)
from harness.agui.previews import image_previews, shrink_image_blocks

#: One AG-UI event, ready for ``json.dumps``.
Event = dict[str, Any]

#: The call metrics ``UsageMetricsMiddleware`` / ``UsageMetricsCallback`` stamp
#: that a ``TOKEN_USAGE`` event carries beside the token counts.
_TOKEN_USAGE_METRICS = (
    "model", "latency_ms", "context_window", "context_tokens", "context_breakdown", "context_percent",
    "compaction_percent", "finish_reason", "truncated", "ttft_ms",
)


def encode(event: Event) -> bytes:
    """The SSE frame of one event."""
    return f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode()


#: Every AG-UI event type, to tell an emitter event from any other dict.
_EVENT_TYPES = {event_type.value for event_type in EventType}


def is_agui_events(value: Any) -> bool:
    """Whether ``value`` is an emitter event, or a non-empty list of them (a thought is three).

    A LangGraph node in ``custom`` stream mode may write emitter output to its
    stream writer as is; the agent's stream loop encodes it instead of handing
    it to the normalizer, which would take a dict for an ``updates`` payload
    and drop it.
    """
    events = value if isinstance(value, list) and value else [value]
    return all(isinstance(event, dict) and event.get("type") in _EVENT_TYPES for event in events)


def send(writer: Callable[[bytes], Any], events: Event | Sequence[Event]) -> None:
    """Write an event, or several in order, to a LangGraph stream writer as SSE frames.

    The ``custom`` stream mode forwards what a node writes verbatim, so a
    LangGraph agent's or workflow node's events reach the client exactly as a
    deep agent's normalized ones do.
    """
    for event in [events] if isinstance(events, dict) else events:
        writer(encode(event))


def _now_ms() -> int:
    return int(time.time() * 1000)


class AGUIEmitter:
    """Builds AG-UI events. Stateless; every event carries the actor's ``namespace``.

    A subclass that needs every event of a stream to carry the same context
    overrides :meth:`_extra_fields` (the workflow engine stamps its run
    envelope this way, ``harness/workflows/events.py``).
    """

    def event(self, event: BaseEvent, namespace: str | None = None) -> Event:
        """An ag_ui event as the wire dict (camelCase, no nulls), stamped and namespaced."""
        if event.timestamp is None:
            event.timestamp = _now_ms()
        return {
            **event.model_dump(mode="json", by_alias=True, exclude_none=True),
            "namespace": namespace,
            **self._extra_fields(),
        }

    def _extra_fields(self) -> dict[str, Any]:
        """Fields stamped onto every event beside ``namespace``: none here."""
        return {}

    def custom(self, name: str, value: BaseModel | dict[str, Any], namespace: str | None = None, **dump: Any) -> Event:
        """A CUSTOM event; ``dump`` goes to the value model's ``model_dump``."""
        if isinstance(value, BaseModel):
            value = value.model_dump(**dump)
        return self.event(CustomEvent(type=EventType.CUSTOM, name=name, value=value), namespace)

    # ---- run, thinking, text -------------------------------------------------
    def run_start(self, thread_id: str, run_id: str, namespace: str | None = None) -> Event:
        return self.event(RunStartedEvent(type=EventType.RUN_STARTED, thread_id=thread_id, run_id=run_id), namespace)

    def thinking_start(self, namespace: str | None = None) -> Event:
        return self.event(ThinkingStartEvent(type=EventType.THINKING_START), namespace)

    def thinking_end(self, namespace: str | None = None) -> Event:
        return self.event(ThinkingEndEvent(type=EventType.THINKING_END), namespace)

    def thought(self, content: str, namespace: str | None = None) -> list[Event]:
        """One complete thought: its thinking text message start, content and end."""
        return [
            self.event(ThinkingTextMessageStartEvent(type=EventType.THINKING_TEXT_MESSAGE_START), namespace),
            self.event(ThinkingTextMessageContentEvent(type=EventType.THINKING_TEXT_MESSAGE_CONTENT, delta=content), namespace),
            self.event(ThinkingTextMessageEndEvent(type=EventType.THINKING_TEXT_MESSAGE_END), namespace),
        ]

    def thought_start(self, namespace: str | None = None) -> Event:
        """A thought begins; its text follows as :meth:`thought_delta` pieces."""
        return self.event(ThinkingTextMessageStartEvent(type=EventType.THINKING_TEXT_MESSAGE_START), namespace)

    def thought_delta(self, delta: str, namespace: str | None = None) -> Event:
        """One streamed piece of the open thought's text."""
        return self.event(ThinkingTextMessageContentEvent(type=EventType.THINKING_TEXT_MESSAGE_CONTENT, delta=delta), namespace)

    def thought_end(self, namespace: str | None = None) -> Event:
        """The open thought is complete."""
        return self.event(ThinkingTextMessageEndEvent(type=EventType.THINKING_TEXT_MESSAGE_END), namespace)

    def response_start(self, message_id: str, namespace: str | None = None) -> Event:
        return self.event(TextMessageStartEvent(type=EventType.TEXT_MESSAGE_START, message_id=message_id), namespace)

    def response_chunk(self, message_id: str, delta: str, namespace: str | None = None) -> Event:
        return self.event(TextMessageChunkEvent(type=EventType.TEXT_MESSAGE_CHUNK, message_id=message_id, delta=delta), namespace)

    def response_content(self, message_id: str, delta: str, namespace: str | None = None) -> Event:
        return self.event(TextMessageContentEvent(type=EventType.TEXT_MESSAGE_CONTENT, message_id=message_id, delta=delta), namespace)

    def response_end(self, message_id: str, namespace: str | None = None) -> Event:
        return self.event(TextMessageEndEvent(type=EventType.TEXT_MESSAGE_END, message_id=message_id), namespace)

    # ---- tool calls ------------------------------------------------------------
    def tool_call_start(self, tool_call_id: str, name: str, namespace: str | None = None) -> Event:
        return self.event(
            ToolCallStartEvent(type=EventType.TOOL_CALL_START, tool_call_id=tool_call_id, tool_call_name=name), namespace,
        )

    def tool_call_args(self, tool_call_id: str, args: dict | str | None = None, namespace: str | None = None) -> Event:
        """A call's whole arguments in one delta: the args object as JSON (a string as it is).

        The deltas of one call concatenate into its arguments' JSON document,
        so a call whose arguments were not streamed sends them all here.
        """
        delta = args if isinstance(args, str) else json.dumps(args or {}, ensure_ascii=False)
        return self.tool_call_args_delta(tool_call_id, delta, namespace)

    def tool_call_args_delta(self, tool_call_id: str, delta: str, namespace: str | None = None) -> Event:
        """One streamed fragment of a call's arguments JSON, as the model wrote it."""
        return self.event(ToolCallArgsEvent(type=EventType.TOOL_CALL_ARGS, tool_call_id=tool_call_id, delta=delta), namespace)

    def tool_call_result(
        self, tool_call_id: str, output: str | dict, *, thread_id: str | None = None, namespace: str | None = None,
        error: bool = False, artifact: Any = None,
    ) -> Event:
        """The result; ``error`` rides as an extra field (the UI shows a failed step).

        Images are shrunk to a thumbnail for the stream only: ``output`` is the
        model's and is not touched (``harness/agui/previews.py``). The images an
        MCP tool returned sit in its ``artifact``, not its text: their
        thumbnails ride as an extra ``images`` field, so the text keeps its own
        view and the card adds the pictures as tiles.
        """
        images = image_previews(artifact)
        content = output if isinstance(output, str) else json.dumps(output, ensure_ascii=False)
        return self.event(ToolCallResultEvent(
            type=EventType.TOOL_CALL_RESULT,
            tool_call_id=tool_call_id,
            message_id=thread_id or tool_call_id,
            content=shrink_image_blocks(content),
            **({"error": True} if error else {}),
            **({"images": images} if images else {}),
        ), namespace)

    def tool_call_end(self, tool_call_id: str, namespace: str | None = None) -> Event:
        return self.event(ToolCallEndEvent(type=EventType.TOOL_CALL_END, tool_call_id=tool_call_id), namespace)

    # ---- custom events -------------------------------------------------------------
    def plan_snapshot(self, items: Sequence[PlanItem | dict[str, Any]], *, metadata: dict[str, Any] | None = None,
                      namespace: str | None = None) -> Event:
        return self.custom(PLAN_SNAPSHOT_EVENT_TYPE, PlanSnapshot(items=list(items), updated_at=_now_ms(), metadata=metadata), namespace)

    def hitl_interrupt(self, thread_id: str, interrupt: Any, metadata: dict[str, Any] | None = None,
                       namespace: str | None = None) -> Event:
        payload = HITLInterruptEvent(thread_id=thread_id, interrupt=interrupt, metadata=metadata or {})
        return self.custom(HITL_INTERRUPT_EVENT_TYPE, payload, namespace)

    def task_launched(self, *, task_id: str, name: str, description: str, action: str = "start",
                      namespace: str | None = None) -> Event:
        """A background task started (or updated). A start keeps the three-field shape."""
        payload = TaskLaunchedEvent(task_id=task_id, name=name, description=description, action=action)
        value = payload.model_dump(exclude_defaults=True) | {"name": name, "description": description}
        return self.custom(TASK_LAUNCHED_EVENT_TYPE, value, namespace)

    def task_settled_inline(self, *, task_id: str, name: str, status: str, text: str | None = None,
                            namespace: str | None = None) -> Event:
        """A task's result was pulled into this busy run."""
        payload = TaskSettledInlineEvent(task_id=task_id, name=name, status=status, text=text)
        return self.custom(TASK_SETTLED_INLINE_EVENT_TYPE, payload.model_dump(exclude_none=True), namespace)

    def task_message(self, value: dict[str, Any], *, namespace: str | None = None) -> Event:
        """A message from an agent one step away entered this run."""
        return self.custom(TASK_MESSAGE_EVENT_TYPE, TaskMessageEvent.model_validate(value), namespace)

    def user_interjection(self, *, text: str, queued_at: str | None = None, namespace: str | None = None) -> Event:
        """The user's message was read by this run at a step boundary (steering)."""
        return self.custom(
            USER_INTERJECTION_EVENT_TYPE, UserInterjectionEvent(text=text, queued_at=queued_at), namespace,
            exclude_none=True,
        )

    def token_usage(self, usage_metadata: dict[str, Any], *, message_id: str | None = None, metrics: dict[str, Any] | None = None,
                    purpose: str | None = None, namespace: str | None = None) -> Event:
        """One model call's token usage, plus its metrics; ``purpose="compaction"`` marks a summary call."""
        metrics = metrics or {}
        payload = TokenUsageEvent(
            input_tokens=usage_metadata.get("input_tokens"),
            output_tokens=usage_metadata.get("output_tokens"),
            total_tokens=usage_metadata.get("total_tokens"),
            input_token_details=usage_metadata.get("input_token_details"),
            output_token_details=usage_metadata.get("output_token_details"),
            message_id=message_id,
            purpose="compaction" if purpose == "compaction" else None,
            **{name: metrics.get(name) for name in _TOKEN_USAGE_METRICS},
        )
        return self.custom(TOKEN_USAGE_EVENT_TYPE, payload, namespace, exclude_none=True)

    def tool_usage(self, *, tool_call_id: str, tool_name: str, duration_ms: int, status: str, output_chars: int,
                   mcp_key: str | None = None, namespace: str | None = None) -> Event:
        """One settled tool call's metrics (never its arguments or output)."""
        payload = ToolUsageEvent(
            tool_call_id=tool_call_id, tool_name=str(tool_name)[:200], duration_ms=duration_ms,
            status="error" if status == "error" else "ok", output_chars=output_chars, mcp_key=mcp_key,
        )
        return self.custom(TOOL_USAGE_EVENT_TYPE, payload, namespace, exclude_none=True)

    def tool_output_delta(self, *, tool_call_id: str, stream: str, text: str, namespace: str | None = None) -> Event:
        """A piece of a running call's output (live only; the result replaces it)."""
        payload = ToolOutputDeltaEvent(tool_call_id=tool_call_id, stream=stream, text=text)
        return self.custom(TOOL_OUTPUT_DELTA_EVENT_TYPE, payload, namespace, by_alias=True)

    def tool_draft(self, *, tool_call_id: str, tool: str, text: str, done: bool = False, namespace: str | None = None) -> Event:
        """A call of a tool without a card, as far as it is written (live only; its own event follows)."""
        payload = ToolDraftEvent(
            tool_call_id=tool_call_id, tool=tool, text=text[:TOOL_DRAFT_MAX_CHARS], done=True if done else None,
        )
        return self.custom(TOOL_DRAFT_EVENT_TYPE, payload, namespace, by_alias=True, exclude_none=True)

    def sources(self, *, tool_call_id: str, sources: Sequence[Any], namespace: str | None = None) -> Event:
        """The citable pages one tool call returned (plan 42). ``sources`` are
        validated again here, so a malformed stamp raises ``ValidationError``."""
        payload = SourcesEvent(tool_call_id=tool_call_id, sources=list(sources))
        return self.custom(SOURCES_EVENT_TYPE, payload, namespace)

    def context_compaction(self, phase: str, *, details: dict[str, Any] | None = None, namespace: str | None = None) -> Event:
        """An automatic compaction's start, or its result (``details``)."""
        return self.custom(CONTEXT_COMPACTION_EVENT_TYPE, ContextCompactionEvent(phase=phase, **(details or {})), namespace,
                           exclude_none=True)

    def present_artifact(self, *, artifact_id: str, path: str, filename: str, title: str, summary: str | None = None,
                         mime: str | None = None, namespace: str | None = None) -> Event:
        """The card of a file the orchestrator presented (metadata only: the
        bridge fetches the bytes by ``path`` at finalize)."""
        payload = PresentArtifactEvent(
            artifact_id=artifact_id, path=path, filename=filename, title=title, summary=summary, mime=mime,
        )
        return self.custom(PRESENT_ARTIFACT_EVENT_TYPE, payload, namespace)

    def render_chart(self, *, chart_id: str, type: str, title: str, x_key: str, series: list, data: list,
                     subtitle: str | None = None, stacked: bool = False, horizontal: bool = False, show_values: bool = False,
                     namespace: str | None = None) -> Event:
        """A chart the orchestrator drew, whole (a chart has no bytes on disk to fetch later)."""
        payload = RenderChartEvent(
            chart_id=chart_id, type=type, title=title, subtitle=subtitle, x_key=x_key, series=series, data=data,
            stacked=stacked, horizontal=horizontal, show_values=show_values,
        )
        return self.custom(RENDER_CHART_EVENT_TYPE, payload, namespace)

    def checkpoint_committed(self, *, thread_id: str, checkpoint_id: str | None) -> Event:
        """The durable checkpoint head this run produced (terminal marker)."""
        return self.custom(CHECKPOINT_COMMITTED_EVENT_TYPE, CheckpointCommittedEvent(thread_id=thread_id, checkpoint_id=checkpoint_id))
