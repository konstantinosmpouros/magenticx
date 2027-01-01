"""Agent commands in the bridge (plan 50 R10): ``/research`` and the hidden agent behind it.

The agents service's command catalog is stubbed; the start flow, the database
and the routes are real. Pinned:

* an ``agent`` command runs its one turn on the platform agent its catalog row
  names (never a hardcoded slug); the conversation keeps its own agent and the
  user message records ``{"name": "research"}``; an unregistered agent is 503;
* a hidden agent answers only its command or a **follow-up** (a reply to one
  of its own answers); otherwise 400 like an unknown agent — also on a new
  conversation; it never appears in ``GET /v1/agents``;
* a hidden agent **no command names any more** (the Workflow researcher) means the
  conversation's own agent: for a send, an edit, a retry and a queued message;
* an agent command's start is counted against its own hourly limit
  (``runsPerHour``: ``/research`` 5, plan 06): past it 429 with ``Retry-After``;
  a command needing a web search server the user lacks is a 409;
* no active provider: the usual 428 and nothing written; a slot without a
  default (D4) runs on the user's default chat model, sent as an override;
* a hidden agent's run's context: the command it answers and the result of the
  answer it continues (``command_target``);
* ``POST …/save`` and ``…/discard`` are proxied as the session's user, CSRF
  guarded on the mutate bucket; a discard also drops the schedule, trigger
  and runs; 404 / 409 ``not_discardable`` come back as is.
"""
from __future__ import annotations

from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException
from sqlalchemy import func, select

import core.security.rate_limit as rate_limit
import engine.agents.command_agents as command_agents
import engine.agents.commands as commands_mod
import engine.inference.composer_queue as composer_queue
import engine.inference.start as inference_start_module
import router.agents.catalog as agents_catalog_router
from core.auth.session import require_csrf_protection
from core.settings import settings
from core.database import AgentTable, ConversationTable, MessageTable, WorkflowRunTable
from engine.agents import model_availability
from engine.agents.command_agents import (
    command_agent_context,
    command_limiter,
    is_follow_up,
    is_retired,
)
from engine.inference.start import start_inference_flow
from schema import CommandOut, InferenceStartPayload, MessageIn

RESEARCH_SLUG = "deep-research-v1"
RETIRED_SLUG = "workflow-builder-v1"
RESEARCH_COMMAND = CommandOut(
    name="research", kind="agent", description="Research", agent=RESEARCH_SLUG, agentName="Deep research",
    runsPerHour=5, countsOn="start",
)
CATALOG = [RESEARCH_COMMAND, CommandOut(name="workflow", kind="prompt", description="Build a workflow")]
WF_ID = "wf-agent-1"


async def _hidden_agent(session_factory, slug: str, name: str) -> AgentTable:
    """A hidden platform agent as the manifest sync stores it."""
    async with session_factory() as session:
        agent = AgentTable(slug=slug, name=name, description="", icon="", is_active=True, hidden=True)
        session.add(agent)
        await session.commit()
        await session.refresh(agent)
        return agent


@pytest.fixture
async def researcher(session_factory):
    return await _hidden_agent(session_factory, RESEARCH_SLUG, "Deep research")


@pytest.fixture(params=["listed", "gone"])
async def retired(request, session_factory, wired):
    """The Workflow researcher after its command became an ordinary one: still listed, or no longer."""
    agent = await _hidden_agent(session_factory, RETIRED_SLUG, "Workflow builder")
    if request.param == "listed":
        wired[agent.id] = agent
    else:
        async with session_factory() as session:
            (await session.get(AgentTable, agent.id)).is_active = False
            await session.commit()
    return agent


@pytest.fixture
def wired(monkeypatch, seeded_agent, researcher):
    """The command catalog and the agent lookups, stubbed at the modules that read them."""
    agents = {seeded_agent.id: seeded_agent, researcher.id: researcher}

    async def fake_catalog(db, user_id, agent):
        return CATALOG

    async def agent_by_id(agent_id):
        return agents.get(agent_id)

    async def platform_by_slug(slug):
        return researcher if slug == RESEARCH_SLUG else None

    monkeypatch.setattr(commands_mod, "_fetch_catalog", fake_catalog)
    monkeypatch.setattr(commands_mod, "get_agent_by_id", agent_by_id)
    monkeypatch.setattr(inference_start_module, "get_agent_by_id", agent_by_id)
    monkeypatch.setattr(composer_queue, "get_agent_by_id", agent_by_id)
    monkeypatch.setattr(command_agents, "get_platform_agent_by_slug", platform_by_slug)
    return agents


def _new(agent_id: str, content: str, command: dict | None = None) -> InferenceStartPayload:
    return InferenceStartPayload(mode="new", agentId=agent_id, title="t",
                                 message=MessageIn(sender="user", content=content, command=command))


def _send(agent_id: str, conversation_id: str, parent_id: str, content: str = "make it daily") -> InferenceStartPayload:
    return InferenceStartPayload(mode="send", agentId=agent_id, conversationId=conversation_id,
                                 parentMessageId=parent_id, message=MessageIn(sender="user", content=content))


async def _count(session_factory, table=MessageTable) -> int:
    async with session_factory() as db:
        return int(await db.scalar(select(func.count()).select_from(table)))


async def _built_conversation(session_factory, user, agent, answerer, *, events=None, command="research"):
    """A conversation on ``agent`` with one finished ``command`` turn ``answerer`` answered."""
    async with session_factory() as db:
        conversation = ConversationTable(user_id=user.id, agent_id=agent.id, agent_name=agent.name, title="Research")
        db.add(conversation)
        await db.flush()
        prompt = MessageTable(conversation_id=conversation.id, sender="user", content="EU AI Act",
                              command={"name": command})
        db.add(prompt)
        await db.flush()
        answer = MessageTable(conversation_id=conversation.id, sender="ai", content="Done.",
                              parent_message_id=prompt.id, agent_id=answerer.id, agent_name=answerer.name,
                              streaming_status="completed", raw_events=events or [])
        db.add(answer)
        await db.flush()
        other = MessageTable(conversation_id=conversation.id, sender="user", content="hi",
                             parent_message_id=answer.id)
        db.add(other)
        await db.flush()
        plain = MessageTable(conversation_id=conversation.id, sender="ai", content="Hello.",
                             parent_message_id=other.id, agent_id=agent.id, agent_name=agent.name,
                             streaming_status="completed")
        db.add(plain)
        await db.commit()
        return conversation.id, prompt.id, answer.id, plain.id


# ---------------------------------------------------------------------------
# The command
# ---------------------------------------------------------------------------
def test_an_agent_command_names_its_agent():
    assert RESEARCH_COMMAND.kind == "agent" and RESEARCH_COMMAND.agent == RESEARCH_SLUG
    assert CommandOut.model_validate({"name": "x", "kind": "prompt", "description": "d"}).agent is None


async def test_a_command_runs_one_turn_on_its_agent_and_keeps_the_conversation_agent(
    wired, session_factory, seeded_user, seeded_agent, researcher,
):
    async with session_factory() as db:
        response = await start_inference_flow(
            db=db, user=seeded_user, payload=_new(seeded_agent.id, "EU AI Act", {"name": "research"}),
        )
    async with session_factory() as db:
        answer = await db.get(MessageTable, response.message.id)
        prompt = await db.get(MessageTable, answer.parent_message_id)
        conversation = await db.get(ConversationTable, answer.conversation_id)
    assert answer.agent_id == researcher.id
    assert prompt.command == {"name": "research"}
    assert conversation.agent_id == seeded_agent.id


async def test_an_unregistered_command_agent_is_503_and_nothing_is_stored(
    wired, monkeypatch, session_factory, seeded_user, seeded_agent,
):
    async def nobody(slug):
        return None

    monkeypatch.setattr(command_agents, "get_platform_agent_by_slug", nobody)
    async with session_factory() as db:
        with pytest.raises(HTTPException) as refused:
            await start_inference_flow(db=db, user=seeded_user,
                                       payload=_new(seeded_agent.id, "x", {"name": "research"}))
    assert refused.value.status_code == 503
    assert await _count(session_factory) == 0


# ---------------------------------------------------------------------------
# Hidden agent and follow-ups
# ---------------------------------------------------------------------------
async def test_a_hidden_agent_cannot_start_a_conversation(wired, session_factory, seeded_user, researcher):
    async with session_factory() as db:
        with pytest.raises(HTTPException) as refused:
            await start_inference_flow(db=db, user=seeded_user, payload=_new(researcher.id, "hello"))
    assert refused.value.status_code == 400
    assert await _count(session_factory) == 0


async def test_a_follow_up_to_a_hidden_agents_answer_runs_on_it(
    wired, session_factory, seeded_user, seeded_agent, researcher,
):
    conv_id, _, answer_id, _ = await _built_conversation(session_factory, seeded_user, seeded_agent, researcher)
    async with session_factory() as db:
        response = await start_inference_flow(db=db, user=seeded_user, payload=_send(researcher.id, conv_id, answer_id))
    async with session_factory() as db:
        run = await db.get(MessageTable, response.message.id)
        conversation = await db.get(ConversationTable, conv_id)
        prompt = await db.get(MessageTable, run.parent_message_id)
    assert run.agent_id == researcher.id
    assert conversation.agent_id == seeded_agent.id
    # The conversation went on with a plain turn (on another screen): the
    # follow-up still belongs to the hidden agent's answer, not after that turn.
    assert prompt.parent_message_id == answer_id


async def test_a_hidden_agent_elsewhere_in_the_tree_is_400(wired, session_factory, seeded_user, seeded_agent, researcher):
    conv_id, _, _, plain_id = await _built_conversation(session_factory, seeded_user, seeded_agent, researcher)
    before = await _count(session_factory)
    async with session_factory() as db:
        with pytest.raises(HTTPException) as refused:
            await start_inference_flow(db=db, user=seeded_user, payload=_send(researcher.id, conv_id, plain_id))
    assert refused.value.status_code == 400
    assert await _count(session_factory) == before


async def test_leaving_the_mode_is_the_conversation_agent_again(
    wired, session_factory, seeded_user, seeded_agent, researcher,
):
    conv_id, _, answer_id, _ = await _built_conversation(session_factory, seeded_user, seeded_agent, researcher)
    async with session_factory() as db:
        response = await start_inference_flow(db=db, user=seeded_user,
                                              payload=_send(seeded_agent.id, conv_id, answer_id))
    async with session_factory() as db:
        assert (await db.get(MessageTable, response.message.id)).agent_id == seeded_agent.id


def test_is_follow_up_reads_the_replied_answer():
    answer = MessageTable(id="a", sender="ai", agent_id="b")
    reply = MessageTable(id="u", sender="user", parent_message_id="a")
    stray = MessageTable(id="s", sender="user", parent_message_id=None)
    assert is_follow_up([answer, reply, stray], "u", "b")
    assert not is_follow_up([answer, reply, stray], "u", "other")
    assert not is_follow_up([answer, reply, stray], "s", "b")


def test_a_follow_up_after_a_chat_only_answer_keeps_the_same_report():
    card = [{"type": "CUSTOM", "name": "RESEARCH_REPORT", "value": {"documentPath": "a.md"}}]
    built = MessageTable(id="a1", sender="ai", agent_id="b", raw_events=card)
    u2 = MessageTable(id="u2", sender="user", parent_message_id="a1")
    chat = MessageTable(id="a2", sender="ai", agent_id="b", parent_message_id="u2", raw_events=[])
    u3 = MessageTable(id="u3", sender="user", parent_message_id="a2")
    messages = [built, u2, chat, u3]
    assert command_agents._chain_result_id(messages, chat, "b") == "a.md"
    # Another agent's answer breaks the run: no target.
    other = MessageTable(id="a2", sender="ai", agent_id="omni", parent_message_id="u2", raw_events=[])
    assert command_agents._chain_result_id([built, u2, other, u3], other, "b") is None


def test_a_turn_answers_its_own_command_or_the_one_that_started_its_answers():
    """Plan 06: one agent answers /research and /deep-research; a follow-up keeps the mode it started in."""
    u1 = MessageTable(id="u1", sender="user", command={"name": "deep-research"})
    a1 = MessageTable(id="a1", sender="ai", agent_id="dr", parent_message_id="u1")
    u2 = MessageTable(id="u2", sender="user", parent_message_id="a1")
    a2 = MessageTable(id="a2", sender="ai", agent_id="dr", parent_message_id="u2")
    u3 = MessageTable(id="u3", sender="user", parent_message_id="a2")
    messages = [u1, a1, u2, a2, u3]
    assert command_agents.chain_command_name(messages, "u3", "dr") == "deep-research"
    assert command_agents.chain_command_name(messages, "u1", "dr") == "deep-research"
    # The turn's own command wins; another agent's answer breaks the run.
    again = MessageTable(id="u4", sender="user", parent_message_id="a2", command={"name": "research"})
    assert command_agents.chain_command_name([*messages, again], "u4", "dr") == "research"
    other = MessageTable(id="a2", sender="ai", agent_id="omni", parent_message_id="u2")
    assert command_agents.chain_command_name([u1, a1, u2, other, u3], "u3", "dr") is None


async def test_hidden_agents_are_not_in_the_agent_list(monkeypatch, session_factory, seeded_user, seeded_agent, researcher):
    monkeypatch.setattr(agents_catalog_router, "get_cached_agents", lambda: [seeded_agent, researcher])
    async with session_factory() as db:
        listed = await agents_catalog_router.get_available_agents(user=seeded_user, db=db)
    assert [a.id for a in listed] == [seeded_agent.id]


# ---------------------------------------------------------------------------
# A hidden agent no command names any more
# ---------------------------------------------------------------------------
async def _start(session_factory, user, payload) -> tuple[MessageTable, MessageTable]:
    """The answer a start made, and the message it answers."""
    async with session_factory() as db:
        response = await start_inference_flow(db=db, user=user, payload=payload)
    async with session_factory() as db:
        answer = await db.get(MessageTable, response.message.id)
        return answer, await db.get(MessageTable, answer.parent_message_id)


async def test_a_reply_sent_to_a_retired_agent_is_the_conversation_agents(
    retired, session_factory, seeded_user, seeded_agent,
):
    """The released mobile app answers the builder's card with the builder's id."""
    conv_id, _, answer_id, plain_id = await _built_conversation(
        session_factory, seeded_user, seeded_agent, retired, command="workflow")
    answer, prompt = await _start(session_factory, seeded_user, _send(retired.id, conv_id, answer_id))
    assert answer.agent_id == seeded_agent.id
    # An ordinary message now: after the newest reply, not on a branch of its own.
    assert prompt.parent_message_id == plain_id


@pytest.mark.parametrize("named", [True, False])
@pytest.mark.parametrize("mode", ["edit", "retry"])
async def test_a_retired_agents_turn_runs_again_on_the_conversation_agent(
    retired, session_factory, seeded_user, seeded_agent, mode, named,
):
    conv_id, prompt_id, answer_id, _ = await _built_conversation(
        session_factory, seeded_user, seeded_agent, retired, command="workflow")
    message = MessageIn(sender="user", content="a weekly digest", command={"name": "workflow"})
    answer, prompt = await _start(session_factory, seeded_user, InferenceStartPayload(
        mode=mode, agentId=retired.id if named else None, conversationId=conv_id,
        targetMessageId=prompt_id if mode == "edit" else answer_id,
        message=message if mode == "edit" else None,
    ))
    assert answer.agent_id == seeded_agent.id
    assert prompt.command == {"name": "workflow"}


async def test_a_message_queued_for_a_retired_agent_is_the_conversation_agents(
    retired, session_factory, seeded_user, seeded_agent,
):
    conv_id, _, _, plain_id = await _built_conversation(
        session_factory, seeded_user, seeded_agent, retired, command="workflow")
    async with session_factory() as db:
        (await db.get(MessageTable, plain_id)).streaming_status = "running"
        await db.commit()
    payload = _send(retired.id, conv_id, plain_id).model_copy(update={"queue_if_busy": True})
    async with session_factory() as db:
        queued = await composer_queue.queue_if_busy(db, seeded_user, payload)
    assert [item.agent_id for item in queued.queued_messages] == [seeded_agent.id]


async def test_only_a_hidden_agent_without_a_command_is_retired(
    wired, monkeypatch, session_factory, seeded_user, seeded_agent, researcher,
):
    async def down(db, user_id, agent):
        raise HTTPException(status_code=503, detail="down")

    async def gone(db, user_id, agent):
        raise HTTPException(status_code=404, detail="Unknown agent.")

    async with session_factory() as db:
        assert not await is_retired(db, seeded_user.id, researcher.id, researcher)
        assert not await is_retired(db, seeded_user.id, seeded_agent.id, seeded_agent)
        # An unknown id, and a deactivated ordinary agent, stay the 400 they were.
        assert not await is_retired(db, seeded_user.id, "nobody", None)
        assert not await is_retired(db, seeded_user.id, seeded_agent.id, None)
        monkeypatch.setattr(commands_mod, "_fetch_catalog", down)
        assert not await is_retired(db, seeded_user.id, researcher.id, researcher)
        # Right after a release: our row is still active, the agents service has no such agent.
        monkeypatch.setattr(commands_mod, "_fetch_catalog", gone)
        assert await is_retired(db, seeded_user.id, researcher.id, researcher)


# ---------------------------------------------------------------------------
# The hourly limit and providers
# ---------------------------------------------------------------------------
async def test_a_command_counted_on_start_costs_no_run_per_turn(
    wired, monkeypatch, session_factory, seeded_user, seeded_agent, researcher,
):
    """Plan 06: a research's turns before its start (questions, a plan) are not counted; the start is."""
    research = RESEARCH_COMMAND.model_copy(update={"name": "research", "runsPerHour": 1, "countsOn": "start"})

    async def catalog(db, user_id, agent):
        return [research]

    monkeypatch.setattr(commands_mod, "_fetch_catalog", catalog)
    conv_id, _, answer_id, _ = await _built_conversation(session_factory, seeded_user, seeded_agent, researcher)
    # The agent counts the start: the first passes…
    async with session_factory() as db:
        await command_agents.count_command_start(db, seeded_user.id, RESEARCH_SLUG, "research")
    # …and a turn after it, past the limit of 1, is still not refused: turns are not counted.
    async with session_factory() as db:
        await start_inference_flow(db=db, user=seeded_user, payload=_send(researcher.id, conv_id, answer_id, "hey"))
    # The next start is past the limit.
    async with session_factory() as db:
        with pytest.raises(HTTPException) as limited:
            await command_agents.count_command_start(db, seeded_user.id, RESEARCH_SLUG, "research")
    assert limited.value.status_code == 429 and limited.value.detail["command"] == "research"
    assert limited.value.detail["code"] == "build_rate_limited" and limited.value.detail["limit"] == 1
    retry_after = int(limited.value.headers["Retry-After"])
    assert 1 <= retry_after <= 3600 and limited.value.detail["retryAfter"] == retry_after


async def test_the_limit_counts_per_user_and_command(seeded_user):
    await command_limiter.hit(seeded_user.id, command="research", limit=1)
    await command_limiter.hit("someone-else", command="research", limit=1)
    await command_limiter.hit(seeded_user.id, command="deep-research", limit=1)
    with pytest.raises(HTTPException) as limited:
        await command_limiter.hit(seeded_user.id, command="research", limit=1)
    assert limited.value.status_code == 429


async def test_only_a_start_counted_command_of_that_agent_can_be_counted(wired, monkeypatch, session_factory, seeded_user):
    async def catalog(db, user_id, agent):
        return [RESEARCH_COMMAND.model_copy(update={"countsOn": "turn"})]

    monkeypatch.setattr(commands_mod, "_fetch_catalog", catalog)
    async with session_factory() as db:
        for agent_slug, command in ((RESEARCH_SLUG, "research"), ("no-such-agent", "research"), (RESEARCH_SLUG, "nope")):
            with pytest.raises(HTTPException) as refused:
                await command_agents.count_command_start(db, seeded_user.id, agent_slug, command)
            assert refused.value.status_code == 404


async def test_the_start_route_is_internal_only(client, wired, monkeypatch, seeded_user):
    research = RESEARCH_COMMAND.model_copy(update={"name": "research", "runsPerHour": 5, "countsOn": "start"})

    async def catalog(db, user_id, agent):
        return [research]

    monkeypatch.setattr(commands_mod, "_fetch_catalog", catalog)
    body = {"user_id": seeded_user.id, "agent": RESEARCH_SLUG, "command": "research"}
    assert (await client.post("/v1/internal/agent-commands/start", json=body)).status_code == 403
    internal = {settings.proxy.header_name: settings.proxy.internal_secret.get_secret_value()}
    response = await client.post("/v1/internal/agent-commands/start", json=body, headers=internal)
    assert response.status_code == 204


async def test_a_command_needing_web_search_is_409_without_a_server(
    wired, monkeypatch, session_factory, seeded_user, seeded_agent,
):
    research = CommandOut(name="research", kind="agent", description="Research", agent=RESEARCH_SLUG,
                          available=False, unavailableReason="Connect a web search server in Plugins to use this.",
                          unavailableCode="web_search", runsPerHour=5, pauseSeconds=1800)

    async def catalog(db, user_id, agent):
        return [research]

    monkeypatch.setattr(commands_mod, "_fetch_catalog", catalog)
    async with session_factory() as db:
        with pytest.raises(HTTPException) as refused:
            await start_inference_flow(db=db, user=seeded_user,
                                       payload=_new(seeded_agent.id, "EU AI Act", {"name": "research"}))
    assert refused.value.status_code == 409
    assert refused.value.detail["code"] == "research_no_web_search"
    assert await _count(session_factory) == 0


# ---------------------------------------------------------------------------
# Web search: the user's MCP server, or the model provider's own (plan 06, 2026-12-22)
# ---------------------------------------------------------------------------
_NO_SEARCH = "Connect a web search server in Plugins, or pick a model whose provider offers web search."


def _research_row(available: bool) -> dict:
    return {"name": "research", "kind": "agent", "description": "Research", "agent": RESEARCH_SLUG,
            "agentName": "Deep research", "available": available,
            "unavailableReason": None if available else _NO_SEARCH,
            "unavailableCode": None if available else "web_search", "runsPerHour": 5, "countsOn": "start"}


@pytest.fixture
def search_world(monkeypatch, agents_service, seeded_agent, researcher, seeded_user):
    """The catalog as the agents service answers it, the user's MCP servers and the research model."""
    state = {"mcp": False, "main": "openai:gpt-x", "inactive": False, "lookups": 0}

    def catalog(request: httpx.Request) -> httpx.Response:
        web_search = request.url.params.get("web_search") == "true"
        return httpx.Response(200, json={"agentSlug": seeded_agent.slug, "commands": [_research_row(web_search)]})

    agents_service.on("GET", f"/commands/{seeded_user.id}/{seeded_agent.slug}", catalog)

    async def has_server(db, user_id):
        return state["mcp"]

    async def platform_by_slug(slug):
        return researcher if slug == RESEARCH_SLUG else None

    async def run_models(db, user_id, agent, **kwargs):
        state["lookups"] += 1
        if state["inactive"]:
            raise model_availability.provider_access.ProviderAccessError("provider_inactive")
        return model_availability.RunModels(effective={"main": state["main"]})

    monkeypatch.setattr(commands_mod, "has_web_search_server", has_server)
    monkeypatch.setattr(commands_mod, "get_platform_agent_by_slug", platform_by_slug)
    monkeypatch.setattr(model_availability, "resolve_run_models", run_models)
    return state


async def _research_command(session_factory, user, agent) -> CommandOut:
    async with session_factory() as db:
        (row,) = await commands_mod._fetch_catalog(db, user.id, agent)
    return row


@pytest.mark.parametrize("mcp, main, inactive, available", [
    (True, "google:gemini-x", False, True),       # the MCP server: no model lookup needed
    (False, "openai:gpt-x", False, True),          # OpenAI searches natively
    (False, "anthropic:claude-x", False, True),    # so does Anthropic
    (False, "google:gemini-x", False, False),      # Google is not one (see its adapter)
    (False, "xai:grok-x", False, False),
    (False, "endpoint:custom-ab12cd:m", False, False),  # a custom server never is
    (False, "openai:gpt-x", True, False),          # the provider is not active
])
async def test_research_is_available_with_mcp_or_a_native_provider(
    search_world, session_factory, seeded_user, seeded_agent, mcp, main, inactive, available,
):
    search_world.update(mcp=mcp, main=main, inactive=inactive)
    row = await _research_command(session_factory, seeded_user, seeded_agent)
    assert row.available is available
    assert row.unavailableCode == (None if available else "web_search")
    assert row.unavailableReason == (None if available else _NO_SEARCH)
    assert search_world["lookups"] == (0 if mcp else 1)


async def test_no_web_search_at_all_is_409_with_the_new_reason(search_world, session_factory, seeded_user, seeded_agent):
    search_world.update(mcp=False, main="google:gemini-x")
    async with session_factory() as db:
        with pytest.raises(HTTPException) as refused:
            await commands_mod.check_invocation(db, seeded_user.id, seeded_agent,
                                                commands_mod.CommandInvocation(name="research"))
    assert refused.value.status_code == 409
    assert refused.value.detail == {"code": "research_no_web_search", "message": _NO_SEARCH}


def test_a_research_answer_names_its_report_as_the_follow_up_target():
    """Plan 06: a follow-up to a research answer continues the same report document."""
    events = [
        {"type": "CUSTOM", "name": "RESEARCH_PROGRESS", "value": {"researchId": "r1", "stage": "writing",
                                                                   "documentPath": "/conversation/output/draft.md"}},
        {"type": "CUSTOM", "name": "RESEARCH_REPORT", "value": {"researchId": "r1",
                                                                 "documentPath": "/conversation/output/eu-ai-act.md"}},
    ]
    answer = MessageTable(id="a1", sender="ai", agent_id="dr", raw_events=events)
    assert command_agents._result_id(answer) == "/conversation/output/eu-ai-act.md"
    progress_only = MessageTable(id="a2", sender="ai", agent_id="dr", raw_events=events[:1])
    assert command_agents._result_id(progress_only) == "/conversation/output/draft.md"


def _slots(agents_service, user_id, slug, *slots):
    agents_service.on("GET", f"/agents/{user_id}/{slug}/model-slots", httpx.Response(200, json=[
        {"slot": slot, "label": "Deep research", "default_spec": spec} for slot, spec in slots
    ]))


async def test_no_active_provider_is_428_and_no_row(
    providers_on, agents_service, wired, session_factory, seeded_user, seeded_agent, researcher,
):
    conv_id, _, answer_id, _ = await _built_conversation(session_factory, seeded_user, seeded_agent, researcher)
    _slots(agents_service, seeded_user.id, RESEARCH_SLUG, ("main", ""))
    agents_service.on("GET", "/catalog/models", httpx.Response(200, json=[]))
    before = await _count(session_factory)
    async with session_factory() as db:
        with pytest.raises(HTTPException) as blocked:
            await start_inference_flow(db=db, user=seeded_user, payload=_send(researcher.id, conv_id, answer_id))
    assert blocked.value.status_code == 428
    assert blocked.value.detail["code"] == "provider_key_missing"
    assert await _count(session_factory) == before
    assert not any(r.url.path.endswith("/stream") for r in agents_service.calls)


async def test_a_slot_without_a_default_runs_on_the_default_chat_model(
    providers_on, agents_service, session_factory, seeded_user, researcher,
):
    await providers_on(seeded_user.id, "openai", models=["gpt-6"])
    agents_service.on("GET", "/catalog/models", httpx.Response(200, json=[
        {"spec": "openai:gpt-6", "provider": "openai", "model": "gpt-6", "name": "GPT-6", "tool_calling": True,
         "offered": True, "release_date": "2026-08-01"},
    ]))
    _slots(agents_service, seeded_user.id, RESEARCH_SLUG, ("main", ""))
    async with session_factory() as db:
        models = await model_availability.resolve_run_models(db, seeded_user.id, researcher)
    assert models.overrides == {"main": "openai:gpt-6"}
    assert models.providers == ("openai",)


# ---------------------------------------------------------------------------
# The run's context
# ---------------------------------------------------------------------------
async def test_a_hidden_agents_run_names_its_command_and_the_report_it_continues(
    session_factory, seeded_user, seeded_agent, researcher,
):
    events = [{"type": "CUSTOM", "name": "RESEARCH_PROGRESS", "value": {"documentPath": "old.md"}},
              {"type": "TEXT_MESSAGE_CONTENT", "delta": "x"},
              {"type": "CUSTOM", "name": "RESEARCH_REPORT", "value": {"documentPath": "new.md"}}]
    conv_id, _, answer_id, plain_id = await _built_conversation(
        session_factory, seeded_user, seeded_agent, researcher, events=events,
    )
    async with session_factory() as db:
        messages = list((await db.execute(
            select(MessageTable).where(MessageTable.conversation_id == conv_id))).scalars())
    reply = MessageTable(id="reply-1", conversation_id=conv_id, sender="user", parent_message_id=answer_id)
    # /research again, under the conversation agent's answer (not a reply to the report).
    again = MessageTable(id="again-1", conversation_id=conv_id, sender="user", parent_message_id=plain_id,
                         command={"name": "research"})
    messages = [*messages, reply, again]

    def context(agent, message_id):
        return command_agent_context(agent, messages=messages, user_message_id=message_id)

    # The follow-up answers the command that started its answers (Deep Research's mode rides on it).
    assert context(researcher, "reply-1") == {"agent_command": "research", "command_target": {"result_id": "new.md"}}
    assert context(researcher, "again-1") == {
        "agent_command": "research", "command_target": {"result_id": "new.md", "via": "latest"},
    }
    assert context(researcher, plain_id) == {}
    assert context(seeded_agent, "reply-1") == {}


def test_the_newest_result_is_this_branchs_only():
    def card(path):
        return [{"type": "CUSTOM", "name": "RESEARCH_REPORT", "value": {"documentPath": path}}]

    def newest(message_id, agent_id="b"):
        return command_agents.newest_on_branch(messages, message_id, command_agents.RESULT_EVENTS, agent_id=agent_id)

    u1 = MessageTable(id="u1", sender="user")
    a1 = MessageTable(id="a1", sender="ai", agent_id="b", parent_message_id="u1", raw_events=card("old"))
    u2 = MessageTable(id="u2", sender="user", parent_message_id="a1")
    a2 = MessageTable(id="a2", sender="ai", agent_id="b", parent_message_id="u2", raw_events=card("new"))
    u3 = MessageTable(id="u3", sender="user", parent_message_id="a2")
    a3 = MessageTable(id="a3", sender="ai", agent_id="omni", parent_message_id="u3", raw_events=[])
    u4 = MessageTable(id="u4", sender="user", parent_message_id="a3")
    # A sibling branch (another edit of u2) made something else: never this branch's target.
    a2b = MessageTable(id="a2b", sender="ai", agent_id="b", parent_message_id="u2", raw_events=card("sibling"))
    messages = [u1, a1, u2, a2, u3, a3, u4, a2b]
    assert newest("u4") == "new"
    assert newest("u4", agent_id=None) == "new"  # whoever made it
    assert newest("u2") == "old"
    assert newest("u1") is None  # no answer above
    assert newest("u4", "other") is None
    assert newest("a3") is None  # only a user turn has a target


# ---------------------------------------------------------------------------
# Save and discard
# ---------------------------------------------------------------------------
def _workflow(**over):
    body = {
        "id": WF_ID, "name": "Daily digest", "description": "", "spec": None, "draft": {"version": 1},
        "draft_rev": 3, "latest_version_no": 0, "live_version_no": None, "unpublished_changes": True,
        "origin": "agent", "status": "active", "source_conversation_id": "c1",
        "notify": {"mode": "never", "email": False},
        "created_at": "2026-12-01T10:00:00", "updated_at": "2026-12-02T10:00:00",
    }
    body.update(over)
    return body


def _run(user_id: str, version_no: int) -> WorkflowRunTable:
    """A finished run of the draft (a test run when ``version_no`` is 0)."""
    return WorkflowRunTable(
        id=str(uuid4()), user_id=user_id, workflow_id=WF_ID, workflow_name="Daily digest", version_no=version_no,
        trigger_kind="manual", status="completed", inputs={}, thread_id=str(uuid4()), event_count=0,
    )


async def test_save_keeps_the_draft_as_the_session_user(client, agents_service, seeded_user):
    path = f"/workflows/{seeded_user.id}/{WF_ID}/save"
    agents_service.on("POST", path, httpx.Response(200, json=_workflow()))
    resp = await client.post(f"/v1/workflows/{seeded_user.id}/{WF_ID}/save")
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "active" and resp.json()["origin"] == "agent"
    assert len(agents_service.called("POST", path)) == 1


async def test_discard_drops_the_draft_and_its_test_runs(client, agents_service, seeded_user, session_factory):
    async with session_factory() as db:
        db.add(_run(seeded_user.id, 0))
        await db.commit()
    agents_service.on("POST", f"/workflows/{seeded_user.id}/{WF_ID}/discard", httpx.Response(204))
    resp = await client.post(f"/v1/workflows/{seeded_user.id}/{WF_ID}/discard")
    assert resp.status_code == 204
    assert await _count(session_factory, WorkflowRunTable) == 0


async def test_discard_passes_through_not_discardable_and_keeps_the_runs(
    client, agents_service, seeded_user, session_factory,
):
    async with session_factory() as db:
        db.add(_run(seeded_user.id, 1))
        await db.commit()
    detail = {"code": "not_discardable", "message": "Only an unsaved draft can be discarded."}
    agents_service.on("POST", f"/workflows/{seeded_user.id}/{WF_ID}/discard",
                      httpx.Response(409, json={"detail": detail}))
    resp = await client.post(f"/v1/workflows/{seeded_user.id}/{WF_ID}/discard")
    assert resp.status_code == 409 and resp.json()["detail"] == detail
    assert await _count(session_factory, WorkflowRunTable) == 1


async def test_another_users_draft_is_the_upstream_404(client, agents_service, seeded_user):
    gone = httpx.Response(404, json={"detail": "Unknown workflow."})
    for suffix in ("save", "discard"):
        agents_service.on("POST", f"/workflows/{seeded_user.id}/{WF_ID}/{suffix}", gone)
        assert (await client.post(f"/v1/workflows/{seeded_user.id}/{WF_ID}/{suffix}")).status_code == 404
    assert all(call.url.path.startswith(f"/workflows/{seeded_user.id}/") for call in agents_service.calls)


@pytest.mark.parametrize("suffix", ["save", "discard"])
async def test_save_and_discard_need_csrf_on_the_mutate_bucket(client, app, agents_service, seeded_user, suffix):
    route = next(r for r in app.routes if getattr(r, "path", "") == f"/v1/workflows/{{user_id}}/{{workflow_id}}/{suffix}")
    calls = [d.call for d in route.dependant.dependencies]
    assert rate_limit.workflow_mutate_rate_limit in calls and require_csrf_protection in calls
    app.dependency_overrides.pop(require_csrf_protection)
    assert (await client.post(f"/v1/workflows/{seeded_user.id}/{WF_ID}/{suffix}")).status_code == 403
    assert not agents_service.calls
