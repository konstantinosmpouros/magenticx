"""Conversation embeddings on each user's own embedding model (plan 47 phase 4; queue: migration 0031).

The sweeper reads one batch per owner off the partial index of messages it has
not looked at, embeds the qualifying ones with that owner's model on the owner's
key, and marks every message it looked at. Pinned here:

* only owners with a chosen model on an **active** provider are embedded; the
  others are skipped and their messages stay unchecked (embedded once they pick);
* the vectors carry the producing model's spec and their length, and the
  agents call carries the model in the body and the key in the header only;
* a failed embed leaves the batch queued; batches are newest first and bounded;
* the choice: only offered embedding models of active providers, one per user;
  a new model re-queues the messages embedded with another model (and replaces
  their vectors); nothing writes it from outside (removal and turning off: test_providers);
* the search compares only vectors of the user's own model and is off — with a
  message saying what to do — without one.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from sqlalchemy import select, text

import engine.conversations.embeddings as embeddings
from core.database import ConversationTable, MessageEmbeddingTable, MessageTable, UserProviderTable, UserTable
from core.settings import settings
from engine.account import embedding_model
from engine.agents import model_availability

SPEC = "openai:text-embedding-3-small"
OTHER = "openai:text-embedding-3-large"

#: The agents service's catalogue: two OpenAI embedding models, one chat model, Anthropic chat only.
CATALOG = [
    {"spec": SPEC, "provider": "openai", "model": "text-embedding-3-small", "name": "text-embedding-3-small",
     "kind": "embedding", "dimensions": 1536, "offered": True, "release_date": "2024-01-25"},
    {"spec": OTHER, "provider": "openai", "model": "text-embedding-3-large", "name": "text-embedding-3-large",
     "kind": "embedding", "dimensions": 3072, "offered": True, "release_date": "2024-01-26"},
    {"spec": "openai:gpt-6", "provider": "openai", "model": "gpt-6", "name": "GPT-6", "kind": "chat",
     "context_window": 1000, "tool_calling": True, "offered": True},
    {"spec": "anthropic:claude-x", "provider": "anthropic", "model": "claude-x", "name": "Claude X",
     "kind": "chat", "context_window": 1000, "tool_calling": True, "offered": True},
]
LISTED = ["gpt-6", "text-embedding-3-small", "text-embedding-3-large"]


def _now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


# The production upsert is Postgres SQL (now(), CAST … AS vector, ON CONFLICT … DO
# UPDATE); the same replace in SQLite's dialect, so the bookkeeping runs for real here.
_SQLITE_STORE = text(
    "INSERT OR REPLACE INTO message_embeddings (message_id, embedding, dimensions, model, created_at) "
    "VALUES (:message_id, :embedding, :dimensions, :model, CURRENT_TIMESTAMP)"
)


@pytest.fixture()
def sweeper(monkeypatch, session_factory):
    """The sweeper on the test database, with the agents ``/embed`` call recorded."""
    monkeypatch.setattr(embeddings, "_STORE_SQL", _SQLITE_STORE)
    monkeypatch.setattr(embeddings, "SessionLocal", session_factory)
    calls: list[dict] = []

    async def fake_embed(texts, *, user_id, spec, keys):
        calls.append({"texts": list(texts), "user_id": user_id, "spec": spec, "keys": keys})
        return [[0.0] * 4 for _ in texts], 4

    monkeypatch.setattr(embeddings, "embed_texts", fake_embed)
    return calls


@pytest.fixture()
def catalog(monkeypatch):
    """The agents catalogue the pickers read."""
    model_availability.catalog_cache.clear()

    async def fetch():
        return CATALOG

    monkeypatch.setattr(model_availability, "_fetch_catalog", fetch)
    yield
    model_availability.catalog_cache.clear()


async def _provider(session_factory, user_id, provider_id="openai", *, spec=SPEC, **row):
    async with session_factory() as s:
        s.add(UserProviderTable(user_id=user_id, provider_id=provider_id, embedding_model=spec,
                                **{"enabled": True, "validation": "passed", "models": LISTED, **row}))
        await s.commit()


async def _seed(session_factory, user, agent):
    # Booleans set explicitly: SQLite stores the "false" server defaults as text.
    async with session_factory() as s:
        public = ConversationTable(user_id=user.id, agent_id=agent.id, title="public", is_private=False)
        private = ConversationTable(user_id=user.id, agent_id=agent.id, title="private", is_private=True)
        s.add_all([public, private])
        await s.flush()
        base = _now() - timedelta(minutes=10)
        rows = {
            "ok": MessageTable(conversation_id=public.id, sender="user", content="embed me", created_at=base, is_error=False),
            "empty": MessageTable(conversation_id=public.id, sender="user", content="   ", created_at=base, is_error=False),
            "error": MessageTable(conversation_id=public.id, sender="ai", content="boom", is_error=True,
                                  streaming_status="failed", created_at=base),
            "private": MessageTable(conversation_id=private.id, sender="user", content="secret", created_at=base, is_error=False),
            "running": MessageTable(conversation_id=public.id, sender="ai", content="half",
                                    streaming_status="running", created_at=base, is_error=False),
            "done": MessageTable(conversation_id=public.id, sender="ai", content="final answer",
                                 streaming_status="completed", created_at=base, is_error=False),
        }
        s.add_all(rows.values())
        await s.commit()
        return {k: v.id for k, v in rows.items()}, {k: v.updated_at for k, v in rows.items()}


async def _checked(session_factory, message_id):
    async with session_factory() as s:
        return (await s.get(MessageTable, message_id)).embedding_checked_at


async def _vectors(session_factory) -> dict[str, tuple[str, int]]:
    async with session_factory() as s:
        rows = (await s.execute(select(MessageEmbeddingTable))).scalars()
        return {row.message_id: (row.model, row.dimensions) for row in rows}


# ---------------------------------------------------------------------------
# The sweeper
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_a_pass_embeds_the_owner_s_messages_on_their_model_and_key(
    session_factory, seeded_user, seeded_agent, sweeper
):
    await _provider(session_factory, seeded_user.id)
    ids, updated = await _seed(session_factory, seeded_user, seeded_agent)
    assert await embeddings.run_embedding_pass() == 5                  # all but the in-flight run

    assert len(sweeper) == 1 and sorted(sweeper[0]["texts"]) == ["embed me", "final answer"]
    assert sweeper[0]["spec"] == SPEC and sweeper[0]["user_id"] == seeded_user.id
    assert set(sweeper[0]["keys"]) == {"openai"}                      # only the model's provider
    for key in ("ok", "empty", "error", "private", "done"):
        assert await _checked(session_factory, ids[key]) is not None, key
    assert await _checked(session_factory, ids["running"]) is None     # content not final yet
    assert await _vectors(session_factory) == {ids["ok"]: (SPEC, 4), ids["done"]: (SPEC, 4)}
    async with session_factory() as s:
        # Bookkeeping, not an edit: updated_at is untouched.
        assert (await s.get(MessageTable, ids["ok"])).updated_at == updated["ok"]
    assert await embeddings.run_embedding_pass() == 0                  # nothing is looked at twice
    assert len(sweeper) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("row", [
    {"spec": None},                                          # no model chosen
    {"enabled": False, "disabled_at": datetime(2026, 12, 5)},  # provider off
    {"validation": "failed_auth"},                           # key rejected
])
async def test_an_owner_without_a_usable_model_is_skipped_and_stays_queued(
    session_factory, seeded_user, seeded_agent, sweeper, row
):
    await _provider(session_factory, seeded_user.id, **row)
    ids, _ = await _seed(session_factory, seeded_user, seeded_agent)
    assert await embeddings.run_embedding_pass() == 0
    assert sweeper == []
    assert await _checked(session_factory, ids["ok"]) is None


@pytest.mark.asyncio
async def test_each_owner_is_embedded_with_their_own_model(session_factory, seeded_user, seeded_agent, sweeper):
    async with session_factory() as s:
        other = UserTable(id="user-two", username="two", email="two@example.com", display_name="Two", is_active=True)
        s.add(other)
        await s.commit()
    await _provider(session_factory, seeded_user.id)
    await _provider(session_factory, other.id, spec=OTHER)
    await _seed(session_factory, seeded_user, seeded_agent)
    await _seed(session_factory, other, seeded_agent)
    await embeddings.run_embedding_pass()
    assert sorted((call["user_id"], call["spec"]) for call in sweeper) == sorted(
        [(seeded_user.id, SPEC), ("user-two", OTHER)]
    )


@pytest.mark.asyncio
async def test_a_failed_embed_leaves_the_batch_queued(session_factory, seeded_user, seeded_agent, sweeper, monkeypatch):
    await _provider(session_factory, seeded_user.id)
    ids, _ = await _seed(session_factory, seeded_user, seeded_agent)

    async def failing(texts, *, user_id, spec, keys):
        raise embeddings.EmbeddingFailed("agents /embed answered an unexpected shape")

    monkeypatch.setattr(embeddings, "embed_texts", failing)
    assert await embeddings.run_embedding_pass() == 0
    assert await _checked(session_factory, ids["ok"]) is None
    assert await _checked(session_factory, ids["empty"]) is None


@pytest.mark.asyncio
async def test_batches_are_newest_first_and_bounded(session_factory, seeded_user, seeded_agent, sweeper, monkeypatch):
    monkeypatch.setattr(settings.embeddings, "sweeper_batch_size", 2)
    await _provider(session_factory, seeded_user.id)
    async with session_factory() as s:
        conv = ConversationTable(user_id=seeded_user.id, agent_id=seeded_agent.id, title="c", is_private=False)
        s.add(conv)
        await s.flush()
        base = _now() - timedelta(hours=1)
        s.add_all([MessageTable(conversation_id=conv.id, sender="user", content=f"m{i}", is_error=False,
                                created_at=base + timedelta(minutes=i)) for i in range(5)])
        await s.commit()
    assert await embeddings.run_embedding_pass() == 2
    assert sorted(sweeper[0]["texts"]) == ["m3", "m4"]


@pytest.mark.asyncio
async def test_embed_texts_sends_the_model_in_the_body_and_the_key_in_the_header(agents_service, seeded_user):
    seen: list[httpx.Request] = []

    def reply(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"embeddings": [[0.1, 0.2]], "model": SPEC, "dimensions": 2})

    agents_service.on("POST", "/embed", reply)
    vectors, dims = await embeddings.embed_texts(["hi"], user_id=seeded_user.id, spec=SPEC,
                                                 keys={"openai": "sk-owner"})
    assert (vectors, dims) == ([[0.1, 0.2]], 2)
    assert json.loads(seen[0].content) == {"texts": ["hi"], "model": SPEC}
    assert json.loads(seen[0].headers["x-provider-credentials"]) == {"openai": "sk-owner"}
    assert b"sk-owner" not in seen[0].content


@pytest.mark.asyncio
async def test_a_rejected_key_marks_the_provider_broken(agents_service, seeded_user, monkeypatch):
    broken: list[str] = []

    async def mark_broken(user_id, provider_id, *, reason="provider_401", source="call"):
        broken.append(provider_id)
        return True

    monkeypatch.setattr(embeddings.provider_lifecycle, "mark_broken", mark_broken)
    agents_service.on("POST", "/embed", httpx.Response(
        401, json={"detail": {"code": "provider_key_invalid", "provider": "openai"}}))
    with pytest.raises(embeddings.EmbeddingFailed) as exc:
        await embeddings.embed_texts(["hi"], user_id=seeded_user.id, spec=SPEC, keys={"openai": "bad"})
    assert exc.value.code == "provider_key_invalid" and broken == ["openai"]


# ---------------------------------------------------------------------------
# The choice
# ---------------------------------------------------------------------------
@pytest.mark.asyncio
async def test_the_options_are_the_active_providers_embedding_models(session_factory, seeded_user, catalog):
    await _provider(session_factory, seeded_user.id, spec=None)
    await _provider(session_factory, seeded_user.id, "anthropic", spec=None, models=["claude-x"])
    async with session_factory() as db:
        choice = await embedding_model.embedding_choice(db, seeded_user.id)
    assert choice.state == "unset" and choice.spec is None
    assert [g.id for g in choice.providers] == ["openai"]               # Anthropic offers none
    assert [m.spec for m in choice.providers[0].models] == [OTHER, SPEC]  # newest first, no chat model
    assert choice.providers[0].models[1].dimensions == 1536


@pytest.mark.asyncio
async def test_the_chat_picker_never_shows_an_embedding_model(session_factory, seeded_user, catalog):
    await _provider(session_factory, seeded_user.id, spec=None)
    async with session_factory() as db:
        picker = await model_availability.picker(db, seeded_user.id)
    assert [m.spec for g in picker.providers for m in g.models] == ["openai:gpt-6"]


@pytest.mark.asyncio
@pytest.mark.parametrize("row, state", [
    ({}, "ready"),
    ({"enabled": False, "disabled_at": datetime(2026, 12, 5)}, "provider_inactive"),
    ({"validation": "failed_auth"}, "provider_broken"),
    ({"models": ["gpt-6"]}, "model_unavailable"),
])
async def test_the_state_says_whether_the_model_can_run(session_factory, seeded_user, seeded_agent, catalog, row, state):
    await _provider(session_factory, seeded_user.id, **row)
    await _seed(session_factory, seeded_user, seeded_agent)
    async with session_factory() as db:
        choice = await embedding_model.embedding_choice(db, seeded_user.id)
    assert (choice.spec, choice.provider, choice.state) == (SPEC, "openai", state)
    assert choice.pendingMessages == 6


@pytest.mark.asyncio
async def test_a_new_model_requeues_only_the_other_model_s_vectors(
    session_factory, seeded_user, seeded_agent, sweeper, catalog
):
    await _provider(session_factory, seeded_user.id)
    ids, _ = await _seed(session_factory, seeded_user, seeded_agent)
    await embeddings.run_embedding_pass()
    async with session_factory() as db:
        await embedding_model._set_choice(db, seeded_user.id, OTHER)
        choice = await embedding_model.embedding_choice(db, seeded_user.id)
    assert choice.spec == OTHER and choice.state == "ready"
    assert await _checked(session_factory, ids["ok"]) is None           # re-queued
    assert await _checked(session_factory, ids["empty"]) is not None    # had no vector: stays done
    assert choice.pendingMessages == 3                                  # ok, done + the running one

    await embeddings.run_embedding_pass()
    assert sweeper[-1]["spec"] == OTHER
    assert await _vectors(session_factory) == {ids["ok"]: (OTHER, 4), ids["done"]: (OTHER, 4)}  # replaced


@pytest.mark.asyncio
async def test_the_route_reads_the_choice(client, session_factory, seeded_user, catalog):
    await _provider(session_factory, seeded_user.id)
    got = await client.get(f"/v1/providers/{seeded_user.id}/embedding-model")
    assert got.status_code == 200
    assert {k: got.json()[k] for k in ("spec", "provider", "state")} == {"spec": SPEC, "provider": "openai",
                                                                        "state": "ready"}


# ---------------------------------------------------------------------------
# The search
# ---------------------------------------------------------------------------
def _internal() -> dict[str, str]:
    return {settings.proxy.header_name: settings.proxy.internal_secret.get_secret_value()}


@pytest.mark.asyncio
async def test_search_is_off_without_a_model(client, seeded_user):
    response = await client.post("/v1/internal/memory/search", headers=_internal(),
                                 json={"user_id": seeded_user.id, "query": "budget", "limit": 5})
    assert response.status_code == 409
    assert response.json()["detail"] == {"code": "embedding_model_missing",
                                         "message": embeddings.MESSAGE_EMBEDDING_MISSING}
    # Nothing to choose by hand: it says which providers bring conversation search.
    assert embeddings.MESSAGE_EMBEDDING_MISSING == (
        "Conversation search needs OpenAI or Google turned on in Settings → Providers.")


@pytest.mark.asyncio
async def test_search_compares_only_vectors_of_the_user_s_model(
    session_factory, seeded_user, seeded_agent, sweeper, monkeypatch
):
    await _provider(session_factory, seeded_user.id)
    ids, _ = await _seed(session_factory, seeded_user, seeded_agent)
    await embeddings.run_embedding_pass()
    async with session_factory() as s:
        # Another model's vector for the same user: never compared with this model's query.
        await s.execute(text("UPDATE message_embeddings SET model = :m WHERE message_id = :id"),
                        {"m": OTHER, "id": ids["done"]})
        await s.commit()
    seen: dict = {}

    def sqlite_search(dimensions):
        seen["dimensions"] = dimensions
        return text(
            "SELECT m.id AS message_id, m.conversation_id AS conversation_id, m.sender AS sender, "
            "m.content AS content, m.created_at AS created_at, m.updated_at AS updated_at, c.title AS title, "
            "c.last_message_preview AS last_message_preview, 0.25 AS distance "
            "FROM message_embeddings e JOIN messages m ON m.id = e.message_id "
            "JOIN conversations c ON c.id = m.conversation_id "
            "WHERE c.user_id = :user_id AND e.model = :model AND e.dimensions = :dimensions "
            "AND :qvec IS NOT NULL AND (:exclude_conversation_id IS NULL OR 1) LIMIT :limit"
        )

    monkeypatch.setattr(embeddings, "_message_search_sql", sqlite_search)
    async with session_factory() as db:
        matches = await embeddings.search_user_messages(db, user_id=seeded_user.id, query="embed", limit=5)
    assert [m.messageId for m in matches] == [ids["ok"]] and matches[0].score == 0.75
    assert seen["dimensions"] == 4 and sweeper[-1]["spec"] == SPEC


def test_the_distance_expression_matches_the_dimension_s_index():
    assert embeddings._distance_sql(1536) == "(e.embedding::vector(1536)) <=> CAST(:qvec AS vector(1536))"
    assert embeddings._distance_sql(3072) == "(e.embedding::halfvec(3072)) <=> CAST(:qvec AS halfvec(3072))"
    assert embeddings._distance_sql(384) == "e.embedding <=> CAST(:qvec AS vector)"
