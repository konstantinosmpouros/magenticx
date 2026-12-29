"""Recent activity: what an answer did with a connector, listed on that connector's page.

Pinned: one row per tool with its calls and failures, each call counted once,
kept also when the answer was stopped; only the connector asked for and only
the caller's own; newest first and capped; a private chat neither named nor
linked.
"""
from __future__ import annotations

from datetime import datetime, timedelta

import pytest

import engine.inference.runs.finish as run_finish
from core.database import ConnectorActivityTable, ConversationTable, MessageTable, UserTable
from engine.agents.connector_activity import MAX_ITEMS, connector_call, record_activity
from engine.inference.runs.finish import _finish_run
from engine.inference.runs.runtime import InferenceRunRuntime

NOW = datetime(2026, 12, 29, 12, 0)


def _tool(call_id: str, key: str | None, status: str = "ok") -> dict:
    value = {"tool_call_id": call_id, "tool_name": "x", "duration_ms": 1, "status": status, "output_chars": 1}
    return {"type": "CUSTOM", "name": "TOOL_USAGE", "value": {**value, **({"mcp_key": key} if key else {})}}


async def _chat(session_factory, user, agent, title: str = "Party invitation", private: bool = False) -> str:
    async with session_factory() as db:
        chat = ConversationTable(user_id=user.id, agent_id=agent.id, title=title, is_private=private)
        db.add(chat)
        await db.commit()
        return chat.id


async def _items(client, user, server_id: str = "gmail") -> list[dict]:
    answer = await client.get(f"/v1/plugins/{user.id}/mcp-servers/{server_id}/activity")
    assert answer.status_code == 200, answer.text
    return answer.json()["items"]


@pytest.mark.parametrize("status", ["completed", "cancelled"])
async def test_an_answer_leaves_what_it_did(client, session_factory, seeded_user, seeded_agent, monkeypatch, status):
    monkeypatch.setattr(run_finish, "SessionLocal", session_factory)
    chat = await _chat(session_factory, seeded_user, seeded_agent)
    async with session_factory() as db:
        run = MessageTable(conversation_id=chat, sender="ai", content="", agent_id=seeded_agent.id,
                           agent_name=seeded_agent.name, streaming_status="running")
        db.add(run)
        await db.commit()
        run_id = run.id
    runtime = InferenceRunRuntime()
    for event in (_tool("c1", "gmail/search_threads"), _tool("c1", "gmail/search_threads"),
                  _tool("c2", "gmail/search_threads"), _tool("c3", "gmail/send_message", "error"),
                  _tool("c4", "github/list_commits"), _tool("c5", None)):
        runtime.apply_event(event)
    await _finish_run(run_id, runtime, status)

    items = {item["tool"]: item for item in await _items(client, seeded_user)}
    assert {tool: (item["calls"], item["errors"]) for tool, item in items.items()} == {
        "search_threads": (2, 0), "send_message": (1, 1)}
    assert items["send_message"]["conversation_id"] == chat
    assert items["send_message"]["conversation_title"] == "Party invitation"
    assert [item["tool"] for item in await _items(client, seeded_user, "github")] == ["list_commits"]


async def test_newest_first_and_capped(client, session_factory, seeded_user, seeded_agent):
    chat = await _chat(session_factory, seeded_user, seeded_agent)
    async with session_factory() as db:
        for index in range(MAX_ITEMS + 2):
            db.add(ConnectorActivityTable(user_id=seeded_user.id, conversation_id=chat, source_id=f"m{index}",
                                          server_id="gmail", tool=f"t{index}", calls=1, errors=0,
                                          created_at=NOW + timedelta(minutes=index)))
        await db.commit()
    items = await _items(client, seeded_user)
    assert len(items) == MAX_ITEMS and items[0]["tool"] == f"t{MAX_ITEMS + 1}"


async def test_a_private_chat_is_not_named(client, session_factory, seeded_user, seeded_agent):
    chat = await _chat(session_factory, seeded_user, seeded_agent, title="Secret", private=True)
    async with session_factory() as db:
        await record_activity(db, user_id=seeded_user.id, conversation_id=chat, source_id="m1",
                              calls=[("gmail", "send_message", False)])
        await db.commit()
    [item] = await _items(client, seeded_user)
    assert item["conversation_id"] is None and item["conversation_title"] is None


async def test_somebody_elses_activity_is_not_listed(client, session_factory, seeded_user, seeded_agent):
    async with session_factory() as db:
        other = UserTable(id="other", username="activity-other", oidc_subject="oid-activity-other", is_active=True)
        db.add(other)
        await db.commit()
    chat = await _chat(session_factory, other, seeded_agent)
    async with session_factory() as db:
        await record_activity(db, user_id="other", conversation_id=chat, source_id="m1",
                              calls=[("gmail", "send_message", False)])
        await db.commit()
    assert await _items(client, seeded_user) == []


@pytest.mark.parametrize("value", [None, {}, {"mcp_key": None}, {"mcp_key": "gmail"}, {"mcp_key": "/x"}, {"mcp_key": "gmail/"}])
def test_a_key_that_names_no_connector_tool_is_nothing(value):
    assert connector_call(value) is None
