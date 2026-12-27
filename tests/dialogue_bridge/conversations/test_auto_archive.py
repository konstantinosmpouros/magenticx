"""Auto-archive, and the counts and filters of the Archived chats and Shared links pages."""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select, update
from sqlalchemy.exc import OperationalError

import engine.conversations.auto_archive as auto_archive
from core.database import (
    ConversationShareTable,
    ConversationTable,
    ScheduledTaskTable,
    UserPreferencesTable,
)

NOW = datetime.now(timezone.utc).replace(tzinfo=None)


@pytest.fixture()
def chat(conversation_factory, session_factory, monkeypatch):
    """Make a chat last used some days ago, with other columns as given; returns its id."""
    monkeypatch.setattr(auto_archive, "SessionLocal", session_factory)

    async def make(title: str = "Chat", *, days: int = 40, **values) -> str:
        made = await conversation_factory(title=title)
        used = NOW - timedelta(days=days)
        async with session_factory() as db:
            await db.execute(
                update(ConversationTable)
                .where(ConversationTable.id == made["conversation_id"])
                .values(**{"updated_at": used, "last_message_at": used, "is_trial": False, "is_pinned": False, **values})
            )
            await db.commit()
        return made["conversation_id"]

    return make


async def _archived(session_factory) -> set[str]:
    async with session_factory() as db:
        return set((await db.execute(
            select(ConversationTable.id).where(ConversationTable.is_archived.is_(True))
        )).scalars())


def _url(user) -> str:
    return f"/v1/preferences/{user.id}/auto-archive"


async def test_it_starts_at_one_month_and_keeps_what_the_user_chose(client, session_factory, seeded_user):
    assert (await client.get(_url(seeded_user))).json() == {"autoArchiveMonths": 1}
    for months in (6, 0):
        response = await client.put(_url(seeded_user), json={"autoArchiveMonths": months})
        assert response.status_code == 200, response.text
        assert (await client.get(_url(seeded_user))).json() == {"autoArchiveMonths": months}
    # The settings page saves its whole document; this choice is not in it.
    await client.put(f"/v1/preferences/{seeded_user.id}", json={"useMemory": False})
    assert (await client.get(_url(seeded_user))).json() == {"autoArchiveMonths": 0}
    for body in ({"autoArchiveMonths": 2}, {}, {"autoArchiveMonths": 1, "other": 1}):
        assert (await client.put(_url(seeded_user), json=body)).status_code == 422


async def test_a_pass_archives_only_unused_chats(chat, session_factory, seeded_user, seeded_agent):
    old = await chat()
    await chat(days=20)
    await chat(is_pinned=True)
    await chat(is_private=True)
    await chat(is_private=True, is_trial=True)
    await chat(queued_messages=[{"id": "q", "content": "next"}])
    scheduled = await chat()
    async with session_factory() as db:
        db.add(ScheduledTaskTable(
            user_id=seeded_user.id, agent_id=seeded_agent.id, conversation_id=scheduled, prompt="Go",
            schedule_kind="cron", target_mode="bound", status="active",
        ))
        await db.commit()

    assert await auto_archive.archive_unused_chats() == 1
    assert await _archived(session_factory) == {old}
    async with session_factory() as db:
        row = await db.get(ConversationTable, old)
    assert row.archived_at is not None
    assert row.updated_at == row.last_message_at == NOW - timedelta(days=40)
    assert await auto_archive.archive_unused_chats() == 0


async def test_an_answer_that_is_running_keeps_its_chat(chat, conversation_factory, session_factory):
    running = await conversation_factory(title="Other", messages=[{"sender": "ai", "content": "…"}])
    await chat(active_assistant_message_id=running["message_ids"][0])
    assert await auto_archive.archive_unused_chats() == 0


@pytest.mark.parametrize(("months", "archived"), [(0, []), (1, [40, 100, 200]), (3, [100, 200]), (6, [200])])
async def test_the_choice_decides_how_long(chat, session_factory, seeded_user, months, archived):
    async with session_factory() as db:
        db.add(UserPreferencesTable(user_id=seeded_user.id, auto_archive_months=months))
        await db.commit()
    made = {days: await chat(days=days) for days in (40, 100, 200)}
    await auto_archive.archive_unused_chats()
    assert await _archived(session_factory) == {made[days] for days in archived}


async def test_a_chat_taken_back_is_not_archived_the_next_day(chat, client, session_factory, seeded_user):
    chat_id = await chat()
    await auto_archive.archive_unused_chats()
    assert (await client.patch(f"/v1/conversations/{seeded_user.id}/{chat_id}/unarchive")).status_code == 200
    assert await auto_archive.archive_unused_chats() == 0


async def test_the_loop_lives_through_a_failed_pass_and_stops(monkeypatch):
    passes = []

    async def failing():
        passes.append(1)
        raise OperationalError("select 1", {}, Exception("down"))

    monkeypatch.setattr(auto_archive, "archive_unused_chats", failing)
    monkeypatch.setattr(auto_archive, "_RETRY_SECONDS", 0.01)
    stop = asyncio.Event()
    loop = asyncio.create_task(auto_archive.run_auto_archive(stop))
    async with asyncio.timeout(5):
        while len(passes) < 2:
            await asyncio.sleep(0.01)
        stop.set()
        await loop


async def test_archived_chats_are_counted_and_listed_by_month(chat, client, seeded_user):
    base = f"/v1/conversations/{seeded_user.id}/archived"
    december = await chat("Trip to Rome", is_archived=True, archived_at=datetime(2025, 12, 31, 23, 59))
    january = await chat("100% done", is_archived=True, archived_at=datetime(2026, 1, 1))
    await chat("Not archived")
    await chat("Private", is_archived=True, is_private=True, archived_at=datetime(2026, 1, 2))

    assert (await client.get(f"{base}/months")).json() == {
        "total": 2, "months": [{"month": "2026-01", "count": 1}, {"month": "2025-12", "count": 1}],
    }

    async def ids(**params):
        response = await client.get(base, params=params)
        assert response.status_code == 200, response.text
        return [row["id"] for row in response.json()["items"]]

    assert await ids() == [january, december]
    assert await ids(month="2025-12") == [december]
    assert await ids(month="2026-01") == [january]
    assert await ids(q="rome") == [december]
    assert await ids(q="%") == [january]
    assert (await client.get(f"{base}/months", params={"q": "ROME"})).json()["total"] == 1
    for bad in ("2026-13", "0000-01", "x"):
        assert (await client.get(base, params={"month": bad})).status_code == 422


async def test_links_are_split_into_active_and_ended_by_month(chat, client, session_factory, seeded_user):
    chat_id = await chat()
    made = {
        "open": {"created_at": datetime(2026, 1, 5)},
        "later": {"created_at": datetime(2025, 12, 5), "expires_at": NOW + timedelta(days=5)},
        "expired": {"created_at": datetime(2025, 12, 6), "expires_at": NOW - timedelta(days=5)},
        "revoked": {"created_at": datetime(2025, 12, 7), "is_active": False, "revoked_at": NOW},
    }
    async with session_factory() as db:
        for name, values in made.items():
            db.add(ConversationShareTable(
                token=name, title=f"Link {name}", conversation_id=chat_id, owner_user_id=seeded_user.id,
                snapshot_json={}, **{"is_active": True, **values},
            ))
        await db.commit()
    base = f"/v1/conversations/{seeded_user.id}/shares"

    async def tokens(**params):
        response = await client.get(base, params=params)
        assert response.status_code == 200, response.text
        return [row["token"] for row in response.json()]

    assert (await client.get(f"{base}/months")).json() == {
        "activeTotal": 2, "endedTotal": 2,
        "active": [{"month": "2026-01", "count": 1}, {"month": "2025-12", "count": 1}],
        "ended": [{"month": "2025-12", "count": 2}],
    }
    assert await tokens() == ["open", "revoked", "expired", "later"]
    assert await tokens(state="active", month="2025-12") == ["later"]
    assert await tokens(state="ended") == ["revoked", "expired"]
    assert await tokens(q="link OPEN") == ["open"]
    assert (await client.get(base, params={"state": "other"})).status_code == 422
