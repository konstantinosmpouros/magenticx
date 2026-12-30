"""The user's own groups in the sidebar: what the UI reads and writes."""
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from schema.base import UTCDateTime

#: A heading in a narrow column: longer than this is cut on the screen anyway.
GROUP_NAME_MAX = 60
GroupName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=GROUP_NAME_MAX)]


class ConversationGroupIn(BaseModel):
    """A new group, or a group's new name."""
    model_config = ConfigDict(extra="forbid")

    name: GroupName


class ConversationGroupOut(BaseModel):
    """One group. Its conversations say so themselves (``groupId``); its workflows are listed
    here, since they live in another database. An id may be of a workflow that is gone."""
    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

    id: str
    name: str
    position: int
    workflowIds: list[str] = Field(default_factory=list)
    createdAt: UTCDateTime = Field(..., validation_alias="created_at")
    updatedAt: UTCDateTime = Field(..., validation_alias="updated_at")


class ConversationGroupOrderIn(BaseModel):
    """The groups in the order they should have, first at the top."""
    model_config = ConfigDict(extra="forbid")

    groupIds: list[Annotated[str, StringConstraints(max_length=128)]] = Field(..., max_length=200)


class GroupMembershipIn(BaseModel):
    """The group a conversation or a workflow goes into; null takes it out of the one it is in."""
    model_config = ConfigDict(extra="forbid")

    groupId: Annotated[str, StringConstraints(min_length=1, max_length=128)] | None


class ConversationGroupsFrame(BaseModel):
    """The groups as they now are, for the person's other screens (``engine.inference.channel``)."""
    type: Literal["conversation_groups"] = "conversation_groups"
    groups: list[ConversationGroupOut]
