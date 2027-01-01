"""The user's schedules from a conversation: the four tools of the group Automations.

Pinned: they exist where the conversation tools do; every change asks in every
approval mode; a time that cannot be is refused before anybody is asked; the
call goes to the bridge with only what was given; the rule that tells a
schedule from a workflow is one text in the two places that need it.
"""
from __future__ import annotations

import asyncio
import contextlib
import importlib
import json
from datetime import datetime, timedelta

import httpx
import pytest

NAMES = ["list_schedules", "create_schedule", "update_schedule", "delete_schedule"]
ATHENS = {"timezone": "Europe/Athens"}
NEWS = {"title": "News", "instruction": "Find the news about AI.", "when": {"cron": "0 8 * * 1-5", **ATHENS}}


@pytest.fixture
def registry(agents_service):
    return importlib.import_module("harness.tools.registry")


@pytest.fixture
def bridge(agents_service, monkeypatch):
    client_module = importlib.import_module("harness.tools.conversations.client")
    calls: list[tuple[str, dict]] = []
    answer = {"response": httpx.Response(200, json={})}

    def handle(request: httpx.Request) -> httpx.Response:
        calls.append((request.url.path.rsplit("/c1/", 1)[1], json.loads(request.content)))
        if isinstance(answer["response"], Exception):
            raise answer["response"]
        return answer["response"]

    @contextlib.asynccontextmanager
    async def peer(_name, _timeout):
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            yield client

    monkeypatch.setattr(client_module, "peer_client", peer)
    return answer, calls


def _tools(registry, **over) -> dict:
    ctx = registry.NativeToolContext(**{
        "user_id": "u1", "agent_slug": "omni", "conversation_id": "c1", "run_id": "r1", "manage_conversations": True,
        **over,
    })
    return {tool.name: tool for tool in registry.build_auto_attach_tools(ctx)}


def _call(registry, name: str, args: dict) -> str:
    return asyncio.run(_tools(registry)[name].ainvoke(args))


@pytest.fixture
def catalogue(registry):
    """What the agent finds them through, with a workflow tool beside them."""
    module = importlib.import_module("harness.tools.on_demand.catalogue")
    tools = _tools(registry)
    return module.ToolCatalogue([tools[name] for name in NAMES])


def test_they_come_where_the_conversation_tools_do(registry):
    assert [name for name in _tools(registry) if name in NAMES] == NAMES
    for over in ({"manage_conversations": False}, {"interactive": False}, {"async_task_id": "t1"}):
        assert set(NAMES).isdisjoint(_tools(registry, **over))


def test_every_change_asks_even_in_autopilot(agents_service):
    policy_module = importlib.import_module("harness.tools.approval_policy")
    builtins = importlib.import_module("harness.tools.builtins")
    assert set(NAMES) <= builtins.MAIN_ONLY_TOOLS
    for mode in ("autopilot", "ask_changes", "ask_selected", "always_ask"):
        policy = policy_module.build_policy(
            [], builtin_names=list(builtins.BUILTIN_BY_NAME), author_gates={}, legacy_gated={}, approvals={"create_schedule": False},
            context={"approval_mode": mode, "chat_allowed_tools": ["create_schedule"]},
        )
        assert [policy.decide(name, policy.start)[0] for name in NAMES] == [mode == "always_ask", True, True, True]
        assert policy.interrupt_on(NAMES)["create_schedule"]["allowed_decisions"] == ["approve", "reject"]


@pytest.mark.parametrize(("when", "problem"), [
    ({}, "exactly one"),
    ({"every_minutes": 60, "cron": "0 8 * * *", **ATHENS}, "exactly one"),
    ({"cron": "0 8 * * *"}, "timezone is needed"),
    ({"cron": "0 8 * * *", "timezone": "Mars/Base"}, "not an IANA time zone"),
    ({"once": "2020-01-01T09:00", **ATHENS}, "in the past"),
    ({"once": "2040-02-31T09:00", **ATHENS}, "not a real date"),
    ({"cron": "*/2 * * * *", **ATHENS}, "every 5 minutes at most"),
    ({"cron": "0 8 * * 5L", **ATHENS}, "five plain fields"),
    ({"cron": "0 8 * * 1#1", **ATHENS}, "five plain fields"),
    ({"cron": "0 8 * * fri-sun", **ATHENS}, "five plain fields"),
    ({"cron": "0 0 8 * * *", **ATHENS}, "five plain fields"),
    ({"cron": "@daily", **ATHENS}, "five plain fields"),
])
def test_a_time_that_cannot_be_is_refused_before_anybody_is_asked(catalogue, when, problem):
    [found] = catalogue.problems("create_schedule", {**NEWS, "when": when})
    assert problem in found


@pytest.mark.parametrize("when", [
    {"cron": "0 8 * * 1-5", **ATHENS}, {"cron": "30 7,19 1 jan-mar MON", **ATHENS}, {"cron": "*/15 9-17/2 * * 7", **ATHENS},
    {"every_minutes": 5}, {"once": (datetime.now() + timedelta(days=3)).strftime("%Y-%m-%dT09:00"), **ATHENS},
])
def test_an_ordinary_time_is_fine(catalogue, when):
    assert catalogue.problems("create_schedule", {**NEWS, "when": when}) == []


def test_a_time_written_as_text_is_read_as_what_it_is(catalogue):
    nine = {"cron": "0 9 * * *", **ATHENS}
    for name in ("create_schedule", "update_schedule"):
        assert catalogue.readable(name, {"when": json.dumps(nine), "title": "[1]"}) == {"when": nine, "title": "[1]"}


def test_a_change_of_nothing_is_refused(catalogue):
    only_named = {"id": "s1", "title": "News"}
    assert "nothing to change" in catalogue.problems("update_schedule", only_named)[0]
    assert catalogue.problems("update_schedule", {**only_named, "paused": False}) == []


def test_the_bridge_gets_only_what_was_given(registry, bridge):
    answer, calls = bridge
    answer["response"] = httpx.Response(201, json={
        "id": "s1", "title": "News", "when": "cron 0 8 * * 1-5", "time_zone": "Europe/Athens", "notify": True, "ends": None})
    made = json.loads(_call(registry, "create_schedule", NEWS))
    who = {"user_id": "u1", "run_id": "r1"}
    assert calls[0] == ("schedules/create", {**who, **NEWS, "one_chat": False, "approvals": "ask_changes", "notify": True})
    assert (made["status"], made["id"]) == ("created", "s1") and "ends" not in made
    assert "their phone tells them" in made["note"] and "12 hours" in made["note"]

    _call(registry, "update_schedule", {"id": "s1", "title": "News", "paused": False, "notify": False})
    assert calls[1] == ("schedules/update", {**who, "id": "s1", "title": "News", "paused": False, "notify": False, "no_end": False})

    answer["response"] = httpx.Response(200, json={"done": [], "skipped": [{"id": "s1", "title": "x", "reason": "not found"}]})
    gone = json.loads(_call(registry, "delete_schedule", {"schedules": [{"id": "s1", "title": "x"}]}))
    assert gone["status"] == "nothing_changed" and gone["skipped"][0]["reason"] == "not found"


def test_a_call_without_an_answer_says_how_to_check(registry, bridge):
    answer, _calls = bridge
    answer["response"] = httpx.ReadTimeout("slow")
    assert "Check with list_schedules" in _call(registry, "create_schedule", NEWS)
    answer["response"] = httpx.Response(409, json={"detail": "At most 5 schedules can be created in one answer."})
    assert json.loads(_call(registry, "create_schedule", NEWS))["error"].startswith("At most 5")


def test_the_list_is_a_line_each_and_one_with_its_instruction(registry, bridge):
    answer, calls = bridge
    row = {"id": "s1", "title": "News", "when": "cron 0 8 * * 1-5", "time_zone": "Europe/Athens", "state": "active",
           "next_runs": ["Monday 2027-01-04 08:00"], "last_run": "Friday 2027-01-01 08:00, completed", "agent": "Omni",
           "one_chat": False, "approvals": "ask_changes", "notify": True}
    answer["response"] = httpx.Response(200, json={"schedules": [row], "workflows": [
        {"id": "w1", "name": "Report", "published": True, "when": "every 1:00:00 (h:mm:ss)"}]})
    out = _call(registry, "list_schedules", {})
    assert "- s1 | News | cron 0 8 * * 1-5 (Europe/Athens) | active; next Monday 2027-01-04 08:00; last run" in out
    assert "[Report](/workflows/w1)" in out and "Its instruction" not in out
    answer["response"] = httpx.Response(200, json={"schedules": [{**row, "instruction": "Find it."}], "workflows": []})
    assert "Its instruction:\nFind it." in _call(registry, "list_schedules", {"id": "s1"})
    assert calls[1][1]["id"] == "s1"


def test_schedule_or_workflow_is_one_rule_where_both_can_be_made(registry, catalogue):
    module = importlib.import_module("harness.tools.on_demand.catalogue")
    rule = importlib.import_module("harness.tools.schedules.rules").SCHEDULE_OR_WORKFLOW
    assert rule in importlib.import_module("harness.tools.workflow_builder.rules").BUILD_RULES
    # Alone, there is nothing to choose between.
    assert rule not in catalogue.listing(catalogue.sources["automations"])
    build = _tools(registry)["create_schedule"].model_copy(update={"name": "build_workflow"})
    both = module.ToolCatalogue([*catalogue.sources["automations"].tools, build])
    assert rule in both.listing(both.sources["automations"])
