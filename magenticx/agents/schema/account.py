"""Account deletion (plan 32): the bridge's purge calls into this service.

The bridge owns the deletion — the request, the grace period, the order of the
steps and their retries. This service only removes what it holds, when told,
and reports how much it removed.
"""
from typing import Annotated, List

from pydantic import BaseModel, Field, StringConstraints

# A checkpoint thread id as the bridge recorded it: a non-empty opaque token.
ThreadId = Annotated[str, StringConstraints(min_length=1, max_length=256)]


class PurgeThreadsRequest(BaseModel):
    """Bridge → agents: checkpoint threads of a user being purged.

    The bridge knows which threads belong to whom (``messages.checkpoint_thread_id``);
    this service only holds the threads. Bounded so one call stays one short job.
    """

    thread_ids: List[ThreadId] = Field(default_factory=list, max_length=500)


class PurgeThreadsResponse(BaseModel):
    deleted: int


class PurgeUserResponse(BaseModel):
    """What was removed, per store — the bridge records it in the deletion record."""

    agent_memories: int
    skill_pool: int
    skill_files: int
    agent_skills: int
    agent_definitions: int
    agent_definition_files: int
    agent_definition_versions: int = 0
    conversation_files: int
    conversation_file_blobs: int
    # Canvas document versions (plan 44), deleted with the files.
    conversation_file_versions: int = 0
    # Which document version the agent last saw (plan 44 4.3), deleted with them.
    conversation_file_seen: int = 0
    # Comments on canvas documents (plan 44 4.4), deleted with them.
    conversation_file_comments: int = 0
    # The user's pending suggestions on canvas documents (plan 44 4.6), deleted with them.
    conversation_file_suggestions: int = 0
    # The live pages' versions, deleted with the files they name.
    conversation_page_versions: int = 0
    conversation_sources: int = 0
    workflows: int = 0
    workflow_versions: int = 0
