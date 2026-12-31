"""Inference-run DTOs: start payload/response, run view, HITL resume."""
from typing import Any, List, Literal, Optional
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from core.settings import settings
from schema.base import ClientLocale, ClientTimeZone, ContextPart, EffortLevel, UTCDateTime
from schema.conversations.conversations import ConversationDetail, ConversationSummary
from schema.conversations.messages import MessageIn, MessageOut


class NestedIn(BaseModel):
    """Where a nested conversation (``/btw``) is opened: the last message on screen of the conversation it is typed in.

    That message may be an answer still being written.
    """
    conversationId: str = Field(min_length=1, max_length=64)
    messageId: str = Field(min_length=1, max_length=64)


class InferenceStartPayload(BaseModel):
    """Backend-owned inference start request for new/send/edit/retry flows."""
    mode: Literal["new", "send", "edit", "retry", "shared_continue"]
    agentId: Optional[str] = None
    isPrivate: bool = False
    title: Optional[str] = None
    sharedConversationToken: Optional[str] = None
    conversationId: Optional[str] = None
    parentMessageId: Optional[str] = None
    targetMessageId: Optional[str] = None
    messagePath: list[str] | None = None
    message: Optional[MessageIn] = None
    # `new` only: open the conversation nested under another one (`/btw`). It is
    # private when that one is, whatever `isPrivate` says.
    nestedIn: NestedIn | None = None
    # Composer queue (plan 41 §3.6, §14.4): on a `send` to a conversation that
    # already has an active run, hold this message as the conversation's one
    # queued message (202) instead of refusing it (409). Sent when the run ends.
    queue_if_busy: bool = False
    # Edit only: the uploads of the edited message to carry onto the new one.
    # An edit is a new message, so a file the user did not keep is left behind
    # on the old branch; new files ride `message.attachments` as on a send.
    keepAttachmentIds: list[str] = Field(default_factory=list)
    # Retry only: the reasoning effort of a retry handed to another agent (the
    # header picker's) — the level that agent's send would use. A retry has no
    # new user message to carry it, so it rides the payload and is stored on the
    # new answer row, where it wins over the prompt's own effort.
    effort: Optional[EffortLevel] = None
    # The browser's IANA time zone and language tag, sent with every start so
    # the agent knows the user's local time (the time itself is always the
    # server's clock). Hints only: an unknown zone or a malformed tag is
    # dropped to None, never refused (engine/inference/local_time.py).
    timeZone: ClientTimeZone = None
    locale: ClientLocale = None

    @field_validator("keepAttachmentIds")
    @classmethod
    def _bound_kept_attachments(cls, value: list[str]) -> list[str]:
        """At most a message's worth of ids, each once."""
        if len(value) > settings.attachments.max_per_message:
            raise ValueError(
                f"No more than {settings.attachments.max_per_message} attachments are allowed per message."
            )
        if len(set(value)) != len(value):
            raise ValueError("keepAttachmentIds must not repeat an id.")
        return value

    @model_validator(mode="after")
    def _keep_only_on_edit(self):
        if self.keepAttachmentIds and self.mode != "edit":
            raise ValueError("keepAttachmentIds is only accepted on an edit.")
        if self.nestedIn is not None and self.mode != "new":
            raise ValueError("nestedIn is only accepted on a new conversation.")
        if self.effort is not None and self.mode != "retry":
            # Every other mode carries its effort on `message.effort`.
            raise ValueError("A top-level effort is only accepted on a retry.")
        return self


class InferenceRunOut(BaseModel):
    """Backend-owned inference run visible to the frontend run manager.

    After the inference_runs-table collapse this is built explicitly by
    :func:`engine.inference.runs.payloads.build_run_out_from_message` from a
    :class:`MessageTable` row — there is no longer a separate ORM model to
    validate from. ``id`` and ``assistantMessageId`` are both the message ID.
    """
    model_config = ConfigDict(populate_by_name=True)

    id: str
    userId: str
    conversationId: str
    assistantMessageId: str
    parentMessageId: Optional[str] = None
    status: str
    scheduledTaskId: Optional[str] = None
    messagePath: list[str] = Field(default_factory=list)
    content: Optional[str] = None
    thinking: Optional[list[str]] = None
    rawEvents: list[dict] = Field(default_factory=list)
    # Approvals and questions it waits for; only the list of runs says it.
    pendingInterrupts: int | None = None
    inputTokens: Optional[int] = None
    outputTokens: Optional[int] = None
    cachedInputTokens: Optional[int] = None
    reasoningTokens: Optional[int] = None
    modelLatencyMs: Optional[int] = None
    contextTokens: Optional[int] = None
    contextBreakdown: Optional[list[ContextPart]] = None
    contextWindow: Optional[int] = None
    compactionPercent: Optional[float] = None
    modelName: Optional[str] = None
    # Inference metrics (plan 41), mirroring MessageOut.
    costMicros: int | None = None
    unpricedCalls: int | None = None
    truncatedCalls: int | None = None
    firstTokenMs: int | None = None
    ttftMs: int | None = None
    ttftCalls: int | None = None
    genMs: int | None = None
    genOutputTokens: int | None = None
    errorMessage: Optional[str] = None
    startedAt: UTCDateTime
    completedAt: Optional[UTCDateTime] = None
    cancelRequestedAt: Optional[UTCDateTime] = None
    updatedAt: UTCDateTime

    @field_validator("messagePath", "rawEvents", mode="before")
    @classmethod
    def _coerce_json_lists(cls, value):
        return value if isinstance(value, list) else []


class InferenceStartResponse(BaseModel):
    detail: ConversationDetail
    summary: ConversationSummary
    run: InferenceRunOut
    message: MessageOut


class ResumeActionDecisionIn(BaseModel):
    """One approve/reject decision for a single gated tool call in a batched
    HITL interrupt. Index-aligned to the interrupt's ``action_requests`` order;
    forwarded verbatim to the agents ``/resume`` endpoint."""
    decision: Literal["approve", "reject"]
    reason: Optional[str] = None


class InferenceRunResumeIn(BaseModel):
    """Frontend → bridge payload for resuming a HITL-paused inference run.

    The bridge forwards this to the agents service's ``/resume`` endpoint
    which constructs a ``Command(resume=...)`` against the saved checkpoint.
    ``threadId`` is informational — the bridge always uses the conversation
    id as the LangGraph thread, so the field is accepted for symmetry with
    the agents-service shape but not relied upon.

    ``decisions`` is the per-action list for a *batched* interrupt (multiple
    gated tool calls in one turn): one entry per ``action_request`` in order,
    so the user can approve some and reject others. When omitted the single
    ``decision`` is replicated across all hanging tool calls (single-action /
    legacy path).

    ``interruptId`` is the LangGraph interrupt's unique id from the
    ``HITL_INTERRUPT`` event the user acted on. The bridge queues each decision
    under it — several approvals pending at once (parallel sub-agents) each
    keep their own — and answers 409 for an interrupt the run is not paused
    on, or for a different decision on one already answered (the identical
    decision again is accepted once). The agents service resumes exactly that
    interrupt.

    ``allowForChat`` also lets the approved tool run without asking for the rest
    of this conversation. Which tool that is comes from the pending interrupt
    itself, never from here.
    """
    model_config = ConfigDict(populate_by_name=True)

    interruptId: Optional[str] = None
    threadId: Optional[str] = None
    decision: Literal["approve", "reject"]
    reason: Optional[str] = None
    value: Optional[Any] = None
    decisions: Optional[List[ResumeActionDecisionIn]] = None
    allowForChat: bool = False

    @model_validator(mode="after")
    def _allow_only_what_is_approved(self) -> "InferenceRunResumeIn":
        """Allowing for the chat names its approval and approves every call of it."""
        approved = self.decision == "approve" and all(d.decision == "approve" for d in self.decisions or [])
        if self.allowForChat and not (self.interruptId and approved):
            raise ValueError("allowForChat needs an interruptId and an approval of every action.")
        return self
