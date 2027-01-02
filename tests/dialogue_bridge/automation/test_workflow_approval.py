"""The one approval of a workflow built in a chat: the check before it, and what it does.

``workflow-check`` and ``workflow-publish`` of
``/v1/internal/conversations/{id}``, with the agents service as
``FakeAgentsService``. Pinned:

* the check reads the spec it is given: what the agent must fix is an issue on
  its step, what only the user can give is a plain sentence, and nothing upstream changes;
* an approval makes the workflow live at the approved revision, its schedule
  running; one that waits for the user is saved and not live;
* a draft that moved, one that can no longer go live and another
  conversation's draft are refused, with nothing published;
* neither answers anybody but the agent of an answer being written.
"""
from __future__ import annotations

from typing import Any

import httpx
import pytest
from sqlalchemy import update

import engine.automation.workflow_builds as workflow_builds
import engine.automation.workflow_schedules as workflow_schedules
from core.database import (
    ConversationTable,
    McpCatalogueEntryTable,
    MessageTable,
    UserMcpServerTable,
    WorkflowScheduleTable,
)
from core.settings import settings
from engine.agents import model_availability

WF = "wf-1"


def _spec(*steps: dict[str, Any], every: int | None = 3600) -> dict[str, Any]:
    start = (
        {"id": "start", "kind": "trigger.manual", "config": {}} if every is None else
        {"id": "start", "kind": "trigger.schedule",
         "config": {"schedule_kind": "interval", "schedule_spec": {"interval_seconds": every}}}
    )
    return {"version": 1, "name": "Flow", "inputs": [], "nodes": [start, *steps], "edges": []}


def _tool(name: str, **extra: Any) -> dict[str, Any]:
    return {"id": "send", "kind": "tool", "label": "Send it",
            "config": {"tool": {"source": "mcp", "name": name}, "args": {}}, **extra}


def _fetch(**headers: str) -> dict[str, Any]:
    return {"id": "post", "kind": "fetch", "label": "Post it",
            "config": {"url": "https://api.acme.test", "headers": headers}}


@pytest.fixture(autouse=True)
def _env(monkeypatch, session_factory):
    monkeypatch.setattr(workflow_schedules, "SessionLocal", session_factory)


@pytest.fixture
async def answer(session_factory, seeded_user, seeded_agent, monkeypatch) -> MessageTable:
    """An answer being written by a deep agent of the user's conversation."""
    seeded_agent.type = "deep agent"

    async def agent_by_id(agent_id):
        return seeded_agent if agent_id == seeded_agent.id else None

    monkeypatch.setattr(workflow_builds, "get_agent_by_id", agent_by_id)
    async with session_factory() as db:
        conversation = ConversationTable(user_id=seeded_user.id, agent_id=seeded_agent.id,
                                         agent_name=seeded_agent.name, title="Chat", is_private=False)
        db.add(conversation)
        await db.flush()
        run = MessageTable(conversation_id=conversation.id, sender="ai", content="", agent_id=seeded_agent.id,
                           streaming_status="running")
        db.add(run)
        await db.commit()
        await db.refresh(run)
        return run


@pytest.fixture
def call(client, answer, seeded_user):
    async def _call(path: str, expect: int = 200, *, internal: bool = True, **body: Any) -> dict[str, Any]:
        header = {settings.proxy.header_name: settings.proxy.internal_secret.get_secret_value()}
        response = await client.post(
            f"/v1/internal/conversations/{answer.conversation_id}/{path}",
            json={"user_id": seeded_user.id, "run_id": answer.id, "workflow_id": WF, **body},
            headers=header if internal else {},
        )
        assert response.status_code == expect, response.text
        return response.json()
    return _call


@pytest.fixture
def stored(agents_service, seeded_user, answer):
    """The workflow as the agents service holds it: a draft of this conversation unless told otherwise."""
    def _stored(draft: dict[str, Any], **over: Any) -> str:
        base = f"/workflows/{seeded_user.id}/{WF}"
        row = {"id": WF, "name": "Flow", "description": "", "spec": None, "draft": draft, "draft_rev": 4,
               "latest_version_no": 0, "live_version_no": None, "unpublished_changes": True, "origin": "agent",
               "status": "draft", "source_conversation_id": answer.conversation_id,
               "notify": {"mode": "never", "email": False}, **over}
        agents_service.on("GET", base, httpx.Response(200, json=row))
        agents_service.on("POST", f"{base}/save", httpx.Response(200, json={**row, "status": "active"}))
        agents_service.on("POST", f"{base}/publish", httpx.Response(200, json={
            **row, "spec": draft, "status": "active", "live_version_no": 1, "latest_version_no": 1}))
        return base
    return _stored


async def _connector(session_factory, user_id: str | None, entry_id: str, name: str, **row: Any) -> None:
    async with session_factory() as db:
        db.add(McpCatalogueEntryTable(id=entry_id, kind="vendor_remote", display_name=name, description=name,
                                      url=f"https://{entry_id}.test/mcp", auth_type="none", oauth=None,
                                      tools_hint=["x"], web_search=False))
        await db.flush()
        if user_id is not None:
            db.add(UserMcpServerTable(user_id=user_id, server_id=entry_id, catalogue_id=entry_id, display_name=name,
                                      url=f"https://{entry_id}.test/mcp", auth_type="none", **row))
        await db.commit()


async def test_a_whole_workflow_has_nothing_in_its_way(call, agents_service, session_factory, seeded_user):
    await _connector(session_factory, seeded_user.id, "notion", "Notion", enabled=True, health="ok")
    spec = _spec(_tool("notion__create_page"), _fetch(Accept="text/plain", Authorization="Bearer {{input.token}}"))
    assert await call("workflow-check", spec=spec) == {"issues": [], "needs": []}
    assert not agents_service.calls


async def test_what_only_the_user_can_give_is_a_sentence(call, session_factory, seeded_user):
    await _connector(session_factory, seeded_user.id, "notion", "Notion", enabled=False)
    await _connector(session_factory, None, "linear", "Linear")
    spec = _spec(_tool("notion__create_page"), {**_tool("linear__list"), "id": "read"},
                 {**_tool("notion__search"), "id": "again"}, _fetch(Authorization=""))
    assert await call("workflow-check", spec=spec) == {"issues": [], "needs": [
        "Turn on Notion.", "Connect Linear.", "Enter the value of 'Authorization' in the step 'Post it'.",
    ]}
    # A stored value it refers to and nobody saved is the same thing to do.
    out = await call("workflow-check", spec=_spec(_fetch(**{"X-Api-Key": "[saved secret]"})))
    assert out["needs"] == ["Enter the value of 'X-Api-Key' in the step 'Post it'."]


async def test_what_the_agent_got_wrong_is_an_issue_on_its_step(call, monkeypatch):
    async def offered(_db, _user_id):
        return {"openai:gpt-6"}

    monkeypatch.setattr(model_availability, "offered_specs", offered)
    spec = _spec(
        {"id": "ask", "kind": "llm", "config": {"model": "openai:gpt-6"}},
        {"id": "sum", "kind": "llm", "config": {"model": "nobody:model"}},
        {"id": "run", "kind": "agent", "config": {"agent_id": "not-theirs"}},
        _tool("nowhere__send"), {**_tool("nowhere__send", settings={"disabled": True}), "id": "off"},
    )
    out = await call("workflow-check", spec=spec)
    assert [(issue["nodeId"], issue["path"], issue["severity"]) for issue in out["issues"]] == [
        ("sum", "nodes[2].config.model", "error"), ("run", "nodes[3].config.agent_id", "error"),
        ("send", "nodes[4].config.tool.name", "error"),
    ]


async def test_a_tool_is_known_by_its_full_name_and_by_a_short_one_that_means_one_tool(call, session_factory, seeded_user):
    """A catalogue connector's tool is called ``search`` in a run: a step saved with that name runs."""
    def having(*names: str) -> dict[str, Any]:
        return {"enabled": True, "health": "ok", "tools_snapshot": {"tools": [{"name": name} for name in names]}}

    await _connector(session_factory, seeded_user.id, "notion", "Notion", **having("search", "move"))
    await _connector(session_factory, seeded_user.id, "linear", "Linear", **having("search"))
    await _connector(session_factory, seeded_user.id, "gone", "Gone", **{**having("move"), "enabled": False})

    async def said(name: str) -> list[str]:
        out = await call("workflow-check", spec=_spec(_tool(name)))
        assert out["needs"] == []
        return [issue["message"] for issue in out["issues"]]

    assert await said("notion__search") == [] and await said("move") == []
    assert await said("search") == ["More than one of the user's connectors has a tool 'search'. Use the full name: "
                                    "linear__search, notion__search."]
    [unknown] = await said("serch")
    assert "'serch' is not a tool" in unknown and "two underscores and the tool, such as " in unknown and "__" in unknown


async def test_an_approval_saves_it_and_makes_it_live(call, stored, agents_service, session_factory):
    base = stored(_spec())
    out = await call("workflow-publish", draft_rev=4)
    assert (out["live"], out["liveVersionNo"], out["needs"]) == (True, 1, [])
    assert len(out["nextRuns"]) == 3 and out["nextRuns"] == sorted(out["nextRuns"])
    assert all(moment.endswith("Z") for moment in out["nextRuns"])
    async with session_factory() as db:
        assert (await db.get(WorkflowScheduleTable, WF)).status == "active"
    assert not agents_service.called("POST", f"{base}/save")
    # A call replayed after a restart finds it live and says the same.
    assert await call("workflow-publish", draft_rev=4) == out


async def test_one_that_waits_for_the_user_is_saved_and_not_live(call, stored, agents_service, session_factory):
    base = stored(_spec(_fetch(Authorization="")), origin="user", status="active", live_version_no=2)
    assert await call("workflow-publish", draft_rev=4) == {
        "live": False, "liveVersionNo": 2, "nextRuns": [],
        "needs": ["Enter the value of 'Authorization' in the step 'Post it'."],
    }
    assert agents_service.called("POST", f"{base}/save") and not agents_service.called("POST", f"{base}/publish")
    async with session_factory() as db:
        assert await db.get(WorkflowScheduleTable, WF) is None


@pytest.mark.parametrize(("draft", "over", "rev", "expect", "code"), [
    (_spec(), {}, 3, 409, "stale_draft"),
    (_spec(_tool("nowhere__send")), {}, 4, 422, "publish_invalid"),
    (_spec(), {"source_conversation_id": "another"}, 4, 404, None),
])
async def test_what_was_not_approved_as_it_is_now_is_refused(
    call, stored, agents_service, draft, over, rev, expect, code
):
    stored(draft, **over)
    detail = (await call("workflow-publish", expect, draft_rev=rev))["detail"]
    assert code is None or detail["code"] == code
    assert [request.method for request in agents_service.calls] == ["GET"]


@pytest.mark.parametrize(("path", "body"), [("workflow-check", {"spec": {}}), ("workflow-publish", {"draft_rev": 4})])
async def test_nobody_else_is_answered(call, agents_service, session_factory, answer, path, body):
    await call(path, 403, internal=False, **body)
    await call(path, 404, user_id="somebody-else", **body)
    await call(path, 404, run_id="another-run", **body)
    await call(path, 422, workflow_id="../other", **body)
    async with session_factory() as db:
        await db.execute(update(ConversationTable).where(ConversationTable.id == answer.conversation_id)
                         .values(is_private=True))
        await db.commit()
    await call(path, 403, **body)
    async with session_factory() as db:
        await db.execute(update(MessageTable).where(MessageTable.id == answer.id).values(streaming_status="completed"))
        await db.commit()
    await call(path, 404, **body)
    assert not agents_service.calls
