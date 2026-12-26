"""Agent commands in the bridge (plan 50 R10): ``/workflow`` and the hidden Workflow builder.

The agents service's command catalog is stubbed; the start flow, the database
and the routes are real. Pinned:

* an ``agent`` command runs its one turn on the platform agent its catalog row
  names (never a hardcoded slug); the conversation keeps its own agent and the
  user message records ``{"name": "workflow"}``; an unregistered agent is 503;
* a hidden agent answers only its command or a **follow-up** (a reply to one
  of its own answers); otherwise 400 like an unknown agent — also on a new
  conversation; it never appears in ``GET /v1/agents``;
* every build counts against 10 per hour: the 11th is 429 with
  ``Retry-After`` and writes nothing; each command has its own counter and
  may set its own limit (``runsPerHour``: ``/research`` 5, plan 06), and a
  follow-up (no command) is counted under its agent's command from the
  catalog; a command needing a web search server the user lacks is a 409;
* no active provider: the usual 428 and nothing written; a slot without a
  default (D4) runs on the user's default chat model, sent as an override;
* a builder run's context: the owner's agents (no hidden ones) and models,
  and the draft of the answer it continues (``command_target``);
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
import engine.inference.start as inference_start_module
import router.agents.catalog as agents_catalog_router
from core.auth.session import require_csrf_protection
from core.settings import settings
from core.database import AgentTable, ConversationTable, MessageTable, WorkflowRunTable
from engine.agents import model_availability
from engine.agents.command_agents import (
    BUILDS_PER_HOUR,
    build_limiter,
    command_agent_context,
    is_follow_up,
)
from engine.inference.start import start_inference_flow
from schema import CommandOut, InferenceStartPayload, MessageIn

BUILDER_SLUG = "workflow-builder-v1"
WORKFLOW_COMMAND = CommandOut(
    name="workflow", kind="agent", description="Build a workflow", agent=BUILDER_SLUG, agentName="Workflow builder",
)
CATALOG = [WORKFLOW_COMMAND, CommandOut(name="explain", kind="prompt", description="Explain")]
WF_ID = "wf-agent-1"


@pytest.fixture
async def builder(session_factory):
    """The hidden Workflow builder as the manifest sync stores it."""
    async with session_factory() as session:
        agent = AgentTable(slug=BUILDER_SLUG, name="Workflow builder", description="Builds workflows",
                           icon="Workflow", is_active=True, hidden=True)
        session.add(agent)
        await session.commit()
        await session.refresh(agent)
        return agent


@pytest.fixture
def wired(monkeypatch, seeded_agent, builder):
    """The command catalog and the agent lookups, stubbed at the modules that read them."""
    agents = {seeded_agent.id: seeded_agent, builder.id: builder}

    async def fake_catalog(db, user_id, agent):
        return CATALOG

    async def agent_by_id(agent_id):
        return agents.get(agent_id)

    async def platform_by_slug(slug):
        return builder if slug == BUILDER_SLUG else None

    monkeypatch.setattr(commands_mod, "_fetch_catalog", fake_catalog)
    monkeypatch.setattr(commands_mod, "get_agent_by_id", agent_by_id)
    monkeypatch.setattr(inference_start_module, "get_agent_by_id", agent_by_id)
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


async def _built_conversation(session_factory, user, agent, builder, *, events=None):
    """A conversation on ``agent`` with one finished ``/workflow`` turn the builder answered."""
    async with session_factory() as db:
        conversation = ConversationTable(user_id=user.id, agent_id=agent.id, agent_name=agent.name, title="Build")
        db.add(conversation)
        await db.flush()
        prompt = MessageTable(conversation_id=conversation.id, sender="user", content="a daily digest",
                              command={"name": "workflow"})
        db.add(prompt)
        await db.flush()
        answer = MessageTable(conversation_id=conversation.id, sender="ai", content="Built it.",
                              parent_message_id=prompt.id, agent_id=builder.id, agent_name=builder.name,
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
    assert WORKFLOW_COMMAND.kind == "agent" and WORKFLOW_COMMAND.agent == BUILDER_SLUG
    assert CommandOut.model_validate({"name": "x", "kind": "prompt", "description": "d"}).agent is None


async def test_workflow_runs_one_turn_on_the_builder_and_keeps_the_conversation_agent(
    wired, session_factory, seeded_user, seeded_agent, builder,
):
    async with session_factory() as db:
        response = await start_inference_flow(
            db=db, user=seeded_user, payload=_new(seeded_agent.id, "a daily digest", {"name": "workflow"}),
        )
    async with session_factory() as db:
        answer = await db.get(MessageTable, response.message.id)
        prompt = await db.get(MessageTable, answer.parent_message_id)
        conversation = await db.get(ConversationTable, answer.conversation_id)
    assert answer.agent_id == builder.id
    assert prompt.command == {"name": "workflow"}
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
                                       payload=_new(seeded_agent.id, "x", {"name": "workflow"}))
    assert refused.value.status_code == 503
    assert await _count(session_factory) == 0


# ---------------------------------------------------------------------------
# Hidden agent and follow-ups
# ---------------------------------------------------------------------------
async def test_a_hidden_agent_cannot_start_a_conversation(wired, session_factory, seeded_user, builder):
    async with session_factory() as db:
        with pytest.raises(HTTPException) as refused:
            await start_inference_flow(db=db, user=seeded_user, payload=_new(builder.id, "hello"))
    assert refused.value.status_code == 400
    assert await _count(session_factory) == 0


async def test_a_follow_up_to_a_builder_answer_runs_on_the_builder(
    wired, session_factory, seeded_user, seeded_agent, builder,
):
    conv_id, _, answer_id, _ = await _built_conversation(session_factory, seeded_user, seeded_agent, builder)
    async with session_factory() as db:
        response = await start_inference_flow(db=db, user=seeded_user, payload=_send(builder.id, conv_id, answer_id))
    async with session_factory() as db:
        run = await db.get(MessageTable, response.message.id)
        conversation = await db.get(ConversationTable, conv_id)
        prompt = await db.get(MessageTable, run.parent_message_id)
    assert run.agent_id == builder.id
    assert conversation.agent_id == seeded_agent.id
    # The conversation went on with a plain turn (on another screen): the
    # follow-up still belongs to the builder's answer, not after that turn.
    assert prompt.parent_message_id == answer_id


async def test_the_builder_elsewhere_in_the_tree_is_400(wired, session_factory, seeded_user, seeded_agent, builder):
    conv_id, _, _, plain_id = await _built_conversation(session_factory, seeded_user, seeded_agent, builder)
    before = await _count(session_factory)
    async with session_factory() as db:
        with pytest.raises(HTTPException) as refused:
            await start_inference_flow(db=db, user=seeded_user, payload=_send(builder.id, conv_id, plain_id))
    assert refused.value.status_code == 400
    assert await _count(session_factory) == before


async def test_leaving_builder_mode_is_the_conversation_agent_again(
    wired, session_factory, seeded_user, seeded_agent, builder,
):
    conv_id, _, answer_id, _ = await _built_conversation(session_factory, seeded_user, seeded_agent, builder)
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


def test_a_follow_up_after_a_chat_only_answer_keeps_the_same_draft():
    card = [{"type": "CUSTOM", "name": "WORKFLOW_DRAFT", "value": {"workflowId": "wf-1"}}]
    built = MessageTable(id="a1", sender="ai", agent_id="b", raw_events=card)
    u2 = MessageTable(id="u2", sender="user", parent_message_id="a1")
    chat = MessageTable(id="a2", sender="ai", agent_id="b", parent_message_id="u2", raw_events=[])
    u3 = MessageTable(id="u3", sender="user", parent_message_id="a2")
    messages = [built, u2, chat, u3]
    assert command_agents._chain_result_id(messages, chat, "b") == "wf-1"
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


async def test_hidden_agents_are_not_in_the_agent_list(monkeypatch, session_factory, seeded_user, seeded_agent, builder):
    monkeypatch.setattr(agents_catalog_router, "get_cached_agents", lambda: [seeded_agent, builder])
    async with session_factory() as db:
        listed = await agents_catalog_router.get_available_agents(user=seeded_user, db=db)
    assert [a.id for a in listed] == [seeded_agent.id]


# ---------------------------------------------------------------------------
# Build limit and providers
# ---------------------------------------------------------------------------
async def test_the_eleventh_build_in_an_hour_is_429_with_retry_after(
    wired, session_factory, seeded_user, seeded_agent,
):
    for _ in range(BUILDS_PER_HOUR):
        await build_limiter.hit(seeded_user.id, command="workflow")
    async with session_factory() as db:
        with pytest.raises(HTTPException) as limited:
            await start_inference_flow(db=db, user=seeded_user,
                                       payload=_new(seeded_agent.id, "x", {"name": "workflow"}))
    assert limited.value.status_code == 429
    assert limited.value.detail["code"] == "build_rate_limited"
    assert limited.value.detail["command"] == "workflow" and limited.value.detail["limit"] == BUILDS_PER_HOUR
    retry_after = int(limited.value.headers["Retry-After"])
    assert 1 <= retry_after <= 3600 and limited.value.detail["retryAfter"] == retry_after
    assert await _count(session_factory) == 0


async def test_the_limit_counts_per_user(seeded_user):
    for _ in range(BUILDS_PER_HOUR):
        await build_limiter.hit(seeded_user.id, command="workflow")
    await build_limiter.hit("someone-else", command="workflow")
    with pytest.raises(HTTPException) as limited:
        await build_limiter.hit(seeded_user.id, command="workflow")
    assert limited.value.status_code == 429


async def test_each_command_has_its_own_counter_and_limit(seeded_user):
    for _ in range(BUILDS_PER_HOUR):
        await build_limiter.hit(seeded_user.id, command="workflow")
    # Another command's counter is untouched by the workflow builds…
    for _ in range(5):
        await build_limiter.hit(seeded_user.id, command="research", limit=5)
    # …and stops at its own limit.
    with pytest.raises(HTTPException) as limited:
        await build_limiter.hit(seeded_user.id, command="research", limit=5)
    assert limited.value.status_code == 429
    assert limited.value.detail["command"] == "research" and limited.value.detail["limit"] == 5


async def test_a_follow_up_counts_under_its_agents_command(
    wired, monkeypatch, session_factory, seeded_user, seeded_agent, builder,
):
    """A follow-up carries no command: its agent's command (and limit) come from the catalog."""
    limited_command = WORKFLOW_COMMAND.model_copy(update={"runsPerHour": 2})

    async def catalog(db, user_id, agent):
        return [limited_command]

    monkeypatch.setattr(commands_mod, "_fetch_catalog", catalog)
    conv_id, _, answer_id, _ = await _built_conversation(session_factory, seeded_user, seeded_agent, builder)
    for _ in range(2):
        await build_limiter.hit(seeded_user.id, command="workflow", limit=2)
    async with session_factory() as db:
        with pytest.raises(HTTPException) as limited:
            await start_inference_flow(db=db, user=seeded_user, payload=_send(builder.id, conv_id, answer_id))
    assert limited.value.status_code == 429
    assert limited.value.detail["command"] == "workflow" and limited.value.detail["limit"] == 2


async def test_a_follow_up_counts_under_the_command_that_started_it(
    wired, monkeypatch, session_factory, seeded_user, seeded_agent, builder,
):
    """One agent, two commands: a follow-up is counted under the one its answers came from, not the first."""
    first = WORKFLOW_COMMAND.model_copy(update={"name": "aaa-first", "runsPerHour": 50})
    own = WORKFLOW_COMMAND.model_copy(update={"runsPerHour": 2})

    async def catalog(db, user_id, agent):
        return [first, own]

    monkeypatch.setattr(commands_mod, "_fetch_catalog", catalog)
    conv_id, _, answer_id, _ = await _built_conversation(session_factory, seeded_user, seeded_agent, builder)
    for _ in range(2):
        await build_limiter.hit(seeded_user.id, command="workflow", limit=2)
    async with session_factory() as db:
        with pytest.raises(HTTPException) as limited:
            await start_inference_flow(db=db, user=seeded_user, payload=_send(builder.id, conv_id, answer_id))
    assert limited.value.status_code == 429 and limited.value.detail["command"] == "workflow"


async def test_a_command_counted_on_start_costs_no_run_per_turn(
    wired, monkeypatch, session_factory, seeded_user, seeded_agent, builder,
):
    """Plan 06: a research's turns before its start (questions, a plan) are not counted; the start is."""
    research = WORKFLOW_COMMAND.model_copy(update={"name": "research", "runsPerHour": 1, "countsOn": "start"})

    async def catalog(db, user_id, agent):
        return [research]

    monkeypatch.setattr(commands_mod, "_fetch_catalog", catalog)
    conv_id, _, answer_id, _ = await _built_conversation(session_factory, seeded_user, seeded_agent, builder)
    # The agent counts the start: the first passes…
    async with session_factory() as db:
        await command_agents.count_command_start(db, seeded_user.id, BUILDER_SLUG, "research")
    # …and a turn after it, past the limit of 1, is still not refused: turns are not counted.
    async with session_factory() as db:
        await start_inference_flow(db=db, user=seeded_user, payload=_send(builder.id, conv_id, answer_id, "hey"))
    # The next start is past the limit.
    async with session_factory() as db:
        with pytest.raises(HTTPException) as limited:
            await command_agents.count_command_start(db, seeded_user.id, BUILDER_SLUG, "research")
    assert limited.value.status_code == 429 and limited.value.detail["command"] == "research"


async def test_only_a_start_counted_command_of_that_agent_can_be_counted(wired, monkeypatch, session_factory, seeded_user):
    async def catalog(db, user_id, agent):
        return [WORKFLOW_COMMAND]  # counted per turn, not on start

    monkeypatch.setattr(commands_mod, "_fetch_catalog", catalog)
    async with session_factory() as db:
        for agent_slug, command in ((BUILDER_SLUG, "workflow"), ("no-such-agent", "research"), (BUILDER_SLUG, "nope")):
            with pytest.raises(HTTPException) as refused:
                await command_agents.count_command_start(db, seeded_user.id, agent_slug, command)
            assert refused.value.status_code == 404


async def test_the_start_route_is_internal_only(client, wired, monkeypatch, seeded_user):
    research = WORKFLOW_COMMAND.model_copy(update={"name": "research", "runsPerHour": 5, "countsOn": "start"})

    async def catalog(db, user_id, agent):
        return [research]

    monkeypatch.setattr(commands_mod, "_fetch_catalog", catalog)
    body = {"user_id": seeded_user.id, "agent": BUILDER_SLUG, "command": "research"}
    assert (await client.post("/v1/internal/agent-commands/start", json=body)).status_code == 403
    internal = {settings.proxy.header_name: settings.proxy.internal_secret.get_secret_value()}
    response = await client.post("/v1/internal/agent-commands/start", json=body, headers=internal)
    assert response.status_code == 204


async def test_a_command_needing_web_search_is_409_without_a_server(
    wired, monkeypatch, session_factory, seeded_user, seeded_agent,
):
    research = CommandOut(name="research", kind="agent", description="Research", agent=BUILDER_SLUG,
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
    return {"name": "research", "kind": "agent", "description": "Research", "agent": BUILDER_SLUG,
            "agentName": "Deep research", "available": available,
            "unavailableReason": None if available else _NO_SEARCH,
            "unavailableCode": None if available else "web_search", "runsPerHour": 5, "countsOn": "start"}


@pytest.fixture
def search_world(monkeypatch, agents_service, seeded_agent, builder, seeded_user):
    """The catalog as the agents service answers it, the user's MCP servers and the research model."""
    state = {"mcp": False, "main": "openai:gpt-x", "inactive": False, "lookups": 0}

    def catalog(request: httpx.Request) -> httpx.Response:
        web_search = request.url.params.get("web_search") == "true"
        return httpx.Response(200, json={"agentSlug": seeded_agent.slug, "commands": [_research_row(web_search)]})

    agents_service.on("GET", f"/commands/{seeded_user.id}/{seeded_agent.slug}", catalog)

    async def has_server(db, user_id):
        return state["mcp"]

    async def platform_by_slug(slug):
        return builder if slug == BUILDER_SLUG else None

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
        {"slot": slot, "label": "Workflow builder", "default_spec": spec} for slot, spec in slots
    ]))


async def test_no_active_provider_is_428_and_no_row(
    providers_on, agents_service, wired, session_factory, seeded_user, seeded_agent, builder,
):
    conv_id, _, answer_id, _ = await _built_conversation(session_factory, seeded_user, seeded_agent, builder)
    _slots(agents_service, seeded_user.id, BUILDER_SLUG, ("main", ""))
    agents_service.on("GET", "/catalog/models", httpx.Response(200, json=[]))
    before = await _count(session_factory)
    async with session_factory() as db:
        with pytest.raises(HTTPException) as blocked:
            await start_inference_flow(db=db, user=seeded_user, payload=_send(builder.id, conv_id, answer_id))
    assert blocked.value.status_code == 428
    assert blocked.value.detail["code"] == "provider_key_missing"
    assert await _count(session_factory) == before
    assert not any(r.url.path.endswith("/stream") for r in agents_service.calls)


async def test_a_slot_without_a_default_runs_on_the_default_chat_model(
    providers_on, agents_service, session_factory, seeded_user, builder,
):
    await providers_on(seeded_user.id, "openai", models=["gpt-6"])
    agents_service.on("GET", "/catalog/models", httpx.Response(200, json=[
        {"spec": "openai:gpt-6", "provider": "openai", "model": "gpt-6", "name": "GPT-6", "tool_calling": True,
         "offered": True, "release_date": "2026-08-01"},
    ]))
    _slots(agents_service, seeded_user.id, BUILDER_SLUG, ("main", ""))
    async with session_factory() as db:
        models = await model_availability.resolve_run_models(db, seeded_user.id, builder)
    assert models.overrides == {"main": "openai:gpt-6"}
    assert models.providers == ("openai",)


# ---------------------------------------------------------------------------
# The run's context
# ---------------------------------------------------------------------------
async def test_a_builder_run_gets_the_owner_catalog_and_the_draft_it_continues(
    monkeypatch, session_factory, seeded_user, seeded_agent, builder,
):
    events = [{"type": "CUSTOM", "name": "WORKFLOW_BUILD", "value": {"buildId": "r1", "workflowId": "wf-old"}},
              {"type": "TEXT_MESSAGE_CONTENT", "delta": "x"},
              {"type": "CUSTOM", "name": "WORKFLOW_DRAFT", "value": {"buildId": "r1", "workflowId": WF_ID}}]
    conv_id, _, answer_id, plain_id = await _built_conversation(
        session_factory, seeded_user, seeded_agent, builder, events=events,
    )
    monkeypatch.setattr(command_agents, "get_cached_agents", lambda: [seeded_agent, builder])

    async def choices(db, user_id):
        return [{"id": "openai:gpt-6", "label": "GPT-6", "provider": "openai", "default": False},
                {"id": "anthropic:claude", "label": "Claude", "provider": "anthropic", "default": True}]

    monkeypatch.setattr(model_availability, "builder_model_choices", choices)
    async with session_factory() as db:
        messages = list((await db.execute(
            select(MessageTable).where(MessageTable.conversation_id == conv_id))).scalars())
        reply = MessageTable(id="reply-1", conversation_id=conv_id, sender="user", parent_message_id=answer_id)
        context = await command_agent_context(db, seeded_user.id, builder, messages=[*messages, reply],
                                              user_message_id="reply-1")
        fresh = await command_agent_context(db, seeded_user.id, builder, messages=messages,
                                            user_message_id=plain_id)
        plain = await command_agent_context(db, seeded_user.id, seeded_agent, messages=messages,
                                            user_message_id="reply-1")
    assert context["command_target"] == {"result_id": WF_ID}
    # The follow-up answers the command that started its answers (Deep Research's mode rides on it).
    assert context["agent_command"] == "workflow"
    assert [a["id"] for a in context["owner_catalog"]["agents"]] == [seeded_agent.id]
    # The default leads, so the list's cap can never drop it.
    assert context["owner_catalog"]["models"] == [
        {"spec": "anthropic:claude", "name": "Claude", "provider": "anthropic", "default": True},
        {"spec": "openai:gpt-6", "name": "GPT-6", "provider": "openai", "default": False},
    ]
    assert "command_target" not in fresh
    assert plain == {}


async def test_a_bare_workflow_turn_continues_the_builders_newest_draft(
    monkeypatch, session_factory, seeded_user, seeded_agent, builder,
):
    events = [{"type": "CUSTOM", "name": "WORKFLOW_DRAFT", "value": {"buildId": "r1", "workflowId": WF_ID}}]
    conv_id, _, _, plain_id = await _built_conversation(
        session_factory, seeded_user, seeded_agent, builder, events=events,
    )
    monkeypatch.setattr(command_agents, "get_cached_agents", lambda: [seeded_agent, builder])

    async def choices(db, user_id):
        return []

    monkeypatch.setattr(model_availability, "builder_model_choices", choices)
    async with session_factory() as db:
        messages = list((await db.execute(
            select(MessageTable).where(MessageTable.conversation_id == conv_id))).scalars())
        # /workflow again, under the conversation agent's answer (not a reply to the builder).
        again = MessageTable(id="again-1", conversation_id=conv_id, sender="user", parent_message_id=plain_id,
                             command={"name": "workflow"})
        context = await command_agent_context(db, seeded_user.id, builder, messages=[*messages, again],
                                              user_message_id="again-1")
    # Marked: the agents service continues it only while it is still an unsaved draft.
    assert context["command_target"] == {"result_id": WF_ID, "via": "latest"}


def test_the_latest_result_is_the_newest_on_this_branch_only():
    def card(workflow_id):
        return [{"type": "CUSTOM", "name": "WORKFLOW_DRAFT", "value": {"workflowId": workflow_id}}]

    u1 = MessageTable(id="u1", sender="user")
    a1 = MessageTable(id="a1", sender="ai", agent_id="b", parent_message_id="u1", raw_events=card("wf-old"))
    u2 = MessageTable(id="u2", sender="user", parent_message_id="a1")
    a2 = MessageTable(id="a2", sender="ai", agent_id="b", parent_message_id="u2", raw_events=card("wf-new"))
    u3 = MessageTable(id="u3", sender="user", parent_message_id="a2")
    a3 = MessageTable(id="a3", sender="ai", agent_id="omni", parent_message_id="u3", raw_events=[])
    u4 = MessageTable(id="u4", sender="user", parent_message_id="a3")
    # A sibling branch (another edit of u2) built something else: never this branch's target.
    a2b = MessageTable(id="a2b", sender="ai", agent_id="b", parent_message_id="u2", raw_events=card("wf-sibling"))
    messages = [u1, a1, u2, a2, u3, a3, u4, a2b]
    assert command_agents._latest_result_id(messages, "u4", "b") == "wf-new"
    assert command_agents._latest_result_id(messages, "u2", "b") == "wf-old"
    assert command_agents._latest_result_id(messages, "u1", "b") is None  # no builder answer above
    assert command_agents._latest_result_id(messages, "u4", "other") is None
    assert command_agents._latest_result_id(messages, "a3", "b") is None  # only a user turn has a target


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
