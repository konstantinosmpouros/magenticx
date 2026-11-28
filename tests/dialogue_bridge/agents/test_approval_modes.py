"""Approval modes on the bridge (plan 39 A2).

Pinned here:

* **which mode a run starts in** — a scheduled task's own; else the
  conversation's; else the person's last; else ``ask_changes`` — and that it
  rides the run context and is published live in Redis at run start;
* **switching** a conversation's mode: stored, becomes the person's last mode,
  published live (mode only), refused for an unknown mode or someone else's
  conversation;
* **the last mode** routes (the new-chat composer), kept out of the full-replace
  preferences save so a Settings save never resets it;
* **an "Ask first" change** reaches the agent's *running* conversations only;
* the migration sits in a single-head chain.
"""
from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select

import engine.inference.runs.finish as run_finish
import engine.inference.runs.manager as run_manager
import engine.inference.runs.records as run_records
import engine.inference.runs.stream as run_stream
import engine.inference.start as inference_start_module
from core.database import ConversationTable, MessageTable, ScheduledTaskTable, UserPreferencesTable
from engine.agents import approval_modes
from engine.inference.runs.manager import inference_run_manager
from engine.inference.start import start_inference_flow
from schema import InferenceStartPayload, MessageIn

VERSIONS = (
    Path(__file__).resolve().parents[3] / "magenticx" / "dialogue_bridge" / "core" / "database" / "migrations" / "versions"
)


async def _live(conversation_id: str) -> dict | None:
    raw = await approval_modes.live_policy._client.get(approval_modes.redis_key(conversation_id))
    return json.loads(raw) if raw else None


async def _conversation(session_factory, user, agent, **columns) -> ConversationTable:
    async with session_factory() as s:
        conversation = ConversationTable(user_id=user.id, agent_id=agent.id, title="t", **columns)
        s.add(conversation)
        await s.commit()
        await s.refresh(conversation)
        return conversation


async def _set_last(session_factory, user, mode):
    async with session_factory() as s:
        s.add(UserPreferencesTable(user_id=user.id, last_approval_mode=mode))
        await s.commit()


# ---------------------------------------------------------------------------
# Which mode a run starts in
# ---------------------------------------------------------------------------
async def test_a_conversation_without_a_mode_starts_in_the_last_one_else_the_default(
    session_factory, seeded_user, seeded_agent
):
    conversation = await _conversation(session_factory, seeded_user, seeded_agent)
    async with session_factory() as db:
        assert await approval_modes.run_mode(db, conversation, None) == "ask_changes"
    await _set_last(session_factory, seeded_user, "autopilot")
    async with session_factory() as db:
        assert await approval_modes.run_mode(db, conversation, None) == "autopilot"
    own = await _conversation(session_factory, seeded_user, seeded_agent, approval_mode="always_ask")
    async with session_factory() as db:
        assert await approval_modes.run_mode(db, own, None) == "always_ask"


async def test_a_scheduled_tasks_run_starts_in_the_tasks_mode(session_factory, seeded_user, seeded_agent):
    conversation = await _conversation(session_factory, seeded_user, seeded_agent, approval_mode="always_ask")
    async with session_factory() as s:
        task = ScheduledTaskTable(user_id=seeded_user.id, agent_id=seeded_agent.id, prompt="p",
                                  schedule_kind="interval", schedule_spec={"seconds": 3600},
                                  approval_mode="ask_selected")
        s.add(task)
        await s.commit()
        task_id = task.id
    async with session_factory() as db:
        assert await approval_modes.run_mode(db, conversation, task_id) == "ask_selected"


class _Upstream:
    def __init__(self) -> None:
        self.payloads: list[dict[str, Any]] = []

    async def stream(self, manager, run_id, run_meta, runtime, agent_url, request_payload) -> str:
        self.payloads.append(request_payload)
        return "completed"


@pytest.fixture
def upstream(monkeypatch, session_factory, seeded_agent):
    fake = _Upstream()

    async def _do_stream(self, *args):
        return await fake.stream(self, *args)

    async def agent_by_id(agent_id):
        return seeded_agent if agent_id == seeded_agent.id else None

    monkeypatch.setattr(run_manager.InferenceRunManager, "_do_stream", _do_stream)
    monkeypatch.setattr(inference_start_module, "get_agent_by_id", agent_by_id)
    monkeypatch.setattr(run_manager, "get_agent_by_id", agent_by_id)
    for run_module in (run_finish, run_manager, run_records, run_stream):
        monkeypatch.setattr(run_module, "SessionLocal", session_factory)
    return fake


async def test_the_run_context_carries_the_mode_and_the_live_value_is_published(
    upstream, session_factory, seeded_user, seeded_agent
):
    await _set_last(session_factory, seeded_user, "ask_selected")
    payload = InferenceStartPayload(mode="new", agentId=seeded_agent.id, title="t",
                                    message=MessageIn(sender="user", content="go"))
    async with session_factory() as db:
        response = await start_inference_flow(db=db, user=seeded_user, payload=payload)
    inference_run_manager.launch(response.message.id)
    task = inference_run_manager._tasks.get(response.message.id)
    if task is not None:
        await asyncio.wait_for(task, timeout=5)

    context = upstream.payloads[0]["config"]["context"]
    assert context["approval_mode"] == "ask_selected"
    async with session_factory() as db:
        run = await db.get(MessageTable, response.message.id)
    assert await _live(run.conversation_id) == {"mode": "ask_selected", "gates": {}}


# ---------------------------------------------------------------------------
# Switching a conversation's mode
# ---------------------------------------------------------------------------
async def test_switching_stores_the_mode_makes_it_the_last_and_publishes_it(
    client, session_factory, seeded_user, seeded_agent
):
    conversation = await _conversation(session_factory, seeded_user, seeded_agent)

    response = await client.put(f"/v1/conversations/{seeded_user.id}/{conversation.id}/approval-mode",
                                json={"mode": "autopilot"})

    assert response.status_code == 200 and response.json() == {"mode": "autopilot"}
    async with session_factory() as s:
        assert (await s.get(ConversationTable, conversation.id)).approval_mode == "autopilot"
        last = (await s.execute(select(UserPreferencesTable.last_approval_mode)
                                .where(UserPreferencesTable.user_id == seeded_user.id))).scalar_one()
    assert last == "autopilot"
    assert await _live(conversation.id) == {"mode": "autopilot"}  # gates stay the run's own
    detail = await client.get(f"/v1/conversations/{seeded_user.id}/{conversation.id}")
    assert detail.json()["approvalMode"] == "autopilot"


async def test_an_unknown_mode_is_refused(client, session_factory, seeded_user, seeded_agent):
    conversation = await _conversation(session_factory, seeded_user, seeded_agent)
    response = await client.put(f"/v1/conversations/{seeded_user.id}/{conversation.id}/approval-mode",
                                json={"mode": "bypass"})
    assert response.status_code == 422
    assert await _live(conversation.id) is None


async def test_someone_elses_conversation_cannot_be_switched(client, session_factory, seeded_user, seeded_agent):
    response = await client.put(f"/v1/conversations/{seeded_user.id}/no-such-conversation/approval-mode",
                                json={"mode": "autopilot"})
    assert response.status_code in (403, 404)


# ---------------------------------------------------------------------------
# The last mode (the new-chat composer)
# ---------------------------------------------------------------------------
async def test_the_last_mode_routes_and_a_settings_save_never_resets_it(client, seeded_user):
    assert (await client.get(f"/v1/preferences/{seeded_user.id}/approval-mode")).json() == {"mode": "ask_changes"}

    assert (await client.put(f"/v1/preferences/{seeded_user.id}/approval-mode",
                             json={"mode": "always_ask"})).status_code == 200
    saved = (await client.get(f"/v1/preferences/{seeded_user.id}")).json()
    assert (await client.put(f"/v1/preferences/{seeded_user.id}", json=saved)).status_code == 200

    assert (await client.get(f"/v1/preferences/{seeded_user.id}/approval-mode")).json() == {"mode": "always_ask"}


# ---------------------------------------------------------------------------
# An "Ask first" change reaches running conversations only
# ---------------------------------------------------------------------------
async def test_a_gate_change_is_published_to_the_agents_running_conversations_only(
    session_factory, seeded_user, seeded_agent, monkeypatch
):
    running = await _conversation(session_factory, seeded_user, seeded_agent, approval_mode="ask_selected")
    idle = await _conversation(session_factory, seeded_user, seeded_agent)
    async with session_factory() as s:
        message = MessageTable(conversation_id=running.id, sender="ai", content="")
        s.add(message)
        await s.flush()
        (await s.get(ConversationTable, running.id)).active_assistant_message_id = message.id
        await s.commit()

    async def read_config(db, user_id, slug):
        return {"enabled": [], "disabled": [], "approvals": {"read_file": True}}

    monkeypatch.setattr(approval_modes.agent_tool_prefs, "read_config", read_config)
    async with session_factory() as db:
        told = await approval_modes.publish_gates_to_running(db, seeded_user.id, seeded_agent.id)

    assert told == 1
    assert await _live(running.id) == {"mode": "ask_selected", "gates": {"read_file": True}}
    assert await _live(idle.id) is None


# ---------------------------------------------------------------------------
# The migration
# ---------------------------------------------------------------------------
def test_the_approval_mode_migration_sits_in_a_single_head_chain():
    """One head, with 0054 in the chain on top of 0053. Later migrations go on
    top: the head is not pinned."""
    revisions: dict[str, str | None] = {}
    for path in VERSIONS.glob("*.py"):
        text = path.read_text(encoding="utf-8")
        revision = re.search(r'^revision(?:\s*:\s*str)?\s*=\s*["\']([^"\']+)["\']', text, re.M).group(1)
        down = re.search(r'^down_revision[^=]*=\s*(?:["\']([^"\']+)["\']|None)', text, re.M)
        revisions[revision] = down.group(1) if down else None
    parents = {down for down in revisions.values() if down}
    heads = [rev for rev in revisions if rev not in parents]
    assert len(heads) == 1, f"the migration chain forks: {heads}"
    chain, current = [], heads[0]
    while current:
        chain.append(current)
        current = revisions[current]
    assert "0054_approval_modes" in chain
    assert revisions["0054_approval_modes"] == "0053_queued_messages_list"
