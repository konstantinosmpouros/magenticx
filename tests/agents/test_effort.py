"""Reasoning effort: the user's level reaches every model call that accepts it, and nothing else."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from typing import Any

import pytest
from langchain.agents import create_agent
from langchain_core.messages import HumanMessage
from langchain_openai import ChatOpenAI
from pydantic import ValidationError

from core.settings import ModelCatalogSettings
from harness.abstractions.deep_agent import build as deep_agent_build_module
from harness.abstractions.deep_agent.agent import DeepAgent
from harness.async_tasks.run_context import task_context
from harness.async_tasks.specs import TaskNode
from harness.async_tasks.token import InheritedContext
from harness.models.catalog import CATALOG
from harness.models.effort import nearest_effort
from harness.models import (
    EffortMiddleware,
    ProviderCredentials,
    build_chat_model,
    default_effort,
    effort_model_settings,
    model_spec_of,
    parse_effort,
    supported_efforts,
)


def _openai(name: str, **kwargs: Any) -> ChatOpenAI:
    return ChatOpenAI(model=name, use_responses_api=True, api_key="sk-test", **kwargs)


class _StopBeforeNetwork(Exception):
    """Raised by the payload spy: the request is built, nothing is sent."""


def _sent_reasoning(monkeypatch, model: ChatOpenAI, middleware: list[Any]) -> dict[str, Any] | None:
    """The ``reasoning`` field of the request the agent would send for one turn."""
    seen: list[Any] = []
    original = ChatOpenAI._get_request_payload

    def spy(self, input_, *, stop=None, **kwargs):
        seen.append(original(self, input_, stop=stop, **kwargs).get("reasoning"))
        raise _StopBeforeNetwork

    monkeypatch.setattr(ChatOpenAI, "_get_request_payload", spy)
    agent = create_agent(model=model, tools=[], middleware=middleware)
    with pytest.raises(_StopBeforeNetwork):
        asyncio.run(agent.ainvoke({"messages": [HumanMessage("hi")]}))
    return seen[0]


# --- what each model accepts --------------------------------------------------

LUNA_LEVELS = ("none", "low", "medium", "high", "xhigh", "max")


def test_a_model_offers_the_levels_the_catalogue_lists_and_starts_on_medium():
    # gpt-6-luna has six (models.dev); the old hand-written allowlist said three.
    assert supported_efforts("openai:gpt-6-luna") == LUNA_LEVELS
    assert default_effort("openai:gpt-6-luna") == "medium"
    assert supported_efforts("openai:gpt-4o") == ()
    assert default_effort("openai:gpt-4o") is None
    assert supported_efforts("openai:not-listed") == ()


def test_an_override_whose_default_it_does_not_list_is_refused(monkeypatch):
    monkeypatch.setenv("MODEL_OVERRIDES", '{"openai:gpt-6-luna": {"effort_levels": ["low"], "default_effort": "high"}}')
    with pytest.raises(ValidationError, match="default_effort must be one of its effort_levels"):
        ModelCatalogSettings()
    monkeypatch.setenv("MODEL_OVERRIDES", '{"openai:gpt-6-luna": {"effort_levels": ["turbo"]}}')
    with pytest.raises(ValidationError):
        ModelCatalogSettings()


@pytest.mark.parametrize("value, expected", [
    ("high", "high"), ("minimal", "minimal"), ("HIGH", None), ("turbo", None), (3, None), (None, None),
])
def test_an_unknown_level_is_dropped(value, expected):
    assert parse_effort(value) == expected


def test_a_model_is_named_as_the_model_list_names_it():
    assert model_spec_of(_openai("gpt-6-luna")) == "openai:gpt-6-luna"
    assert model_spec_of(object()) is None


# --- what is sent ------------------------------------------------------------------

def test_the_effort_keeps_the_reasoning_summary():
    model = _openai("gpt-6-luna", reasoning={"summary": "auto"})
    assert effort_model_settings(model, {}, "high") == {"reasoning": {"summary": "auto", "effort": "high"}}


def test_a_level_the_model_does_not_list_runs_on_its_nearest_one():
    # gpt-6-luna lists none … max but not minimal: minimal never turns reasoning off.
    assert effort_model_settings(_openai("gpt-6-luna"), {}, "minimal") == {"reasoning": {"effort": "low"}}
    # A model that takes no effort still gets nothing.
    assert effort_model_settings(_openai("gpt-4o"), {}, "high") is None


@pytest.mark.parametrize("effort, levels, expected", [
    ("high", ("low", "medium", "high", "max"), "high"),
    ("xhigh", ("low", "medium", "high", "max"), "high"),
    ("max", ("low", "medium", "high", "xhigh"), "xhigh"),
    ("none", ("low", "medium", "high", "max"), "low"),
    ("minimal", ("none", "low", "medium"), "low"),
    ("none", ("none", "low"), "none"),
    ("low", ("none",), "none"),
    ("medium", (), None),
])
def test_the_nearest_level_ties_go_lower_and_none_only_for_none(effort, levels, expected):
    assert nearest_effort(effort, levels) == expected


def test_the_request_carries_the_effort_and_the_summary(monkeypatch):
    model = _openai("gpt-6-luna", reasoning={"summary": "auto"})
    assert _sent_reasoning(monkeypatch, model, [EffortMiddleware("low")]) == {"summary": "auto", "effort": "low"}


def test_a_model_without_efforts_gets_exactly_what_it_got_before(monkeypatch):
    without = _sent_reasoning(monkeypatch, _openai("gpt-4o"), [])
    monkeypatch.undo()
    with_it = _sent_reasoning(monkeypatch, _openai("gpt-4o"), [EffortMiddleware("high")])
    assert with_it == without is None


@pytest.mark.parametrize("spec, expected", [
    ("anthropic:claude-sonnet-4-6", {"effort": "high"}),
])
def test_each_provider_spells_the_level_its_own_way(spec, expected):
    model = build_chat_model(spec, ProviderCredentials({"anthropic": "k"}))
    assert effort_model_settings(model, {}, "high") == expected


def test_google_and_xai_get_their_own_setting():
    CATALOG.merge_dev({
        "google:gemini-3.5-flash": {"effort_levels": ["minimal", "low", "medium", "high"], "tool_calling": True},
        "xai:grok-4.6": {"effort_levels": ["low", "medium", "high", "xhigh"], "tool_calling": True},
    }, datetime.now(UTC))
    keys = ProviderCredentials({"google": "g", "xai": "x"})
    assert effort_model_settings(build_chat_model("google:gemini-3.5-flash", keys), {}, "low") == {"thinking_level": "low"}
    assert effort_model_settings(build_chat_model("xai:grok-4.6", keys), {}, "xhigh") == {"reasoning_effort": "xhigh"}


# --- through a deep agent ------------------------------------------------------------

class _EffortAgent(DeepAgent):
    name = "effort-test-deep"

    def register_agent(self):
        return None


def _agent(context: dict[str, Any]) -> _EffortAgent:
    return _EffortAgent(config={"context": {"user_id": "u1", "conversation_id": "c1", "run_id": "r1", **context}})


def test_the_run_context_s_effort_is_read_and_a_bad_one_ignored():
    assert _agent({"effort": "high"}).effort == "high"
    assert _agent({"effort": "turbo"}).effort is None
    assert _agent({}).effort is None


@pytest.mark.parametrize("path", [(), ("researcher",)])
def test_the_main_agent_and_every_task_node_get_the_effort(monkeypatch, path):
    captured: dict[str, Any] = {}
    monkeypatch.setattr(deep_agent_build_module, "create_deep_agent", lambda **kwargs: captured.update(kwargs))
    agent = _agent({"effort": "high"})
    monkeypatch.setattr(agent, "_build_composite_backend", lambda: None)
    monkeypatch.setattr(agent, "_builtin_tools", lambda: [])  # they need the databases
    monkeypatch.setattr(agent, "look_back_tools", lambda: [])
    if path:
        # A task node gets the run's effort from its launcher's context
        # (test_a_background_task_inherits_the_effort); its stack applies it.
        agent.async_task_node = TaskNode(
            task_id="t1", depth=len(path), path=path, user_id="u1", conversation_id="c1", root_run_id="r1",
            branch_thread_id="b1", agent_slug=agent.name, definition_version="v1", inherited=InheritedContext(),
        )
    agent.build_deep_agent(
        model="openai:gpt-6-luna",
        middleware=[],
        interrupt_on={},
        subagents=[{"name": "researcher", "description": "d", "system_prompt": "p"}],
    )

    assert [m.effort for m in captured["middleware"] if isinstance(m, EffortMiddleware)] == ["high"]


def test_no_effort_means_no_middleware(monkeypatch):
    captured: dict[str, Any] = {}
    monkeypatch.setattr(deep_agent_build_module, "create_deep_agent", lambda **kwargs: captured.update(kwargs))
    agent = _agent({})
    monkeypatch.setattr(agent, "_build_composite_backend", lambda: None)
    monkeypatch.setattr(agent, "_builtin_tools", lambda: [])  # they need the databases
    agent.build_deep_agent(model="openai:gpt-6-luna", middleware=[], interrupt_on={}, subagents=[])
    assert not any(isinstance(m, EffortMiddleware) for m in captured["middleware"])


def test_a_background_task_inherits_the_effort():
    inherited = _agent({"effort": "low"})._inherited_context()
    assert inherited.effort == "low"
    task = {
        "user_id": "u1", "conversation_id": "c1", "branch_thread_id": "b1", "task_id": "t1", "root_run_id": "m1",
        "context": inherited.model_dump(),
    }
    assert task_context(task, "run-1")["effort"] == "low"
    # A task started before effort existed has none, and its context no key.
    task["context"] = InheritedContext().model_dump(exclude={"effort"})
    assert "effort" not in task_context(task, "run-1")


# --- the composer's question -------------------------------------------------------

async def test_a_deep_agent_reports_its_model_s_efforts(client, internal_headers):
    response = await client.get("/agents/u1/omni-agent-v1/model", headers=internal_headers)
    assert response.status_code == 200
    assert response.json() == {
        "agentSlug": "omni-agent-v1",
        "model": "openai:gpt-6-luna",
        "efforts": list(LUNA_LEVELS),
        "defaultEffort": "medium",
    }


async def test_an_unknown_agent_is_404_and_a_browser_is_refused(client, internal_headers, monkeypatch):
    async def no_user_agent(user_id, slug):
        return None

    # Not a platform agent, then not one of this user's (no database here).
    monkeypatch.setattr("utils.agents._load_user_agent", no_user_agent)
    assert (await client.get("/agents/u1/nope/model", headers=internal_headers)).status_code == 404
    assert (await client.get("/agents/u1/omni-agent-v1/model")).status_code == 403
