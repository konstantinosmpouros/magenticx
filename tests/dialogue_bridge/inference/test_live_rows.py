"""The person's conversation list, live on every screen of theirs.

Pinned: an answer that begins, waits or ends puts its conversation's row on the
person's stream as it now is, and so do a rename, a pin, an archive, a read mark
and a delete; a private one is never told; and an open conversation's stream
carries those frames too, so a screen needs one connection.
"""
from __future__ import annotations

import asyncio
import json
from typing import Any

import pytest

from core.database import ConversationTable, MessageTable
from engine.conversations.live_rows import tell_screens_of_run
from engine.inference.channel import channel_frames, conversation_channel, publish_row_removed, row_frames, rows_key


async def _seed(session_factory, user, agent, **over: Any) -> tuple[str, str]:
    """A conversation with an answer on its way; returns its id and the answer's."""
    async with session_factory() as s:
        conversation = ConversationTable(user_id=user.id, agent_id=agent.id, agent_name=agent.name, title="Trip",
                                         **{"is_private": False, **over})
        s.add(conversation)
        await s.flush()
        answer = MessageTable(conversation_id=conversation.id, sender="ai", content="", agent_id=agent.id,
                              agent_name=agent.name, streaming_status="running")
        s.add(answer)
        await s.flush()
        conversation.active_assistant_message_id = answer.id
        await s.commit()
        return conversation.id, answer.id


async def _told(user_id: str) -> list[dict[str, Any]]:
    entries = await conversation_channel._client.xrange(rows_key(user_id)) if conversation_channel._client else []
    return [json.loads(fields["payload"]) for _id, fields in entries]


async def test_an_answer_that_waits_and_ends_is_told(session_factory, seeded_user, seeded_agent):
    conversation_id, run_id = await _seed(session_factory, seeded_user, seeded_agent)
    await tell_screens_of_run(run_id, session_factory, waiting=True)
    async with session_factory() as s:
        conversation = await s.get(ConversationTable, conversation_id)
        conversation.active_assistant_message_id, conversation.is_unread = None, True
        await s.commit()
    await tell_screens_of_run(run_id, session_factory)

    waits, ended = await _told(seeded_user.id)
    assert (waits["type"], waits["conversation"]["id"]) == ("conversation", conversation_id)
    assert (waits["waiting"], waits["conversation"]["activeRunId"], waits["conversation"]["isStreaming"]) == (True, run_id, True)
    assert (ended["waiting"], ended["conversation"]["isStreaming"], ended["conversation"]["isUnread"]) == (False, False, True)


async def test_a_private_conversation_is_not_told(session_factory, seeded_user, seeded_agent):
    _, run_id = await _seed(session_factory, seeded_user, seeded_agent, is_private=True)
    await tell_screens_of_run(run_id, session_factory)
    assert await _told(seeded_user.id) == []


@pytest.mark.parametrize(("path", "body", "field", "value"), [
    ("title", {"title": "Trip to Chania"}, "title", "Trip to Chania"),
    ("pin", None, "isPinned", True),
    ("archive", None, "isArchived", True),
    ("unread", None, "isUnread", True),
])
async def test_a_change_made_on_one_screen_is_told(
    client, session_factory, seeded_user, seeded_agent, path, body, field, value
):
    conversation_id, _ = await _seed(session_factory, seeded_user, seeded_agent)
    response = await client.patch(f"/v1/conversations/{seeded_user.id}/{conversation_id}/{path}", json=body)
    assert response.status_code == 200, response.text
    [frame] = await _told(seeded_user.id)
    assert frame["conversation"][field] == value == response.json()[field]
    # It says nothing of an answer that may wait for an approval meanwhile.
    assert frame["waiting"] is None


async def test_reading_an_unread_one_is_told_once(client, session_factory, seeded_user, seeded_agent):
    conversation_id, _ = await _seed(session_factory, seeded_user, seeded_agent, is_unread=True)
    for _ in range(2):
        response = await client.post(f"/v1/notifications/{seeded_user.id}/seen", json={"conversation_id": conversation_id})
        assert response.status_code == 204, response.text
    [frame] = await _told(seeded_user.id)
    assert frame["conversation"]["isUnread"] is False


async def test_an_open_conversation_hears_the_list_too(seeded_user):
    both, alone = channel_frames("conv-1", None, [], seeded_user.id), row_frames(seeded_user.id)
    assert (await anext(both))["type"] == "queue"
    listening = asyncio.create_task(anext(alone))
    await asyncio.sleep(0.05)
    await publish_row_removed(seeded_user.id, "conv-2")
    await conversation_channel.publish("conv-1", {"type": "queue", "queued_messages": []})

    gone = {"type": "conversation_removed", "conversation_id": "conv-2"}
    heard = [await asyncio.wait_for(anext(both), timeout=5) for _ in range(2)]
    # Only the conversation's own frames move its cursor.
    assert gone in heard and [frame["type"] for frame in heard if "seq" in frame] == ["queue"]
    assert await asyncio.wait_for(listening, timeout=5) == gone
    await both.aclose()
    await alone.aclose()
