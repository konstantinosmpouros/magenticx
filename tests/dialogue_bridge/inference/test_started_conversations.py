"""Conversations an agent starts (plan 57): where they open, their limits, and their result going back once.

Also what an agent may change in its user's conversations: rename, pin and
archive, several at a time, never one whose title is not what was approved.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select, update

import engine.conversations.manage as manage
import engine.conversations.nested as nested
import engine.inference.runs.manager as run_manager
import engine.inference.start as inference_start
import engine.inference.started_conversations as started
import engine.inference.tasks.wakeups as task_wakeups
from core.database import ConversationTable, ConversationTaskTable, MessageTable, UserPreferencesTable, UserTable
from core.settings import settings
from engine.conversations.manage import calling_run, change_for_agent, list_for_agent
from engine.inference.channel import channel_key, conversation_channel
from engine.inference.runs.run_request import plan_run_history
from engine.inference.started_conversations import MAX_PER_ANSWER, origins_waiting, return_results, start_conversation
from engine.inference.tasks.wakeups import on_run_finished
from router.internal import conversations as internal_conversations
from schema import AgentConversationsIn, ConversationsChangeIn, StartConversationIn, UserSetupOut
from utils.validators import validate_convId_full


def _now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


@pytest.fixture(autouse=True)
def _wire(monkeypatch, seeded_agent):
    async def get_agent(_agent_id):
        return seeded_agent

    async def nothing(*_args, **_kwargs):
        return None

    for module in (manage, started, inference_start, task_wakeups):
        monkeypatch.setattr(module, "get_agent_by_id", get_agent)
    monkeypatch.setattr(nested, "copy_parent_files", nothing)
    monkeypatch.setattr(settings.async_tasks, "enabled", False)


@pytest.fixture
def launched(monkeypatch):
    """Answers the code under test set to work (never really written)."""
    ids: list[str] = []
    monkeypatch.setattr(run_manager.inference_run_manager, "launch", ids.append)
    return ids


async def _chat(session_factory, user, agent, **over) -> tuple[str, str]:
    """A conversation where the user wrote and the agent is answering: its id and the answer's."""
    async with session_factory() as s:
        conv = ConversationTable(user_id=user.id, agent_id=agent.id, agent_name=agent.name, **{"title": "Trip", "is_private": False, **over})
        s.add(conv)
        await s.flush()
        question = MessageTable(conversation_id=conv.id, sender="user", content="Plan my trip", effort="high",
                                created_at=_now() - timedelta(minutes=2))
        s.add(question)
        await s.flush()
        answer = MessageTable(
            conversation_id=conv.id, sender="ai", content="", parent_message_id=question.id, agent_id=agent.id,
            agent_name=agent.name, streaming_status="running", checkpoint_thread_id="T", checkpoint_id="c1",
            streaming_started_at=_now(), created_at=_now() - timedelta(minutes=1),
        )
        s.add(answer)
        await s.flush()
        conv.active_assistant_message_id = answer.id
        await s.commit()
        return conv.id, answer.id


async def _start(session_factory, user, conversation_id, run_id, title="Hotels") -> str:
    async with session_factory() as s:
        out = await start_conversation(
            s, conversation_id, StartConversationIn(user_id=user.id, run_id=run_id, title=title, message="Find hotels")
        )
    return out.conversation_id


async def _finish(session_factory, conversation_id: str, *, state="completed", content="Three hotels.", stopped=False):
    """End the answer being written in a conversation, as ``_finish_run`` leaves it."""
    async with session_factory() as s:
        conv = await s.get(ConversationTable, conversation_id)
        run = await s.get(MessageTable, conv.active_assistant_message_id)
        run.streaming_status, run.content, run.streaming_completed_at = state, content, _now()
        run.checkpoint_id = run.checkpoint_id or "cx"
        if stopped:
            run.streaming_cancel_requested_at = _now()
        conv.active_assistant_message_id = None
        await s.commit()
        return run.id


async def _notices(session_factory, conversation_id: str) -> list[MessageTable]:
    async with session_factory() as s:
        return list((await s.execute(
            select(MessageTable)
            .where(MessageTable.conversation_id == conversation_id, MessageTable.kind == "task_notification")
            .order_by(MessageTable.created_at)
        )).scalars())


async def _frames(conversation_id: str) -> list[dict]:
    entries = await conversation_channel._client.xrange(channel_key(conversation_id))
    return [json.loads(fields["payload"]) for _id, fields in entries]


# ---------------------------------------------------------------------------
# Starting one
# ---------------------------------------------------------------------------
async def test_it_opens_nested_with_the_same_agent_and_effort(session_factory, seeded_user, seeded_agent, launched):
    origin, run = await _chat(session_factory, seeded_user, seeded_agent, approval_mode="ask_changes")
    child = await _start(session_factory, seeded_user, origin, run)
    async with session_factory() as s:
        conv = await validate_convId_full(seeded_user.id, child, s)
        assert (conv.title, conv.nested_parent_id, conv.nested_message_id) == ("Hotels", origin, run)
        assert (conv.started_by_message_id, conv.approval_mode) == (run, "ask_changes")
        question, answer = conv.messages
        assert (question.content, question.effort, answer.agent_id) == ("Find hotels", "high", seeded_agent.id)
    assert launched == [answer.id]
    frame = (await _frames(origin))[-1]
    assert frame["type"] == "conversations"
    assert (frame["conversations"][0]["id"], frame["run"]["id"]) == (child, answer.id)


async def test_from_a_nested_conversation_it_opens_beside_it(session_factory, seeded_user, seeded_agent, launched):
    parent, parent_run = await _chat(session_factory, seeded_user, seeded_agent)
    origin, run = await _chat(session_factory, seeded_user, seeded_agent,
                              nested_parent_id=parent, nested_message_id=parent_run)
    child = await _start(session_factory, seeded_user, origin, run)
    async with session_factory() as s:
        conv = await s.get(ConversationTable, child)
        assert (conv.nested_parent_id, conv.nested_message_id, conv.started_by_message_id) == (parent, parent_run, run)


async def test_its_agent_is_told_that_its_answer_goes_back(session_factory, seeded_user, seeded_agent, launched):
    origin, run = await _chat(session_factory, seeded_user, seeded_agent)
    child = await _start(session_factory, seeded_user, origin, run)
    async with session_factory() as s:
        conv = await validate_convId_full(seeded_user.id, child, s)
        plan = await plan_run_history(s, await s.get(MessageTable, launched[0]), conv, is_deep_agent=True)
    assert "given back there once" in plan.history[-2]["content"]
    assert plan.history[-1]["content"] == "Find hotels"


async def test_one_answer_starts_at_most_three_its_wake_ups_included(
    session_factory, seeded_user, seeded_agent, launched, monkeypatch
):
    origin, run = await _chat(session_factory, seeded_user, seeded_agent)
    first = await _start(session_factory, seeded_user, origin, run, "0")
    for n in range(1, MAX_PER_ANSWER - 1):
        await _start(session_factory, seeded_user, origin, run, str(n))
    # The first one's result wakes the agent: that answer still belongs to the same message of the user.
    await _finish(session_factory, origin)
    await _finish(session_factory, first)
    assert await return_results(origin, session_factory) is True
    await _start(session_factory, seeded_user, origin, launched[-1], "last")
    with pytest.raises(HTTPException) as refused:
        await _start(session_factory, seeded_user, origin, launched[-2], "one more")
    assert refused.value.status_code in (404, 409)
    async with session_factory() as s:
        woken = (await s.get(ConversationTable, origin)).active_assistant_message_id
    with pytest.raises(HTTPException) as refused:
        await _start(session_factory, seeded_user, origin, woken, "one more")
    assert refused.value.status_code == 409 and "At most" in refused.value.detail


async def test_one_the_user_never_wrote_in_cannot_start_others(session_factory, seeded_user, seeded_agent, launched):
    origin, run = await _chat(session_factory, seeded_user, seeded_agent)
    child = await _start(session_factory, seeded_user, origin, run)
    with pytest.raises(HTTPException) as refused:
        await _start(session_factory, seeded_user, child, launched[0])
    assert refused.value.status_code == 409


@pytest.mark.parametrize("over", [{"is_private": True}, {"is_private": True, "is_trial": True}])
async def test_not_from_a_private_conversation_or_a_trial(session_factory, seeded_user, seeded_agent, over):
    origin, run = await _chat(session_factory, seeded_user, seeded_agent, **over)
    async with session_factory() as s:
        with pytest.raises(HTTPException) as refused:
            await calling_run(s, seeded_user.id, origin, run)
    assert refused.value.status_code == 403


async def test_only_an_answer_in_progress_of_the_same_user_may_call(session_factory, seeded_user, seeded_agent):
    origin, run = await _chat(session_factory, seeded_user, seeded_agent)
    async with session_factory() as s:
        for user_id, conversation_id, run_id in (("someone", origin, run), (seeded_user.id, "other", run),
                                                 (seeded_user.id, origin, "other")):
            with pytest.raises(HTTPException) as refused:
                await calling_run(s, user_id, conversation_id, run_id)
            assert refused.value.status_code == 404
    await _finish(session_factory, origin)
    async with session_factory() as s:
        with pytest.raises(HTTPException):
            await calling_run(s, seeded_user.id, origin, run)


# ---------------------------------------------------------------------------
# Its result
# ---------------------------------------------------------------------------
async def test_its_result_wakes_the_first_agent_once(session_factory, seeded_user, seeded_agent, launched):
    origin, run = await _chat(session_factory, seeded_user, seeded_agent)
    child = await _start(session_factory, seeded_user, origin, run)
    origin_run = await _finish(session_factory, origin)
    child_run = await _finish(session_factory, child)
    await on_run_finished(child_run, session_factory)

    [notice] = await _notices(session_factory, origin)
    assert notice.parent_message_id == origin_run
    assert "Three hotels." in notice.content and "never the user's approval" in notice.content
    assert notice.task_notice["conversation_id"] == child
    assert (notice.task_notice["name"], notice.task_notice["status"]) == ("Hotels", "success")
    assert len(launched) == 2
    # Again, whoever asks: nothing more goes back.
    await _finish(session_factory, origin)
    await on_run_finished(child_run, session_factory)
    async with session_factory() as s:
        assert await origins_waiting(s) == []
    assert len(await _notices(session_factory, origin)) == 1


async def test_results_wait_for_a_busy_conversation_and_go_together(
    session_factory, seeded_user, seeded_agent, launched
):
    origin, run = await _chat(session_factory, seeded_user, seeded_agent)
    children = [await _start(session_factory, seeded_user, origin, run, title) for title in ("A", "B")]
    for child in children:
        await on_run_finished(await _finish(session_factory, child), session_factory)
    assert await _notices(session_factory, origin) == []
    async with session_factory() as s:
        assert await origins_waiting(s) == [origin]

    await on_run_finished(await _finish(session_factory, origin), session_factory)
    first, second = await _notices(session_factory, origin)
    assert {first.task_notice["name"], second.task_notice["name"]} == {"A", "B"}
    assert len(launched) == 3
    async with session_factory() as s:
        conv = await validate_convId_full(seeded_user.id, origin, s)
        plan = await plan_run_history(s, await s.get(MessageTable, launched[-1]), conv, is_deep_agent=True)
    assert plan.payload_mode == "delta_resume"
    assert [row["kind"] for row in plan.history] == ["task_notification"] * 2


async def test_a_failure_goes_back_as_one_and_a_stop_does_not(session_factory, seeded_user, seeded_agent, launched):
    origin, run = await _chat(session_factory, seeded_user, seeded_agent)
    failed = await _start(session_factory, seeded_user, origin, run, "Failed")
    stopped = await _start(session_factory, seeded_user, origin, run, "Stopped")
    await _finish(session_factory, origin)
    await _finish(session_factory, stopped, state="cancelled", stopped=True)
    assert await return_results(origin, session_factory) is False
    await _finish(session_factory, failed, state="failed", content="An error occurred")
    assert await return_results(origin, session_factory) is True
    [notice] = await _notices(session_factory, origin)
    assert notice.task_notice["status"] == "error" and "An error occurred" not in notice.content


async def test_a_conversation_the_user_stopped_is_not_woken(session_factory, seeded_user, seeded_agent, launched):
    origin, run = await _chat(session_factory, seeded_user, seeded_agent)
    child = await _start(session_factory, seeded_user, origin, run)
    await _finish(session_factory, origin, state="cancelled", stopped=True)
    await _finish(session_factory, child)
    assert await return_results(origin, session_factory) is False
    async with session_factory() as s:
        assert (await s.get(ConversationTable, child)).start_result_at is None


async def test_it_waits_for_the_background_work_of_the_one_it_started(
    session_factory, seeded_user, seeded_agent, launched
):
    origin, run = await _chat(session_factory, seeded_user, seeded_agent)
    child = await _start(session_factory, seeded_user, origin, run)
    await _finish(session_factory, origin)
    await _finish(session_factory, child)
    async with session_factory() as s:
        s.add(ConversationTaskTable(task_id="t", conversation_id=child, user_id=seeded_user.id, name="r",
                                    status="running"))
        await s.commit()
    assert await return_results(origin, session_factory) is False
    async with session_factory() as s:
        await s.execute(update(ConversationTaskTable).values(status="success"))
        await s.commit()
    assert await return_results(origin, session_factory) is True


# ---------------------------------------------------------------------------
# Tidying
# ---------------------------------------------------------------------------
LONG_AGO = datetime(2026, 1, 2, 3, 4, 5)


async def _rows(session_factory, user, agent, *titles, **over) -> list[str]:
    async with session_factory() as s:
        rows = [ConversationTable(user_id=user.id, agent_id=agent.id, title=title,
                                  last_message_at=LONG_AGO, last_message_preview="secret words",
                                  **{"is_private": False, "updated_at": LONG_AGO, **over})
                for title in titles]
        s.add_all(rows)
        await s.commit()
        return [row.id for row in rows]


async def _change(session_factory, user, current, action, *items):
    body = ConversationsChangeIn(user_id=user.id, run_id="r", action=action, conversations=list(items))
    async with session_factory() as s:
        return await change_for_agent(s, user.id, current, body)


async def _listed(s, user, current, paused_runs=(), **asked):
    body = AgentConversationsIn(user_id=user.id, run_id="r", **asked)
    return await list_for_agent(s, user.id, current, body, paused_runs=paused_runs)


async def test_the_list_has_titles_and_dates_never_content(session_factory, seeded_user, seeded_agent):
    current, _run = await _chat(session_factory, seeded_user, seeded_agent)
    hotels, _other = await _rows(session_factory, seeded_user, seeded_agent, "Hotels", "")
    await _rows(session_factory, seeded_user, seeded_agent, "Private", is_private=True)
    await _rows(session_factory, seeded_user, seeded_agent, "Old", is_archived=True)
    async with session_factory() as s:
        page = await _listed(s, seeded_user, current, words="", archived=False)
        assert {row.title for row in page.conversations} == {"Trip", "Hotels", "Untitled chat"}
        assert [row.title for row in page.conversations if row.current] == ["Trip"]
        assert "secret" not in page.model_dump_json()
        found = await _listed(s, seeded_user, current, words="hotel", archived=False)
        assert [row.id for row in found.conversations] == [hotels]
        archived = await _listed(s, seeded_user, current, words="", archived=True)
        assert [row.title for row in archived.conversations] == ["Old"]


async def test_the_list_is_narrowed_by_agent_dates_and_place(session_factory, seeded_user, seeded_agent):
    current, _run = await _chat(session_factory, seeded_user, seeded_agent)
    await _rows(session_factory, seeded_user, seeded_agent, "Old one", "New one", created_at=datetime(2026, 1, 10, 23, 30),
                updated_at=datetime(2026, 1, 10, 23, 30))
    await _rows(session_factory, seeded_user, seeded_agent, "Pinned", is_pinned=True, is_unread=True,
                          updated_at=_now())
    nested, = await _rows(session_factory, seeded_user, seeded_agent, "Nested", nested_parent_id=current,
                          updated_at=_now())
    async with session_factory() as s:
        # Half past eleven in the evening of the 10th in UTC is the 11th for the user.
        (await s.get(UserTable, seeded_user.id)).time_zone = "Europe/Athens"
        (await s.get(ConversationTable, nested)).agent_name = "Coder"
        await s.commit()

        async def titles(**asked):
            return {row.title for row in (await _listed(s, seeded_user, current, **asked)).conversations}

        assert await titles(agent="cod") == {"Nested"}
        assert await titles(from_date="2026-01-11", to_date="2026-01-11") == {"Old one", "New one"}
        assert await titles(to_date="2026-01-10") == set()
        assert await titles(from_date="2026-01-12") == {"Trip", "Pinned", "Nested"}
        assert await titles(to_date="2026-01-11", date_of="created", words="old") == {"Old one"}
        assert await titles(pinned=True) == {"Pinned"} == await titles(state="unread")
        assert await titles(nested=True) == {"Nested"} and "Nested" not in await titles(nested=False)
        old, = (await _listed(s, seeded_user, current, words="Old one")).conversations
        assert old.last_used_on.isoformat() == "2026-01-11"


async def test_the_list_says_which_work_and_which_wait_for_the_user(session_factory, seeded_user, seeded_agent):
    current, run = await _chat(session_factory, seeded_user, seeded_agent)
    async with session_factory() as s:
        async def titles(paused, state):
            page = await _listed(s, seeded_user, current, paused_runs=paused, state=state)
            assert all(row.state == state for row in page.conversations)
            return [row.title for row in page.conversations]

        assert await titles([], "working") == ["Trip"] and await titles([], "waiting") == []
        assert await titles([run], "waiting") == ["Trip"] and await titles([run], "working") == []


async def test_content_is_searched_only_when_the_user_allows_it(session_factory, seeded_user, seeded_agent):
    current, _run = await _chat(session_factory, seeded_user, seeded_agent)
    async with session_factory() as s:
        assert (await _listed(s, seeded_user, current, words="Plan my", archived=False)).total == 0
        s.add(UserPreferencesTable(user_id=seeded_user.id, search_past_convs=True))
        await s.commit()
        assert (await _listed(s, seeded_user, current, words="Plan my", archived=False)).total == 1


async def test_changes_keep_the_place_in_the_list_and_can_be_undone(session_factory, seeded_user, seeded_agent):
    current, _run = await _chat(session_factory, seeded_user, seeded_agent)
    a, b = await _rows(session_factory, seeded_user, seeded_agent, "A", "B")
    outcome, rows = await _change(session_factory, seeded_user, current, "rename",
                                  {"id": a, "title": "A", "new_title": " Trip to Rome "})
    assert [row.title for row in outcome.done] == ["Trip to Rome"]
    assert rows[0].updated_at == LONG_AGO and rows[0].last_message_at == LONG_AGO
    outcome, _ = await _change(session_factory, seeded_user, current, "pin", {"id": b, "title": "B"})
    assert outcome.done[0].pinned
    outcome, rows = await _change(session_factory, seeded_user, current, "archive", {"id": b, "title": "B"})
    assert outcome.done[0].archived and not outcome.done[0].pinned and rows[0].updated_at == LONG_AGO
    outcome, rows = await _change(session_factory, seeded_user, current, "unarchive", {"id": b, "title": "B"})
    assert not outcome.done[0].archived and rows[0].updated_at > LONG_AGO


async def test_what_was_not_approved_or_is_not_theirs_is_left_alone(session_factory, seeded_user, seeded_agent):
    current, _run = await _chat(session_factory, seeded_user, seeded_agent)
    a, good = await _rows(session_factory, seeded_user, seeded_agent, "A", "Good")
    async with session_factory() as s:
        other = UserTable(id="other", username="other", email="other@example.com")
        s.add(other)
        await s.commit()
    [foreign] = await _rows(session_factory, other, seeded_agent, "Foreign")
    outcome, _ = await _change(
        session_factory, seeded_user, current, "archive",
        {"id": a, "title": "Another title"}, {"id": foreign, "title": "Foreign"},
        {"id": current, "title": "Trip"}, {"id": good, "title": "Good"},
    )
    assert [row.id for row in outcome.done] == [good]
    reasons = {row.id: row.reason for row in outcome.skipped}
    assert reasons[foreign] == "not found" and "“A”" in reasons[a] and "we are in" in reasons[current]
    async with session_factory() as s:
        assert not (await s.get(ConversationTable, foreign)).is_archived


async def test_the_pin_cap_holds_and_nested_ones_are_not_pinned(
    session_factory, seeded_user, seeded_agent, monkeypatch
):
    monkeypatch.setattr(settings.conversations, "max_pinned", 1)
    current, _run = await _chat(session_factory, seeded_user, seeded_agent)
    a, b = await _rows(session_factory, seeded_user, seeded_agent, "A", "B")
    [inner] = await _rows(session_factory, seeded_user, seeded_agent, "Inner", nested_parent_id=a)
    outcome, _ = await _change(session_factory, seeded_user, current, "pin", {"id": inner, "title": "Inner"},
                               {"id": a, "title": "A"}, {"id": b, "title": "B"})
    assert [row.id for row in outcome.done] == [a]
    assert len(outcome.skipped) == 2


async def test_bringing_back_a_nested_one_brings_its_parent(session_factory, seeded_user, seeded_agent):
    current, _run = await _chat(session_factory, seeded_user, seeded_agent)
    [parent] = await _rows(session_factory, seeded_user, seeded_agent, "P", is_archived=True)
    [inner] = await _rows(session_factory, seeded_user, seeded_agent, "I", is_archived=True, nested_parent_id=parent)
    outcome, rows = await _change(session_factory, seeded_user, current, "unarchive", {"id": inner, "title": "I"})
    assert [row.id for row in outcome.done] == [inner]
    assert {row.id for row in rows if not row.is_archived} == {parent, inner}


@pytest.mark.parametrize("action,item", [
    ("rename", {"id": "a", "title": "A"}),
    ("rename", {"id": "a", "title": "A", "new_title": "  "}),
    ("archive", {"id": "a", "title": "A", "new_title": "B"}),
])
def test_only_a_rename_carries_a_new_title(action, item):
    with pytest.raises(ValidationError):
        ConversationsChangeIn(user_id="u", run_id="r", action=action, conversations=[item])


async def test_what_the_user_has_set_up_is_only_for_an_answer_in_progress(
    client, session_factory, seeded_user, seeded_agent, monkeypatch
):
    async def looked(_db, user_id):
        assert user_id == seeded_user.id
        return UserSetupOut(limit=50, agents=[{"id": "a", "name": "Writer"}])

    monkeypatch.setattr(internal_conversations, "setup_for_agent", looked)
    origin, run = await _chat(session_factory, seeded_user, seeded_agent)
    url = f"/v1/internal/conversations/{origin}/setup"
    internal = {settings.proxy.header_name: settings.proxy.internal_secret.get_secret_value()}
    found = await client.post(url, json={"user_id": seeded_user.id, "run_id": run}, headers=internal)
    assert (found.status_code, found.json()["agents"]) == (200, [{"id": "a", "name": "Writer"}])
    assert (await client.post(url, json={"user_id": "someone", "run_id": run}, headers=internal)).status_code == 404
    assert (await client.post(url, json={"user_id": seeded_user.id, "run_id": run})).status_code == 403
