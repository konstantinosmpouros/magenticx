"""Background sub-agent task DTOs (plan 41 §14): the shapes the agents service,
the bridge and the UI agree on.

``TaskOut`` and ``OutboxItem`` are written by the agents service (Redis
streams, internal HTTP) and validated here before anything is stored or
forwarded; ``TaskOut`` is also what the bridge serves to the browser from its
``conversation_tasks`` mirror. Field names are snake_case on purpose — they
are the cross-service contract (§14), identical in agents, bridge and UI.

Every free-text field coming from the agents service is clipped rather than
rejected: a too-long description must not turn a status update into a poison
entry that blocks the stream.
"""
from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from schema.base import EffortLevel, UTCDateTime
from schema.agents.commands import CommandInvocation
from schema.conversations.conversations import ConversationSummary
from schema.inference.runs import InferenceRunOut, InferenceRunResumeIn

#: §14.1. The last three are the settled statuses.
AsyncTaskStatus = Literal["pending", "running", "waiting_children", "waiting_parent", "waiting", "success", "error", "cancelled"]
#: The events of the ``tasks:status`` stream (§14.2) and of the conversation channel.
TaskStatusEvent = Literal["TASK_STARTED", "TASK_STATUS", "TASK_SETTLED"]

#: Clip limits for the agents service's free text (characters).
_NAME_MAX = 200
_PATH_MAX = 1000
_DESCRIPTION_MAX = 10_000
_PREVIEW_MAX = 2000
_ERROR_MAX = 2000
_ID_MAX = 200


def _clip(value: Any, limit: int) -> Any:
    """Clip a string to ``limit`` characters; anything else passes unchanged."""
    return value[:limit] if isinstance(value, str) and len(value) > limit else value


class TaskUsage(BaseModel):
    """What a task's runs spent, summed by the agents service.

    ``input_tokens`` / ``output_tokens`` are the §14.1 fields; the others are
    optional (0 when not reported) and let the usage breakdown carry the same
    detail as a run's own groups.
    """
    model_config = ConfigDict(extra="ignore")

    input_tokens: int = Field(0, ge=0)
    output_tokens: int = Field(0, ge=0)
    cached_input_tokens: int = Field(0, ge=0)
    reasoning_tokens: int = Field(0, ge=0)
    calls: int = Field(0, ge=0)
    model_latency_ms: int = Field(0, ge=0)


class TaskOut(BaseModel):
    """One background sub-agent task (§14.1)."""
    model_config = ConfigDict(from_attributes=True, extra="ignore")

    task_id: str = Field(..., min_length=1, max_length=_ID_MAX)
    conversation_id: str = Field(..., min_length=1, max_length=_ID_MAX)
    user_id: str = Field(..., min_length=1, max_length=_ID_MAX)
    parent_task_id: Optional[str] = Field(None, max_length=_ID_MAX)
    root_run_id: Optional[str] = Field(None, max_length=_ID_MAX)
    branch_thread_id: Optional[str] = Field(None, max_length=_ID_MAX)
    spawned_by_message_id: Optional[str] = Field(None, max_length=_ID_MAX)
    depth: int = Field(1, ge=1, le=10)
    name: str = Field(..., min_length=1)
    subagent_path: Optional[str] = None
    description: Optional[str] = None
    model: Optional[str] = None
    status: AsyncTaskStatus
    result_preview: Optional[str] = None
    error: Optional[str] = None
    usage: TaskUsage = Field(default_factory=TaskUsage)
    started_at: Optional[UTCDateTime] = None
    settled_at: Optional[UTCDateTime] = None

    @field_validator("name", mode="before")
    @classmethod
    def _clip_name(cls, value: Any) -> Any:
        return _clip(value, _NAME_MAX)

    @field_validator("subagent_path", mode="before")
    @classmethod
    def _clip_path(cls, value: Any) -> Any:
        return _clip(value, _PATH_MAX)

    @field_validator("model", mode="before")
    @classmethod
    def _clip_model(cls, value: Any) -> Any:
        return _clip(value, _NAME_MAX)

    @field_validator("description", mode="before")
    @classmethod
    def _clip_description(cls, value: Any) -> Any:
        return _clip(value, _DESCRIPTION_MAX)

    @field_validator("result_preview", mode="before")
    @classmethod
    def _clip_preview(cls, value: Any) -> Any:
        return _clip(value, _PREVIEW_MAX)

    @field_validator("error", mode="before")
    @classmethod
    def _clip_error(cls, value: Any) -> Any:
        return _clip(value, _ERROR_MAX)

    @field_validator("usage", mode="before")
    @classmethod
    def _usage_or_empty(cls, value: Any) -> Any:
        return value if isinstance(value, dict) else {}

    @property
    def settled(self) -> bool:
        return self.status in ("success", "error", "cancelled")


class TaskStatusEntry(BaseModel):
    """One ``tasks:status`` stream entry (§14.2): an event and the task as it now is."""
    event: TaskStatusEvent
    task: TaskOut


class TaskActivity(BaseModel):
    """What a running task does now: its latest tool call, or that it writes.

    The arguments only name the action on screen; the agents service has cut
    them short.
    """
    model_config = ConfigDict(extra="ignore")

    kind: Literal["tool", "writing"]
    name: str = Field("", max_length=_NAME_MAX)
    args: dict[str, Any] = Field(default_factory=dict)


class TaskActivityEntry(BaseModel):
    """One ``tasks:status`` stream entry about what a task does, not about its status."""
    event: Literal["TASK_ACTIVITY"]
    task_id: str = Field(..., min_length=1, max_length=_ID_MAX)
    conversation_id: str = Field(..., min_length=1, max_length=_ID_MAX)
    activity: TaskActivity


class TaskNotification(BaseModel):
    """The HumanMessage the agents service built for the orchestrator: a settled
    task's notification, or a message from a task (plan 56)."""
    model_config = ConfigDict(extra="ignore")

    content: list[dict[str, Any]] | str = Field(default_factory=list)
    additional_kwargs: dict[str, Any] = Field(default_factory=dict)


class OutboxItem(BaseModel):
    """One ``tasks:outbox`` entry / ``GET /tasks/unnotified`` item (§14.2).

    The doorbell that wakes the orchestrator: a depth-1 task's whole subtree has
    settled, or (plan 56, ``kind``) the task wrote to it. The durable truth is
    the agents service's ``async_tasks.parent_notified_at`` / ``async_task_messages``.
    """
    model_config = ConfigDict(extra="ignore")

    kind: Literal["settled", "message"] = "settled"
    #: Only (and always) on a message.
    message_id: Optional[str] = Field(None, min_length=1, max_length=_ID_MAX)

    task_id: str = Field(..., min_length=1, max_length=_ID_MAX)
    user_id: str = Field(..., min_length=1, max_length=_ID_MAX)
    conversation_id: str = Field(..., min_length=1, max_length=_ID_MAX)
    branch_thread_id: str = Field(..., min_length=1, max_length=_ID_MAX)
    root_run_id: Optional[str] = Field(None, max_length=_ID_MAX)
    agent_slug: Optional[str] = Field(None, max_length=_NAME_MAX)
    interactive: bool = True
    status: Optional[Literal["success", "error", "cancelled"]] = None
    #: What a task that succeeded reported, in its own words.
    report: Optional[str] = None
    notification: TaskNotification = Field(default_factory=TaskNotification)

    @model_validator(mode="after")
    def _complete(self) -> "OutboxItem":
        if (self.status if self.kind == "settled" else self.message_id) is None:
            raise ValueError("a settled item needs its status, a message its message_id")
        return self

    def notice_text(self) -> Optional[str]:
        """The task's own words for the notice row: its message, or its report
        (None: it failed, was stopped, or an older agents service sent it)."""
        if self.kind == "settled":
            return self.report
        data = self.notification.additional_kwargs.get("lc_data")
        text = data.get("text") if isinstance(data, dict) else None
        return text if isinstance(text, str) else None

    def notification_text(self) -> str:
        """The notification's text, as the notice row's content."""
        content = self.notification.content
        if isinstance(content, str):
            return content
        parts = [
            block["text"]
            for block in content
            if isinstance(block, dict) and block.get("type") == "text" and isinstance(block.get("text"), str)
        ]
        return "\n\n".join(parts)


class TaskResumeIn(InferenceRunResumeIn):
    """``POST /tasks/{user_id}/{task_id}/resume``: an approval decision for a
    ``waiting`` task — the same body as a run's resume (§14.4). ``interruptId``
    is required: a task's pause is answered interrupt by interrupt."""

    @model_validator(mode="after")
    def _require_interrupt_id(self) -> "TaskResumeIn":
        if not self.interruptId:
            raise ValueError("interruptId is required to answer a task's approval.")
        return self


class QueuedMessageOut(BaseModel):
    """One of the conversation's queued composer messages (§3.6, §14.4)."""
    model_config = ConfigDict(extra="ignore")

    #: Stable per message: the composer cancels one by it (``DELETE …/queued-messages/{id}``).
    id: str
    content: Optional[str] = None
    command: Optional[CommandInvocation] = None
    # The reasoning effort picked with it; re-sent with the message (engine/inference/composer_queue.py).
    effort: EffortLevel | None = None
    agent_id: str
    queued_at: UTCDateTime


class QueuedStartResponse(BaseModel):
    """``POST /runs/{user_id}/start`` with ``queue_if_busy`` on a busy
    conversation: 202, the message joins the queue (the whole queue, in order,
    the new one last) and is sent when the run ends — or read by it mid-run."""
    queued: Literal[True] = True
    queued_messages: list[QueuedMessageOut]


# Conversation channel frames (§14.4) — the server side of
# /conversations/{user_id}/{conversation_id}/ws.
class TaskFrame(BaseModel):
    type: Literal["task"] = "task"
    event: TaskStatusEvent
    task: TaskOut


class TaskActivityFrame(BaseModel):
    """What a running task does now, for its card's line. Live only: never stored."""
    type: Literal["task_activity"] = "task_activity"
    task_id: str
    activity: TaskActivity


class RunStartedFrame(BaseModel):
    """A run began in the conversation, whoever started it: a person on any of
    their devices, a wake-up, the queue or a schedule."""
    type: Literal["run_started"] = "run_started"
    run: InferenceRunOut
    # True when the run is the conversation's queued message being sent.
    from_queue: bool = False


class QueueFrame(BaseModel):
    """The composer queue as it now is: every queued message, oldest first (``[]`` when empty)."""
    type: Literal["queue"] = "queue"
    queued_messages: list[QueuedMessageOut] = Field(default_factory=list)


class ConversationsFrame(BaseModel):
    """The agent changed the user's conversations (plan 57): each one as it now is.

    ``run`` is there when it started one: the answer that began in it.
    """
    type: Literal["conversations"] = "conversations"
    conversations: list[ConversationSummary]
    run: Optional[InferenceRunOut] = None


class ConversationRowFrame(BaseModel):
    """A conversation as the person's list should now show it, whoever changed it and wherever."""
    type: Literal["conversation"] = "conversation"
    conversation: ConversationSummary
    # Whether its answer is paused on an approval, so the row asks instead of
    # spinning. None: this change says nothing of it, a screen keeps what it knows.
    waiting: bool | None = None


class ConversationRemovedFrame(BaseModel):
    """A conversation was deleted; those nested under it went with it."""
    type: Literal["conversation_removed"] = "conversation_removed"
    conversation_id: str


def queued_items_from_column(value: Any) -> list[dict[str, Any]]:
    """``conversations.queued_messages`` → its stored items, oldest first.

    A list of dicts; anything else (NULL, or an item that is not a dict) reads
    as empty / is skipped, so a damaged value can never block the queue.
    """
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, dict)]


def queued_message_from_item(item: Any) -> Optional[QueuedMessageOut]:
    """One stored queue item → its wire shape, or None when it is unreadable."""
    if not isinstance(item, dict):
        return None
    try:
        return QueuedMessageOut.model_validate(item)
    except ValueError:
        return None


def queued_messages_from_column(value: Any) -> list[QueuedMessageOut]:
    """``conversations.queued_messages`` → the wire shapes of its readable items."""
    return [m for m in (queued_message_from_item(i) for i in queued_items_from_column(value)) if m is not None]
