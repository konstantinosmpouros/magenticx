"""``POST /v1/internal/credentials`` (plan 46 §4.6, §11 "Background credentials").

Only for a live task or workflow run of that user, and only for the internal
caller; anything else is the same 404 (or 403 without the service secret).
The answer carries the bundle with live headers and is written nowhere: the
task row is unchanged.
"""
from __future__ import annotations

import asyncio
import uuid

import pytest
from sqlalchemy import select

from core.database import (
    ConversationTaskTable,
    UserMcpServerTable,
    UserTable,
    WorkflowRunTable,
)
from core.settings import settings
from engine.account import user_secrets
from engine.inference import credentials

MARKED = "MARKED-SECRET-credentials-01"
INTERNAL = {"X-Internal-Proxy-Secret": "test-internal-service-secret"}
URL = "/v1/internal/credentials"


@pytest.fixture
async def registry(monkeypatch, session_factory, seeded_user):
    """MCP on; the user has one token server."""
    monkeypatch.setattr(settings.mcp, "gateway_url", "http://mcp_gateway:4750")
    monkeypatch.setattr(settings.mcp, "credentials_task_wait_seconds", 0.0)
    monkeypatch.setattr(user_secrets, "SessionLocal", session_factory)
    async with session_factory() as db:
        db.add(UserMcpServerTable(user_id=seeded_user.id, server_id="r-good", kind="remote", display_name="good",
                                  url="https://good.example.com/mcp", auth_type="token", enabled=True,
                                  health="ok", tools_hash="cd" * 32, tools_snapshot={"tools": []}))
        await db.commit()
        await user_secrets.put(db, user_id=seeded_user.id, purpose="mcp_server:r-good:var:GOOD_TOKEN", value=MARKED)
        await db.commit()


async def _task(session_factory, conversation_id: str, user_id: str, task_id: str, status: str) -> None:
    async with session_factory() as db:
        db.add(ConversationTaskTable(task_id=task_id, conversation_id=conversation_id, user_id=user_id,
                                     name="t", status=status))
        await db.commit()


async def _run(session_factory, user_id: str, run_id: str, status: str) -> None:
    async with session_factory() as db:
        db.add(WorkflowRunTable(id=run_id, user_id=user_id, workflow_id="wf", workflow_name="Wf", status=status,
                                thread_id=f"wf-{run_id}"))
        await db.commit()


async def test_a_live_task_of_that_user_gets_its_bundle(client, registry, conversation_factory, session_factory,
                                                        seeded_user):
    conv = await conversation_factory(title="c")
    await _task(session_factory, conv["conversation_id"], seeded_user.id, "task-1", "running")
    response = await client.post(URL, json={"user_id": seeded_user.id, "task_id": "task-1"}, headers=INTERNAL)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    servers = response.json()["mcp_access"]["servers"]
    assert [s["id"] for s in servers] == ["r-good"]
    assert servers[0]["headers"] == {"Authorization": f"Bearer {MARKED}"}
    async with session_factory() as db:
        row = (await db.execute(select(ConversationTaskTable).where(ConversationTaskTable.task_id == "task-1"))).scalar_one()
    assert MARKED not in str(vars(row))


@pytest.mark.parametrize("status", ["success", "error", "cancelled"])
async def test_a_settled_task_is_refused(client, registry, conversation_factory, session_factory, seeded_user, status):
    conv = await conversation_factory(title="c")
    await _task(session_factory, conv["conversation_id"], seeded_user.id, "task-1", status)
    response = await client.post(URL, json={"user_id": seeded_user.id, "task_id": "task-1"}, headers=INTERNAL)
    assert response.status_code == 404 and MARKED not in response.text


async def test_someone_elses_or_an_unknown_task_is_refused(client, registry, conversation_factory, session_factory,
                                                           seeded_user):
    conv = await conversation_factory(title="c")
    await _task(session_factory, conv["conversation_id"], seeded_user.id, "task-1", "running")
    async with session_factory() as db:
        other = UserTable(username="mallory", oidc_subject="oid-mallory", is_active=True)
        db.add(other)
        await db.commit()
        other_id = other.id
    as_other = await client.post(URL, json={"user_id": other_id, "task_id": "task-1"}, headers=INTERNAL)
    unknown = await client.post(URL, json={"user_id": seeded_user.id, "task_id": "nope"}, headers=INTERNAL)
    assert (as_other.status_code, unknown.status_code) == (404, 404)


async def test_a_task_mirrored_a_moment_late_is_waited_for(client, registry, conversation_factory, session_factory,
                                                           seeded_user, monkeypatch):
    monkeypatch.setattr(settings.mcp, "credentials_task_wait_seconds", 3.0)
    conv = await conversation_factory(title="c")

    async def mirror_later():
        await asyncio.sleep(0.4)
        await _task(session_factory, conv["conversation_id"], seeded_user.id, "task-late", "pending")

    writer = asyncio.create_task(mirror_later())
    response = await client.post(URL, json={"user_id": seeded_user.id, "task_id": "task-late"}, headers=INTERNAL)
    await writer
    assert response.status_code == 200


async def test_a_finished_task_that_goes_on_is_waited_for(client, registry, conversation_factory, session_factory,
                                                          seeded_user, monkeypatch):
    """A message made it go on (plan 56): its run asks for keys before the mirror
    has heard, and without them the run fails at once."""
    monkeypatch.setattr(settings.mcp, "credentials_task_wait_seconds", 3.0)
    conv = await conversation_factory(title="c")
    await _task(session_factory, conv["conversation_id"], seeded_user.id, "task-1", "success")

    async def reopen_later():
        await asyncio.sleep(0.4)
        async with session_factory() as db:
            task = await db.scalar(select(ConversationTaskTable).where(ConversationTaskTable.task_id == "task-1"))
            task.status = "running"
            await db.commit()

    writer = asyncio.create_task(reopen_later())
    response = await client.post(URL, json={"user_id": seeded_user.id, "task_id": "task-1"}, headers=INTERNAL)
    await writer
    assert response.status_code == 200


@pytest.mark.parametrize("status,code", [("queued", 200), ("running", 200), ("waiting", 200),
                                         ("succeeded", 404), ("failed", 404), ("cancelled", 404)])
async def test_workflow_runs_only_while_live(client, registry, session_factory, seeded_user, status, code):
    await _run(session_factory, seeded_user.id, "wr-1", status)
    response = await client.post(URL, json={"user_id": seeded_user.id, "workflow_run_id": "wr-1"}, headers=INTERNAL)
    assert response.status_code == code


async def test_a_test_run_asks_for_the_keys_of_its_snapshot(client, registry, session_factory, seeded_user, monkeypatch):
    """A test of a step has no version: asking for one read the list of versions, and the run got no key."""
    asked = []

    async def spec_of(*args):
        asked.append(args)
        return {"nodes": []}

    monkeypatch.setattr(credentials, "get_run_spec", spec_of)
    snapshot = str(uuid.uuid4())
    async with session_factory() as db:
        db.add(WorkflowRunTable(id="wr-t", user_id=seeded_user.id, workflow_id="wf", workflow_name="Wf", status="running",
                                thread_id="wf-t", mode="test", test_snapshot_id=snapshot))
        await db.commit()
    response = await client.post(URL, json={"user_id": seeded_user.id, "workflow_run_id": "wr-t"}, headers=INTERNAL)
    assert response.status_code == 200 and asked == [(seeded_user.id, "wf", None, snapshot)]


async def test_only_the_internal_caller(client, registry, session_factory, seeded_user):
    await _run(session_factory, seeded_user.id, "wr-1", "running")
    browser = await client.post(URL, json={"user_id": seeded_user.id, "workflow_run_id": "wr-1"})
    proxy = await client.post(URL, json={"user_id": seeded_user.id, "workflow_run_id": "wr-1"},
                              headers={"X-Internal-Proxy-Secret": "test-trusted-proxy-secret"})
    assert (browser.status_code, proxy.status_code) == (403, 403)


@pytest.mark.parametrize("body", [
    {"user_id": "u"},
    {"user_id": "u", "task_id": "t", "workflow_run_id": "w"},
    {"user_id": "u", "task_id": "t", "extra": 1},
])
async def test_exactly_one_run_id(client, registry, body):
    assert (await client.post(URL, json=body, headers=INTERNAL)).status_code == 422


async def test_mcp_off_answers_no_bundle(client, registry, session_factory, seeded_user, monkeypatch):
    monkeypatch.setattr(settings.mcp, "gateway_url", "")
    await _run(session_factory, seeded_user.id, "wr-1", "running")
    response = await client.post(URL, json={"user_id": seeded_user.id, "workflow_run_id": "wr-1"}, headers=INTERNAL)
    assert response.status_code == 200 and response.json() == {"mcp_access": None, "providers": {}, "endpoints": {}, "options": {}}
