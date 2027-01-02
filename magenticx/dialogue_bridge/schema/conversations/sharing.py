"""Sharing DTOs: share links, public shared view, PDF export."""
from typing import Annotated, Any, List, Literal, Optional
from pydantic import BaseModel, BeforeValidator, Field, field_validator, model_validator
from datetime import datetime
from schema.base import UTCDateTime
from schema.agents.catalog import AgentPublic
from schema.conversations.messages import MessageOut
from schema.conversations.sources import ConversationSource, keep_valid_sources


def _clean_branch_path(value: Any) -> list[str] | None:
    """Blank ids dropped; nothing usable (or not a list) means "no path"."""
    if not isinstance(value, list):
        return None
    return [str(item).strip() for item in value if str(item).strip()] or None


#: The message ids of the branch being shared or exported, root first.
BranchPath = Annotated[Optional[list[str]], BeforeValidator(_clean_branch_path)]


class ConversationShareIn(BaseModel):
    """Create a read-only share snapshot ending at a selected AI message."""
    messageId: str
    mode: Literal["full", "branch", "message"] = "branch"
    branchPath: BranchPath = None
    expiresAt: Optional[UTCDateTime] = None

    @model_validator(mode="after")
    def _validate_expiration(self):
        if self.expiresAt is None:
            return self
        expires_at = self.expiresAt.replace(tzinfo=None)
        if expires_at <= datetime.utcnow():
            raise ValueError("Share expiration must be in the future.")
        self.expiresAt = expires_at
        return self


#: A PDF export's diagrams: how many, and how large each PNG and all together may be.
PDF_DIAGRAMS_MAX = 40
PDF_DIAGRAM_MAX_BYTES = 3 * 1024 * 1024
PDF_DIAGRAMS_MAX_BYTES = 20 * 1024 * 1024


class PdfScopeIn(BaseModel):
    """The messages a PDF export holds: the whole visible branch, up to a message, or one answer."""
    messageId: str
    mode: Literal["full", "branch", "message"] = "full"
    branchPath: BranchPath = None


class PdfDiagram(BaseModel):
    """A Mermaid diagram of the export's messages, for the client to draw."""
    id: str
    source: str


class PdfDiagramsOut(BaseModel):
    """The diagrams of an export's messages in reading order, each once."""
    diagrams: list[PdfDiagram]


class PdfDiagramImage(BaseModel):
    """The client's drawing of one of them: a PNG, in base64."""
    id: str = Field(pattern=r"^[0-9a-f]{32}$")
    data: str = Field(max_length=PDF_DIAGRAM_MAX_BYTES * 4 // 3 + 4)


class ConversationPdfExportIn(PdfScopeIn):
    """Export a conversation scope as a transient PDF attachment.

    ``diagrams`` are optional: one that was not sent shows as its text."""
    diagrams: list[PdfDiagramImage] = Field(default_factory=list, max_length=PDF_DIAGRAMS_MAX)

    @field_validator("diagrams")
    @classmethod
    def _bounded(cls, value: list[PdfDiagramImage]) -> list[PdfDiagramImage]:
        if sum(len(diagram.data) for diagram in value) > PDF_DIAGRAMS_MAX_BYTES * 4 // 3:
            raise ValueError("The diagrams are too large together.")
        return value


class ConversationShareResponse(BaseModel):
    """Owner response for a created share link."""
    id: str
    token: str
    shareUrl: str
    conversationId: str
    messageId: str
    shareMode: Literal["full", "branch", "message"] = "branch"
    title: Optional[str] = None
    isActive: bool = True
    revokedAt: Optional[UTCDateTime] = None
    expiresAt: Optional[UTCDateTime] = None
    createdAt: UTCDateTime


class ConversationShareListItem(BaseModel):
    """Owner-facing shared conversation link record."""
    id: str
    token: str
    shareUrl: str
    conversationId: str
    messageId: Optional[str] = None
    shareMode: Literal["full", "branch", "message"] = "branch"
    title: Optional[str] = None
    isActive: bool
    status: Literal["active", "expired", "revoked"]
    revokedAt: Optional[UTCDateTime] = None
    expiresAt: Optional[UTCDateTime] = None
    createdAt: UTCDateTime


class MonthCount(BaseModel):
    """How many rows of a list belong to one month (``YYYY-MM``)."""
    month: str
    count: int


class ArchivedMonthsOut(BaseModel):
    """The Archived chats page before its rows: how many, and in which months."""
    total: int
    months: List[MonthCount]


class ShareMonthsOut(BaseModel):
    """The Shared links page before its rows: both tabs' months and totals."""
    activeTotal: int
    endedTotal: int
    active: List[MonthCount]
    ended: List[MonthCount]


class SharedConversationDetail(BaseModel):
    """Public read-only shared conversation snapshot."""
    token: str
    title: Optional[str] = None
    shareMode: Literal["full", "branch", "message"] = "branch"
    agent: AgentPublic
    messages: List[MessageOut] = Field(default_factory=list)
    expiresAt: Optional[UTCDateTime] = None
    createdAt: UTCDateTime
    # The citation sources the shared answers cite (plan 42), frozen into the
    # snapshot when the link was made. Re-validated on every read: a snapshot
    # made before the feature has none, and a bad stored row is dropped alone.
    sources: list[ConversationSource] = Field(default_factory=list)

    @field_validator("sources", mode="before")
    @classmethod
    def _drop_invalid_sources(cls, value):
        return keep_valid_sources(value)
