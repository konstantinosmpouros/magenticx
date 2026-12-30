"""Internal (agents → bridge) shapes for a conversation: its uploads (plan 36),
the message the user sent while a run works (steering, SSE plan phase 5), and
what an agent does with its user's conversations (plan 57) and tells their phones."""
from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from schema.base import UTCDateTime


class InputFileOut(BaseModel):
    """One upload as the agent's ``/conversation/input/<name>``."""
    name: str
    attachment_id: str
    mime: str
    size: int
    sha256: str
    created_at: str | None = None


class InputFilesOut(BaseModel):
    files: list[InputFileOut]


class InterjectionClaimIn(BaseModel):
    """The agent asks for the message waiting behind its run."""
    model_config = ConfigDict(extra="forbid")

    user_id: str = Field(min_length=1, max_length=128)
    #: The bridge's run id (the run's assistant message), from the run context.
    run_id: str = Field(min_length=1, max_length=128)


class InterjectionOut(BaseModel):
    """One claimed message: from now on it belongs to the run that read it."""
    content: str
    queued_at: UTCDateTime


class InterjectionsOut(BaseModel):
    """What a run claimed at one step: the leading queued messages, oldest first."""
    messages: list[InterjectionOut]


class AgentCallIn(BaseModel):
    """An agent acting on its user's conversations (plan 57): whose, and from which answer."""
    model_config = ConfigDict(extra="forbid")

    user_id: str = Field(min_length=1, max_length=128)
    #: The answer being written (the bridge's run id), from the run context.
    run_id: str = Field(min_length=1, max_length=128)


class StartConversationIn(AgentCallIn):
    """``start_conversation``: its title and its first message."""
    title: str = Field(min_length=1, max_length=200)
    message: str = Field(min_length=1, max_length=20_000)


class NotifyUserIn(AgentCallIn):
    """``notify_user``: what the agent says to its user's phones."""
    #: The call itself, so that a replayed one is told once.
    tool_call_id: str = Field(min_length=1, max_length=1000)
    message: str = Field(min_length=1, max_length=1000)


class NotifyUserOut(BaseModel):
    """What became of it: on its way, or why it is not (nothing is kept then).

    ``never``: an account waiting for its deletion. ``failed``: the database.
    """
    status: Literal["queued", "limit", "no_phone", "off", "never", "failed"]


class StartedConversationOut(BaseModel):
    conversation_id: str
    title: str


#: Where a conversation stands: it works on its own, it is stopped on something
#: only the user can answer, or it has an answer they have not seen.
AgentConversationState = Literal["working", "waiting", "unread"]


class AgentConversationsIn(AgentCallIn):
    """``list_conversations``: what to look for, and a page. Everything given must hold together."""
    words: str = Field("", max_length=200)
    #: Words of the name of an agent that answered in it.
    agent: str = Field("", max_length=200)
    #: Days in the user's own time zone, both included.
    from_date: date | None = None
    to_date: date | None = None
    #: Which of its dates the days are about; the list is in the same order.
    date_of: Literal["last_used", "created"] = "last_used"
    state: AgentConversationState | None = None
    pinned: bool | None = None
    nested: bool | None = None
    archived: bool = False
    page: int = Field(1, ge=1, le=1000)


class AgentConversationOut(BaseModel):
    """A conversation as an agent sees it: never its content."""
    id: str
    title: str
    #: The agent it is with.
    agent: str | None = None
    state: AgentConversationState | None = None
    #: The user's own days.
    created_on: date
    last_used_on: date
    pinned: bool
    archived: bool
    #: The conversation it is nested under.
    nested_under: str | None = None
    #: The one the agent is answering in.
    current: bool = False


class AgentConversationsOut(BaseModel):
    total: int
    page: int
    pages: int
    conversations: list[AgentConversationOut]


class ConversationChangeIn(BaseModel):
    """One conversation to change. ``title`` is the one it has now: what the user approved."""
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=64)
    title: str = Field(max_length=1000)
    new_title: str | None = Field(None, max_length=200)


class ConversationsChangeIn(AgentCallIn):
    """One kind of change to several conversations."""
    action: Literal["rename", "pin", "unpin", "archive", "unarchive"]
    conversations: list[ConversationChangeIn] = Field(min_length=1, max_length=50)

    @model_validator(mode="after")
    def _new_titles(self) -> "ConversationsChangeIn":
        for item in self.conversations:
            item.new_title = (item.new_title or "").strip() or None
            if (item.new_title is not None) != (self.action == "rename"):
                raise ValueError("new_title is for a rename, which needs one for each conversation.")
        return self


class SkippedChangeOut(BaseModel):
    """A conversation left as it was, and why."""
    id: str
    title: str
    reason: str


class ConversationsChangeOut(BaseModel):
    #: As they are now.
    done: list[AgentConversationOut]
    skipped: list[SkippedChangeOut]
