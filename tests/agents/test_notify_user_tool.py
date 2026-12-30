"""``notify_user``: a notification the agent sends to its user's phone while it works.

Pinned: it exists only where the bridge says so and never for a background task
or a workflow's step; the agent finds it, and is not shown it; whose phone it is
comes from the run; nobody is asked to approve it; and the agent is told in
plain words when nothing was sent.
"""
from __future__ import annotations

import asyncio
import contextlib
import importlib
import json

import httpx
import pytest

NAME = "notify_user"


@pytest.fixture
def registry(agents_service):
    return importlib.import_module("harness.tools.registry")


@pytest.fixture
def bridge(agents_service, monkeypatch):
    """The bridge's answer to the next call, and every call made to it."""
    client_module = importlib.import_module("harness.tools.conversations.client")
    calls: list[tuple[str, dict]] = []
    answer = {"response": httpx.Response(200, json={"status": "queued"})}

    def handle(request: httpx.Request) -> httpx.Response:
        calls.append((request.url.path, json.loads(request.content)))
        if isinstance(answer["response"], Exception):
            raise answer["response"]
        return answer["response"]

    @contextlib.asynccontextmanager
    async def peer(_name, _timeout):
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            yield client

    monkeypatch.setattr(client_module, "peer_client", peer)
    return answer, calls


def _ctx(registry, **over):
    return registry.NativeToolContext(**{
        "user_id": "u1", "agent_slug": "omni", "conversation_id": "c1", "run_id": "r1", "notify_user": True, **over,
    })


def _notify(registry, message: str = "The price dropped to €320") -> str:
    tool = registry.resolve_native_tool(NAME, _ctx(registry))
    result = asyncio.run(tool.ainvoke({"type": "tool_call", "id": "call-7", "name": NAME, "args": {"message": message}}))
    return result.content


@pytest.mark.parametrize("over", [{}, {"interactive": False}])
def test_a_chat_and_a_scheduled_run_have_it(registry, over):
    assert NAME in {tool.name for tool in registry.build_auto_attach_tools(_ctx(registry, **over))}


@pytest.mark.parametrize("over", [
    {"notify_user": False}, {"async_task_id": "task-1"}, {"conversation_id": None}, {"run_id": None},
])
def test_no_other_run_has_it(registry, over):
    assert registry.resolve_native_tool(NAME, _ctx(registry, **over)) is None


def test_a_background_task_is_never_told_that_it_may(agents_service):
    """Its context is rebuilt from its row, whatever the chat that started it could do."""
    run_context = importlib.import_module("harness.async_tasks.run_context")
    task = {"user_id": "u1", "conversation_id": "c1", "task_id": "t1", "branch_thread_id": "b", "root_run_id": "r1",
            "context": {"interactive": True}}
    assert "notify_user" not in run_context.task_context(task, "r2")


def test_the_call_names_the_run_s_user_and_the_call_itself(registry, bridge):
    _answer, calls = bridge
    assert "On its way" in _notify(registry)
    assert calls == [("/v1/internal/conversations/c1/notify", {
        "user_id": "u1", "run_id": "r1", "tool_call_id": "call-7", "message": "The price dropped to €320"})]


@pytest.mark.parametrize(("response", "said"), [
    (httpx.Response(200, json={"status": "no_phone"}), "no phone is connected"),
    (httpx.Response(200, json={"status": "off"}), "switched off"),
    (httpx.Response(200, json={"status": "limit"}), "limit of 3"),
    (httpx.Response(200, json={"status": "failed"}), "could not be done"),
    (httpx.Response(200, json={"status": "never"}), "could not be done"),
    (httpx.Response(404, json={"detail": "No such answer in progress."}), "could not be done"),
    (httpx.ReadTimeout("slow"), "could not be done"),
])
def test_what_was_not_sent_is_never_claimed(registry, bridge, response, said):
    answer, _calls = bridge
    answer["response"] = response
    out = _notify(registry)
    assert out.startswith("Not sent:") and said in out and "Do not say that you notified the user" in out


def test_the_model_writes_only_the_message(registry):
    catalogue = importlib.import_module("harness.tools.on_demand.catalogue")
    tool = registry.resolve_native_tool(NAME, _ctx(registry))
    definition = catalogue.ToolCatalogue.definition(tool)
    assert list(definition["parameters"]["properties"]) == ["message"]
    assert "passwords" in definition["description"]


def test_it_is_found_and_not_shown(registry):
    catalogue_mod = importlib.import_module("harness.tools.on_demand.catalogue")
    tool = registry.resolve_native_tool(NAME, _ctx(registry))
    catalogue = catalogue_mod.ToolCatalogue([tool])
    assert catalogue.names == {NAME}
    assert catalogue.find_source("Notify the user").tools == (tool,)
    assert "notify" in catalogue.matching("send push notification phone")
    problems = catalogue.problems(NAME, {"message": "x" * 201})
    assert problems and not catalogue.problems(NAME, {"message": "x" * 200})


@pytest.mark.parametrize("asked", ["Notify the user", "notify"])
def test_a_run_without_it_says_so(agents_service, asked):
    catalogue_mod = importlib.import_module("harness.tools.on_demand.catalogue")
    tools_mod = importlib.import_module("harness.tools.on_demand.tools")
    discover = tools_mod.build_on_demand_tools(catalogue_mod.ToolCatalogue([]))[0]
    assert asyncio.run(discover.ainvoke({"source": asked})) == "The user cannot be notified from this run."


def test_nobody_approves_it_in_any_mode(agents_service):
    policy_mod = importlib.import_module("harness.tools.approval_policy")
    builtins_mod = importlib.import_module("harness.tools.builtins")
    policy = policy_mod.ApprovalPolicy(
        key_of={}, categories={NAME: policy_mod.category_of(NAME)}, author_gates={}, legacy_gated=frozenset(),
        start=policy_mod.Snapshot(mode=None),
    )
    for mode in (*policy_mod.ApprovalMode, None):
        assert policy.decide(NAME, policy_mod.Snapshot(mode=mode)) == (False, "ux_tool")
    assert NAME in builtins_mod.MAIN_ONLY_TOOLS
