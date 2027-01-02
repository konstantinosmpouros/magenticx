"""Workflows built by the agent of the conversation: which run may, and what the bridge gives it.

* a run's context says ``build_workflows`` only for a deep agent in a chat with
  its user, with the newest workflow card of the turn's branch as its target;
* ``POST /v1/internal/conversations/{id}/workflow-options`` lists the user's
  agents and models for the answer being written, and nothing to anybody else.
"""
from __future__ import annotations

import pytest
from sqlalchemy import update

import engine.automation.workflow_builds as workflow_builds
from core.database import AgentTable, ConversationTable, MessageTable, UserAgentToolPrefTable
from core.settings import settings
from engine.agents import catalog, model_availability
from engine.automation.workflow_builds import workflow_build_context


def _card(name: str, workflow_id: str) -> list[dict]:
    return [{"type": "CUSTOM", "name": name, "value": {"buildId": "r1", "workflowId": workflow_id}}]


@pytest.fixture
def agent() -> AgentTable:
    return AgentTable(id="a", slug="a", name="Omni", type="deep agent", hidden=False)


def _context(agent, *, messages=(), run=None, **conversation):
    run = run or MessageTable(id="run", sender="ai", parent_message_id="u2")
    return workflow_build_context(run, ConversationTable(messages=list(messages), **conversation), agent)


def test_only_a_deep_agent_in_a_chat_with_its_user_may_build(agent):
    assert _context(agent) == {"build_workflows": True}
    assert _context(agent, is_private=True) == {}
    assert _context(agent, is_trial=True) == {}
    assert _context(agent, run=MessageTable(id="run", sender="ai", scheduled_task_id="s1")) == {}
    assert _context(None) == {}
    agent.hidden = True
    assert _context(agent) == {}
    agent.hidden, agent.type = False, "langgraph agent"
    assert _context(agent) == {}


def test_the_target_is_the_newest_card_of_the_branch_whoever_made_it(agent):
    messages = [
        MessageTable(id="u1", sender="user"),
        MessageTable(id="a1", sender="ai", agent_id="old-builder", parent_message_id="u1",
                     raw_events=[*_card("WORKFLOW_BUILD", "wf-0"), *_card("WORKFLOW_DRAFT", "wf-1")]),
        # Another answer to the same message: another branch.
        MessageTable(id="a1b", sender="ai", agent_id="a", parent_message_id="u1",
                     raw_events=_card("WORKFLOW_DRAFT", "wf-sibling")),
        MessageTable(id="u2", sender="user", parent_message_id="a1"),
    ]
    assert _context(agent, messages=messages)["workflow_target"] == {"result_id": "wf-1"}
    research = [{"type": "CUSTOM", "name": "RESEARCH_REPORT", "value": {"documentPath": "a.md"}}]
    messages[1].raw_events = research
    assert _context(agent, messages=messages) == {"build_workflows": True}


@pytest.fixture
async def answer(session_factory, seeded_user, seeded_agent, monkeypatch) -> MessageTable:
    """An answer being written by a deep agent of the user's conversation."""
    seeded_agent.type = "deep agent"

    async def agent_by_id(agent_id):
        return seeded_agent if agent_id == seeded_agent.id else None

    monkeypatch.setattr(workflow_builds, "get_agent_by_id", agent_by_id)
    async with session_factory() as db:
        conversation = ConversationTable(user_id=seeded_user.id, agent_id=seeded_agent.id,
                                         agent_name=seeded_agent.name, title="Chat", is_private=False)
        db.add(conversation)
        await db.flush()
        run = MessageTable(conversation_id=conversation.id, sender="ai", content="", agent_id=seeded_agent.id,
                           streaming_status="running")
        db.add(run)
        await db.commit()
        await db.refresh(run)
        return run


@pytest.fixture
def ask(client, answer, seeded_user):
    async def _ask(expect: int = 200, *, user_id: str | None = None, run_id: str | None = None, internal: bool = True):
        header = {settings.proxy.header_name: settings.proxy.internal_secret.get_secret_value()}
        response = await client.post(
            f"/v1/internal/conversations/{answer.conversation_id}/workflow-options",
            json={"user_id": user_id or seeded_user.id, "run_id": run_id or answer.id},
            headers=header if internal else {},
        )
        assert response.status_code == expect, response.text
        return response.json()
    return _ask


async def test_the_options_are_the_users_agents_and_models(ask, monkeypatch, session_factory, seeded_user, seeded_agent):
    hidden = AgentTable(id="h", slug="h", name="Deep research", hidden=True)

    async def platform_agents(_db):
        return [hidden, AgentTable(id="other", slug="other", name="Another", description="", is_active=True), seeded_agent]

    async def connector_tools(_db, _user_id):
        return {"gmail": ["gmail/search", "gmail/send"], "notion": ["notion/read"]}

    monkeypatch.setattr(workflow_builds, "list_platform_agents", platform_agents)
    monkeypatch.setattr(workflow_builds.connectors, "connector_tool_keys", connector_tools)
    async with session_factory() as db:
        db.add(AgentTable(id="mine", slug="mine", name="Mine", is_active=True, description="d" * 600, icon="",
                          owner_user_id=seeded_user.id))
        db.add_all(UserAgentToolPrefTable(user_id=seeded_user.id, agent_slug="mine", tool_key=key, state="disabled")
                   for key in ("gmail/send", "notion/read"))
        await db.commit()

    async def choices(db, user_id):
        return [{"id": "openai:gpt-6", "label": "GPT-6", "provider": "openai", "default": False},
                {"id": "anthropic:claude", "label": "Claude", "provider": "anthropic", "default": True}]

    monkeypatch.setattr(model_availability, "builder_model_choices", choices)
    options = await ask()
    assert [(a["id"], a["kind"]) for a in options["agents"]] == [
        (seeded_agent.id, "platform"), ("other", "platform"), ("mine", "custom")]  # the conversation's own first
    here, _, mine = options["agents"]
    assert set(here) == {"id", "name", "description", "kind", "current", "connectors", "tools_off"}
    assert (here["current"], here["connectors"], here["tools_off"]) == (True, ["gmail", "notion"], [])
    # One tool off leaves the connector; all of them off takes it away.
    assert (mine["current"], mine["connectors"], mine["tools_off"]) == (False, ["gmail"], ["gmail/send", "notion/read"])
    assert len(mine["description"]) == 500
    # The default leads, so the list's cap can never drop it.
    assert options["models"] == [
        {"spec": "anthropic:claude", "name": "Claude", "provider": "anthropic", "default": True},
        {"spec": "openai:gpt-6", "name": "GPT-6", "provider": "openai", "default": False},
    ]


async def test_the_platform_agents_are_there_before_anybody_opened_the_agent_list(session_factory, seeded_agent, monkeypatch):
    """The live failure: after a restart the build was told of no platform agent, its own among them."""
    monkeypatch.setattr(catalog, "_AGENT_CACHE", {})
    async with session_factory() as db:
        assert seeded_agent.id in {agent.id for agent in await catalog.list_platform_agents(db)}
    assert catalog.get_cached_agents() == []  # still empty: the agent list's own sync is not skipped


async def test_nobody_else_gets_them(ask, session_factory, answer, seeded_agent):
    await ask(403, internal=False)
    await ask(404, user_id="somebody-else")
    await ask(404, run_id="another-run")
    seeded_agent.type = "langgraph agent"
    await ask(403)
    seeded_agent.type = "deep agent"
    async with session_factory() as db:
        await db.execute(update(MessageTable).where(MessageTable.id == answer.id).values(streaming_status="completed"))
        await db.commit()
    await ask(404)
