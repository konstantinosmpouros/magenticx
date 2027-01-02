"""A schedule as a row among the chats: its runs, "Run now", and what the screens are told.

Pinned here: a run by hand goes the way a fire goes, but leaves the clock alone
and is refused while another run is going; every run is in the history, also one
that could not start, and a background result's answer is none; a schedule's row
is about its newest run that has a conversation; its screens are told when the
scheduler starts a run, when it waits, goes on and ends; its conversations leave
Recent only for a client that asks; and deleting it frees them, or takes them along.
"""
from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

import httpx
import pytest
import pytest_asyncio
from fastapi import HTTPException, status
from sqlalchemy import event, select

import engine.automation.schedule_fires as schedule_fires
import engine.automation.scheduled_tasks as scheduled_tasks
import engine.conversations.runtime_reaps as runtime_reaps
import engine.inference.runs.finish as run_finish
import engine.inference.start as inference_start
from core.auth.session import require_csrf_protection
from core.database import (
    ConversationTable,
    MessageTable,
    NotificationTable,
    PushDeviceTable,
    ScheduledTaskRunTable,
    ScheduledTaskTable,
    UserSessionTable,
    UserTable,
)
from core.settings import settings
from engine.conversations.conversations import clone_branch_to_conversation
from engine.conversations.live_rows import tell_screens_of_run
from engine.inference.channel import conversation_channel, rows_key
from engine.inference.runs.manager import inference_run_manager
from engine.inference.runs.runtime import InferenceRunRuntime

NOW = datetime.now(UTC).replace(tzinfo=None)
NEXT = datetime(2999, 1, 1)


@pytest_asyncio.fixture(autouse=True)
async def _env(monkeypatch, db_engine, session_factory, seeded_agent):
    """The test database with its foreign keys on (deleting relies on them), and runs that only get noted."""
    @event.listens_for(db_engine.sync_engine, "connect")
    def enforce_foreign_keys(connection, _record):
        connection.execute("PRAGMA foreign_keys=ON")

    await db_engine.dispose()  # The connections the seeds opened have them off.

    async def agent_by_id(agent_id):
        return seeded_agent if agent_id == seeded_agent.id else None

    monkeypatch.setattr(scheduled_tasks, "SessionLocal", session_factory)
    monkeypatch.setattr(runtime_reaps, "SessionLocal", session_factory)
    monkeypatch.setattr(scheduled_tasks, "get_agent_by_id", agent_by_id)
    monkeypatch.setattr(inference_start, "get_agent_by_id", agent_by_id)


@pytest.fixture(autouse=True)
def launched(monkeypatch) -> list[str]:
    runs: list[str] = []
    monkeypatch.setattr(inference_run_manager, "launch", runs.append)
    return runs


@pytest.fixture()
def api(client, seeded_user):
    """The schedules' routes as the signed-in user, each answered with its status and body."""
    async def call(method: str, path: str = ""):
        response = await client.request(method, f"/v1/scheduled-tasks/{seeded_user.id}{path}")
        return response.status_code, (response.json() if response.content else None)

    return call


@pytest.fixture()
def schedule(session_factory, seeded_user, seeded_agent):
    async def make(**values) -> str:
        async with session_factory() as db:
            row = ScheduledTaskTable(**{
                "user_id": seeded_user.id, "agent_id": seeded_agent.id, "agent_name": seeded_agent.name,
                "title": "Daily briefing", "prompt": "go", "schedule_kind": "interval",
                "schedule_spec": {"interval_seconds": 3600}, "status": "active", "next_run_at": NEXT,
                "created_at": NOW - timedelta(days=30), **values,
            })
            db.add(row)
            await db.commit()
            return row.id

    return make


@pytest.fixture()
def chat(session_factory, seeded_user, seeded_agent):
    async def make(title: str, *, days: int = 1, **values) -> str:
        async with session_factory() as db:
            row = ConversationTable(**{
                "user_id": seeded_user.id, "agent_id": seeded_agent.id, "agent_name": seeded_agent.name,
                "title": title, "is_private": False, "updated_at": NOW - timedelta(days=days), **values,
            })
            db.add(row)
            await db.commit()
            return row.id

    return make


@pytest.fixture()
def ran(session_factory, seeded_user):
    """A run of a schedule some days ago: one with an answer in ``chat_id``, or one that did not start."""
    async def make(task_id: str, chat_id: str | None = None, *, days: int = 1, state: str = "completed", **values):
        at = NOW - timedelta(days=days)
        async with session_factory() as db:
            message_id = None
            if chat_id is not None:
                answer = MessageTable(conversation_id=chat_id, sender="ai", content="x", streaming_status=state,
                                      scheduled_task_id=task_id, streaming_started_at=at)
                db.add(answer)
                await db.flush()
                message_id = answer.id
            db.add(ScheduledTaskRunTable(**{
                "task_id": task_id, "user_id": seeded_user.id, "message_id": message_id, "outcome": "started",
                "created_at": at, **values,
            }))
            await db.commit()
            return message_id

    return make


@pytest.fixture()
def told(seeded_user):
    async def read() -> list[dict]:
        entries = await conversation_channel._client.xrange(rows_key(seeded_user.id))
        return [json.loads(fields["payload"]) for _, fields in entries]

    return read


async def _task(session_factory, task_id: str) -> ScheduledTaskTable:
    async with session_factory() as db:
        return await db.get(ScheduledTaskTable, task_id)


async def _end(session_factory, message_id: str, state: str = "completed") -> None:
    async with session_factory() as db:
        (await db.get(MessageTable, message_id)).streaming_status = state
        await db.commit()


# --- run now ---------------------------------------------------------------------
@pytest.mark.parametrize("state", ["active", "paused", "completed"])
async def test_run_now_starts_a_run_and_leaves_the_clock_alone(api, schedule, session_factory, launched, told, state):
    task_id = await schedule(status=state, run_count=3)
    code, run = await api("POST", f"/{task_id}/run")

    assert code == 201, run
    assert (run["taskId"], run["byHand"], run["status"], run["error"]) == (task_id, True, "running", None)
    assert launched == [run["messageId"]]
    task = await _task(session_factory, task_id)
    assert (task.status, task.run_count, task.next_run_at) == (state, 3, NEXT)
    assert task.last_run_message_id == run["messageId"] and task.last_run_at >= NOW
    async with session_factory() as db:
        conversation = await db.get(ConversationTable, run["conversationId"])
        assert (conversation.scheduled_task_id, conversation.title) == (task_id, "Daily briefing")
    frames = await told()
    assert [frame["type"] for frame in frames] == ["conversation", "scheduled_task"]
    assert frames[0]["conversation"]["scheduledTaskId"] == task_id
    assert frames[1]["task"] == (await api("GET"))[1][0]


async def test_run_now_is_refused_while_a_run_is_going(api, schedule, session_factory, launched, told):
    task_id = await schedule()
    first = (await api("POST", f"/{task_id}/run"))[1]
    before = len(await told())

    code, body = await api("POST", f"/{task_id}/run")
    assert code == 409 and "still in progress" in body["detail"]
    assert (await api("GET", f"/{task_id}/runs"))[1]["total"] == 1 and len(launched) == 1
    assert (await _task(session_factory, task_id)).last_run_status == "running" and len(await told()) == before

    await _end(session_factory, first["messageId"])
    assert (await api("POST", f"/{task_id}/run"))[0] == 201


async def test_a_bound_schedule_goes_on_in_its_one_chat(api, schedule, session_factory):
    task_id = await schedule(target_mode="bound")
    first = (await api("POST", f"/{task_id}/run"))[1]
    await _end(session_factory, first["messageId"])
    second = (await api("POST", f"/{task_id}/run"))[1]
    assert first["conversationId"] == second["conversationId"] and first["messageId"] != second["messageId"]
    assert (await _task(session_factory, task_id)).conversation_id == first["conversationId"]


async def test_a_run_by_hand_that_cannot_start_is_answered_and_kept(
    api, schedule, session_factory, monkeypatch, told
):
    detail = {"code": "provider_inactive", "message": "OpenAI is off."}

    async def refuse(**_):
        raise HTTPException(status.HTTP_409_CONFLICT, detail)

    monkeypatch.setattr(scheduled_tasks, "start_inference_flow", refuse)
    off, no_agent = await schedule(), await schedule(agent_id=None)
    assert await api("POST", f"/{off}/run") == (409, {"detail": detail})
    assert (await api("POST", f"/{no_agent}/run"))[0] == 400

    for task_id, error in ((off, "provider_inactive: OpenAI is off."),
                           (no_agent, "The task's agent is no longer available.")):
        [run] = (await api("GET", f"/{task_id}/runs"))[1]["items"]
        assert (run["status"], run["byHand"], run["error"]) == ("failed", True, error)
        assert run["conversationId"] is run["messageId"] is None
        # A fire would give the schedule up; a click does not.
        assert (await _task(session_factory, task_id)).status == "active"
    assert [(frame["type"], frame["task"]["id"]) for frame in await told()] == [
        ("scheduled_task", off), ("scheduled_task", no_agent)]


async def test_run_now_needs_csrf_and_an_own_schedule(app, api, schedule, session_factory):
    async with session_factory() as db:
        other = UserTable(username="somebody-else", oidc_subject="oid-else", is_active=True)
        db.add(other)
        await db.commit()
    theirs, mine = await schedule(user_id=other.id), await schedule()
    for method, path in (("POST", "run"), ("GET", "runs")):
        assert (await api(method, f"/{theirs}/{path}"))[0] == 404
    assert (await api("DELETE", f"/{theirs}?with_conversations=true"))[0] == 404
    del app.dependency_overrides[require_csrf_protection]
    assert (await api("POST", f"/{mine}/run"))[0] in (401, 403)


# --- fires -----------------------------------------------------------------------
async def test_a_fire_is_in_the_history_and_so_is_one_that_was_skipped(api, schedule, told):
    task_id = await schedule()
    assert (await scheduled_tasks.fire_scheduled_task(task_id)).run_id
    skipped = await scheduled_tasks.fire_scheduled_task(task_id)
    assert (skipped.status, skipped.run_id) == ("done", None) and skipped.error.startswith("Skipped: ")

    runs = (await api("GET", f"/{task_id}/runs"))[1]["items"]
    assert [(run["status"], run["byHand"]) for run in runs] == [("skipped", False), ("running", False)]
    # Its row still leads to the run that is going.
    last = (await told())[-1]["task"]
    assert (last["lastRunStatus"], last["lastRunConversationId"]) == ("skipped", runs[1]["conversationId"])


async def test_the_screens_follow_a_run_the_scheduler_starts(
    schedule, session_factory, launched, told, monkeypatch
):
    """Nobody pressed anything: a schedule's card elsewhere turns to Running by these frames alone."""
    monkeypatch.setattr(schedule_fires, "SessionLocal", session_factory)
    monkeypatch.setattr(run_finish, "SessionLocal", session_factory)
    due = NOW - timedelta(seconds=5)
    task_id = await schedule(next_run_at=due)

    async def last() -> dict:
        return [frame["task"] for frame in await told() if frame["type"] == "scheduled_task"][-1]

    assert (await scheduled_tasks.run_due_scheduled_tasks()).claimed == 1
    [run_id] = launched
    begun = await last()
    assert (begun["id"], begun["status"], begun["lastRunStatus"], begun["isWaiting"]) == (
        task_id, "active", "running", False)
    assert begun["liveStatus"] in ("queued", "running") and begun["lastRunMessageId"] == run_id
    # Its clock has moved on already: the next run, not the one that began.
    assert datetime.fromisoformat(begun["nextRunAt"]).replace(tzinfo=None) > NOW
    assert datetime.fromisoformat(begun["lastRunAt"]).replace(tzinfo=None) >= NOW

    with monkeypatch.context() as paused:
        paused.setattr(inference_run_manager, "pending_interrupts", lambda _run_id: 1)
        await tell_screens_of_run(run_id, session_factory, waiting=True)
        assert (await last())["isWaiting"] is True
    await tell_screens_of_run(run_id, session_factory)
    assert (await last())["isWaiting"] is False

    await run_finish._mark_run_failed(run_id, InferenceRunRuntime(), "The model did not answer.")
    await run_finish._run_finished(run_id)
    ended = await last()
    assert (ended["liveStatus"], ended["status"], ended["nextRunAt"]) == ("failed", "active", begun["nextRunAt"])


async def test_a_fire_that_cannot_start_gives_the_schedule_up(api, schedule, session_factory):
    task_id = await schedule(agent_id=None)
    assert (await scheduled_tasks.fire_scheduled_task(task_id)).status == "failed"
    assert (await _task(session_factory, task_id)).status == "failed"
    assert [run["status"] for run in (await api("GET", f"/{task_id}/runs"))[1]["items"]] == ["failed"]


async def test_only_a_fire_that_failed_to_start_is_told_on_the_phone(
    api, schedule, session_factory, seeded_user, monkeypatch
):
    """By hand the person got the error on the screen, and a skipped slot is no failure."""
    monkeypatch.setattr(settings.push, "service_account", "push@some-project.iam.gserviceaccount.com")
    async with session_factory() as db:
        session = UserSessionTable(sid="phone", user_id=seeded_user.id, kind="app", device="Pixel 8",
                                   created_at=NOW, last_seen_at=NOW)
        db.add(session)
        await db.flush()
        db.add(PushDeviceTable(session_id=session.id, user_id=seeded_user.id, token="phone-token", updated_at=NOW))
        await db.commit()
    no_agent, busy = await schedule(agent_id=None), await schedule()
    assert (await api("POST", f"/{no_agent}/run"))[0] == 400
    await scheduled_tasks.fire_scheduled_task(busy)
    assert (await scheduled_tasks.fire_scheduled_task(busy)).error.startswith("Skipped: ")
    await scheduled_tasks.fire_scheduled_task(no_agent)
    await scheduled_tasks._mark_fire_error(no_agent, "A scheduled fire never started and was given up.")

    async with session_factory() as db:
        told = list(await db.scalars(select(NotificationTable)))
        failed = set(await db.scalars(select(ScheduledTaskRunTable.id).where(
            ScheduledTaskRunTable.outcome == "failed", ScheduledTaskRunTable.by_hand.is_(False))))
    assert {(row.kind, row.failed, row.target_kind, row.target_id, row.conversation_id) for row in told} == {
        ("answer", True, "schedule", no_agent, None)}
    assert len(failed) == 2 and {row.dedup_key for row in told} == {f"schedule:{run}:not_started" for run in failed}


async def test_the_watchdog_stops_a_run_by_hand_that_a_skipped_slot_followed(
    api, schedule, chat, ran, session_factory, monkeypatch
):
    task_id = await schedule(last_run_at=NOW)
    run_id = await ran(task_id, await chat("Stuck", scheduled_task_id=task_id), state="running", by_hand=True)
    async with session_factory() as db:
        (await db.get(ScheduledTaskTable, task_id)).last_run_message_id = run_id
        await db.commit()
    stopped: list[str] = []
    monkeypatch.setattr(inference_run_manager, "request_cancel", stopped.append)

    await scheduled_tasks.reap_timed_out_fires()
    await _end(session_factory, run_id, "cancelled")
    assert stopped == [run_id]
    [run] = (await api("GET", f"/{task_id}/runs"))[1]["items"]
    assert run["status"] == "failed" and "time limit" in run["error"] and run["messageId"] == run_id


# --- the history and the row -----------------------------------------------------
@pytest.mark.parametrize(("waits", "next_in", "stopped_because"), [
    # It worked five minutes of the two hours: the rest it waited, or waits now.
    ((7200 - 300, 0.0), 3600, None),
    ((7200 - 300, 7000.0), 3600, None),
    # Its schedule's next run is due; twelve hours went by; it worked too long.
    ((7200 - 300, 7000.0), 20, "did not come in time"),
    ((43300.0, 43300.0), None, "did not come in time"),
    ((60.0, 0.0), 3600, "time limit"),
])
async def test_waiting_for_its_user_is_not_work(
    schedule, chat, ran, session_factory, monkeypatch, waits, next_in, stopped_because
):
    now = datetime.now(UTC).replace(tzinfo=None)
    task_id = await schedule(
        status="completed" if next_in is None else "active",
        next_run_at=None if next_in is None else now + timedelta(seconds=next_in),
    )
    run_id = await ran(task_id, await chat("Asks", scheduled_task_id=task_id), state="running")
    async with session_factory() as db:
        (await db.get(MessageTable, run_id)).streaming_started_at = now - timedelta(seconds=max(7200, waits[0]))
        (await db.get(ScheduledTaskTable, task_id)).last_run_message_id = run_id
        await db.commit()
    stopped: list[str] = []
    monkeypatch.setattr(inference_run_manager, "request_cancel", stopped.append)
    monkeypatch.setattr(inference_run_manager, "waits", lambda _run_id: waits)

    await scheduled_tasks.reap_timed_out_fires()
    assert stopped == ([run_id] if stopped_because else [])
    error = (await _task(session_factory, task_id)).last_error
    assert error is None if stopped_because is None else stopped_because in error


async def test_the_history_is_paged_and_says_how_each_run_went(api, schedule, chat, ran, session_factory, monkeypatch):
    task_id, other = await schedule(), await schedule()
    one = await chat("One", scheduled_task_id=task_id)
    await ran(task_id, one, days=4)
    await ran(task_id, one, days=3, state="failed", by_hand=True)
    await ran(task_id, days=2, outcome="failed", error="provider_inactive: off")
    waiting = await ran(task_id, one, days=1, state="running")
    await ran(other, await chat("Elsewhere", scheduled_task_id=other))
    async with session_factory() as db:
        # The answer to a background result: tagged like a run, and none.
        db.add(MessageTable(conversation_id=one, sender="ai", content="", streaming_status="completed",
                            scheduled_task_id=task_id))
        await db.commit()
    monkeypatch.setattr(inference_run_manager, "pending_interrupts", lambda run_id: int(run_id == waiting))

    first = (await api("GET", f"/{task_id}/runs?page=1&size=3"))[1]
    assert first["total"] == 4
    assert [(run["status"], run["byHand"]) for run in first["items"]] == [
        ("waiting", False), ("failed", False), ("failed", True)]
    assert [run["status"] for run in (await api("GET", f"/{task_id}/runs?page=2&size=3"))[1]["items"]] == ["completed"]


async def test_a_schedules_row_is_about_its_newest_run_with_a_chat(api, schedule, chat, ran, monkeypatch):
    fresh = await schedule(created_at=NOW - timedelta(days=9))
    task_id = await schedule(last_run_at=NOW - timedelta(days=1))
    old, new = (await chat("Old", days=5, scheduled_task_id=task_id),
                await chat("New", days=2, scheduled_task_id=task_id, is_unread=True))
    await chat("Second", nested_parent_id=new, created_at=NOW)
    await chat("First", nested_parent_id=old, created_at=NOW - timedelta(days=4))
    await chat("Put away", nested_parent_id=old, is_archived=True)
    await ran(task_id, old, days=5)
    run_id = await ran(task_id, new, days=2, state="running")
    await ran(task_id, days=1, outcome="failed", error="off")
    monkeypatch.setattr(inference_run_manager, "pending_interrupts", lambda _run_id: 1)

    rows = {row["id"]: row for row in (await api("GET"))[1]}
    row = rows[task_id]
    assert (row["lastRunConversationId"], row["lastRunMessageId"], row["liveStatus"]) == (new, run_id, "running")
    assert (row["isUnread"], row["isWaiting"]) == (True, True)
    assert row["usedAt"] == (NOW - timedelta(days=1)).isoformat() + "Z"
    assert [one["title"] for one in row["nested"]] == ["First", "Second"]

    row = rows[fresh]
    assert row["lastRunConversationId"] is row["lastRunMessageId"] is row["liveStatus"] is None
    assert (row["isUnread"], row["isWaiting"], row["nested"], row["usedAt"]) == (False, False, [], row["createdAt"])


async def test_its_chats_leave_recent_only_for_a_client_that_asks(client, schedule, chat, seeded_user):
    task_id = await schedule()
    await chat("Run", scheduled_task_id=task_id)
    await chat("Pinned run", scheduled_task_id=task_id, is_pinned=True)
    await chat("Mine")
    base = f"/v1/conversations/{seeded_user.id}"

    async def titles(path: str) -> set[str]:
        return {row["title"] for row in (await client.get(base + path)).json()["items"]}

    assert await titles("") == {"Run", "Mine"}
    assert await titles("?ungrouped=true&unscheduled=true") == {"Mine"}
    assert await titles("/pinned") == {"Pinned run"}


async def test_a_fork_is_not_the_schedules(schedule, chat, ran, session_factory):
    task_id = await schedule()
    one = await chat("Run", scheduled_task_id=task_id)
    async with session_factory() as db:
        source = await db.get(ConversationTable, one)
        answer = MessageTable(id="copied", conversation_id=one, sender="ai", content="x", attachments=[])
        db.add(answer)
        await db.flush()
        fork = await clone_branch_to_conversation(db=db, source_conv=source, branch=[answer], forked_message_id="copied")
        assert fork.scheduled_task_id is None


# --- the screens -----------------------------------------------------------------
async def test_reading_or_deleting_its_chat_changes_the_schedules_row(
    client, schedule, chat, ran, seeded_user, told, agents_service
):
    task_id = await schedule()
    old, new = (await chat("Old", scheduled_task_id=task_id), await chat("New", scheduled_task_id=task_id, is_unread=True))
    nested = await chat("Nested", nested_parent_id=new)
    await ran(task_id, old, days=2)
    await ran(task_id, new, days=1)

    seen = await client.post(f"/v1/notifications/{seeded_user.id}/seen", json={"conversation_id": new})
    assert seen.status_code == 204
    await client.patch(f"/v1/conversations/{seeded_user.id}/{nested}/archive")
    _allow_reaps(agents_service, seeded_user.id, new, nested)
    assert (await client.delete(f"/v1/conversations/{seeded_user.id}/{new}")).status_code == 204

    read, archived, deleted = [frame["task"] for frame in await told() if frame["type"] == "scheduled_task"]
    assert (read["lastRunConversationId"], read["isUnread"], len(read["nested"])) == (new, False, 1)
    assert archived["nested"] == []
    assert deleted["lastRunConversationId"] == old


async def test_a_change_is_told(client, schedule, seeded_user, told):
    task_id = await schedule()
    await client.patch(f"/v1/scheduled-tasks/{seeded_user.id}/{task_id}", json={"status": "paused"})
    [frame] = await told()
    assert (frame["type"], frame["task"]["id"], frame["task"]["status"]) == ("scheduled_task", task_id, "paused")


# --- deleting --------------------------------------------------------------------
def _allow_reaps(agents_service, user_id: str, *conversation_ids: str) -> None:
    agents_service.on("POST", "/tasks/cancel-scope", httpx.Response(200, json={}))
    for one in conversation_ids:
        agents_service.on("POST", f"/users/{user_id}/conversations/{one}/reap", httpx.Response(204))
        agents_service.on("DELETE", f"/users/{user_id}/conversations/{one}/sources", httpx.Response(204))


async def test_deleting_a_schedule_frees_its_chats(api, schedule, chat, ran, session_factory, told):
    task_id = await schedule()
    one = await chat("Run", scheduled_task_id=task_id)
    await ran(task_id, one)

    assert (await api("DELETE", f"/{task_id}"))[0] == 204
    async with session_factory() as db:
        conversation = await db.get(ConversationTable, one)
        assert conversation.scheduled_task_id is None and conversation.updated_at == NOW - timedelta(days=1)
        assert not list(await db.scalars(select(ScheduledTaskRunTable)))
    assert await told() == [{"type": "scheduled_task_removed", "task_id": task_id}]


async def test_deleting_a_schedule_with_its_chats(
    api, schedule, chat, ran, session_factory, seeded_user, agents_service, told
):
    task_id = await schedule()
    one, pinned = (await chat("Run", scheduled_task_id=task_id),
                   await chat("Pinned", scheduled_task_id=task_id, is_pinned=True))
    nested, mine = await chat("Nested", nested_parent_id=one), await chat("Mine")
    await ran(task_id, one)
    running = await ran(task_id, nested, state="running", outcome="started")

    # Nothing goes while one of them, or one nested under it, is answering.
    assert (await api("DELETE", f"/{task_id}?with_conversations=true"))[0] == 409
    async with session_factory() as db:
        assert set(await db.scalars(select(ConversationTable.id))) == {one, pinned, nested, mine}
    assert len((await api("GET"))[1]) == 1

    await _end(session_factory, running)
    _allow_reaps(agents_service, seeded_user.id, one, pinned, nested)
    assert (await api("DELETE", f"/{task_id}?with_conversations=true"))[0] == 204
    async with session_factory() as db:
        assert set(await db.scalars(select(ConversationTable.id))) == {mine}
    frames = await told()
    assert {frame["conversation_id"] for frame in frames[:-1]} == {one, pinned}
    assert frames[-1] == {"type": "scheduled_task_removed", "task_id": task_id}
