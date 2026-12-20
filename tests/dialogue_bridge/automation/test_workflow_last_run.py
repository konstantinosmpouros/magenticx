"""``WorkflowOut.lastRun`` — every workflow's newest run, whatever started it.

The Automations → Workflows list shows a run status and "Last run …" for each
workflow. The schedule's last fire only covers scheduled workflows, so the list
also carries the newest ``workflow_runs`` row of any trigger. What is pinned:

* the newest run wins across triggers (a manual run after a scheduled fire, and
  the other way round), with its raw status, times and trigger;
* a workflow that never ran has ``lastRun: null``, and so does one whose only
  runs are someone else's (scoped to the owner);
* the single GET carries it too;
* the whole list costs one ``workflow_runs`` query, however many workflows it
  holds (no N+1), and that query is a single windowed statement served by
  ``ix_workflow_runs_user_workflow_created``.
"""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import event
from sqlalchemy.dialects import postgresql

from core.database import UserTable, WorkflowRunTable
from engine.automation.workflow_runs.queries import latest_runs_query

T0 = datetime(2026, 11, 20, 9, 0, 0)
IDS = ("wf-manual", "wf-scheduled", "wf-never")


def _body(workflow_id: str) -> dict[str, Any]:
    return {
        "id": workflow_id, "name": workflow_id, "description": "", "latest_version_no": 1,
        "created_at": "2026-11-01T10:00:00", "updated_at": "2026-11-02T10:00:00",
    }


@pytest.fixture
def upstream(agents_service, seeded_user):
    """The agents service lists three workflows and answers one GET."""
    base = f"/workflows/{seeded_user.id}"
    agents_service.on("GET", base, httpx.Response(200, json=[_body(i) for i in IDS]))
    agents_service.on("GET", f"{base}/wf-manual", httpx.Response(200, json=_body("wf-manual")))
    return agents_service


async def _run(session_factory, user_id: str, workflow_id: str, *, minutes: int, trigger: str,
               status: str, finished: bool = True) -> str:
    """Insert one finished (or live) run ``minutes`` after ``T0``."""
    at = T0 + timedelta(minutes=minutes)
    run_id = str(uuid4())
    async with session_factory() as db:
        db.add(WorkflowRunTable(
            id=run_id, user_id=user_id, workflow_id=workflow_id, workflow_name=workflow_id,
            version_no=1, trigger_kind=trigger, status=status, inputs={}, thread_id=str(uuid4()),
            event_count=0, started_at=at, created_at=at, updated_at=at,
            finished_at=at + timedelta(seconds=30) if finished else None,
        ))
        await db.commit()
    return run_id


async def test_the_newest_run_of_any_trigger_is_listed(client, upstream, seeded_user, session_factory):
    uid = seeded_user.id
    # Manual-only workflow: two hand runs, the newer one failed.
    await _run(session_factory, uid, "wf-manual", minutes=0, trigger="manual", status="succeeded")
    newest_manual = await _run(session_factory, uid, "wf-manual", minutes=10, trigger="manual", status="failed")
    # Scheduled workflow: a manual run, then a newer scheduled fire still running.
    await _run(session_factory, uid, "wf-scheduled", minutes=5, trigger="manual", status="succeeded")
    newest_fire = await _run(session_factory, uid, "wf-scheduled", minutes=20, trigger="schedule",
                             status="running", finished=False)

    listed = {w["id"]: w for w in (await client.get(f"/v1/workflows/{uid}")).json()}

    assert listed["wf-manual"]["lastRun"] == {
        "id": newest_manual, "status": "failed", "trigger": "manual",
        "startedAt": "2026-11-20T09:10:00Z", "finishedAt": "2026-11-20T09:10:30Z",
    }
    assert listed["wf-scheduled"]["lastRun"]["id"] == newest_fire
    assert listed["wf-scheduled"]["lastRun"]["trigger"] == "schedule"
    assert listed["wf-scheduled"]["lastRun"]["status"] == "running"
    assert listed["wf-scheduled"]["lastRun"]["finishedAt"] is None
    assert listed["wf-never"]["lastRun"] is None
    # The schedule fields are untouched (none of these workflows has one here).
    assert all(w["schedule"] is None for w in listed.values())


async def test_a_later_manual_run_beats_an_earlier_fire(client, upstream, seeded_user, session_factory):
    uid = seeded_user.id
    await _run(session_factory, uid, "wf-scheduled", minutes=0, trigger="schedule", status="succeeded")
    manual = await _run(session_factory, uid, "wf-scheduled", minutes=1, trigger="manual", status="cancelled")

    listed = {w["id"]: w for w in (await client.get(f"/v1/workflows/{uid}")).json()}
    assert listed["wf-scheduled"]["lastRun"]["id"] == manual
    assert listed["wf-scheduled"]["lastRun"]["status"] == "cancelled"


async def test_someone_elses_runs_are_not_a_last_run(client, upstream, seeded_user, session_factory):
    async with session_factory() as db:
        other = UserTable(username="someone-else", oidc_subject="oid-someone-else", is_active=True)
        db.add(other)
        await db.commit()
        await db.refresh(other)
    await _run(session_factory, other.id, "wf-never", minutes=0, trigger="manual", status="succeeded")

    listed = {w["id"]: w for w in (await client.get(f"/v1/workflows/{seeded_user.id}")).json()}
    assert listed["wf-never"]["lastRun"] is None


async def test_the_single_get_carries_the_last_run(client, upstream, seeded_user, session_factory):
    run_id = await _run(session_factory, seeded_user.id, "wf-manual", minutes=0, trigger="manual",
                        status="succeeded")
    got = (await client.get(f"/v1/workflows/{seeded_user.id}/wf-manual")).json()
    assert got["lastRun"]["id"] == run_id


async def test_the_list_reads_runs_in_one_query(client, upstream, seeded_user, session_factory, db_engine):
    for i, workflow_id in enumerate(IDS):
        for n in range(3):
            await _run(session_factory, seeded_user.id, workflow_id, minutes=i * 10 + n,
                       trigger="manual", status="succeeded")

    statements: list[str] = []

    def record(_conn, _cursor, statement, *_args):
        statements.append(statement)

    event.listen(db_engine.sync_engine, "before_cursor_execute", record)
    try:
        resp = await client.get(f"/v1/workflows/{seeded_user.id}")
    finally:
        event.remove(db_engine.sync_engine, "before_cursor_execute", record)

    assert resp.status_code == 200
    assert all(w["lastRun"] is not None for w in resp.json())
    run_reads = [s for s in statements if "workflow_runs" in s]
    # One for the schedules' joined fire status, one for every workflow's last run.
    assert len(run_reads) == 2, run_reads
    assert sum("row_number()" in s.lower() for s in run_reads) == 1


def test_the_last_run_query_is_one_windowed_statement_on_postgres():
    sql = str(latest_runs_query("u1", ["a", "b"]).compile(dialect=postgresql.dialect()))
    lowered = sql.lower()
    # Partitioned by workflow, newest first in the run list's order — the
    # order ix_workflow_runs_user_workflow_created (user_id, workflow_id,
    # created_at DESC) holds — and never the ``inputs`` blob.
    assert "row_number() over (partition by workflow_runs.workflow_id" in lowered
    assert "order by workflow_runs.created_at desc, workflow_runs.id desc" in lowered
    assert "workflow_runs.user_id = " in lowered
    assert "workflow_runs.workflow_id in" in lowered
    assert "inputs" not in lowered
    assert lowered.count("select") == 2  # the ranked subquery and its filter, nothing per workflow


def test_the_index_the_query_relies_on_is_declared():
    index = next(i for i in WorkflowRunTable.__table__.indexes if i.name == "ix_workflow_runs_user_workflow_created")
    assert [str(e) for e in index.expressions][:2] == ["workflow_runs.user_id", "workflow_runs.workflow_id"]
    assert "created_at DESC" in str(index.expressions[2])
