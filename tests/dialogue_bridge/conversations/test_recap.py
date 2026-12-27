"""``Where we left off``: the recap of an old conversation opened again.

Pins when it costs a model call (old, long enough, nothing running, once), that
it is kept on its message and closed for good, and that it never fails the page.
"""
from __future__ import annotations

import json
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import update

import engine.conversations.recap as recap_module
from core.database import ConversationTable, MessageTable
from tests.dialogue_bridge.inference.test_provider_credentials import (  # noqa: F401 (run_env is a fixture)
    OPENAI_KEY,
    _branches,
    run_env,
)


@pytest.fixture()
async def old(client, run_env, session_factory, seeded_user, seeded_agent):  # noqa: F811
    """A long conversation left two days ago: ask for its recap, set its rows, see the model calls."""
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    run_env.slots(uid)
    calls: list[dict] = []
    run_env.agents.on("POST", "/side-questions/answer", lambda r: (
        calls.append(json.loads(r.content)), httpx.Response(200, json={"answer": "The plan is ready."}))[1])
    conversation_id, leaf_a, leaf_b = await _branches(session_factory, seeded_user, seeded_agent)

    class Old:
        url = f"/v1/conversations/{uid}/{conversation_id}/recap"
        leaf, other_leaf, agents = leaf_a, leaf_b, run_env.agents

        def __init__(self):
            self.calls = calls

        async def message(self, **values):
            async with session_factory() as db:
                await db.execute(update(MessageTable).where(MessageTable.id == leaf_a).values(**values))
                await db.commit()

        async def conversation(self, **values):
            async with session_factory() as db:
                await db.execute(update(ConversationTable).where(ConversationTable.id == conversation_id).values(**values))
                await db.commit()

        async def row(self):
            async with session_factory() as db:
                return await db.get(MessageTable, leaf_a)

        async def ask(self, leaf=leaf_a):
            response = await client.post(self.url, json={"leafMessageId": leaf})
            assert response.status_code == 200, response.text
            return response.json()["recap"]

        async def opened(self):
            """The recap that comes with the conversation itself."""
            messages = (await client.get(self.url.removesuffix("/recap"))).json()["messages"]
            return {message["id"]: message["recap"] for message in messages}[leaf_a]

    value = Old()
    # Written by hand: sqlite keeps the server default as the text 'false', which reads back true.
    await value.conversation(is_private=False)
    await value.message(content="word " * 400, created_at=recap_module._utc_now() - timedelta(days=2))
    return value


async def test_it_is_written_once_kept_and_closed_for_good(old, client):
    before = (await old.row()).updated_at
    assert await old.opened() is None
    assert await old.ask() == "The plan is ready."
    assert await old.ask() == "The plan is ready."
    [call] = old.calls
    assert "Answer A" in call["conversation"] and "Answer B" not in call["conversation"]
    row = await old.row()
    assert row.recap == "The plan is ready." and row.updated_at == before
    assert await old.opened() == "The plan is ready."
    assert (await client.delete(f"{old.url}/{old.leaf}")).status_code == 204
    assert await old.ask() is None
    assert await old.opened() == ""
    assert len(old.calls) == 1
    assert (await client.delete(f"{old.url}/nope")).status_code == 404
    assert (await client.post(old.url, json={"leafMessageId": "nope"})).status_code == 404


async def test_it_costs_nothing_when_it_is_not_worth_it(old):
    recent = recap_module._utc_now() - timedelta(hours=23)
    await old.message(streaming_completed_at=recent)
    assert await old.ask() is None
    await old.message(streaming_completed_at=None)
    for off, on in (({"is_private": True}, {"is_private": False}),
                    ({"active_assistant_message_id": old.leaf}, {"active_assistant_message_id": None})):
        await old.conversation(**off)
        assert await old.ask() is None
        await old.conversation(**on)
    await old.message(content="short")
    assert await old.ask() is None
    assert old.calls == []


async def test_a_failed_call_is_no_recap_and_no_error(old):
    old.agents.on("POST", "/side-questions/answer", lambda r: httpx.Response(502, json={"detail": "x"}))
    assert await old.ask() is None
    assert (await old.row()).recap is None
