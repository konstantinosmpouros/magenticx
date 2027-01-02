"""The user's schedules in the hands of the agent they talk to, over its internal endpoints.

* what it asks for becomes an ordinary schedule, in the zone it said;
* only an answer being written in an ordinary chat may ask, and only for its own user;
* a change needs the title the user approved; a refusal is one plain sentence;
* five in one answer, and never one that is already there.
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

import engine.automation.agent_schedules as agent_schedules
import engine.conversations.manage as manage
from core.database import ConversationTable, MessageTable, ScheduledTaskTable, UserTable
from core.settings import settings

NOW = datetime.now(UTC).replace(tzinfo=None, microsecond=0)
NEWS = {"title": "News", "instruction": "Find the news about AI and write a brief.",
        "when": {"cron": "0 8 * * 1-5", "timezone": "Europe/Athens"}}


@pytest.fixture(autouse=True)
def _wire(monkeypatch, seeded_agent):
    async def agent(_agent_id):
        return seeded_agent

    async def no_workflows(_db, _user_id):
        return None

    monkeypatch.setattr(manage, "get_agent_by_id", agent)
    async def platform_agents(_db):
        return [seeded_agent]

    monkeypatch.setattr(agent_schedules, "list_platform_agents", platform_agents)
    monkeypatch.setattr(agent_schedules, "workflows_for_agent", no_workflows)


@pytest.fixture
async def answer(session_factory, seeded_user, seeded_agent) -> MessageTable:
    async with session_factory() as db:
        (await db.get(UserTable, seeded_user.id)).time_zone = "Europe/Athens"
        chat = ConversationTable(user_id=seeded_user.id, agent_id=seeded_agent.id, title="Chat", is_private=False)
        db.add(chat)
        await db.flush()
        run = MessageTable(conversation_id=chat.id, sender="ai", content="", agent_id=seeded_agent.id,
                           streaming_status="running", streaming_started_at=NOW - timedelta(minutes=1))
        db.add(run)
        await db.commit()
        await db.refresh(run)
        return run


@pytest.fixture
def ask(client, answer, seeded_user):
    async def _ask(action: str, body: dict | None = None, *, expect: int = 200, internal: bool = True, **over):
        header = {settings.proxy.header_name: settings.proxy.internal_secret.get_secret_value()}
        response = await client.post(
            f"/v1/internal/conversations/{answer.conversation_id}/schedules/{action}",
            json={"user_id": seeded_user.id, "run_id": answer.id, **(body or {}), **over},
            headers=header if internal else {},
        )
        assert response.status_code == expect, response.text
        return response.json() if expect < 300 else response.json()["detail"]

    return _ask


async def _row(session_factory, schedule_id: str) -> ScheduledTaskTable | None:
    async with session_factory() as db:
        return await db.get(ScheduledTaskTable, schedule_id)


async def test_it_becomes_the_schedule_the_form_would_make(ask, session_factory, seeded_agent):
    made = await ask("create", {**NEWS, "ends_after_runs": 2}, expect=201)
    row = await _row(session_factory, made["id"])
    assert (row.prompt, row.schedule_spec, row.timezone) == (NEWS["instruction"], {"cron_expr": "0 8 * * 1-5"}, "Europe/Athens")
    assert (row.agent_id, row.approval_mode, row.target_mode, row.notify) == (seeded_agent.id, "ask_changes", "fresh", True)
    assert (made["state"], made["link"], made["ends"]) == ("active", f"/schedules/{row.id}", "after 2 runs (0 so far)")
    # Its next runs in its own zone, and no more of them than it has left.
    assert len(made["next_runs"]) == 2 and all(run.endswith(" 08:00") for run in made["next_runs"])


async def test_a_moment_is_read_in_the_zone_it_was_said_in(ask, session_factory):
    made = await ask("create", {**NEWS, "when": {"once": "2040-07-01T09:00:00", "timezone": "Europe/Athens"},
                                "ends_on": "2040-07-02"}, expect=201)
    row = await _row(session_factory, made["id"])
    assert row.schedule_spec == {"run_at": "2040-07-01T06:00:00"}
    assert row.expires_at == datetime(2040, 7, 2, 20, 59, 59)
    assert made["when"] == "once, Sunday 2040-07-01 09:00"


@pytest.mark.parametrize(("change", "said"), [
    ({"when": {"cron": "*/2 * * * *", "timezone": "Europe/Athens"}}, "every 5 minutes at most"),
    ({"when": {"every_minutes": 4}}, "at least 300"),
    ({"when": {"once": "2020-01-01T09:00:00", "timezone": "Europe/Athens"}}, "in the future"),
    ({"agent": "Nobody"}, "The agents: Test Agent."),
])
async def test_a_refusal_is_one_plain_sentence(ask, change, said):
    detail = await ask("create", {**NEWS, **change}, expect=422)
    assert isinstance(detail, str) and said in detail


@pytest.mark.parametrize("when", [
    {"cron": "0 8 * * *"}, {"cron": "0 8 * * *", "timezone": "Mars/Base"}, {},
    {"every_minutes": 60, "cron": "0 8 * * *", "timezone": "Europe/Athens"},
])
async def test_when_is_one_rule_in_a_zone_that_was_said(ask, when):
    await ask("create", {**NEWS, "when": when}, expect=422)


async def test_an_agent_is_found_by_its_name(ask, session_factory, seeded_agent):
    made = await ask("create", {**NEWS, "agent": " test  AGENT "}, expect=201)
    assert (await _row(session_factory, made["id"])).agent_id == seeded_agent.id


async def test_the_same_one_twice_is_refused_and_five_are_the_most(ask, session_factory, seeded_user):
    first = await ask("create", NEWS, expect=201)
    assert first["id"] in await ask("create", {**NEWS, "title": "Other"}, expect=409)
    async with session_factory() as db:
        # Made before this answer: it does not count.
        (await db.get(ScheduledTaskTable, first["id"])).created_at = NOW - timedelta(days=1)
        await db.commit()
    for hour in range(5):
        await ask("create", {**NEWS, "when": {"cron": f"0 {hour} * * *", "timezone": "UTC"}}, expect=201)
    assert "At most 5" in await ask("create", {**NEWS, "when": {"every_minutes": 60}}, expect=409)


async def test_a_change_needs_the_title_the_user_approved(ask, session_factory):
    made = await ask("create", {**NEWS, "ends_after_runs": 3}, expect=201)
    nine = {"cron": "0 9 * * 1-5", "timezone": "Europe/Athens"}
    assert "its title is “News”" in await ask("update", {"id": made["id"], "title": "Mail", "when": nine}, expect=409)
    assert "Nothing to change" in await ask("update", {"id": made["id"], "title": "News"}, expect=422)

    changed = await ask("update", {"id": made["id"], "title": "News", "when": nine, "no_end": True, "paused": True})
    row = await _row(session_factory, made["id"])
    assert (row.schedule_spec, row.max_runs, row.status, row.prompt) == (
        {"cron_expr": "0 9 * * 1-5"}, None, "paused", NEWS["instruction"])
    assert (changed["state"], changed["next_runs"], changed["ends"]) == ("paused", [], None)


async def test_several_are_deleted_and_a_wrong_one_is_left(ask, session_factory):
    made = await ask("create", NEWS, expect=201)
    other = await ask("create", {**NEWS, "title": "Mail", "when": {"every_minutes": 60}}, expect=201)
    out = await ask("delete", {"schedules": [
        {"id": made["id"], "title": "News"}, {"id": other["id"], "title": "News"}, {"id": "nope", "title": "x"}]})
    assert [item["id"] for item in out["done"]] == [made["id"]]
    assert [item["reason"] for item in out["skipped"]] == ["its title is “Mail”, not the one given", "not found"]
    assert await _row(session_factory, made["id"]) is None and await _row(session_factory, other["id"]) is not None


async def test_the_list_has_the_instruction_of_one_only(ask):
    made = await ask("create", NEWS, expect=201)
    everything = await ask("list")
    assert [(row["title"], row["instruction"]) for row in everything["schedules"]] == [("News", None)]
    assert (everything["workflows"], everything["more"]) == (None, 0)
    [one] = (await ask("list", {"id": made["id"]}))["schedules"]
    assert one["instruction"] == NEWS["instruction"]
    assert "no such schedule" in await ask("list", {"id": "nope"}, expect=404)


@pytest.mark.parametrize("over", [{"is_private": True}, {"is_trial": True}])
async def test_not_from_a_private_chat_or_a_trial(ask, answer, session_factory, over):
    async with session_factory() as db:
        chat = await db.get(ConversationTable, answer.conversation_id)
        for name, value in over.items():
            setattr(chat, name, value)
        await db.commit()
    for action, body in (("list", {}), ("create", NEWS), ("delete", {"schedules": [{"id": "a", "title": "b"}]})):
        await ask(action, body, expect=403)


async def test_not_from_a_schedules_run_another_user_or_outside(ask, answer, session_factory):
    await ask("list", expect=404, user_id="someone-else")
    await ask("list", expect=403, internal=False)
    made = await ask("create", NEWS, expect=201)
    async with session_factory() as db:
        (await db.get(MessageTable, answer.id)).scheduled_task_id = made["id"]
        await db.commit()
    await ask("create", {**NEWS, "title": "More"}, expect=403)
