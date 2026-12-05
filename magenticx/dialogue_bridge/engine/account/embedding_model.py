"""The user's embedding model for conversation search (plan 47 phase 4).

The bridge picks one when a provider that offers embedding models becomes
**active** and the user has none (OpenAI → ``openai:text-embedding-3-small``;
Google → its newest offered one); the user may then pick another of the
offered ones in Settings → Personalization → Memory (:func:`choose`). The rule
for "offered" is the chat picker's: the provider's key listed the model at its
last check (``user_providers.models``) and the agents service's catalogue
describes it as an offered ``embedding`` model (OpenAI, Google, an admin
endpoint that declares one, a custom server whose model matched an embedding
model on models.dev; Anthropic and xAI have none). The choice is stored on that
provider's row (``user_providers.embedding_model``, one per user).

**Removing** the provider that holds it (its key and row, or a custom server)
moves search to the next active provider that offers an embedding model —
OpenAI, then Google, then the rest in the user's list (admin endpoints, custom
servers) — or, with none, leaves search off. **Turning it off** or a rejected
key never switches: search pauses until it is back, so a quick off / on does
not re-index everything.

A new model re-queues, for the background sweeper, every one of the user's
messages whose vector came from another model (``messages.embedding_checked_at``
back to null); the old vectors are replaced as the new ones arrive and are
never compared with the new model's meanwhile (a search filters on the model).
Vectors of a model no longer chosen are kept for a later return.
"""
from __future__ import annotations

from fastapi import HTTPException, status
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ConversationTable, MessageEmbeddingTable, MessageTable, UserProviderTable
from core.logging import get_logger, hash_identifier
from engine.account import providers
from engine.agents import model_availability
from schema import EmbeddingModelChoiceOut, EmbeddingModelOption, EmbeddingModelProvider

logger = get_logger(__name__)

def _option(row: dict) -> EmbeddingModelOption:
    dimensions = row.get("dimensions")
    release = row.get("release_date")
    return EmbeddingModelOption(
        spec=row["spec"],
        name=str(row.get("name") or row.get("model") or row["spec"]),
        dimensions=dimensions if isinstance(dimensions, int) and not isinstance(dimensions, bool) and dimensions > 0
        else None,
        releaseDate=str(release) if release else None,
    )


async def embedding_options(db: AsyncSession, user_id: str) -> list[EmbeddingModelProvider]:
    """Per active provider that offers any, the embedding models its key listed, newest first."""
    active = await providers.active_provider_models(db, user_id)
    if not active:
        return []
    catalog = await model_availability.user_catalog(db, user_id)
    names = await providers.provider_names(db, user_id)
    groups: list[EmbeddingModelProvider] = []
    for provider_id, listed in active.items():
        rows = [
            catalog[spec] for spec in (f"{provider_id}:{model}" for model in dict.fromkeys(listed))
            if spec in catalog and model_availability.is_offered_kind(catalog[spec], "embedding")
        ]
        if not rows:
            continue
        models = sorted((_option(row) for row in rows), key=model_availability.newest_first)
        groups.append(EmbeddingModelProvider(id=provider_id, name=names.get(provider_id, provider_id), models=models))
    return groups


async def _choice_row(db: AsyncSession, user_id: str) -> UserProviderTable | None:
    return (
        await db.execute(
            select(UserProviderTable).where(
                UserProviderTable.user_id == user_id, UserProviderTable.embedding_model.is_not(None)
            )
        )
    ).scalars().first()


async def _pending_messages(db: AsyncSession, user_id: str) -> int:
    """The user's messages not yet looked at by the sweeper (bounded by the partial index)."""
    return int(
        (
            await db.execute(
                select(func.count(MessageTable.id))
                .join(ConversationTable, ConversationTable.id == MessageTable.conversation_id)
                .where(ConversationTable.user_id == user_id, MessageTable.embedding_checked_at.is_(None))
            )
        ).scalar_one()
    )


async def embedding_choice(db: AsyncSession, user_id: str) -> EmbeddingModelChoiceOut:
    """The user's embedding model, whether it can run now, and the models to pick from."""
    return await _describe(db, user_id, await embedding_options(db, user_id))


async def _describe(db: AsyncSession, user_id: str, groups: list[EmbeddingModelProvider]) -> EmbeddingModelChoiceOut:
    """:func:`embedding_choice` with the options already read (one catalogue read per request)."""
    row = await _choice_row(db, user_id)
    if row is None:
        return EmbeddingModelChoiceOut(state="unset", providers=groups)
    provider_state = providers.provider_state(row)
    offered = {model.spec for group in groups for model in group.models}
    if provider_state == "broken":
        state = "provider_broken"
    elif provider_state != "active":
        state = "provider_inactive"
    elif row.embedding_model not in offered:
        state = "model_unavailable"
    else:
        state = "ready"
    return EmbeddingModelChoiceOut(
        spec=row.embedding_model,
        provider=row.provider_id,
        state=state,
        pendingMessages=await _pending_messages(db, user_id),
        providers=groups,
    )


async def _set_choice(db: AsyncSession, user_id: str, spec: str) -> None:
    """Make ``spec`` (one of :func:`embedding_options`) the user's model and re-queue the other model's messages.

    Callers pick ``spec`` from the user's options; the stored choice moves to
    the row of the provider it belongs to (one per user).
    """
    current = await _choice_row(db, user_id)
    previous = current.embedding_model if current is not None else None
    if spec == previous:
        return
    await db.execute(
        update(UserProviderTable)
        .where(UserProviderTable.user_id == user_id, UserProviderTable.embedding_model.is_not(None))
        .values(embedding_model=None)
    )
    await db.execute(
        update(UserProviderTable)
        .where(UserProviderTable.user_id == user_id,
               UserProviderTable.provider_id == providers.provider_of_spec(spec))
        .values(embedding_model=spec)
    )
    stale = (
        select(MessageEmbeddingTable.message_id)
        .join(MessageTable, MessageTable.id == MessageEmbeddingTable.message_id)
        .join(ConversationTable, ConversationTable.id == MessageTable.conversation_id)
        .where(ConversationTable.user_id == user_id, MessageEmbeddingTable.model != spec)
    )
    # Bookkeeping, not an edit: keep updated_at as it was.
    result = await db.execute(
        update(MessageTable)
        .where(MessageTable.id.in_(stale), MessageTable.embedding_checked_at.is_not(None))
        .values(embedding_checked_at=None, updated_at=MessageTable.updated_at)
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    logger.info("embedding_model_chosen", "Chose an embedding model for the user",
                model=spec, previous=previous, requeued=result.rowcount or 0, user_ref=hash_identifier(user_id))


async def choose(db: AsyncSession, user_id: str, spec: str) -> EmbeddingModelChoiceOut:
    """The user's own pick (``PUT /v1/providers/{uid}/embedding-model``): make ``spec`` their model.

    The spec must name a provider this user has (a custom server of another
    user is ``404``, as on every provider route) and be one of the embedding
    models its key offers while it is active (else ``422
    embedding_model_unavailable``). The current model again is a no-op —
    nothing is re-queued; any other is applied as the automatic switch does:
    every message whose vector came from another model is queued again for the
    sweeper.
    """
    current = await _choice_row(db, user_id)
    if current is not None and current.embedding_model == spec:
        return await embedding_choice(db, user_id)
    provider_id = providers.provider_of_spec(spec)
    if provider_id is None or await providers.user_provider_info(db, user_id, provider_id) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND,
                            detail={"code": "provider_not_found", "message": "No such provider."})
    groups = await embedding_options(db, user_id)
    if spec not in {model.spec for group in groups for model in group.models}:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"code": "embedding_model_unavailable",
                    "message": "That embedding model is not offered by a provider you have turned on."},
        )
    await _set_choice(db, user_id, spec)
    return await _describe(db, user_id, groups)


#: The embedding model picked for a provider, when it offers it. OpenAI's is the
#: model the platform's stored vectors were made with, so they are reused.
DEFAULT_EMBEDDING_MODELS: dict[str, str] = {"openai": "openai:text-embedding-3-small"}
#: The providers whose turning on picks an embedding model for a user who has
#: none, and the order a replacement is looked for in before the rest of the
#: user's list (admin endpoints, custom servers).
PREFERRED_EMBEDDING_PROVIDERS: tuple[str, ...] = ("openai", "google")


def _default_spec(provider_id: str, offered: list[str]) -> str | None:
    """The provider's fixed default when its key lists it, else its newest offered model (``offered`` is newest first)."""
    fixed = DEFAULT_EMBEDDING_MODELS.get(provider_id)
    if fixed in offered:
        return fixed
    return offered[0] if offered else None


async def _options_or_none(db: AsyncSession, user_id: str) -> list[EmbeddingModelProvider] | None:
    """:func:`embedding_options`, or None when the agents service's catalogue cannot be read."""
    try:
        return await embedding_options(db, user_id)
    except HTTPException:
        return None


async def auto_choose(db: AsyncSession, user_id: str, provider_id: str) -> str | None:
    """Pick an embedding model for a user who has none, when ``provider_id`` has just become active.

    OpenAI → ``openai:text-embedding-3-small``; Google → its newest offered
    embedding model; any other provider → nothing. Only a model the user's
    options hold (the key listed it, the catalogue offers it). Never raises:
    without the catalogue there is simply no automatic choice (the chosen
    spec, or None).
    """
    if provider_id not in PREFERRED_EMBEDDING_PROVIDERS or await _choice_row(db, user_id) is not None:
        return None
    if providers.provider_state(await providers.provider_row(db, user_id, provider_id)) != "active":
        return None
    groups = await _options_or_none(db, user_id) or []
    group = next((g for g in groups if g.id == provider_id), None)
    spec = _default_spec(provider_id, [model.spec for model in group.models]) if group is not None else None
    if spec is None:
        return None
    await _set_choice(db, user_id, spec)
    return spec


async def remove_provider(db: AsyncSession, user_id: str, provider_id: str) -> str | None:
    """Remove a provider (``providers.remove_provider``) and keep conversation search on if another can embed.

    The choice lives on the removed row, so it goes with it. When that row
    held it, the next active provider that offers an embedding model takes
    over — OpenAI, then Google, then the rest of the user's list — and the
    user's messages are re-queued for it. With none (or the catalogue
    unreadable), search stays off until a provider that can embed turns on.
    Returns the new model's spec, or None.
    """
    current = await _choice_row(db, user_id)
    held = current is not None and current.provider_id == provider_id
    await providers.remove_provider(db, user_id, provider_id)
    if not held:
        return None
    groups = await _options_or_none(db, user_id) or []
    ordered = sorted(
        groups,
        key=lambda g: (PREFERRED_EMBEDDING_PROVIDERS.index(g.id) if g.id in PREFERRED_EMBEDDING_PROVIDERS
                       else len(PREFERRED_EMBEDDING_PROVIDERS)),
    )  # sorted() is stable: the rest keep the user's list order.
    for group in ordered:
        spec = _default_spec(group.id, [model.spec for model in group.models])
        if spec is not None:
            await _set_choice(db, user_id, spec)
            return spec
    logger.info("embedding_model_cleared", "The provider of the user's embedding model was removed; none can replace it",
                provider=provider_id, user_ref=hash_identifier(user_id))
    return None


__all__ = [
    "DEFAULT_EMBEDDING_MODELS",
    "PREFERRED_EMBEDDING_PROVIDERS",
    "auto_choose",
    "choose",
    "embedding_choice",
    "embedding_options",
    "remove_provider",
]
