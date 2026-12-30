"""The conversation tools (plan 57): start one, and list, rename, pin and archive the user's.

Pinned: they exist only where the bridge says so and never for a background
task; the caller is bound to the run, not an argument the model fills; a change
sends the titles the approval card shows; and a refusal comes back as words.
"""
from __future__ import annotations

import asyncio
import contextlib
import importlib
import json

import httpx
import pytest

NAMES = ["start_conversation", "list_conversations", "rename_conversations", "pin_conversations",
         "archive_conversations"]


@pytest.fixture
def registry(agents_service):
    return importlib.import_module("harness.tools.registry")


@pytest.fixture
def bridge(agents_service, monkeypatch):
    """The bridge's answer to the next call, and every call made to it."""
    client_module = importlib.import_module("harness.tools.conversations.client")
    calls: list[tuple[str, dict]] = []
    answer = {"response": httpx.Response(200, json={})}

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
        "user_id": "u1", "agent_slug": "omni", "conversation_id": "c1", "run_id": "r1", "manage_conversations": True,
        **over,
    })


def _invoke(registry, name: str, args: dict) -> str:
    return asyncio.run(registry.resolve_native_tool(name, _ctx(registry)).ainvoke(args))


def test_they_come_together_where_the_bridge_says_so(registry):
    names = [tool.name for tool in registry.build_auto_attach_tools(_ctx(registry))]
    assert [name for name in names if name in NAMES] == NAMES


@pytest.mark.parametrize("over", [
    {"manage_conversations": False}, {"interactive": False}, {"conversation_id": None}, {"run_id": None},
    {"async_task_id": "task-1"},
])
def test_no_other_run_has_them(registry, over):
    names = {tool.name for tool in registry.build_auto_attach_tools(_ctx(registry, **over))}
    assert names.isdisjoint(NAMES)


def test_a_change_asks_and_the_list_does_not(agents_service):
    builtins_mod = importlib.import_module("harness.tools.builtins")
    changes = {name for name in NAMES if builtins_mod.BUILTIN_BY_NAME[name].category is builtins_mod.ToolCategory.CHANGE}
    assert changes == set(NAMES) - {"list_conversations"}
    assert set(NAMES) <= builtins_mod.MAIN_ONLY_TOOLS


def test_starting_one_returns_where_to_find_it(registry, bridge):
    answer, calls = bridge
    answer["response"] = httpx.Response(201, json={"conversation_id": "c2", "title": "Hotels"})
    out = json.loads(_invoke(registry, "start_conversation", {"title": "Hotels", "message": "Find hotels"}))
    assert (out["status"], out["conversation_id"], out["title"]) == ("started", "c2", "Hotels")
    assert calls == [("/v1/internal/conversations/c1/start",
                      {"user_id": "u1", "run_id": "r1", "title": "Hotels", "message": "Find hotels"})]


def test_a_refusal_is_told_in_the_bridges_words(registry, bridge):
    answer, _calls = bridge
    args = {"title": "Hotels", "message": "Find hotels"}
    answer["response"] = httpx.Response(409, json={"detail": "At most 3 conversations can be started in one answer."})
    out = json.loads(_invoke(registry, "start_conversation", args))
    assert out == {"status": "error", "error": "At most 3 conversations can be started in one answer."}
    answer["response"] = httpx.Response(428, json={"detail": {"code": "provider_disabled", "message": "Turn it on."}})
    assert json.loads(_invoke(registry, "start_conversation", args))["error"] == "Turn it on."
    answer["response"] = httpx.Response(500, json={"detail": "secret stack trace"})
    assert "secret" not in _invoke(registry, "start_conversation", args)
    answer["response"] = httpx.ReadTimeout("slow")
    assert "may or may not" in _invoke(registry, "start_conversation", args)


def test_the_list_is_one_line_each(registry, bridge):
    answer, calls = bridge
    row = {"title": "Trip", "agent": "Omni", "created_on": "2026-12-01", "last_used_on": "2026-12-20"}
    answer["response"] = httpx.Response(200, json={"total": 2, "page": 1, "pages": 1, "conversations": [
        {"id": "a", "pinned": True, "current": True, **row}, {"id": "b", "nested_under": "a", "state": "waiting", **row},
    ]})
    out = _invoke(registry, "list_conversations", {"words": "trip"})
    assert "- a | Trip | last used 2026-12-20, created 2026-12-01; this conversation; pinned; agent Omni" in out
    assert out.endswith("nested under a; waiting for the user; agent Omni")
    assert calls[0][1] == {"user_id": "u1", "run_id": "r1", "words": "trip"}


def test_the_list_is_asked_by_more_than_words(registry, bridge):
    answer, calls = bridge
    answer["response"] = httpx.Response(200, json={"total": 0, "page": 1, "pages": 1, "conversations": []})
    asked = {"agent": "Omni", "from_date": "2026-12-01", "to_date": "2026-12-20", "date_of": "created",
             "state": "waiting", "pinned": False, "nested": True}
    assert _invoke(registry, "list_conversations", asked) == "No conversations found."
    assert calls[0][1] == {"user_id": "u1", "run_id": "r1", **asked}


@pytest.mark.parametrize("name,extra,action", [
    ("pin_conversations", {}, "pin"), ("pin_conversations", {"pinned": False}, "unpin"),
    ("archive_conversations", {}, "archive"), ("archive_conversations", {"archived": False}, "unarchive"),
])
def test_each_change_goes_as_what_it_is(registry, bridge, name, extra, action):
    answer, calls = bridge
    answer["response"] = httpx.Response(200, json={"done": [], "skipped": [
        {"id": "a", "title": "Trip", "reason": "not found"}]})
    out = json.loads(_invoke(registry, name, {"conversations": [{"id": "a", "title": "Trip"}], **extra}))
    assert calls[0][1]["action"] == action
    assert calls[0][1]["conversations"] == [{"id": "a", "title": "Trip"}]
    assert out["status"] == "nothing_changed" and out["skipped"][0]["reason"] == "not found"


def test_a_rename_gives_back_the_old_titles(registry, bridge):
    answer, _calls = bridge
    answer["response"] = httpx.Response(200, json={"done": [{"id": "a", "title": "Rome"}], "skipped": []})
    out = json.loads(_invoke(registry, "rename_conversations", {
        "conversations": [{"id": "a", "title": "Trip", "new_title": "Rome"}]}))
    assert out == {"status": "done", "done": [{"id": "a", "title": "Rome", "was": "Trip"}]}


@pytest.mark.parametrize("title,sent", [("Trip", "Rome"), ("Rome", "Rome"), ("Other", "Other")])
def test_a_rename_in_the_same_step_does_not_lose_the_next_change(registry, bridge, title, sent):
    """Rename and pin together: the pin names it by either title the user saw, never by another."""
    answer, calls = bridge
    answer["response"] = httpx.Response(200, json={"done": [{"id": "a", "title": "Rome"}], "skipped": []})
    ctx = _ctx(registry)
    rename = registry.resolve_native_tool("rename_conversations", ctx)
    pin = registry.resolve_native_tool("pin_conversations", ctx)

    async def both():
        await asyncio.gather(
            rename.ainvoke({"conversations": [{"id": "a", "title": "Trip", "new_title": "Rome"}]}),
            pin.ainvoke({"conversations": [{"id": "a", "title": title}]}),
        )

    asyncio.run(both())
    assert [body["action"] for _path, body in calls] == ["rename", "pin"]
    assert calls[1][1]["conversations"] == [{"id": "a", "title": sent}]
