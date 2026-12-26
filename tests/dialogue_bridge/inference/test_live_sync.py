"""One conversation live on every screen, the bridge half.

Two devices of one user have the same conversation open. Pinned here:

* every start a person makes (new, send, edit, retry) is announced once on the
  conversation channel as ``run_started`` with ``from_queue`` false, after its
  rows are stored, so a screen that gets the frame can read them at once;
* a start that was queued or refused announces no run;
* a send from a screen that was behind goes to the end of the thread it was
  written in instead of opening a branch, while a branch the person chose to
  read stays the one that is continued.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any

import pytest

import engine.inference.composer_queue as composer_queue
import engine.inference.runs.manager as run_manager
import engine.inference.start as inference_start
from core.database import ConversationTable, MessageTable
from engine.inference.channel import channel_key, conversation_channel
from engine.inference.history import newest_message_below


@pytest.fixture(autouse=True)
def launched(monkeypatch, seeded_agent):
    """Every start uses the seeded agent; its run is recorded, never streamed."""
    async def get_agent(_agent_id):
        return seeded_agent

    for module in (composer_queue, inference_start):
        monkeypatch.setattr(module, "get_agent_by_id", get_agent)
    ids: list[str] = []
    monkeypatch.setattr(run_manager.inference_run_manager, "launch", ids.append)
    return ids


@pytest.fixture
def start(client, seeded_user, seeded_agent):
    """POST a start as the seeded user."""
    async def post(mode: str, **body):
        payload: dict[str, Any] = {"mode": mode, "agentId": seeded_agent.id, **body}
        if mode != "retry":
            payload["message"] = {"sender": "user", "content": body.pop("text", "next question")}
            payload.pop("text", None)
        return await client.post(f"/v1/inference/runs/{seeded_user.id}/start", json=payload)

    return post


async def _seed(session_factory, user, agent) -> dict[str, str]:
    """u1 -> a1 -> { u2 -> a2, u2b -> a2b }: a fork under a1, the edit (u2b) newest."""
    t0 = datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(minutes=10)
    ids: dict[str, str] = {}
    async with session_factory() as s:
        conv = ConversationTable(user_id=user.id, agent_id=agent.id, agent_name=agent.name, title="c")
        s.add(conv)
        await s.flush()
        ids["conv"] = conv.id
        for minute, (name, parent) in enumerate(
            [("u1", None), ("a1", "u1"), ("u2", "a1"), ("a2", "u2"), ("u2b", "a1"), ("a2b", "u2b")]
        ):
            answer = name.startswith("a")
            row = MessageTable(
                conversation_id=conv.id, sender="ai" if answer else "user", content=name,
                parent_message_id=ids[parent] if parent else None, created_at=t0 + timedelta(minutes=minute),
                **({"agent_id": agent.id, "agent_name": agent.name, "streaming_status": "completed"} if answer else {}),
            )
            s.add(row)
            await s.flush()
            ids[name] = row.id
        await s.commit()
    return ids


async def _frames(conversation_id: str) -> list[dict[str, Any]]:
    entries = await conversation_channel._client.xrange(channel_key(conversation_id))
    return [json.loads(fields["payload"]) for _id, fields in entries]


async def _parent_of(session_factory, message_id: str) -> str | None:
    async with session_factory() as s:
        return (await s.get(MessageTable, message_id)).parent_message_id


async def test_every_start_a_person_makes_is_announced_once(
    start, session_factory, seeded_user, seeded_agent, launched
):
    ids = await _seed(session_factory, seeded_user, seeded_agent)
    starts = {
        "send": {"conversationId": ids["conv"], "parentMessageId": ids["a2b"]},
        "edit": {"conversationId": ids["conv"], "targetMessageId": ids["u2"]},
        "retry": {"conversationId": ids["conv"], "targetMessageId": ids["a2"]},
        "new": {},
    }
    for mode, body in starts.items():
        response = await start(mode, **body)
        assert response.status_code == 201, (mode, response.text)
        run = response.json()["run"]
        frame = (await _frames(run["conversationId"]))[-1]
        assert (frame["type"], frame["from_queue"]) == ("run_started", False), mode
        # The same run the starter got, under the same id: that is how its own
        # screen recognises the frame.
        assert frame["run"]["id"] == run["id"] == launched[-1]
        # Its rows are stored already: another screen reads them right away.
        prompt_id = await _parent_of(session_factory, run["id"])
        assert prompt_id == frame["run"]["parentMessageId"]
        async with session_factory() as s:
            (await s.get(MessageTable, run["id"])).streaming_status = "completed"
            await s.commit()
    # One frame per start in the shared conversation, no more.
    assert [f["type"] for f in await _frames(ids["conv"])] == ["run_started"] * 3


async def test_a_queued_or_refused_start_announces_no_run(
    start, session_factory, seeded_user, seeded_agent, launched
):
    ids = await _seed(session_factory, seeded_user, seeded_agent)
    async with session_factory() as s:
        (await s.get(MessageTable, ids["a2b"])).streaming_status = "running"
        await s.commit()
    send = {"conversationId": ids["conv"], "parentMessageId": ids["a2b"]}
    assert (await start("send", **send)).status_code == 409
    assert (await start("send", **send, queue_if_busy=True)).status_code == 202
    assert launched == []
    assert [f["type"] for f in await _frames(ids["conv"])] == ["queue"]


async def test_a_send_from_a_screen_that_was_behind_continues_the_thread(
    start, session_factory, seeded_user, seeded_agent
):
    ids = await _seed(session_factory, seeded_user, seeded_agent)
    # The screen still shows a1 as the last message; the conversation went on.
    response = await start("send", conversationId=ids["conv"], parentMessageId=ids["a1"],
                           messagePath=[ids["u1"], ids["a1"]])
    assert response.status_code == 201, response.text
    run = response.json()["run"]
    prompt_id = run["parentMessageId"]
    assert await _parent_of(session_factory, prompt_id) == ids["a2b"]
    assert run["messagePath"] == [ids["u1"], ids["a1"], ids["u2b"], ids["a2b"], prompt_id, run["id"]]


async def test_a_send_on_a_branch_the_person_chose_stays_on_it(
    start, session_factory, seeded_user, seeded_agent
):
    ids = await _seed(session_factory, seeded_user, seeded_agent)
    # a2 is the end of the older branch; the newer one (a2b) must not pull it over.
    response = await start("send", conversationId=ids["conv"], parentMessageId=ids["a2"])
    assert response.status_code == 201, response.text
    assert await _parent_of(session_factory, response.json()["run"]["parentMessageId"]) == ids["a2"]


def test_newest_message_below_follows_the_latest_reply_and_survives_a_cycle():
    def row(message_id, parent):
        return MessageTable(id=message_id, parent_message_id=parent)

    tree = [row("u1", None), row("a1", "u1"), row("a1b", "u1"), row("u2", "a1b")]
    assert newest_message_below(tree, "u1") == "u2"
    assert newest_message_below(tree, "a1") == "a1"
    assert newest_message_below([row("x", "y"), row("y", "x")], "x") in {"x", "y"}
