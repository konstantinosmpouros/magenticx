"""Being told on the phone: who, when, once, and never about what was seen or answered.

Google is a stand-in; the tables, the switch and the sender are real.
"""
from __future__ import annotations

import asyncio
from datetime import timedelta

import pytest
import pytest_asyncio
from sqlalchemy import delete, select, text, update

import engine.automation.scheduled_tasks as scheduled_tasks
import engine.automation.workflow_runs.starts as workflow_starts
import engine.automation.workflow_runs.transitions as transitions
import engine.automation.workflow_runs.watchdog as watchdog
import engine.inference.runs.finish as finish
import engine.inference.runs.legs as legs
import engine.inference.runs.manager as run_manager
import engine.inference.runs.records as records
import engine.inference.runs.stream as run_stream
import engine.notifications.from_agent as from_agent
import engine.notifications.sender as sender_module
from core.auth.tokens import ACCESS_TYPE, mint_tokens, verify
from core.database import (
    AccountDeletionTable,
    ConversationTable,
    MessageTable,
    NotificationTable,
    PushDeviceTable,
    ScheduledTaskTable,
    UserPreferencesTable,
    UserSessionTable,
    UserTable,
    WorkflowRunTable,
)
from core.settings import settings
from core.vendors.push.base import PushAddressGone, PushRejected, PushUnavailable, PushWithdrawal
from engine.account.session_revocations import revoke_session
from engine.conversations.conversations import mark_conversation_seen
from engine.conversations.runtime_reaps import remove_conversation
from engine.inference.runs.runtime import InferenceRunRuntime
from engine.inference.tasks.tasks import apply_status_entry
from engine.notifications.produce import DELAY, _now, no_longer_waiting, notify_run_waiting, seen, seen_workflow
from engine.notifications.sender import prune, send_due
from engine.notifications.from_agent import MAX_PER_ANSWER
from engine.notifications.texts import (
    AGENT_TEXT_LENGTH,
    SCHEDULE_TEXTS,
    TEXTS,
    WORKFLOW_TEXTS,
    agent_text,
    text_of,
    title_of,
)
from schema import TaskOut, TaskStatusEntry
from schema.account.preferences import UI_LANGUAGES

INTERNAL = {"X-Internal-Proxy-Secret": "test-internal-service-secret"}
TOKEN = "phone-token-0123456789:abc_DEF-xyz"


class Phones:
    """Stands in for Google: takes the messages, or refuses with what ``answers`` says."""

    def __init__(self) -> None:
        self.got: list[tuple[str, object]] = []
        self.answers: dict[str, Exception] = {}
        #: What happens elsewhere while a message is on its way.
        self.meanwhile = None

    async def send(self, token, message):
        if self.meanwhile:
            await self.meanwhile()
        if token in self.answers:
            raise self.answers[token]
        self.got.append((token, message))

    async def close(self):
        return None


@pytest.fixture
def phones():
    return Phones()


@pytest.fixture(autouse=True)
def _push_on(monkeypatch, session_factory):
    monkeypatch.setattr(settings.push, "service_account", "push@some-project.iam.gserviceaccount.com")
    for module in (sender_module, finish, records, scheduled_tasks, transitions, watchdog):
        monkeypatch.setattr(module, "SessionLocal", session_factory)


@pytest.fixture
def add_phone(session_factory, seeded_user):
    async def add(token: str = TOKEN, *, sid: str = "phone-sid", language: str | None = None, user_id: str | None = None,
                  withdraws: bool = False):
        async with session_factory() as db:
            owner = user_id or seeded_user.id
            session = UserSessionTable(sid=sid, user_id=owner, kind="app", device="Pixel 8",
                                       created_at=_now(), last_seen_at=_now())
            db.add(session)
            await db.flush()
            db.add(PushDeviceTable(session_id=session.id, user_id=owner, token=token, language=language,
                                   withdraws=withdraws, updated_at=_now()))
            await db.commit()

    return add


@pytest_asyncio.fixture
async def run(session_factory, conversation_factory):
    """A chat whose answer is being written."""
    made = await conversation_factory(title="Trip to  Rome\n", messages=[{"content": "hi"}, {"sender": "ai", "content": ""}])
    run_id = made["message_ids"][1]
    async with session_factory() as db:
        await db.execute(update(MessageTable).where(MessageTable.id == run_id).values(streaming_status="running"))
        await db.commit()
    return run_id


@pytest.fixture
def rows(session_factory):
    async def read() -> list[NotificationTable]:
        async with session_factory() as db:
            return list((await db.scalars(select(NotificationTable).order_by(NotificationTable.created_at))).all())

    return read


@pytest.fixture
def due(session_factory):
    """Let the waiting time pass."""

    async def pass_time() -> None:
        async with session_factory() as db:
            await db.execute(
                update(NotificationTable).where(NotificationTable.status == "pending")
                .values(send_after=_now() - timedelta(seconds=1))
            )
            await db.commit()

    return pass_time


async def _waits(session_factory, run_id: str, pause: int = 1) -> None:
    async with session_factory() as db:
        await notify_run_waiting(db, run_id, pause=pause)
        await db.commit()


# --- what is told -------------------------------------------------------------
async def test_an_answer_is_told_once_after_a_moment(add_phone, run, rows, due, phones):
    await add_phone()
    await finish._mark_run_completed(run, InferenceRunRuntime())

    [row] = await rows()
    assert row.kind == "answer" and row.target_id == run and row.send_after >= row.created_at + DELAY
    assert await send_due(phones) == 0, "it waits first"

    await due()
    await send_due(phones)
    [(token, message)] = phones.got
    assert token == TOKEN and (message.title, message.text) == ("Trip to Rome", "Your answer is ready")
    assert message.data == {
        "kind": "answer", "targetKind": "run", "targetId": run, "conversationId": row.conversation_id,
    }
    assert message.tag == row.conversation_id
    await due()
    assert await send_due(phones) == 0 and (await rows())[0].status == "sent"


async def test_a_failed_answer_says_so(add_phone, run, due, phones):
    await add_phone(language="el")
    await finish._mark_run_failed(run, InferenceRunRuntime(), "boom")
    await due()
    await send_due(phones)
    assert phones.got[0][1].text == TEXTS[("answer", True)]["el"]


async def test_an_answer_a_restart_cut_is_told(add_phone, run, rows):
    await add_phone()
    await records.cleanup_orphaned_inference_runs()
    [row] = await rows()
    assert row.failed and row.target_id == run


async def test_a_waiting_agent_is_told_at_every_pause(session_factory, add_phone, run, rows):
    await add_phone()
    await _waits(session_factory, run)
    await _waits(session_factory, run)
    await _waits(session_factory, run, pause=2)
    assert [row.kind for row in await rows()] == ["needs_you", "needs_you"]


async def test_what_was_answered_in_time_is_not_told(session_factory, add_phone, run, rows, due, phones):
    await add_phone()
    await _waits(session_factory, run)
    async with session_factory() as db:
        await no_longer_waiting(db, "run", run)
        await db.commit()
    await due()
    await send_due(phones)
    assert not phones.got and (await rows())[0].status == "dropped"


async def test_the_end_of_a_run_takes_back_its_question(session_factory, add_phone, run, rows):
    await add_phone()
    await _waits(session_factory, run)
    await finish._mark_run_cancelled(run, InferenceRunRuntime())
    assert [row.status for row in await rows()] == ["dropped"], "and stopping it is not news"


async def test_a_background_task_that_waits_is_told_once_per_wait(session_factory, seeded_user, add_phone, run, rows):
    await add_phone()
    async with session_factory() as db:
        conversation_id = (await db.get(MessageTable, run)).conversation_id
    for status in ("running", "waiting", "waiting", "running", "waiting"):
        task = TaskOut(task_id="task-1", conversation_id=conversation_id, user_id=seeded_user.id, name="t", status=status)
        await apply_status_entry(TaskStatusEntry(event="TASK_STATUS", task=task), session_factory=session_factory)
    assert [(row.kind, row.target_kind, row.status) for row in await rows()] == [
        ("needs_you", "task", "dropped"), ("needs_you", "task", "pending"),
    ]


# --- schedules and workflows ----------------------------------------------------
@pytest_asyncio.fixture
async def scheduled(session_factory, seeded_user, run):
    """The run belongs to a schedule, which began it an hour ago."""
    async with session_factory() as db:
        task = ScheduledTaskTable(user_id=seeded_user.id, prompt="p", schedule_kind="interval", schedule_spec={},
                                  last_run_message_id=run, last_run_at=_now() - timedelta(hours=1))
        db.add(task)
        await db.flush()
        await db.execute(update(MessageTable).where(MessageTable.id == run).values(
            scheduled_task_id=task.id, streaming_started_at=_now() - timedelta(hours=1)))
        chat = (await db.get(MessageTable, run)).conversation_id
        await db.execute(update(ConversationTable).where(ConversationTable.id == chat).values(scheduled_task_id=task.id))
        await db.commit()
    return run


async def test_a_schedules_answer_and_question_are_told_like_a_chats(session_factory, add_phone, scheduled, rows):
    await add_phone()
    await _waits(session_factory, scheduled)
    await finish._mark_run_completed(scheduled, InferenceRunRuntime())
    assert [(row.kind, row.status, row.failed) for row in await rows()] == [
        ("needs_you", "dropped", False), ("answer", "pending", False),
    ]


async def test_a_schedule_stopped_for_taking_too_long_is_told_once_as_failed(add_phone, scheduled, rows):
    await add_phone()
    await scheduled_tasks.reap_timed_out_fires()
    await finish._mark_run_cancelled(scheduled, InferenceRunRuntime())
    assert [(row.kind, row.status, row.failed) for row in await rows()] == [("answer", "pending", True)]


@pytest.fixture
def workflow_run(session_factory, seeded_user):
    async def make(**values) -> str:
        async with session_factory() as db:
            made = WorkflowRunTable(**{
                "user_id": seeded_user.id, "workflow_id": "wf-1", "workflow_name": "Morning news", "mode": "live",
                "status": "running", "inputs": {}, "thread_id": "t", **values,
            })
            db.add(made)
            await db.commit()
            return made.id

    return make


async def _move(run_id: str, *statuses: str) -> None:
    before = "running"
    for status in statuses:
        assert await transitions._set_status(run_id, expected=(before,), new_status=status)
        before = status


async def test_a_workflows_end_is_told_with_its_name(add_phone, workflow_run, rows, due, phones):
    await add_phone(language="el")
    run_id = await workflow_run()
    await _move(run_id, "succeeded")
    await due()
    await send_due(phones)
    message = phones.got[0][1]
    assert (message.title, message.text) == ("Morning news", "Η ροή εργασιών ολοκληρώθηκε")
    assert message.data == {"kind": "automation", "targetKind": "workflow", "targetId": run_id, "workflowId": "wf-1"}
    assert message.tag == "wf-1", "the next run takes the place of this one"


async def test_a_workflow_that_waits_is_told_each_time_until_it_moves_on(add_phone, workflow_run, rows):
    await add_phone()
    await _move(await workflow_run(), "waiting", "running", "waiting", "failed")
    assert [(row.kind, row.status, row.failed) for row in await rows()] == [
        ("needs_you", "dropped", False), ("needs_you", "dropped", False), ("automation", "pending", True),
    ]


@pytest.mark.parametrize(
    ("off", "told"),
    [
        ("notify_answers", ["needs_you", "schedule", "needs_you", "workflow", "needs_you"]),
        ("notify_questions", ["chat", "schedule", "workflow"]),
        ("notify_schedules", ["chat", "needs_you", "needs_you", "workflow", "needs_you"]),
        ("notify_workflows", ["chat", "needs_you", "schedule", "needs_you", "needs_you"]),
    ],
)
async def test_each_switch_quiets_its_own_kind(
    session_factory, seeded_user, conversation_factory, add_phone, scheduled, workflow_run, rows, off, told
):
    """What waits has one switch wherever it waits; what ended has the one of where it ran."""
    await add_phone()
    chat = (await conversation_factory(title="Chat", messages=[{"content": "hi"}, {"sender": "ai", "content": ""}]))["message_ids"][1]
    async with session_factory() as db:
        await db.execute(update(MessageTable).where(MessageTable.id == chat).values(streaming_status="running"))
        db.add(UserPreferencesTable(user_id=seeded_user.id, **{off: False}))
        await db.commit()
    waits, ends = await workflow_run(), await workflow_run(workflow_id="wf-2")
    await _waits(session_factory, chat)
    await _waits(session_factory, scheduled)
    await _move(waits, "waiting")
    await finish._mark_run_completed(chat, InferenceRunRuntime())
    await finish._mark_run_failed(scheduled, InferenceRunRuntime(), "no")
    await _move(ends, "succeeded")
    where = {chat: "chat", scheduled: "schedule", ends: "workflow"}
    got = [row.kind if row.kind == "needs_you" else where[row.target_id] for row in await rows()]
    assert sorted(got) == sorted(told)


async def test_a_schedule_and_a_workflow_have_their_own_switch(session_factory, add_phone, scheduled, workflow_run, rows):
    await add_phone()
    async with session_factory() as db:
        await db.execute(update(ScheduledTaskTable).values(notify=False))
        await db.commit()
    await _waits(session_factory, scheduled)
    await finish._mark_run_completed(scheduled, InferenceRunRuntime())
    await _move(await workflow_run(notify=False), "waiting", "failed")
    assert await rows() == []


async def test_a_test_run_is_not_told(add_phone, workflow_run, rows):
    await add_phone()
    await _move(await workflow_run(mode="test"), "succeeded")
    assert await rows() == []


async def test_a_workflow_and_a_schedules_chat_are_told_after_a_moment(
    session_factory, add_phone, scheduled, workflow_run, due, phones
):
    await add_phone()
    await finish._mark_run_completed(scheduled, InferenceRunRuntime())
    await _move(await workflow_run(), "waiting")
    assert await send_due(phones) == 0
    await due()
    await send_due(phones)
    data = {message.data["targetKind"]: message.data for _token, message in phones.got}
    assert data["workflow"]["workflowId"] == "wf-1" and data["run"]["scheduleId"]
    assert data["run"]["conversationId"] == await _chat_of(session_factory, scheduled)


@pytest.mark.parametrize("status", ["waiting", "succeeded"])
async def test_a_workflow_in_front_is_not_told(client, seeded_user, session_factory, add_phone, workflow_run, rows, status):
    """Whichever of its runs the page shows; another workflow's page and another person change nothing."""
    await add_phone()
    await _move(await workflow_run(), status)
    path = f"/v1/notifications/{seeded_user.id}/seen"
    assert (await client.post(path, json={"workflow_id": "wf-2"})).status_code == 204
    async with session_factory() as db:
        await seen_workflow(db, "somebody-else", "wf-1")
        await db.commit()
    assert [row.status for row in await rows()] == ["pending"]
    assert (await client.post(path, json={"workflow_id": "wf-1"})).status_code == 204
    assert [row.error_code for row in await rows()] == ["SEEN"]


@pytest.mark.parametrize("body", [{}, {"conversation_id": "c", "workflow_id": "w"}, {"workflow_id": ""}, {"run_id": "r"}])
async def test_seen_names_one_thing(client, seeded_user, body):
    assert (await client.post(f"/v1/notifications/{seeded_user.id}/seen", json=body)).status_code == 422


async def test_in_any_chat_of_a_schedule_none_of_them_is_told(
    client, seeded_user, session_factory, conversation_factory, add_phone, scheduled, run, rows
):
    """Told when its person is in none of them; the marks of the chats they are not in stay."""
    await add_phone()
    chat = await _chat_of(session_factory, scheduled)
    async with session_factory() as db:
        schedule_id = (await db.get(ConversationTable, chat)).scheduled_task_id
        other = ScheduledTaskTable(user_id=seeded_user.id, prompt="p", schedule_kind="interval", schedule_spec={})
        db.add(other)
        await db.commit()
    earlier, elsewhere, plain = [
        (await conversation_factory(title=title, messages=[{"content": "hi"}]))["conversation_id"]
        for title in ("Earlier", "Elsewhere", "Plain")
    ]
    async with session_factory() as db:
        for one, made_by in ((earlier, schedule_id), (elsewhere, other.id)):
            await db.execute(update(ConversationTable).where(ConversationTable.id == one).values(
                scheduled_task_id=made_by))
        await db.commit()

    await _waits(session_factory, scheduled)
    for not_its_own in (elsewhere, plain):
        await _seen(client, seeded_user, not_its_own)
    assert [row.status for row in await rows()] == ["pending"]
    await _seen(client, seeded_user, earlier)
    assert [row.error_code for row in await rows()] == ["SEEN"]

    await finish._mark_run_completed(scheduled, InferenceRunRuntime())
    await _seen(client, seeded_user, earlier)
    assert [row.error_code for row in await rows()] == ["SEEN", "SEEN"]
    assert await _unread(session_factory, scheduled) is True


async def test_an_ordinary_chat_quiets_no_other(
    client, seeded_user, session_factory, conversation_factory, add_phone, run, rows
):
    """Neither has a schedule, which is no schedule in common."""
    await add_phone()
    other = (await conversation_factory(title="Other", messages=[{"content": "hi"}]))["conversation_id"]
    await _waits(session_factory, run)
    await _seen(client, seeded_user, other)
    assert [row.status for row in await rows()] == ["pending"]


@pytest.fixture
def not_started(session_factory, seeded_user):
    """A schedule with no agent any more, whose time comes: its id."""
    async def fire(**values) -> str:
        async with session_factory() as db:
            task = ScheduledTaskTable(**{"user_id": seeded_user.id, "title": "Morning news", "prompt": "my own words",
                                         "schedule_kind": "interval", "schedule_spec": {}, **values})
            db.add(task)
            await db.commit()
        assert (await scheduled_tasks.fire_scheduled_task(task.id)).status == "failed"
        return task.id

    return fire


async def test_a_schedule_that_could_not_start_is_told_at_once(add_phone, not_started, rows, phones):
    await add_phone(language="el")
    task_id = await not_started()
    await send_due(phones)
    message = phones.got[0][1]
    assert (message.title, message.text, message.tag) == ("Morning news", "Το πρόγραμμα δεν ξεκίνησε", task_id)
    assert message.data == {"kind": "answer", "targetKind": "schedule", "targetId": task_id, "scheduleId": task_id}
    await not_started(title=None)
    await send_due(phones)
    assert phones.got[1][1].title == "magenticX", "never the instructions"


async def test_a_schedule_that_could_not_start_minds_the_switches(
    session_factory, seeded_user, add_phone, not_started, rows
):
    await not_started()
    await add_phone()
    await not_started(notify=False)
    async with session_factory() as db:
        db.add(UserPreferencesTable(user_id=seeded_user.id, notify_schedules=False))
        await db.commit()
    await not_started()
    assert await rows() == [], "no phone, its own switch, the switch of all"
    async with session_factory() as db:
        await db.execute(update(UserPreferencesTable).values(notify_schedules=True, notify_answers=False))
        await db.commit()
    await not_started()
    assert len(await rows()) == 1


async def test_a_deleted_schedule_is_not_told(session_factory, add_phone, not_started, rows, phones):
    await add_phone()
    await not_started()
    async with session_factory() as db:
        await db.execute(delete(ScheduledTaskTable))
        await db.commit()
    await send_due(phones)
    assert not phones.got and (await rows())[0].error_code == "DELETED"


async def test_a_workflow_a_restart_cut_is_told(session_factory, add_phone, workflow_run, rows):
    await add_phone()
    run_id = await workflow_run()
    await watchdog.cleanup_orphaned_workflow_runs()
    assert [(row.target_id, row.failed) for row in await rows()] == [(run_id, True)]
    async with session_factory() as db:
        assert (await db.get(WorkflowRunTable, run_id)).status == "failed"


# --- who is not told ----------------------------------------------------------
async def _no_phone(_db, _user, _conversation):
    return None


async def _muted(db, user_id, _conversation):
    db.add(UserPreferencesTable(user_id=user_id, notify_answers=False, notify_questions=False))


async def _leaving(db, user_id, _conversation):
    db.add(AccountDeletionTable(user_id=user_id, user_ref=user_id, requested_at=_now(), scheduled_for=_now() + timedelta(days=14)))


async def _trial(db, _user, conversation_id):
    await db.execute(update(ConversationTable).where(ConversationTable.id == conversation_id).values(is_trial=True))


@pytest.mark.parametrize("case", [_no_phone, _muted, _leaving, _trial])
async def test_nothing_is_queued_for(session_factory, seeded_user, add_phone, run, rows, case):
    if case is not _no_phone:
        await add_phone()
    async with session_factory() as db:
        await case(db, seeded_user.id, (await db.get(MessageTable, run)).conversation_id)
        await db.commit()
    await _waits(session_factory, run)
    await finish._mark_run_completed(run, InferenceRunRuntime())
    assert await rows() == []


async def test_nothing_is_queued_where_push_is_not_set_up(monkeypatch, add_phone, run, rows):
    monkeypatch.setattr(settings.push, "service_account", "")
    await add_phone()
    await finish._mark_run_completed(run, InferenceRunRuntime())
    assert await rows() == []


# --- seen on the screen -------------------------------------------------------
async def _seen(client, user, conversation_id: str) -> None:
    answer = await client.post(f"/v1/notifications/{user.id}/seen", json={"conversation_id": conversation_id})
    assert answer.status_code == 204, answer.text


async def _chat_of(session_factory, run_id: str) -> str:
    async with session_factory() as db:
        return (await db.get(MessageTable, run_id)).conversation_id


async def test_a_chat_being_read_is_not_told(client, seeded_user, session_factory, add_phone, run, rows, due, phones):
    """Neither the question nor the answer."""
    await add_phone()
    chat = await _chat_of(session_factory, run)
    await _waits(session_factory, run)
    await _seen(client, seeded_user, chat)
    await finish._mark_run_completed(run, InferenceRunRuntime())
    await _seen(client, seeded_user, chat)
    await due()
    await send_due(phones)
    assert not phones.got and [row.error_code for row in await rows()] == ["SEEN", "SEEN"]


async def test_a_chat_left_behind_is_told(client, seeded_user, add_phone, run, due, phones):
    """The page is open on another chat: it says nothing of this one."""
    await add_phone()
    await finish._mark_run_completed(run, InferenceRunRuntime())
    await _seen(client, seeded_user, "another-chat")
    await due()
    await send_due(phones)
    assert len(phones.got) == 1


async def test_nobody_quiets_the_phone_of_another(session_factory, add_phone, run, rows):
    await add_phone()
    await finish._mark_run_completed(run, InferenceRunRuntime())
    async with session_factory() as db:
        await seen(db, "somebody-else", await _chat_of(session_factory, run))
        await db.commit()
    assert (await rows())[0].status == "pending"


async def _unread(session_factory, run_id: str) -> bool:
    chat = await _chat_of(session_factory, run_id)
    async with session_factory() as db:
        return (await db.get(ConversationTable, chat)).is_unread


async def test_an_answer_is_unread_until_a_screen_has_it(client, seeded_user, session_factory, run):
    """No phone needed; another chat on the screen changes nothing."""
    assert await _unread(session_factory, run) is False
    await finish._mark_run_completed(run, InferenceRunRuntime())
    assert await _unread(session_factory, run) is True
    await _seen(client, seeded_user, "another-chat")
    assert await _unread(session_factory, run) is True
    await _seen(client, seeded_user, await _chat_of(session_factory, run))
    assert await _unread(session_factory, run) is False


@pytest.mark.parametrize("failed", [True, False])
async def test_a_failed_answer_is_unread_and_a_stopped_one_is_not(session_factory, run, failed):
    """Whoever pressed Stop was there."""
    if failed:
        await finish._mark_run_failed(run, InferenceRunRuntime(), "no")
    else:
        await finish._mark_run_cancelled(run, InferenceRunRuntime())
    assert await _unread(session_factory, run) is failed


async def test_nobody_reads_the_chat_of_another(session_factory, run):
    await finish._mark_run_completed(run, InferenceRunRuntime())
    async with session_factory() as db:
        await mark_conversation_seen(db, "somebody-else", await _chat_of(session_factory, run))
        await db.commit()
    assert await _unread(session_factory, run) is True


# --- what an agent says itself (notify_user) ----------------------------------
PRICE = "The price dropped to €320"


@pytest.fixture
def say(client, seeded_user, session_factory, seeded_agent, monkeypatch):
    """One ``notify_user`` call of the agent that writes ``run_id``: what it is told."""
    async def get_agent(_agent_id):
        return seeded_agent

    monkeypatch.setattr(from_agent, "get_agent_by_id", get_agent)

    async def post(run_id: str, message: str = PRICE, *, call: str = "call-1", expect: int = 200, headers=INTERNAL,
                   **over) -> str | None:
        chat = over.pop("chat", None) or await _chat_of(session_factory, run_id)
        answer = await client.post(
            f"/v1/internal/conversations/{chat}/notify", headers=headers,
            json={"user_id": seeded_user.id, "run_id": run_id, "tool_call_id": call, "message": message, **over},
        )
        assert answer.status_code == expect, answer.text
        return answer.json()["status"] if expect == 200 else None

    return post


async def test_an_agents_own_words_are_told_after_a_moment_and_not_kept(add_phone, run, say, rows, due, phones):
    await add_phone(language="el")
    assert await say(run, " The price\n dropped\x00 to €320 ") == "queued"
    [row] = await rows()
    assert (row.kind, row.message) == ("from_agent", PRICE) and row.send_after >= row.created_at + DELAY
    assert await send_due(phones) == 0, "it waits first, like all of a chat"
    await due()
    await send_due(phones)
    message = phones.got[0][1]
    assert (message.title, message.text) == ("Trip to Rome", PRICE), "its words, in no other language"
    assert message.data == {
        "kind": "from_agent", "targetKind": "run", "targetId": run, "conversationId": row.conversation_id,
    }
    [row] = await rows()
    assert (row.status, row.message) == ("sent", None)


async def test_the_end_of_the_answer_does_not_take_its_place_on_the_phone(add_phone, run, say, due, phones):
    await add_phone()
    await say(run)
    await finish._mark_run_completed(run, InferenceRunRuntime())
    await due()
    await send_due(phones)
    tags = {message.data["kind"]: message.tag for _token, message in phones.got}
    chat = phones.got[0][1].data["conversationId"]
    assert len(tags) == 2 and tags.pop("from_agent").startswith(f"{chat}:"), "the app finds the chat's by its id"
    assert list(tags.values()) == [chat]


async def test_a_schedules_agent_is_quiet_too_while_its_chat_is_read(
    client, seeded_user, session_factory, add_phone, scheduled, say, rows, due, phones
):
    await add_phone()
    assert await say(scheduled) == "queued"
    await _seen(client, seeded_user, await _chat_of(session_factory, scheduled))
    assert await say(scheduled, call="call-2") == "queued"
    await due()
    await send_due(phones)
    [(_token, message)] = phones.got
    assert message.text == PRICE and message.data["scheduleId"]
    assert sorted(row.status for row in await rows()) == ["dropped", "sent"]


async def test_a_reader_is_not_told_and_the_words_go(client, seeded_user, session_factory, add_phone, run, say, rows, due, phones):
    await add_phone()
    await say(run)
    await _seen(client, seeded_user, await _chat_of(session_factory, run))
    await due()
    await send_due(phones)
    [row] = await rows()
    assert not phones.got and (row.status, row.error_code, row.message) == ("dropped", "SEEN", None)


async def test_the_words_go_when_it_cannot_be_sent(add_phone, run, say, rows, due, phones):
    await add_phone()
    await say(run)
    phones.answers[TOKEN] = PushUnavailable("HTTP_503")
    await due()
    await send_due(phones)
    assert (await rows())[0].message == PRICE, "it is tried again"
    phones.answers[TOKEN] = PushRejected("INVALID_ARGUMENT")
    await due()
    await send_due(phones)
    [row] = await rows()
    assert (row.status, row.message) == ("failed", None)


async def test_three_for_an_answer_also_across_a_pause(session_factory, add_phone, run, say, rows, due, phones):
    """What was sent already counts, and going on after an approval is the same answer."""
    await add_phone()
    assert [await say(run, call=f"c{n}") for n in range(2)] == ["queued", "queued"]
    await due()
    await send_due(phones)
    await _waits(session_factory, run)
    async with session_factory() as db:
        await no_longer_waiting(db, "run", run)
        await db.commit()
    assert [await say(run, call=f"c{n}") for n in range(2, 5)] == ["queued", "limit", "limit"]
    assert sum(row.kind == "from_agent" for row in await rows()) == MAX_PER_ANSWER == 3


async def test_a_replayed_call_is_told_once(add_phone, run, say, rows):
    await add_phone()
    long_id = "x" * 900
    assert [await say(run, call=long_id) for _ in range(5)] == ["queued"] * 5
    assert len(await rows()) == 1


async def test_without_a_phone_the_agent_hears_it_and_nothing_is_kept(monkeypatch, add_phone, run, say, rows):
    assert await say(run) == "no_phone"
    await add_phone()
    monkeypatch.setattr(settings.push, "service_account", "")
    assert await say(run) == "no_phone"
    assert await rows() == []


async def test_its_switch_is_its_own(client, seeded_user, session_factory, add_phone, run, say, rows):
    await add_phone()
    answer = await client.put(f"/v1/notifications/{seeded_user.id}", json={"agents": False})
    assert answer.json()["agents"] is False and answer.json()["answers"] is True
    assert await say(run) == "off"
    assert await rows() == []
    async with session_factory() as db:
        await db.execute(update(UserPreferencesTable).values(
            notify_agents=True, notify_answers=False, notify_questions=False, notify_schedules=False,
            notify_workflows=False))
        await db.commit()
    assert await say(run) == "queued"


async def test_a_schedule_that_tells_nothing_tells_this_neither(session_factory, add_phone, scheduled, say):
    await add_phone()
    async with session_factory() as db:
        await db.execute(update(ScheduledTaskTable).values(notify=False))
        await db.commit()
    assert await say(scheduled) == "off"


async def test_only_the_agent_that_answers_its_own_user(session_factory, add_phone, run, say, rows, conversation_factory):
    await add_phone()
    other = await conversation_factory(title="Other", messages=[{"content": "hi"}])
    await say(run, user_id="somebody-else", expect=404)
    await say(run, chat=other["conversation_id"], expect=404)
    await say(run, headers={}, expect=403)
    await say(run, " \n\u200b", expect=422)
    async with session_factory() as db:
        await db.execute(update(ConversationTable).values(is_trial=True))
        await db.commit()
    await say(run, expect=403)
    async with session_factory() as db:
        await db.execute(update(ConversationTable).values(is_trial=False))
        await db.commit()
    await finish._mark_run_completed(run, InferenceRunRuntime())
    await say(run, expect=404)
    assert [row.kind for row in await rows()] == ["answer"]


async def test_an_agent_behind_a_command_has_none(monkeypatch, add_phone, run, say):
    await add_phone()
    monkeypatch.setattr(from_agent, "is_hidden_agent", lambda _agent: True)
    await say(run, expect=403)


async def test_a_schedules_run_says_that_its_agent_may(session_factory, run, seeded_agent, monkeypatch):
    """Unlike the conversation tools; the run context is all the agents service has to go by."""
    sent: list[dict] = []

    async def upstream(self, run_id, run_meta, runtime, agent_url, request_payload):
        sent.append(request_payload)
        return "completed"

    async def get_agent(_agent_id):
        return seeded_agent

    monkeypatch.setattr(run_manager.InferenceRunManager, "_do_stream", upstream)
    monkeypatch.setattr(run_manager, "get_agent_by_id", get_agent)
    for module in (run_manager, legs, run_stream):
        monkeypatch.setattr(module, "SessionLocal", session_factory)
    async with session_factory() as db:
        row = await db.get(MessageTable, run)
        conversation = await db.get(ConversationTable, row.conversation_id)
        question = await db.scalar(select(MessageTable.id).where(
            MessageTable.conversation_id == conversation.id, MessageTable.sender == "user"))
        task = ScheduledTaskTable(user_id=conversation.user_id, prompt="p", schedule_kind="interval", schedule_spec={})
        db.add(task)
        await db.flush()
        row.scheduled_task_id, row.parent_message_id, row.agent_id = task.id, question, seeded_agent.id
        row.streaming_status = "queued"
        await db.commit()
    run_manager.InferenceRunManager.launch(run_manager.inference_run_manager, run)
    await asyncio.wait_for(run_manager.inference_run_manager._tasks[run], timeout=5)
    context = sent[0]["config"]["context"]
    assert context["interactive"] is False and "manage_conversations" not in context
    assert context["notify_user"] is True


def test_an_agents_text_is_one_short_line_of_what_can_be_read():
    assert agent_text("a\t\n b\x07c\u202ed\u200b\ud800") == "a b cd"
    assert agent_text("👩\u200d💻 ok") == "👩\u200d💻 ok", "an emoji stays whole"
    assert len(agent_text("x" * 999)) == AGENT_TEXT_LENGTH and agent_text("x" * 999).endswith("…")
    assert agent_text("\u200d \u202e") == ""


# --- sending ------------------------------------------------------------------
async def test_every_phone_is_told_and_a_dead_address_goes(session_factory, add_phone, run, rows, due, phones):
    await add_phone()
    await add_phone("dead-token-0123456789", sid="other")
    phones.answers["dead-token-0123456789"] = PushAddressGone("UNREGISTERED")
    await finish._mark_run_completed(run, InferenceRunRuntime())
    await due()
    await send_due(phones)
    async with session_factory() as db:
        assert list(await db.scalars(select(PushDeviceTable.token))) == [TOKEN]
    assert (await rows())[0].status == "sent"


async def test_google_away_is_tried_again_later_and_not_for_ever(add_phone, run, rows, due, phones):
    await add_phone()
    phones.answers[TOKEN] = PushUnavailable("HTTP_503", 600)
    await finish._mark_run_completed(run, InferenceRunRuntime())
    await due()
    await send_due(phones)
    [row] = await rows()
    assert row.status == "pending" and row.send_after > _now() + timedelta(seconds=500)
    for _ in range(5):
        await due()
        await send_due(phones)
    [row] = await rows()
    assert (row.status, row.error_code) == ("failed", "HTTP_503")


async def test_a_wrong_message_is_not_repeated_and_keeps_the_address(session_factory, add_phone, run, rows, due, phones):
    await add_phone()
    phones.answers[TOKEN] = PushRejected("INVALID_ARGUMENT")
    await finish._mark_run_completed(run, InferenceRunRuntime())
    await due()
    await send_due(phones)
    assert (await rows())[0].status == "failed"
    async with session_factory() as db:
        assert await db.scalar(select(PushDeviceTable.token)) == TOKEN


async def test_a_claimed_row_is_left_to_whoever_took_it(add_phone, run, due, phones):
    await add_phone()
    await finish._mark_run_completed(run, InferenceRunRuntime())
    await due()
    assert len(await sender_module._claim(_now())) == 1
    assert await send_due(phones) == 0


async def test_old_news_is_dropped_and_old_rows_deleted(session_factory, add_phone, run, rows, due, phones):
    await add_phone()
    await finish._mark_run_completed(run, InferenceRunRuntime())
    await due()
    async with session_factory() as db:
        await db.execute(update(NotificationTable).values(created_at=_now() - timedelta(hours=25)))
        await db.commit()
    await send_due(phones)
    assert not phones.got and (await rows())[0].error_code == "TOO_LATE"
    await prune(_now() + timedelta(days=31))
    assert await rows() == []


@pytest.mark.parametrize("values", [{"is_private": True}, {"title": None}, {"title": "hi"}])
async def test_a_private_or_nameless_chat_shows_no_title(session_factory, add_phone, run, due, phones, values):
    await add_phone()
    await finish._mark_run_completed(run, InferenceRunRuntime())
    async with session_factory() as db:
        await db.execute(update(ConversationTable).values(**values))
        await db.commit()
    await due()
    await send_due(phones)
    assert phones.got[0][1].title == "magenticX"


async def test_a_deleted_chat_is_not_told(session_factory, add_phone, run, rows, due, phones):
    await add_phone()
    await finish._mark_run_completed(run, InferenceRunRuntime())
    async with session_factory() as db:
        await db.execute(delete(MessageTable))
        await db.execute(delete(ConversationTable))
        await db.commit()
    await due()
    await send_due(phones)
    assert not phones.got and (await rows())[0].error_code == "DELETED"


# --- taken off the phones again ------------------------------------------------
@pytest.fixture
def tell(due, phones):
    """Send all there is; what went out just now."""
    async def send() -> list:
        before = len(phones.got)
        await due()
        await send_due(phones)
        return phones.got[before:]

    return send


async def _answered(session_factory, run_id: str, kind: str = "run") -> None:
    async with session_factory() as db:
        await no_longer_waiting(db, kind, run_id)
        await db.commit()


@pytest.mark.parametrize("how", ["answered", "stopped", "failed", "chat deleted"])
async def test_a_question_leaves_the_phones_once_it_is_over(session_factory, add_phone, run, rows, tell, how):
    await add_phone(withdraws=True)
    await _waits(session_factory, run)
    [(_token, question)] = await tell()
    chat = await _chat_of(session_factory, run)
    assert question.tag == f"{chat}:{(await rows())[0].id}"
    if how == "answered":
        await _answered(session_factory, run)
    elif how == "stopped":
        await finish._mark_run_cancelled(run, InferenceRunRuntime())
    elif how == "failed":
        await finish._mark_run_failed(run, InferenceRunRuntime(), "no")
    else:
        async with session_factory() as db:
            conversation = await db.get(ConversationTable, chat)
            await remove_conversation(db, conversation.user_id, conversation)
            await db.commit()
    gone = [message for _token, message in await tell() if isinstance(message, PushWithdrawal)]
    assert [message.tag for message in gone] == [question.tag]
    await _answered(session_factory, run)
    assert await tell() == [], "once"


async def test_a_background_tasks_question_leaves_too(session_factory, seeded_user, add_phone, run, tell):
    await add_phone(withdraws=True)
    chat = await _chat_of(session_factory, run)
    sent = []
    for status in ("waiting", "running"):
        task = TaskOut(task_id="task-1", conversation_id=chat, user_id=seeded_user.id, name="t", status=status)
        await apply_status_entry(TaskStatusEntry(event="TASK_STATUS", task=task), session_factory=session_factory)
        sent += await tell()
    assert isinstance(sent[1][1], PushWithdrawal) and sent[1][1].tag == sent[0][1].tag


@pytest.mark.parametrize("how", ["approved", "cancelled", "deleted"])
async def test_a_workflows_question_leaves_too(
    session_factory, seeded_user, add_phone, workflow_run, tell, monkeypatch, how
):
    await add_phone(withdraws=True)
    run_id = await workflow_run()
    await _move(run_id, "waiting")
    [(_token, question)] = await tell()
    assert question.tag.startswith("wf-1:")
    if how == "deleted":
        monkeypatch.setattr(workflow_starts.run_manager.workflow_run_manager, "request_cancel", lambda _run: None)
        async with session_factory() as db:
            await workflow_starts.delete_runs_for_workflow(db, seeded_user.id, "wf-1")
    else:
        status = {"approved": "running", "cancelled": "cancelled"}[how]
        assert await transitions._set_status(run_id, expected=("waiting",), new_status=status)
    assert [message.tag for _token, message in await tell()] == [question.tag]


async def test_a_late_withdrawal_leaves_the_next_question_alone(session_factory, add_phone, run, due, phones, rows, tell):
    """Google is away for the first try, and the run has stopped again before the second."""
    await add_phone(withdraws=True)
    await _waits(session_factory, run)
    [(_token, first)] = await tell()
    await _answered(session_factory, run)
    phones.answers[TOKEN] = PushUnavailable("HTTP_503")
    assert await tell() == []
    await _waits(session_factory, run, pause=2)
    phones.answers.clear()
    sent = [message for _token, message in await tell()]
    [second] = [message for message in sent if not isinstance(message, PushWithdrawal)]
    assert [message.tag for message in sent if isinstance(message, PushWithdrawal)] == [first.tag] != [second.tag]
    assert [row.status for row in await rows() if row.kind == "needs_you"] == ["sent", "sent"]


async def test_answered_while_it_is_being_sent(session_factory, add_phone, run, phones, tell):
    await add_phone(withdraws=True)
    await _waits(session_factory, run)

    async def answer():
        phones.meanwhile = None
        await _answered(session_factory, run)

    phones.meanwhile = answer
    [(_token, question)] = await tell()
    assert [message.tag for _token, message in await tell()] == [question.tag]


async def test_only_the_phones_that_got_it_and_know_how_are_asked(session_factory, add_phone, run, phones, tell):
    await add_phone(withdraws=True)
    await add_phone("old-app-token-0123456789", sid="old")
    await add_phone("no-luck-token-0123456789", sid="no-luck", withdraws=True)
    phones.answers["no-luck-token-0123456789"] = PushRejected("INVALID_ARGUMENT")
    await _waits(session_factory, run)
    sent = dict(await tell())
    chat = await _chat_of(session_factory, run)
    assert sent["old-app-token-0123456789"].tag == chat, "an app from before is told as it always was"
    phones.answers.clear()
    await add_phone("new-phone-token-0123456789", sid="new", withdraws=True)
    await _answered(session_factory, run)
    assert [token for token, _message in await tell()] == [TOKEN]


@pytest.mark.parametrize("withdraws", [True, False])
async def test_what_no_phone_shows_is_not_taken_off(session_factory, add_phone, run, rows, tell, withdraws):
    """Never sent, or sent only to an app from before."""
    await add_phone(withdraws=withdraws)
    await _waits(session_factory, run)
    if not withdraws:
        await tell()
    await _answered(session_factory, run)
    assert await tell() == [] and [row.kind for row in await rows()] == ["needs_you"]


async def test_looking_at_the_chat_does_not_keep_the_question_on_the_other_phones(
    client, seeded_user, session_factory, add_phone, run, tell
):
    await add_phone(withdraws=True)
    await _waits(session_factory, run)
    await tell()
    await _answered(session_factory, run)
    await _seen(client, seeded_user, await _chat_of(session_factory, run))
    assert len(await tell()) == 1


async def test_every_phone_gets_its_chance(session_factory, add_phone, run, phones, rows, tell):
    """Unlike a notification, which would ring twice."""
    await add_phone(withdraws=True)
    await add_phone("second-token-0123456789", sid="second", withdraws=True)
    await _waits(session_factory, run)
    await tell()
    await _answered(session_factory, run)
    phones.answers["second-token-0123456789"] = PushUnavailable("HTTP_503")
    assert len(await tell()) == 1
    phones.answers.clear()
    assert "second-token-0123456789" in dict(await tell())
    assert {row.status for row in await rows()} == {"sent"}


# --- the texts ----------------------------------------------------------------
def test_every_sentence_is_in_every_language_of_the_interface():
    for sentences in (*TEXTS.values(), *WORKFLOW_TEXTS.values(), *SCHEDULE_TEXTS.values()):
        assert set(sentences) == set(UI_LANGUAGES) and all(sentences.values())
    assert text_of("answer", False, None) == text_of("answer", False, "xx") == "Your answer is ready"


def test_a_title_is_one_short_line():
    assert title_of(" a\n b ") == "a b"
    assert len(title_of("x" * 300)) == 80 and title_of("x" * 300).endswith("…")
    assert title_of(" ") == title_of(None) == "magenticX"


# --- the routes ---------------------------------------------------------------
async def _app(user_id: str, sid: str | None = None) -> dict:
    tokens = await mint_tokens(user_id, sid=sid)
    return {"Authorization": f"Bearer {tokens.access_token}", "user-agent": "magenticX/1.0.0 (Android 16; Pixel 8)"}


async def test_the_app_gives_and_takes_back_its_phones_address(client, seeded_user, session_factory):
    base = f"/v1/notifications/{seeded_user.id}"
    headers = await _app(seeded_user.id)
    for language in ("pt-BR", "xx"):
        answer = await client.put(f"{base}/device", json={"token": TOKEN, "language": language}, headers=headers)
        assert answer.status_code == 204, answer.text
        async with session_factory() as db:
            [phone] = (await db.scalars(select(PushDeviceTable))).all()
            assert phone.language == ("pt" if language == "pt-BR" else None)

    shown = (await client.get(base, headers=headers)).json()
    assert shown == {"available": True, "answers": True, "questions": True, "schedules": True, "workflows": True,
                     "agents": True, "phones": [{"device": "Pixel 8", "system": "Android 16"}]}
    assert TOKEN not in str(shown)

    assert (await client.delete(f"{base}/device", headers=headers)).status_code == 204
    assert (await client.get(base, headers=headers)).json()["phones"] == []


async def test_the_app_says_what_it_can_take_off(client, seeded_user, session_factory):
    """Each time it gives its address: an older app on the same phone cannot any more."""
    headers = await _app(seeded_user.id)
    for body, can in (({"withdraws": True}, True), ({}, False)):
        answer = await client.put(
            f"/v1/notifications/{seeded_user.id}/device", json={"token": TOKEN, **body}, headers=headers
        )
        assert answer.status_code == 204, answer.text
        async with session_factory() as db:
            assert await db.scalar(select(PushDeviceTable.withdraws)) is can


async def test_signing_the_phone_out_forgets_its_address(client, seeded_user, session_factory):
    headers = await _app(seeded_user.id)
    await client.put(f"/v1/notifications/{seeded_user.id}/device", json={"token": TOKEN}, headers=headers)
    sid = (await verify(headers["Authorization"].split()[1], ACCESS_TYPE))["sid"]
    async with session_factory() as db:
        await db.execute(text("PRAGMA foreign_keys=ON"))  # as Postgres always does
        await revoke_session(db, sid)
        await db.commit()
    async with session_factory() as db:
        assert await db.scalar(select(PushDeviceTable.token)) is None


async def test_a_phone_follows_whoever_signed_in_last(client, seeded_user, session_factory):
    async with session_factory() as db:
        other = UserTable(username="other", oidc_subject="oid-other", is_active=True)
        db.add(other)
        await db.commit()
    for user in (seeded_user, other):
        answer = await client.put(
            f"/v1/notifications/{user.id}/device", json={"token": TOKEN}, headers=await _app(user.id)
        )
        assert answer.status_code == 204, answer.text
    async with session_factory() as db:
        assert list(await db.scalars(select(PushDeviceTable.user_id))) == [other.id]


async def test_a_browser_has_no_address_to_give(client, seeded_user):
    tokens = await mint_tokens(seeded_user.id)
    client.cookies.set(settings.session.access_cookie_name, tokens.access_token)
    answer = await client.put(f"/v1/notifications/{seeded_user.id}/device", json={"token": TOKEN})
    assert answer.status_code == 403


@pytest.mark.parametrize("token", ["", "short", "has spaces in it, which none has", "x" * 1025])
async def test_an_odd_address_is_refused(client, seeded_user, token):
    answer = await client.put(
        f"/v1/notifications/{seeded_user.id}/device", json={"token": token}, headers=await _app(seeded_user.id)
    )
    assert answer.status_code == 422


async def test_the_switch_leaves_the_other_preferences_alone(client, seeded_user, session_factory):
    base = f"/v1/notifications/{seeded_user.id}"
    assert (await client.put(base, json={"answers": False})).json()["answers"] is False
    # The full-replace document knows nothing of it.
    assert (await client.put(f"/v1/preferences/{seeded_user.id}", json={"personality": "friendly"})).status_code == 200
    assert (await client.get(base)).json()["answers"] is False
    assert (await client.put(base, json={"answers": "yes"})).status_code == 422


async def test_each_kind_is_changed_alone(client, seeded_user):
    base = f"/v1/notifications/{seeded_user.id}"
    await client.put(base, json={"questions": False})
    stored = (await client.put(base, json={"workflows": False})).json()
    assert [stored[name] for name in ("answers", "questions", "schedules", "workflows")] == [True, False, True, False]
