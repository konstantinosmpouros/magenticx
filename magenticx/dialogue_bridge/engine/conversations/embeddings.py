"""Per-conversation message embeddings (pgvector) — generation + retrieval, on each user's own model.

Every user has at most one **embedding model** (plan 47 phase 4;
``engine.account.embedding_model``): chosen by the bridge when a provider that
offers one turns on, and changeable by the user in Settings. The agents
service embeds (``POST /embed``, the model spec in the body, the user's key in
``X-Provider-Credentials``) and the vectors are stored here in
``message_embeddings``, tagged with the producing model's spec and their
length. There is no shared key and no platform model.

**The sweeper** fills embeddings in off the request path. Each pass takes the
owners who chose a model whose provider is ``active`` and still have messages
it has not looked at; for each, one batch of that owner's unchecked messages
(``messages.embedding_checked_at IS NULL``, served by a partial index) is
embedded with the owner's model on the owner's key, opened for that one call.
The qualifying ones (finalized, non-error, non-empty, conversation not private)
get a vector — replacing one of another model, so a model change re-embeds in
place — the rest lose any old vector, and the whole batch is marked checked in
the same transaction. Owners without a model, or whose provider is off or
broken, are skipped and their messages stay unchecked, so they are embedded
once a model is chosen. A failed embed commits nothing; the batch is retried.

**Retrieval** (the agent's ``search_past_conversations``) embeds the query with
the searcher's model on their key and compares only vectors of that same model,
through the per-dimension HNSW index (migration 0067). Without a model it is
off: ``409 embedding_model_missing``, with a message that says what to do.
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime, timezone

import httpx
from fastapi import HTTPException, status
from sqlalchemy import and_, delete, exists, or_, select, text, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ConversationTable, MessageEmbeddingTable, MessageTable, SessionLocal, UserProviderTable
from core.logging import get_context, get_logger, hash_identifier
from core.security.internal_trust import internal_service_headers
from core.http.peers import peer_client
from core.settings import settings
from engine.account.providers import access as provider_access
from engine.account.providers import delivery as provider_delivery
from engine.account.providers import lifecycle as provider_lifecycle
from engine.account.providers import offering as provider_offering
from engine.inference.runs.state import ACTIVE_RUN_STATUSES
from schema import MemoryMessageMatch

logger = get_logger(__name__)

#: The code a search answers with when the user has no embedding model.
CODE_EMBEDDING_MISSING = "embedding_model_missing"
MESSAGE_EMBEDDING_MISSING = "Conversation search needs OpenAI or Google turned on in Settings → Providers."

#: Dimensions with a partial HNSW index (migration 0067): ``vector(N)`` up to
#: pgvector's 2000-dim HNSW limit, ``halfvec(N)`` above it.
VECTOR_INDEX_DIMENSIONS = frozenset({768, 1024, 1536})
HALFVEC_INDEX_DIMENSIONS = frozenset({3072})


class EmbeddingFailed(Exception):
    """The agents service could not embed a batch: unreachable, refused, or a malformed answer.

    ``code`` is the contract's code when there is one (``provider_key_invalid``,
    ``provider_key_missing``, ``embedding_model_unsupported``); the message never
    carries provider text or a key.
    """

    def __init__(self, reason: str, *, code: str | None = None, provider: str | None = None) -> None:
        super().__init__(reason)
        self.code = code
        self.provider = provider


@dataclass(frozen=True)
class EmbeddingOwner:
    """A user whose messages the sweeper embeds, with their model and its provider."""

    user_id: str
    provider_id: str
    spec: str


def _utcnow() -> datetime:
    """Naive UTC, matching the ``timestamp without time zone`` columns."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _in_flight_filter():
    """A run still in flight is left for a later pass: its content is not final yet."""
    return or_(
        MessageTable.streaming_status.is_(None),
        MessageTable.streaming_status.not_in(ACTIVE_RUN_STATUSES),
    )


def _pending_batch_query(limit: int, *, user_id: str | None = None):
    """The next messages the sweeper has not looked at, newest first (one owner's, when given).

    Served by ``ix_messages_embedding_pending`` (only unchecked rows), so a pass
    reads one batch whatever the table's size.
    """
    query = (
        select(
            MessageTable.id,
            MessageTable.content,
            MessageTable.is_error,
            MessageTable.streaming_status,
            ConversationTable.is_private,
        )
        .join(ConversationTable, ConversationTable.id == MessageTable.conversation_id)
        .where(MessageTable.embedding_checked_at.is_(None), _in_flight_filter())
        .order_by(MessageTable.created_at.desc())
        .limit(limit)
    )
    if user_id is not None:
        query = query.where(ConversationTable.user_id == user_id)
    return query


def _owners_due_query():
    """Owners with an embedding model on an active provider and at least one unchecked message."""
    pending = (
        select(MessageTable.id)
        .join(ConversationTable, ConversationTable.id == MessageTable.conversation_id)
        .where(
            ConversationTable.user_id == UserProviderTable.user_id,
            MessageTable.embedding_checked_at.is_(None),
            _in_flight_filter(),
        )
    )
    return (
        select(UserProviderTable.user_id, UserProviderTable.provider_id, UserProviderTable.embedding_model)
        .where(
            UserProviderTable.embedding_model.is_not(None),
            UserProviderTable.enabled.is_(True),
            UserProviderTable.validation == "passed",
            exists(pending),
        )
        .order_by(UserProviderTable.user_id)
    )


def _embeddable(row) -> bool:
    """Whether a looked-at message gets a vector: finalized (user messages have
    no streaming status; AI messages only once 'completed'), not an error, with
    content, in a conversation that is not private. "Not embeddable" is final —
    the message is marked checked and never looked at again — except when a
    private conversation is saved ("Save chat"): that clears the marks on its
    messages (``save_private_conversation``), so they come back through here."""
    return (
        bool(row.content and row.content.strip())
        and not row.is_error
        and not row.is_private
        and row.streaming_status in (None, "completed")
    )


# A vector of another model (the owner changed model) is replaced in place;
# DO UPDATE also keeps two racing sweepers idempotent.
_STORE_SQL = text(
    """
    INSERT INTO message_embeddings (message_id, embedding, dimensions, model, created_at)
    VALUES (:message_id, CAST(:embedding AS vector), :dimensions, :model, now())
    ON CONFLICT (message_id) DO UPDATE
       SET embedding = EXCLUDED.embedding,
           dimensions = EXCLUDED.dimensions,
           model = EXCLUDED.model,
           created_at = EXCLUDED.created_at
    """
)


def _distance_sql(dimensions: int) -> str:
    """The cosine-distance expression for a query of ``dimensions``, matching its index.

    A partial HNSW index is used only when the query repeats the index's exact
    expression (``embedding::vector(N)``); a dimension without one is searched
    exactly. ``dimensions`` is the length of a vector we built, an ``int``.
    """
    dims = int(dimensions)
    if dims in VECTOR_INDEX_DIMENSIONS:
        return f"(e.embedding::vector({dims})) <=> CAST(:qvec AS vector({dims}))"
    if dims in HALFVEC_INDEX_DIMENSIONS:
        return f"(e.embedding::halfvec({dims})) <=> CAST(:qvec AS halfvec({dims}))"
    return "e.embedding <=> CAST(:qvec AS vector)"


def _message_search_sql(dimensions: int):
    """Message-level cosine KNN over the user's vectors of one model (the memory tool
    wants individual past messages, not a per-conversation roll-up). User-scoped,
    private excluded, the current conversation optionally excluded."""
    distance = _distance_sql(dimensions)
    return text(
        f"""
        SELECT m.id AS message_id,
               m.conversation_id AS conversation_id,
               m.sender AS sender,
               m.content AS content,
               m.created_at AS created_at,
               m.updated_at AS updated_at,
               c.title AS title,
               c.last_message_preview AS last_message_preview,
               ({distance}) AS distance
        FROM message_embeddings e
        JOIN messages m ON m.id = e.message_id
        JOIN conversations c ON c.id = m.conversation_id
        WHERE c.user_id = :user_id
          AND c.is_private = false
          AND e.model = :model
          AND e.dimensions = :dimensions
          -- CAST(... AS text): asyncpg can't infer the type of a NULL bind used in
          -- IS NULL / <>, so type it explicitly (AmbiguousParameterError otherwise).
          AND (
            CAST(:exclude_conversation_id AS text) IS NULL
            OR m.conversation_id <> CAST(:exclude_conversation_id AS text)
          )
        ORDER BY {distance}
        LIMIT :limit
        """  # nosec B608 — the only interpolation is the int-built distance expression
    )


def _vector_literal(vec: list[float]) -> str:
    """Render a float list as a pgvector text literal: ``[0.1,0.2,...]``.

    We bind vectors as strings + ``CAST(... AS vector)`` rather than via an
    asyncpg type codec — it needs no per-connection registration and we never
    read the raw vector back into Python, so this is the simplest robust path.
    """
    return "[" + ",".join(str(float(x)) for x in vec) + "]"


def _slice_for_embedding(content: str | None) -> str:
    return (content or "")[: settings.embeddings.max_chars_per_message]


def _conversation_title(row) -> str:
    title = (row["title"] or "").strip()
    if title:
        return title
    preview = (row["last_message_preview"] or "").strip()
    return preview or "Untitled chat"


async def _failure_from(user_id: str, response: httpx.Response) -> EmbeddingFailed:
    """The typed failure for an agents ``/embed`` error answer (a 401 marks the provider broken)."""
    broken = await provider_lifecycle.broken_from_response(user_id, response, source="embedding")
    if broken is not None:
        return EmbeddingFailed("provider rejected the key", code=provider_access.CODE_INVALID, provider=broken)
    try:
        detail = response.json().get("detail")
    except (ValueError, AttributeError):
        detail = None
    code = detail.get("code") if isinstance(detail, dict) and isinstance(detail.get("code"), str) else None
    return EmbeddingFailed(f"agents /embed answered {response.status_code}", code=code)


async def embed_texts(
    texts: list[str], *, user_id: str, spec: str, keys: dict[str, str]
) -> tuple[list[list[float]], int]:
    """Embed ``texts`` with ``spec`` on ``keys`` via the agents service: ``(vectors, dimensions)``.

    ``keys`` are the user's opened keys for the spec's provider; they go in the
    one header and nowhere else. Raises ``httpx.HTTPError`` when the agents
    service cannot be reached and :class:`EmbeddingFailed` for an error answer or
    a malformed one; a 401 ``provider_key_invalid`` also marks the provider broken.
    """
    if not texts:
        return [], 0
    headers = {
        **internal_service_headers(get_context().get("request_id")),
        **provider_delivery.credentials_header(keys),
    }
    url = f"{settings.upstream.agents_service_url.rstrip('/')}{settings.embeddings.embed_path}"
    async with peer_client(settings.http.embeddings_timeout) as client:
        response = await client.post(url, json={"texts": texts, "model": spec}, headers=headers)
    if response.status_code != status.HTTP_200_OK:
        raise await _failure_from(user_id, response)

    try:
        data = response.json()
    except ValueError as exc:
        raise EmbeddingFailed("agents /embed answered no JSON") from exc
    embeddings = data.get("embeddings") if isinstance(data, dict) else None
    dimensions = data.get("dimensions") if isinstance(data, dict) else None
    if (
        not isinstance(embeddings, list)
        or len(embeddings) != len(texts)
        or not isinstance(dimensions, int)
        or dimensions <= 0
        or any(not isinstance(vector, list) or len(vector) != dimensions for vector in embeddings)
    ):
        raise EmbeddingFailed("agents /embed answered an unexpected shape")
    return embeddings, dimensions


async def _still_chosen(db: AsyncSession, owner: EmbeddingOwner) -> bool:
    """Whether ``owner`` still has this model, read under a share lock.

    The lock holds the provider row until this transaction commits, so a model
    change waits for it and its re-embed reset then sees these vectors.
    """
    current = (
        await db.execute(
            select(UserProviderTable.embedding_model)
            .where(UserProviderTable.user_id == owner.user_id, UserProviderTable.provider_id == owner.provider_id)
            .with_for_update(read=True)
        )
    ).scalar_one_or_none()
    return current == owner.spec


async def _embed_owner_batch(db: AsyncSession, owner: EmbeddingOwner) -> tuple[int, int]:
    """Look at one batch of ``owner``'s queued messages; embed those that qualify.

    Returns ``(looked_at, embedded)``. The vectors and the "checked" marks commit
    together, so a failed embed leaves the whole batch queued for the next pass;
    a model changed meanwhile discards the batch (the change re-queues it).
    """
    rows = (
        await db.execute(_pending_batch_query(settings.embeddings.sweeper_batch_size, user_id=owner.user_id))
    ).all()
    if not rows:
        return 0, 0

    targets = [row for row in rows if _embeddable(row)]
    others = [row.id for row in rows if not _embeddable(row)]
    if targets:
        keys = await provider_delivery.credentials_for(owner.user_id, [owner.provider_id], kind="embedding",
                                               specs=[owner.spec])
        vectors, dimensions = await embed_texts(
            [_slice_for_embedding(row.content) for row in targets], user_id=owner.user_id, spec=owner.spec, keys=keys
        )
    if not await _still_chosen(db, owner):
        await db.rollback()
        return 0, 0
    if targets:
        await db.execute(
            _STORE_SQL,
            [
                {"message_id": row.id, "embedding": _vector_literal(vector), "dimensions": dimensions,
                 "model": owner.spec}
                for row, vector in zip(targets, vectors)
            ],
        )
    if others:
        # Not embeddable now (private, emptied…): a vector it had must not be found.
        await db.execute(delete(MessageEmbeddingTable).where(MessageEmbeddingTable.message_id.in_(others)))
    # Bookkeeping, not an edit: keep updated_at as it was.
    await db.execute(
        update(MessageTable)
        .where(MessageTable.id.in_([row.id for row in rows]))
        .values(embedding_checked_at=_utcnow(), updated_at=MessageTable.updated_at)
    )
    await db.commit()
    return len(rows), len(targets)


async def _owners_due(db: AsyncSession) -> list[EmbeddingOwner]:
    """The owners the next pass embeds for (their provider still offered by the platform)."""
    rows = (await db.execute(_owners_due_query())).all()
    return [
        EmbeddingOwner(user_id=row.user_id, provider_id=row.provider_id, spec=row.embedding_model)
        for row in rows
        if provider_offering.is_known_provider_id(row.provider_id)
        and provider_offering.provider_of_spec(row.embedding_model) == row.provider_id
    ]


async def run_embedding_pass() -> int:
    """One sweeper pass: one batch per due owner. Returns how many messages were looked at.

    One owner's failure (the agents service, their key, their provider) is
    logged and skips only that owner; their batch stays queued.
    """
    async with SessionLocal() as db:
        owners = await _owners_due(db)
    looked_at = 0
    for owner in owners:
        try:
            async with SessionLocal() as db:
                seen, embedded = await _embed_owner_batch(db, owner)
        except provider_access.ProviderAccessError as exc:
            logger.info("embedding_sweeper_owner_skipped", "Skipped an owner whose provider is not active",
                        code=exc.code, provider=owner.provider_id, user_ref=hash_identifier(owner.user_id))
            continue
        except (httpx.HTTPError, EmbeddingFailed, HTTPException) as exc:
            logger.warning("embedding_sweeper_embed_failed", "Embedding pass failed for one owner; will retry",
                           failure_reason=type(exc).__name__, code=getattr(exc, "code", None),
                           provider=owner.provider_id, user_ref=hash_identifier(owner.user_id))
            continue
        looked_at += seen
        if seen:
            logger.info("embedding_sweeper_pass", "Embedded message batch", embedded_count=embedded,
                        checked_count=seen, model=owner.spec, user_ref=hash_identifier(owner.user_id))
    return looked_at


async def run_embedding_sweeper(stop_event: asyncio.Event) -> None:
    """Background loop: keep embedding messages that don't have an embedding yet.

    Sleeps briefly after a productive pass and longer when idle; exits promptly
    when ``stop_event`` is set. Errors are logged and retried — the loop never
    dies on a transient agents/DB failure.
    """
    if not settings.embeddings.enabled:
        logger.info("embedding_sweeper_disabled", "Embedding sweeper disabled via settings")
        return

    logger.info("embedding_sweeper_started", "Embedding sweeper started")
    while not stop_event.is_set():
        looked_at = 0
        try:
            looked_at = await run_embedding_pass()
        except (SQLAlchemyError, OSError) as exc:
            logger.error("embedding_sweeper_database_error", "Embedding sweeper pass failed; will retry",
                         exc_info=True, error_type=type(exc).__name__)

        # Keep going while there is a queue — a batch of non-embeddable rows
        # is still progress — and back off only when it is empty.
        delay = (
            settings.embeddings.sweeper_active_seconds
            if looked_at
            else settings.embeddings.sweeper_idle_seconds
        )
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=delay)
        except asyncio.TimeoutError:
            pass

    logger.info("embedding_sweeper_stopped", "Embedding sweeper stopped")


def _search_off(code: str, message: str, http_status: int = status.HTTP_409_CONFLICT) -> HTTPException:
    return HTTPException(status_code=http_status, detail={"code": code, "message": message})


async def _query_vector(db: AsyncSession, user_id: str, query: str) -> tuple[list[float], int, str]:
    """The query embedded with the user's model on their key: ``(vector, dimensions, spec)``.

    ``409 embedding_model_missing`` without a model; the provider's own ``409`` /
    ``428`` when it is not active; ``503`` when the embedding call fails.
    """
    choice = (
        await db.execute(
            select(UserProviderTable.provider_id, UserProviderTable.embedding_model).where(
                and_(UserProviderTable.user_id == user_id, UserProviderTable.embedding_model.is_not(None))
            )
        )
    ).first()
    if choice is None:
        raise _search_off(CODE_EMBEDDING_MISSING, MESSAGE_EMBEDDING_MISSING)
    try:
        keys = await provider_delivery.credentials_for(user_id, [choice.provider_id], kind="embedding_search",
                                               specs=[choice.embedding_model])
    except provider_access.ProviderAccessError as exc:
        raise exc.to_http() from exc
    try:
        vectors, dimensions = await embed_texts(
            [_slice_for_embedding(query)], user_id=user_id, spec=choice.embedding_model, keys=keys
        )
    except EmbeddingFailed as exc:
        if exc.code == provider_access.CODE_INVALID and exc.provider:
            raise provider_access.ProviderAccessError(provider_access.CODE_INVALID, [exc.provider]).to_http() from exc
        logger.warning("memory_search_embed_failed", "Query embedding failed", code=exc.code)
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail="Memory search is temporarily unavailable. Please try again.") from exc
    except httpx.HTTPError as exc:
        logger.warning("memory_search_embed_failed", "Query embedding failed against the agents service",
                       failure_reason=type(exc).__name__)
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail="Memory search is temporarily unavailable. Please try again.") from exc
    return vectors[0], dimensions, choice.embedding_model


async def search_user_messages(
    db: AsyncSession,
    *,
    user_id: str,
    query: str,
    limit: int,
    exclude_conversation_id: str | None = None,
) -> list[MemoryMessageMatch]:
    """Return the user's individual past messages most relevant to ``query``.

    Backs the agents service's ``search_past_conversations`` tool: message-level
    (not rolled up to conversations) so the agent can pull specific old turns to
    refer to. User-scoped, private excluded, current conversation optionally
    excluded, and only vectors of the user's own embedding model compared.
    """
    cleaned = query.strip()
    if not cleaned:
        return []

    limit = max(1, min(limit, settings.embeddings.tool_max_limit))
    vector, dimensions, spec = await _query_vector(db, user_id, cleaned)
    rows = (
        await db.execute(
            _message_search_sql(dimensions),
            {
                "user_id": user_id,
                "qvec": _vector_literal(vector),
                "model": spec,
                "dimensions": dimensions,
                "limit": limit,
                "exclude_conversation_id": exclude_conversation_id,
            },
        )
    ).mappings().all()

    max_chars = settings.embeddings.tool_message_max_chars
    return [
        MemoryMessageMatch(
            messageId=row["message_id"],
            conversationId=row["conversation_id"],
            conversationTitle=_conversation_title(row),
            sender=row["sender"],
            content=(row["content"] or "").strip()[:max_chars],
            score=round(1.0 - float(row["distance"]), 4),
            createdAt=row["created_at"],
            updatedAt=row["updated_at"],
        )
        for row in rows
    ]


__all__ = [
    "CODE_EMBEDDING_MISSING",
    "MESSAGE_EMBEDDING_MISSING",
    "EmbeddingFailed",
    "EmbeddingOwner",
    "embed_texts",
    "run_embedding_pass",
    "run_embedding_sweeper",
    "search_user_messages",
]
