"""Agent tool: semantic search over the user's past conversation messages.

Built **per run** (closes over the current run's `user_id` + `conversation_id`,
which `BaseAgent` reads from the request config into `self.context`), so it
needs no request-context lookup at call time and cannot leak across users —
each request gets its own agent instance and compiled graph.

The bridge owns `chat_db` and its pgvector message index, so this tool reaches
the data through the bridge's internal `/v1/internal/memory/search` endpoint
(internal proxy secret + mTLS), never the DB directly. The current conversation
is excluded so the tool surfaces *other* past chats the agent isn't already
holding in context.

The search runs on the user's own embedding model and key (plan 47 phase 4).
When it cannot — no embedding model yet, its provider off or its key
rejected — the bridge answers ``409`` / ``428`` with a message saying what to
do, and the tool returns that message so the agent can tell the user.
"""
import httpx
from langchain_core.tools import StructuredTool
from pydantic import BaseModel, Field

from core.security.internal_trust import internal_service_headers
from core.settings import settings
from core.http.peers import peer_client
from core.logging import get_logger

logger = get_logger(__name__)


class _MemorySearchArgs(BaseModel):
    query: str = Field(
        description="What to look for in the user's past conversations — a topic, question, fact, decision, or phrase."
    )
    limit: int = Field(
        default=5,
        ge=1,
        le=20,
        description="Maximum number of past messages to return (default 5).",
    )


#: Bridge answers that mean "conversation search is off for this user", with a message to relay.
_SEARCH_OFF_STATUSES = frozenset({409, 428})


def _search_off_message(response: httpx.Response) -> str:
    """The bridge's own explanation (``detail.message``), or a generic one."""
    try:
        detail = (response.json() or {}).get("detail")
    except ValueError:
        detail = None
    message = detail.get("message") if isinstance(detail, dict) else None
    if isinstance(message, str) and message.strip():
        return f"Searching past conversations is off for this user: {message.strip()}"
    return ("Searching past conversations is off for this user: conversation search needs "
            "OpenAI or Google turned on in Settings → Providers.")


def _format_matches(matches: list[dict]) -> str:
    if not matches:
        return "No relevant past messages found."
    lines: list[str] = []
    for match in matches:
        who = "User" if match.get("sender") == "user" else "Assistant"
        title = match.get("conversationTitle") or "Untitled chat"
        created = (match.get("createdAt") or "")[:10]
        updated = (match.get("updatedAt") or "")[:10]
        content = (match.get("content") or "").strip()
        parts = [title, who]
        if created:
            dates = f"created {created}"
            if updated and updated != created:
                dates += f", updated {updated}"
            parts.append(dates)
        header = " · ".join(parts)
        lines.append(f"- [{header}] {content}")
        # On a line of its own: the chat shows the "- [" lines, and an id is not for the user to read.
        if match.get("conversationId"):
            lines.append(f"  conversation id: {match['conversationId']}")
    return "Relevant past messages from this user's earlier conversations:\n" + "\n".join(lines)


def build_memory_search_tool(*, user_id: str, conversation_id: str | None) -> StructuredTool:
    """Return a `search_past_conversations` tool bound to this run's user."""

    async def _search(query: str, limit: int = 5) -> str:
        payload = {
            "user_id": user_id,
            "query": query,
            "limit": limit,
            "exclude_conversation_id": conversation_id,
        }
        timeout = httpx.Timeout(
            settings.bridge.request_timeout_seconds,
            connect=settings.bridge.connect_timeout_seconds,
        )
        try:
            async with peer_client("bridge", timeout) as client:
                response = await client.post(
                    settings.bridge.memory_search_url,
                    json=payload,
                    headers=internal_service_headers(),
                )
                if response.status_code in _SEARCH_OFF_STATUSES:
                    logger.info("memory_tool_search_off", "Conversation search is off for this user",
                                status_code=response.status_code)
                    return _search_off_message(response)
                response.raise_for_status()
                matches = response.json()
        except httpx.HTTPError as exc:
            logger.warning(
                "memory_tool_search_failed",
                "search_past_conversations failed against the bridge",
                failure_reason=type(exc).__name__,
            )
            return "Memory search is temporarily unavailable right now."

        if not isinstance(matches, list):
            return "Memory search returned an unexpected response."
        return _format_matches(matches)

    return StructuredTool.from_function(
        coroutine=_search,
        name="search_past_conversations",
        description=(
            "Search THIS user's earlier conversations (across all of their chats) for messages "
            "relevant to a query, so you can recall and refer to things discussed before. Use it "
            "when the user references earlier context, asks what they told you previously, or when "
            "a past decision/preference/fact would help answer. Returns the most relevant past "
            "messages with the conversation they came from, its id and who said them. It does not include "
            "the current conversation."
        ),
        args_schema=_MemorySearchArgs,
    )
