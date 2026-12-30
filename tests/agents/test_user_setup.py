"""``user_setup`` and the user guide: what the agent can look up about the app.

Pinned: the guide is for every agent, a listed page at a time; the setup only for
the agent the user talks to, as short lines with the page of each; a failure is
said, never guessed around.
"""
from __future__ import annotations

import asyncio
import contextlib
import importlib
import json

import httpx
import pytest


@pytest.fixture
def registry(agents_service):
    return importlib.import_module("harness.tools.registry")


@pytest.fixture
def layout(agents_service, monkeypatch, tmp_path):
    module = importlib.import_module("harness.filesystem.layout")
    for page in ("guide/connectors.md", "guide/agents.md", "mobile/voice.md"):
        (tmp_path / page).parent.mkdir(exist_ok=True)
        (tmp_path / page).write_text("# Page", encoding="utf-8")
    monkeypatch.setattr(module, "_USER_GUIDE", tmp_path)
    module.user_guide_pages.cache_clear()
    yield module
    module.user_guide_pages.cache_clear()


def _ctx(registry, **over):
    return registry.NativeToolContext(**{
        "user_id": "u1", "agent_slug": "omni", "conversation_id": "c1", "run_id": "r1", "manage_conversations": True,
        **over,
    })


def _look(registry, monkeypatch, response: httpx.Response) -> tuple[str, list]:
    calls: list = []

    def handle(request: httpx.Request) -> httpx.Response:
        calls.append((request.url.path, json.loads(request.content)))
        return response

    @contextlib.asynccontextmanager
    async def peer(_name, _timeout):
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            yield client

    monkeypatch.setattr(importlib.import_module("harness.tools.conversations.client"), "peer_client", peer)
    return asyncio.run(registry.resolve_native_tool("user_setup", _ctx(registry)).ainvoke({})), calls


def test_each_thing_is_a_line_with_its_page(registry, monkeypatch):
    text, calls = _look(registry, monkeypatch, httpx.Response(200, json={
        "limit": 50,
        "connectors": [{"id": "gmail", "name": "Gmail", "state": "on", "access": "read"},
                       {"id": "notion", "name": "Notion", "state": "sign_in_needed", "access": None}],
        "connectors_to_add": [{"id": "linear", "name": "Linear"}],
        "schedules": [{"name": "News", "agent": "Omni", "when": "cron 0 8 * * * (Europe/Athens)", "status": "active",
                       "next_run_at": "2027-01-08T06:00:00Z", "last_run_status": "failed"}],
        "workflows": [{"id": "w1", "name": "Report [old]", "published": False, "when": None}],
        "agents": [{"id": "a1", "name": "Writer"}],
        "providers": [{"name": "OpenAI", "state": "active"}, {"name": "xAI", "state": "broken"}],
    }))
    assert calls == [("/v1/internal/conversations/c1/setup", {"user_id": "u1", "run_id": "r1"})]
    for line in (
        "- [Gmail](/plugins/mcp/gmail): on, read only",
        "- [Notion](/plugins/mcp/notion): not working: they have to sign in to it",
        "- News: agent Omni, cron 0 8 * * * (Europe/Athens), active, next 2027-01-08 06:00 UTC, last run failed",
        "**[Workflows](/automations?view=workflows): 1, 0 published**", "- [Report (old)](/workflows/w1): draft, cannot run yet",
        "- [Writer](/agents/a1)", "- OpenAI: on", "- xAI: its key stopped working", "[Linear](/plugins/mcp/linear)",
    ):
        assert line in text


def test_nothing_set_up_and_workflows_that_could_not_be_read_are_said(registry, monkeypatch):
    text, _ = _look(registry, monkeypatch, httpx.Response(200, json={"limit": 50, "workflows": None}))
    assert "**[Connectors](/plugins): 0**\n\n- none" in text
    assert "Workflows: could not be read just now." in text


def test_a_failure_is_said_not_guessed(registry, monkeypatch):
    text, _ = _look(registry, monkeypatch, httpx.Response(500, json={"detail": "secret stack trace"}))
    assert "could not be read" in text and "secret" not in text


@pytest.mark.parametrize("over", [
    {"manage_conversations": False}, {"interactive": False}, {"conversation_id": None}, {"async_task_id": "t"},
])
def test_only_the_agent_the_user_talks_to_has_it(registry, over):
    assert registry.resolve_native_tool("user_setup", _ctx(registry, **over)) is None
    builtins_mod = importlib.import_module("harness.tools.builtins")
    assert "user_setup" in builtins_mod.MAIN_ONLY_TOOLS
    assert builtins_mod.BUILTIN_BY_NAME["user_setup"].category is builtins_mod.ToolCategory.READ


def _page(registry, page: str, **over) -> str:
    return asyncio.run(registry.resolve_native_tool("user_guide", _ctx(registry, **over)).ainvoke({"page": page}))


def test_every_agent_reads_the_guide_a_page_at_a_time(registry, layout):
    # A sub-agent too, and a run that may not act on the user's conversations.
    assert _page(registry, "guide/connectors", async_task_id="t", manage_conversations=False) == "# Page"
    for written in ("/docs/guide/connectors#add-one", "guide/connectors.md", "/guide/connectors/"):
        assert _page(registry, written) == "# Page"
    tool = registry.resolve_native_tool("user_guide", _ctx(registry))
    assert "guide/agents, guide/connectors, mobile/voice." in tool.description


def test_only_a_listed_page_is_opened(registry, layout, tmp_path):
    (tmp_path.parent / "secret.md").write_text("secret", encoding="utf-8")
    for page in ("../secret", "guide/../../secret", "guide", "guide/none"):
        assert _page(registry, page).startswith("There is no such page.")


def test_there_is_no_guide_tool_without_the_guide(registry, layout, monkeypatch, tmp_path):
    monkeypatch.setattr(layout, "_USER_GUIDE", tmp_path / "missing")
    layout.user_guide_pages.cache_clear()
    assert registry.resolve_native_tool("user_guide", _ctx(registry)) is None
