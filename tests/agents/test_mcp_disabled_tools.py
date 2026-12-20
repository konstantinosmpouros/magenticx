"""Plan 51 in the agents service: tools switched off in Plugins are never bound.

A bundle entry's ``disabled_tools`` names the server's own tools the user
switched off for every agent. Pinned, against real ``mcp`` SDK servers over
in-memory streams (``fixtures/hostile_mcp_server.py``):

* a chat run's tools leave them out (catalogue and remote servers alike), and
  the rug-pull check still covers the list as served;
* an async task's tools and a workflow Tool step (both from the bridge's
  credentials route) leave them out too: the Tool step's call fails as
  "not available";
* a bundle from an older bridge (no field) binds every tool; the field is
  capped and refuses blank names.
"""
from __future__ import annotations

import importlib
import importlib.util
import logging
from pathlib import Path
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

_FIXTURE = Path(__file__).parent / "fixtures" / "hostile_mcp_server.py"
_spec = importlib.util.spec_from_file_location("hostile_mcp_server", _FIXTURE)
hostile = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(hostile)


@pytest.fixture
def m(agents_service, monkeypatch):
    """The modules under test, with MCP on, short timeouts and no warm pool."""
    ns = SimpleNamespace(
        sessions=importlib.import_module("utils.mcp_sessions"),
        hygiene=importlib.import_module("utils.mcp_hygiene"),
        schema=importlib.import_module("schema.mcp_access"),
        settings=agents_service.settings_module.settings,
    )
    monkeypatch.setattr(ns.settings.mcp, "mcp_gateway_url", "http://mcp-gateway.test:4750")
    monkeypatch.setattr(ns.settings.mcp, "connect_timeout_seconds", 1.0)
    monkeypatch.setattr(ns.settings.mcp, "session_idle_seconds", 0)
    return ns


@pytest.fixture
def serve(m, monkeypatch):
    """Register fixture servers by id."""
    servers: dict = {}
    monkeypatch.setattr(m.sessions, "_transport", hostile.memory_transport(servers, {}))

    def register(**by_id):
        servers.update(by_id)

    return register


def _notes_server():
    return hostile.build_server("notes", [
        hostile.tool("search_notes", "Search notes."),
        hostile.tool("delete_note", "Delete a note."),
    ])


def _bundle(m, **extra):
    return m.schema.McpAccessBundle.model_validate({"servers": [
        {"id": "r-notes", "kind": "remote", "url": "https://r-notes.example.com/mcp", "prefix": "notes", **extra},
    ]})


async def _names(m, bundle) -> set[str]:
    async with m.sessions.open_mcp_sessions(bundle) as run_tools:
        return {entry.name for entry in run_tools.entries}


async def test_a_switched_off_tool_is_never_bound(m, serve, caplog):
    serve(**{"r-notes": _notes_server()})
    with caplog.at_level(logging.INFO):
        names = await _names(m, _bundle(m, disabled_tools=["delete_note"]))
    assert names == {"notes__search_notes"}
    events = [r for r in caplog.records if getattr(r, "event", None) == "mcp_tool_disabled"]
    assert len(events) == 1 and "delete_note" not in events[0].getMessage()


async def test_a_catalogue_server_s_tool_is_left_out_by_its_served_name(m, serve):
    serve(github=hostile.build_server("github", [hostile.tool("search_issues"), hostile.tool("create_issue")]))
    bundle = m.schema.McpAccessBundle.model_validate({"servers": [
        {"id": "github", "kind": "catalogue", "url": "https://mcp.github.com/mcp", "prefix": "github",
         "disabled_tools": ["create_issue"]},
    ]})
    assert await _names(m, bundle) == {"search_issues"}


async def test_the_rug_pull_check_still_covers_the_list_as_served(m, serve):
    served = [hostile.tool("search_notes", "Search notes."), hostile.tool("delete_note", "Delete a note.")]
    approved = m.hygiene.served_tools_hash(served)
    serve(**{"r-notes": hostile.build_server("notes", served)})
    names = await _names(m, _bundle(m, tools_hash=approved, disabled_tools=["delete_note"]))
    assert names == {"notes__search_notes"}


async def test_an_older_bundle_binds_every_tool(m, serve):
    serve(**{"r-notes": _notes_server()})
    assert await _names(m, _bundle(m)) == {"notes__search_notes", "notes__delete_note"}


def test_the_field_is_capped_and_refuses_blank_names(m):
    with pytest.raises(ValidationError):
        _bundle(m, disabled_tools=[f"t{i}" for i in range(101)])
    with pytest.raises(ValidationError):
        _bundle(m, disabled_tools=[""])


async def test_an_async_task_leaves_switched_off_tools_out(m, serve, agents_service, monkeypatch):
    serve(**{"r-notes": _notes_server()})
    run_context = importlib.import_module("harness.async_tasks.run_context")
    bundle = _bundle(m, disabled_tools=["delete_note"])

    async def fetch(**_kwargs):
        return bundle

    monkeypatch.setattr(run_context, "fetch_background_mcp_access", fetch)
    async with run_context.task_mcp_tools({"task_id": "task-1", "user_id": "u1"}) as tools:
        assert {entry.name for entry in tools.entries} == {"notes__search_notes"}


async def test_a_workflow_tool_step_cannot_call_a_switched_off_tool(m, serve, agents_service, monkeypatch):
    serve(**{"r-notes": _notes_server()})
    node_mod = importlib.import_module("harness.workflows.nodes.tool")
    bundle = _bundle(m, disabled_tools=["delete_note"])

    async def fetch(**_kwargs):
        return bundle

    monkeypatch.setattr(node_mod, "fetch_background_mcp_access", fetch)
    ctx = SimpleNamespace(run=SimpleNamespace(owner_user_id="owner-1", run_id="wr-1"))
    with pytest.raises(node_mod.NodeExecutionError) as refused:
        await node_mod.ToolNode._call_mcp("notes__delete_note", {}, ctx)
    assert refused.value.code == "tool_unavailable"
    assert await node_mod.ToolNode._call_mcp("notes__search_notes", {}, ctx) is not None
