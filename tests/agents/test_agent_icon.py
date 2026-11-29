"""An agent's icon is held to the shape of a Lucide name — by coercion, never rejection.

``AgentSpec`` also loads stored definitions, so an agent saved before the check
with an emoji or a sentence for its icon must still load: it is read as
``"bot"``. Kebab names (``brain-circuit``) and the PascalCase names older agents
carry (``BrainCircuit``) pass through trimmed.
"""
from __future__ import annotations

import importlib

import pytest

USER = "user-1"
BASE = f"/users/{USER}/custom-agents"


def _spec_module():
    return importlib.import_module("harness.abstractions.agent_spec")


def _spec(**overrides):
    spec = {
        "id": "helper-v1",
        "slug": "helper",
        "name": "Helper",
        "version": "1.0.0",
        "type": "deep_agent",
        "prompt": "./AGENT.md",
        "model": {"main": "openai:gpt-5"},
    }
    spec.update(overrides)
    return spec


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("banknote", "banknote"),
        ("brain-circuit", "brain-circuit"),
        ("BrainCircuit", "BrainCircuit"),
        ("Building2", "Building2"),
        ("  church  ", "church"),
        ("", ""),
        ("   ", ""),
        (None, ""),
        ("🤖", "bot"),
        ("a robot", "bot"),
        ("x" * 65, "bot"),
        ("<svg onload=alert(1)>", "bot"),
        ("<svg>", "bot"),
        ("church\n", "church"),
        ("church\nrm -rf", "bot"),
        (42, "bot"),
        (["bot"], "bot"),
    ],
)
def test_the_spec_coerces_the_icon(value, expected):
    spec = _spec_module().AgentSpec.model_validate(_spec(icon=value))
    assert spec.icon == expected


def test_sixty_four_characters_is_the_limit():
    module = _spec_module()
    assert module.coerce_icon("x" * 64) == "x" * 64
    assert module.coerce_icon("x" * 65) == module.DEFAULT_ICON == "bot"


def test_a_stored_agent_with_an_emoji_icon_still_loads_as_bot():
    stored = _spec(icon="🧠✨")  # as written before the check existed
    spec = _spec_module().AgentSpec.model_validate(stored)
    assert spec.icon == "bot"
    assert spec.slug == "helper"


@pytest.fixture
def builder(agents_service, definition_store_memory, monkeypatch):
    """The user-agent routes with an empty skill pool and MCP off."""
    routes = importlib.import_module("router.user_agents")

    async def no_skills(_user_id):
        return []

    monkeypatch.setattr(routes, "list_user_skill_names", no_skills)
    monkeypatch.setattr(agents_service.settings_module.settings.mcp, "mcp_gateway_url", "")
    return routes


async def test_a_bad_icon_is_saved_and_listed_as_bot_not_refused(client, internal_headers, builder):
    files = [{"path": "AGENT.md", "content": "You help."}]
    response = await client.post(
        BASE, json={"spec": _spec(icon="🤖"), "files": files}, headers=internal_headers
    )
    assert response.status_code == 201, response.text
    assert response.json()["icon"] == "bot"

    listed = (await client.get(BASE, headers=internal_headers)).json()
    assert [agent["icon"] for agent in listed] == ["bot"]


def test_a_stored_emoji_icon_lists_as_bot(agents_service):
    """A row written before the check, read back through the summary."""
    user_agents = importlib.import_module("harness.abstractions.user_agents")
    summary = user_agents._summary_from_spec(_spec(icon="🤖"), "helper")
    assert summary.icon == "bot"
    assert user_agents._summary_from_spec(_spec(icon="BrainCircuit"), "helper").icon == "BrainCircuit"
