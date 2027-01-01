"""Message DTOs: output shape, create input, streaming-placeholder update."""
from typing import List, Literal, Optional
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator
from core.settings import settings
from schema.conversations.attachments import AttachmentIn, AttachmentOut
from schema.base import ContextPart, EffortLevel, Senders, UTCDateTime
from schema.conversations.page_ask import PageAskIn, PageAskOut
from schema.documents.canvas_edit import CanvasEditIn, CanvasEditOut
from schema.agents.commands import CommandInvocation


class MessageCompactionOut(BaseModel):
    """A manual compaction recorded on the answer it follows (plan 34).

    Read from the ``messages.compaction`` JSON, whose keys are snake_case. Only
    these fields leave the bridge: the stored record also keeps the compaction
    it replaced (for undo), which is internal, and never any checkpoint id.
    Token figures are estimates until the next model call reports the truth.
    """
    model_config = ConfigDict(populate_by_name=True)

    trigger: Literal["manual"] = "manual"
    tokensBefore: int = Field(0, validation_alias="tokens_before")
    tokensAfter: int = Field(0, validation_alias="tokens_after")
    freed: int = 0
    window: Optional[int] = None
    summarizedMessages: int = Field(0, validation_alias="summarized_messages")
    keptMessages: int = Field(0, validation_alias="kept_messages")
    summary: str = ""
    model: Optional[str] = None
    inputTokens: int = Field(0, validation_alias="input_tokens")
    cachedInputTokens: int = Field(0, validation_alias="cached_input_tokens")
    outputTokens: int = Field(0, validation_alias="output_tokens")
    latencyMs: int = Field(0, validation_alias="latency_ms")
    compactedAt: UTCDateTime = Field(..., validation_alias="compacted_at")
    undoneAt: Optional[UTCDateTime] = Field(None, validation_alias="undone_at")


class TaskNoticeOut(BaseModel):
    """``MessageOut.task_notice`` (plan 41 §14.4): what the UI's compact
    notice row for a background task shows.

    ``status`` is how the task ended — or ``running`` when it did not: it only
    wrote to the orchestrator (plan 56). ``text`` is that message, or the
    report of a task that succeeded.

    The stored record also keeps the notification's ``agent_kwargs`` for the
    agents service; only these keys ever leave the bridge.
    """
    model_config = ConfigDict(extra="ignore")

    task_id: str
    name: str
    status: str
    duration_ms: Optional[int] = None
    text: Optional[str] = None
    #: A conversation the agent started that finished (plan 57), not a task.
    conversation_id: Optional[str] = None


class MessageOut(BaseModel):
    """Schema to expose all the info for a Message"""
    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

    id: str
    parentMessageId: Optional[str] = Field(None, validation_alias="parent_message_id")
    content: Optional[str] = None
    sender: Senders
    liked: Optional[bool] = Field(None, validation_alias="liked")
    agentId: Optional[str] = Field(None, validation_alias="agent_id")
    agentName: Optional[str] = Field(None, validation_alias="agent_name")
    created_at: UTCDateTime = Field(..., validation_alias="created_at")
    updated_at: UTCDateTime = Field(..., validation_alias="updated_at")
    attachments: List[AttachmentOut] = Field(default_factory=list)
    thinking: Optional[List[str]] = Field(None, validation_alias="reasoning_steps")
    thinkingTime: Optional[int] = Field(None, validation_alias="reasoning_time_seconds")
    inputTokens: Optional[int] = Field(None, validation_alias="input_tokens")
    outputTokens: Optional[int] = Field(None, validation_alias="output_tokens")
    cachedInputTokens: Optional[int] = Field(None, validation_alias="cached_input_tokens")
    reasoningTokens: Optional[int] = Field(None, validation_alias="reasoning_tokens")
    modelLatencyMs: Optional[int] = Field(None, validation_alias="model_latency_ms")
    contextTokens: Optional[int] = Field(None, validation_alias="context_tokens")
    # What filled contextTokens, by part (adding up to it); null on older answers.
    contextBreakdown: Optional[list[ContextPart]] = Field(None, validation_alias="context_breakdown")
    contextWindow: Optional[int] = Field(None, validation_alias="context_window")
    compactionPercent: Optional[float] = Field(None, validation_alias="compaction_percent")
    modelName: Optional[str] = Field(None, validation_alias="model_name")
    # Inference metrics (plan 41), null on answers that spent nothing or predate
    # them: cost in micro-USD of the priced calls (a lower bound while
    # unpricedCalls > 0), calls cut off at the output limit, time from the run's
    # start to the first text, and over the calls that streamed: time to first
    # token (summed), how many, and the time and output tokens after it —
    # tokens/s = genOutputTokens / genMs * 1000.
    costMicros: int | None = Field(None, validation_alias="cost_micros")
    unpricedCalls: int | None = Field(None, validation_alias="unpriced_calls")
    truncatedCalls: int | None = Field(None, validation_alias="truncated_calls")
    firstTokenMs: int | None = Field(None, validation_alias="first_token_ms")
    ttftMs: int | None = Field(None, validation_alias="ttft_ms")
    ttftCalls: int | None = Field(None, validation_alias="ttft_calls")
    genMs: int | None = Field(None, validation_alias="gen_ms")
    genOutputTokens: int | None = Field(None, validation_alias="gen_output_tokens")
    error: Optional[bool] = Field(None, validation_alias="is_error")
    errorMessage: Optional[str] = Field(None, validation_alias="error_message")
    # Final run lifecycle status of an assistant message (completed/cancelled/
    # failed) — the client's Done sentinel renders its flavor from this.
    streamingStatus: Optional[str] = Field(None, validation_alias="streaming_status")
    # When the answer's run started and finished (the ``streaming_*`` columns),
    # null on rows that never ran (user messages, answers that predate them).
    # The chat's "Worked for ..." row measures the run from these; the event
    # log's own timestamps are only its fallback.
    startedAt: Optional[UTCDateTime] = Field(None, validation_alias="streaming_started_at")
    completedAt: Optional[UTCDateTime] = Field(None, validation_alias="streaming_completed_at")
    rawEvents: List[dict] = Field(default_factory=list, validation_alias="raw_events")
    # "Where we left off", written after this message: null when none is, "" when the user closed it.
    recap: str | None = None
    compaction: Optional[MessageCompactionOut] = None
    # The slash command this user message ran (plan 35), e.g. {"name": "explain"};
    # the bubble shows it as a chip in front of the content.
    command: Optional[CommandInvocation] = None
    # The reasoning effort the user picked for this turn ("minimal" … "xhigh"),
    # null when they left the model's default. User messages only. A plain str,
    # not the literal: a stored value must never fail a conversation load.
    effort: str | None = None
    # The canvas passage this user message asks the agent to change (plan 44
    # 4.3), null on every other message. An unreadable stored value is null,
    # never a failed conversation load (``_canvas_edit_or_none``).
    canvasEdit: Optional[CanvasEditOut] = Field(None, validation_alias="canvas_edit")
    # Which live page, and what of it, this user message is about (the page's
    # ask bar); null on every other message, and when unreadable.
    pageAsk: Optional[PageAskOut] = Field(None, validation_alias="page_ask")
    # A background-task notification row (plan 41): ``kind`` is
    # "task_notification" (sender stays "user" — it is the orchestrator's
    # input), rendered as a compact notice, never as the user's words. Both
    # null on every ordinary message. snake_case: the §14.4 contract.
    # "interjection" (steering): a message the user sent while a run worked,
    # under the answer that read it. Not in a conversation's message list (the
    # branch tree leaves it out); typed so a row loaded on its own still reads.
    kind: Optional[Literal["task_notification", "interjection"]] = None
    task_notice: Optional[TaskNoticeOut] = None

    @field_validator("task_notice", mode="before")
    @classmethod
    def _notice_or_none(cls, v):
        # An unreadable stored notice must not fail the whole conversation.
        if isinstance(v, TaskNoticeOut):
            return v
        if not isinstance(v, dict) or not v:
            return None
        try:
            return TaskNoticeOut.model_validate(v)
        except ValidationError:
            return None

    @field_validator("canvasEdit", mode="before")
    @classmethod
    def _canvas_edit_or_none(cls, v):
        # Same stance as the task notice: a stored value that no longer fits
        # the shape is dropped, not allowed to fail the whole conversation.
        if isinstance(v, CanvasEditOut):
            return v
        if not isinstance(v, dict) or not v:
            return None
        try:
            return CanvasEditOut.model_validate(v)
        except ValidationError:
            return None

    @field_validator("pageAsk", mode="before")
    @classmethod
    def _page_ask_or_none(cls, v):
        # The same stance again.
        if isinstance(v, PageAskOut):
            return v
        if not isinstance(v, dict) or not v:
            return None
        try:
            return PageAskOut.model_validate(v)
        except ValidationError:
            return None

    @field_validator("rawEvents", mode="before")
    @classmethod
    def _coerce_raw_events(cls, v):
        return v if v is not None else []


class MessageIn(BaseModel):
    """
    Create a message (user/agent) with optional attachments.
    Either content or attachments must be provided — or a slash command, which
    may run with no text at all (``/summarize``).
    """
    parentMessageId: Optional[str] = None
    sender: Senders
    content: Optional[str] = None
    attachments: List[AttachmentIn] = Field(default_factory=list)
    # A slash command (plan 35): its argument is ``content``. User messages only.
    command: Optional[CommandInvocation] = None
    # How hard a reasoning model thinks on this turn. User messages only; None
    # leaves the model's default. Rides the run context (engine/inference/effort.py).
    effort: EffortLevel | None = None
    # Ask agent on a canvas selection (plan 44 4.3): the passage, its document
    # and the instruction. User messages only; ``content`` is the instruction
    # as the bubble shows it. Checked against the conversation's documents
    # before anything commits (engine/documents/canvas_edit.py).
    canvasEdit: Optional[CanvasEditIn] = None
    # The ask bar of a live page: the version on screen and what was picked in
    # it. User messages only; ``content`` is the user's words alone. Checked
    # against the stored version (engine/conversations/live_pages/ask.py).
    pageAsk: Optional[PageAskIn] = None

    # Optional metadata (your schema already supports on MessageTable)
    thinking: Optional[List[str]] = None
    thinkingTime: Optional[int] = None
    error: Optional[bool] = None
    errorMessage: Optional[str] = None
    rawEvents: List[dict] = Field(default_factory=list)

    @model_validator(mode="after")
    def _require_content_or_attachment(self):
        # Allow empty AI placeholders so the UI can allocate an id before streaming.
        if self.command is not None and self.sender != "user":
            raise ValueError("Only a user message can run a command.")
        if self.effort is not None and self.sender != "user":
            raise ValueError("Only a user message can set a reasoning effort.")
        if self.canvasEdit is not None and self.sender != "user":
            raise ValueError("Only a user message can ask for a canvas edit.")
        if self.canvasEdit is not None and self.command is not None:
            raise ValueError("A canvas edit cannot also run a command.")
        if self.pageAsk is not None and self.sender != "user":
            raise ValueError("Only a user message can be about a live page.")
        if self.pageAsk is not None and (self.canvasEdit is not None or self.command is not None):
            raise ValueError("A message about a live page cannot also run a command or edit a document.")
        if self.sender == "ai" and not self.content and not self.attachments:
            return self
        if not self.content and not self.attachments and self.command is None:
            raise ValueError("Either 'content' or at least one attachment is required.")
        if len(self.attachments) > settings.attachments.max_per_message:
            raise ValueError(f"No more than {settings.attachments.max_per_message} attachments are allowed per message.")
        total_bytes = sum(item.size or 0 for item in self.attachments)
        if total_bytes > settings.attachments.max_total_bytes:
            raise ValueError(
                f"Total attachment payload exceeds the {settings.attachments.max_total_bytes // (1024 * 1024)} MB limit."
            )
        return self


class MessageUpdate(BaseModel):
    """
    Update an existing message (used for streaming AI placeholders).
    Content is required because this call finalises a previously empty message.
    """
    content: Optional[str] = None
    thinking: Optional[List[str]] = None
    thinkingTime: Optional[int] = None
    error: Optional[bool] = None
    errorMessage: Optional[str] = None
    rawEvents: List[dict] = Field(default_factory=list)

    @model_validator(mode="after")
    def _require_content(self):
        if self.content is None:
            raise ValueError("Message content is required to update the message.")
        return self
