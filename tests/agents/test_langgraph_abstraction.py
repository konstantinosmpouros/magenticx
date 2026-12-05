"""The LangGraph agent abstraction outlives the agents that used it (plan 47 phase 4).

The HR, Orthodox and Retail agents are gone; ``LangGraphAgent``, the
``langgraph_agents`` discovery namespace and ``utils.agents`` discovery stay
for the agents to come. Pins: a ``LangGraphAgent`` subclass exposed by the
package is discovered and registered; it builds its chains' models through
``build_chat_model`` on the run's own keys (never the environment); and, with
no model slot of its own, it offers the composer no effort.
"""
from __future__ import annotations

import importlib
from typing import Any, TypedDict

import pytest
from langgraph.graph import END, START, StateGraph

import langgraph_agents
from harness.abstractions import LangGraphAgent
from harness.models import ProviderCredentials, model_spec_of
from harness.models.credentials import credentials_bound
from harness.models.errors import ProviderKeyMissing
from utils import agents as agent_registry

SPEC = "openai:gpt-4.1-mini"


class _DemoState(TypedDict):
    answer: str


def _demo_agent(base: type) -> type:
    """A one-node LangGraph agent on ``base`` whose only chain is a model built from a spec.

    Built per base class: the conftest reloads the service's modules, so a
    route test needs the subclass of the live ``LangGraphAgent``.
    """

    class DemoGraphAgent(base):
        name = "demo-graph-agent"
        label = "Demo graph agent"

        def register_agents(self) -> Any:
            return {"writer": self.chat_model(SPEC, temperature=0)}

        def register_nodes(self) -> Any:
            async def write(state: _DemoState) -> dict[str, str]:
                return {"answer": "ok"}
            return {"write": write}

        def register_graph_nodes(self, graph: StateGraph) -> StateGraph:
            graph.add_node("write", self.nodes["write"])
            return graph

        def register_graph_edges(self, graph: StateGraph) -> StateGraph:
            graph.add_edge(START, "write")
            graph.add_edge("write", END)
            return graph

    return DemoGraphAgent


DemoGraphAgent = _demo_agent(LangGraphAgent)


def _config() -> dict[str, Any]:
    return {"context": {"user_id": "u", "conversation_id": "c", "run_id": "r"},
            "run_config": {"configurable": {"thread_id": "t"}}}


def test_the_package_ships_no_agent_today():
    found = agent_registry._discover_python_agents()
    assert not any(issubclass(d.cls, LangGraphAgent) for d in found.values())


def test_a_langgraph_agent_in_the_package_is_discovered(monkeypatch):
    monkeypatch.setattr(langgraph_agents, "DemoGraphAgent", DemoGraphAgent, raising=False)
    found = agent_registry._discover_python_agents()
    assert found["demo-graph-agent"].cls is DemoGraphAgent
    assert found["demo-graph-agent"].manifest["slug"] == "demo-graph-agent"


def test_it_builds_its_models_through_build_chat_model_on_the_run_s_keys(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-from-the-environment")
    with credentials_bound(ProviderCredentials({"openai": "key-of-the-run"})):
        agent = DemoGraphAgent(config=_config())
    agent.memory_saver = None
    agent.build()
    writer = agent.agents["writer"]
    assert model_spec_of(writer) == SPEC
    assert writer.openai_api_key.get_secret_value() == "key-of-the-run"
    assert agent.compiled is not None

    with credentials_bound(ProviderCredentials({"anthropic": "k"})):
        keyless = DemoGraphAgent(config=_config())
    with pytest.raises(ProviderKeyMissing):
        keyless.build()


async def test_it_offers_the_composer_no_effort(client, internal_headers, monkeypatch, agents_service):
    # The service's live modules (the conftest reloads them per session).
    live_package = importlib.import_module("langgraph_agents")
    live_registry = importlib.import_module("utils.agents")
    live_base = importlib.import_module("harness.abstractions").LangGraphAgent
    monkeypatch.setattr(live_package, "DemoGraphAgent", _demo_agent(live_base), raising=False)
    registered = live_registry._discover_python_agents()["demo-graph-agent"]
    monkeypatch.setitem(live_registry.AGENT_REGISTRY, "demo-graph-agent", registered)
    response = await client.get("/agents/u1/demo-graph-agent/model", headers=internal_headers)
    assert response.status_code == 200
    assert response.json()["efforts"] == [] and response.json()["defaultEffort"] is None
