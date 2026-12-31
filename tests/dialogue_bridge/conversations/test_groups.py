"""The user's own groups in the sidebar.

Pinned here: a conversation or a workflow is in one group at most and moving it
is no activity; the sidebar's lists stay disjoint, with a pin over a group; an
old conversation is listed with its group whatever its age; deleting a group
deletes nothing in it, or the conversations it shows when its user says so; groups, conversations and workflows of somebody else are
a 404; and a client that knows no groups still gets every conversation.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from sqlalchemy import select, update

import engine.conversations.auto_archive as auto_archive
import engine.conversations.runtime_reaps as runtime_reaps
from core.auth.session import require_csrf_protection
from core.database import (
    ConversationGroupTable,
    ConversationGroupWorkflowTable,
    ConversationTable,
    MessageTable,
    PendingRuntimeReapTable,
    UserTable,
)
from core.settings import settings
from engine.inference.channel import conversation_channel, rows_key

NOW = datetime.now(timezone.utc).replace(tzinfo=None)
WORKFLOW = "wf-1"


@pytest.fixture()
def api(client, seeded_user):
    """The groups' routes as the signed-in user, each answered with its status and body."""
    base = f"/v1/conversation-groups/{seeded_user.id}"

    async def call(method: str, path: str = "", body=None):
        response = await client.request(method, base + path, json=body)
        return response.status_code, (response.json() if response.content else None)

    return call


@pytest.fixture()
def chat(session_factory, seeded_user, seeded_agent):
    """Make a conversation last used some days ago; returns its id."""

    async def make(title: str, *, days: int = 1, user_id: str | None = None, **values) -> str:
        used = NOW - timedelta(days=days)
        async with session_factory() as db:
            row = ConversationTable(**{
                "user_id": user_id or seeded_user.id, "agent_id": seeded_agent.id, "agent_name": seeded_agent.name,
                "title": title, "is_private": False, "updated_at": used, "last_message_at": used, **values,
            })
            db.add(row)
            await db.commit()
            return row.id

    return make


@pytest.fixture()
async def stranger(session_factory):
    """Somebody else, with a group and a workflow in it."""
    async with session_factory() as db:
        user = UserTable(username="somebody-else", oidc_subject="oid-else", is_active=True)
        db.add(user)
        await db.flush()
        group = ConversationGroupTable(user_id=user.id, name="Theirs")
        db.add(group)
        await db.flush()
        db.add(ConversationGroupWorkflowTable(workflow_id="wf-theirs", user_id=user.id, group_id=group.id))
        await db.commit()
        return {"id": user.id, "group": group.id}


async def _new(api, name: str) -> str:
    status, body = await api("POST", body={"name": name})
    assert status == 201, body
    return body["id"]


async def _names(api) -> list[str]:
    return [group["name"] for group in (await api("GET"))[1]]


async def _lists(client, user_id: str) -> dict[str, list[str]]:
    """The titles in each of the sidebar's lists."""
    urls = {
        "pinned": f"/v1/conversations/{user_id}/pinned",
        "grouped": f"/v1/conversation-groups/{user_id}/conversations",
        "recent": f"/v1/conversations/{user_id}?ungrouped=true",
        "old client": f"/v1/conversations/{user_id}",
    }
    return {name: [row["title"] for row in (await client.get(url)).json()["items"]] for name, url in urls.items()}


async def test_a_new_group_goes_on_top_and_the_order_is_the_users(api):
    trips, work = await _new(api, "  Trips "), await _new(api, "Work")
    assert await _names(api) == ["Work", "Trips"]

    status, body = await api("PUT", "/order", {"groupIds": [trips, work]})
    assert status == 200 and [group["name"] for group in body] == ["Trips", "Work"]

    # Another device made one and deleted one meanwhile: neither spoils the order.
    await _new(api, "Thesis")
    await api("PUT", "/order", {"groupIds": [work, "gone", trips]})
    assert await _names(api) == ["Thesis", "Work", "Trips"]


async def test_names_and_the_number_of_groups_are_bounded(api, monkeypatch):
    monkeypatch.setattr(settings.conversations, "max_groups", 1)
    for name in ("", "   ", "x" * 61):
        assert (await api("POST", body={"name": name}))[0] == 422
    group = await _new(api, "x" * 60)
    status, body = await api("POST", body={"name": "One more"})
    assert status == 409 and "up to 1" in body["detail"]

    status, body = await api("PATCH", f"/{group}", {"name": "Short"})
    assert status == 200 and [one["name"] for one in body] == ["Short"]


async def test_a_conversation_is_in_one_group_and_in_one_list(api, client, chat, seeded_user, session_factory):
    old, other = await chat("Old", days=300), await chat("Other")
    await chat("Archived", is_archived=True)
    work, trips = await _new(api, "Work"), await _new(api, "Trips")

    status, body = await api("PUT", f"/conversations/{old}", {"groupId": work})
    assert status == 200 and body["groupId"] == work
    assert (await api("PUT", f"/conversations/{old}", {"groupId": trips}))[1]["groupId"] == trips
    assert await _lists(client, seeded_user.id) == {
        "pinned": [], "grouped": ["Old"], "recent": ["Other"], "old client": ["Other", "Old"],
    }
    # Moving it is not using it.
    async with session_factory() as db:
        row = await db.get(ConversationTable, old)
        assert row.updated_at == row.last_message_at == NOW - timedelta(days=300)

    assert (await api("PUT", f"/conversations/{old}", {"groupId": None}))[1]["groupId"] is None
    assert (await _lists(client, seeded_user.id))["recent"] == ["Other", "Old"]
    assert (await api("PUT", f"/conversations/{other}", {}))[0] == 422


async def test_a_pin_wins_over_the_group_and_gives_it_back(api, client, chat, seeded_user):
    one = await chat("One")
    await api("PUT", f"/conversations/{one}", {"groupId": await _new(api, "Work")})

    pinned = (await client.patch(f"/v1/conversations/{seeded_user.id}/{one}/pin")).json()
    assert pinned["groupId"] is not None
    lists = await _lists(client, seeded_user.id)
    assert (lists["pinned"], lists["grouped"], lists["recent"]) == (["One"], [], [])

    await client.patch(f"/v1/conversations/{seeded_user.id}/{one}/unpin")
    lists = await _lists(client, seeded_user.id)
    assert (lists["pinned"], lists["grouped"], lists["recent"]) == ([], ["One"], [])


async def test_an_archived_one_leaves_the_list_and_returns_to_its_group(
    api, client, chat, seeded_user, session_factory, monkeypatch
):
    """By hand and by the daily pass alike: a group does not keep an unused chat in the list."""
    monkeypatch.setattr(auto_archive, "SessionLocal", session_factory)
    by_hand, unused = await chat("By hand"), await chat("Unused", days=40)
    work = await _new(api, "Work")
    for one in (by_hand, unused):
        await api("PUT", f"/conversations/{one}", {"groupId": work})

    await client.patch(f"/v1/conversations/{seeded_user.id}/{by_hand}/archive")
    assert await auto_archive.archive_unused_chats() == 1
    assert (await _lists(client, seeded_user.id))["grouped"] == []
    assert (await api("PUT", f"/conversations/{unused}", {"groupId": work}))[0] == 409

    for one in (by_hand, unused):
        assert (await client.patch(f"/v1/conversations/{seeded_user.id}/{one}/unarchive")).json()["groupId"] == work
    assert sorted((await _lists(client, seeded_user.id))["grouped"]) == ["By hand", "Unused"]


async def test_nested_conversations_follow_their_parent(api, client, chat, seeded_user):
    parent = await chat("Parent")
    nested = await chat("Nested", nested_parent_id=parent)
    work = await _new(api, "Work")

    assert (await api("PUT", f"/conversations/{nested}", {"groupId": work}))[0] == 409
    await api("PUT", f"/conversations/{parent}", {"groupId": work})

    [row] = (await api("GET", "/conversations"))[1]["items"]
    assert (row["title"], [one["title"] for one in row["nested"]]) == ("Parent", ["Nested"])


async def test_a_private_conversation_goes_in_no_group(api, chat):
    private = await chat("Private", is_private=True)
    assert (await api("PUT", f"/conversations/{private}", {"groupId": await _new(api, "Work")}))[0] == 409


async def test_deleting_a_group_deletes_nothing_in_it(
    api, client, chat, seeded_user, session_factory, agents_service
):
    agents_service.on("GET", f"/workflows/{seeded_user.id}/{WORKFLOW}", httpx.Response(200, json=_workflow()))
    shown, archived = await chat("Shown", days=9), await chat("Archived")
    work, trips = await _new(api, "Work"), await _new(api, "Trips")
    for one in (shown, archived):
        await api("PUT", f"/conversations/{one}", {"groupId": work})
    await client.patch(f"/v1/conversations/{seeded_user.id}/{archived}/archive")
    await api("PUT", f"/workflows/{WORKFLOW}", {"groupId": work})

    assert (await api("DELETE", f"/{work}"))[0] == 204
    assert [(group["id"], group["workflowIds"]) for group in (await api("GET"))[1]] == [(trips, [])]
    assert (await _lists(client, seeded_user.id))["recent"] == ["Shown"]
    async with session_factory() as db:
        rows = {row.id: row for row in (await db.execute(select(ConversationTable))).scalars()}
        assert {row.group_id for row in rows.values()} == {None}
        assert rows[shown].updated_at == NOW - timedelta(days=9)
    assert (await api("DELETE", f"/{work}"))[0] == 404


async def test_deleting_a_group_with_its_conversations(
    api, chat, seeded_user, session_factory, agents_service, monkeypatch
):
    """Those it shows go, with the ones nested under them and their agents-service state;
    a pinned one, an archived one and a workflow stay."""
    monkeypatch.setattr(runtime_reaps, "SessionLocal", session_factory)
    agents_service.on("GET", f"/workflows/{seeded_user.id}/{WORKFLOW}", httpx.Response(200, json=_workflow()))
    work, trips = await _new(api, "Work"), await _new(api, "Trips")
    # More than one drain of the reaps takes.
    shown = [await chat(f"Shown {n}", group_id=work) for n in range(runtime_reaps.DRAIN_BATCH + 1)]
    nested = await chat("Nested", nested_parent_id=shown[0])
    kept = {
        await chat("Pinned", group_id=work, is_pinned=True),
        await chat("Archived", group_id=work, is_archived=True),
        await chat("Elsewhere", group_id=trips),
        await chat("Free"),
    }
    await api("PUT", f"/workflows/{WORKFLOW}", {"groupId": work})
    agents_service.on("POST", "/tasks/cancel-scope", httpx.Response(200, json={}))
    for one in (*shown, nested):
        agents_service.on("POST", f"/users/{seeded_user.id}/conversations/{one}/reap", httpx.Response(204))
        agents_service.on("DELETE", f"/users/{seeded_user.id}/conversations/{one}/sources", httpx.Response(204))

    assert (await api("DELETE", f"/{work}?withConversations=true"))[0] == 204
    assert [(group["id"], group["workflowIds"]) for group in (await api("GET"))[1]] == [(trips, [])]
    async with session_factory() as db:
        assert set(await db.scalars(select(ConversationTable.id))) == kept
        assert not list(await db.scalars(select(PendingRuntimeReapTable)))
    entries = await conversation_channel._client.xrange(rows_key(seeded_user.id))
    frames = [json.loads(fields["payload"]) for _, fields in entries]
    removed = {frame["conversation_id"] for frame in frames if frame["type"] == "conversation_removed"}
    assert removed == set(shown)


async def test_a_group_with_a_working_conversation_is_not_deleted_with_them(api, chat, session_factory):
    work = await _new(api, "Work")
    parent = await chat("Parent", group_id=work)
    nested = await chat("Nested", nested_parent_id=parent)
    async with session_factory() as db:
        db.add(MessageTable(conversation_id=nested, sender="ai", content="", streaming_status="running"))
        await db.commit()
    assert (await api("DELETE", f"/{work}?withConversations=true"))[0] == 409
    assert await _names(api) == ["Work"]
    async with session_factory() as db:
        assert set(await db.scalars(select(ConversationTable.id))) == {parent, nested}


async def test_a_workflow_is_in_one_group_until_it_is_deleted(api, client, seeded_user, agents_service):
    agents_service.on("GET", f"/workflows/{seeded_user.id}/{WORKFLOW}", httpx.Response(200, json=_workflow()))
    agents_service.on("DELETE", f"/workflows/{seeded_user.id}/{WORKFLOW}", httpx.Response(204))
    work, trips = await _new(api, "Work"), await _new(api, "Trips")

    async def places() -> dict[str, list[str]]:
        return {group["name"]: group["workflowIds"] for group in (await api("GET"))[1]}

    for group, expected in ((work, {"Work": [WORKFLOW], "Trips": []}), (trips, {"Work": [], "Trips": [WORKFLOW]}),
                            (None, {"Work": [], "Trips": []}), (work, {"Work": [WORKFLOW], "Trips": []})):
        assert (await api("PUT", f"/workflows/{WORKFLOW}", {"groupId": group}))[0] == 204
        assert await places() == expected

    assert (await client.delete(f"/v1/workflows/{seeded_user.id}/{WORKFLOW}")).status_code == 204
    assert await places() == {"Work": [], "Trips": []}


async def test_nothing_of_somebody_else_can_be_read_or_changed(
    api, chat, stranger, seeded_user, session_factory, agents_service
):
    agents_service.on("GET", f"/workflows/{seeded_user.id}/wf-theirs", httpx.Response(404, json={"detail": "Unknown"}))
    mine, theirs = await chat("Mine"), await chat("Theirs", user_id=stranger["id"], group_id=stranger["group"])
    work = await _new(api, "Work")

    assert (await api("PATCH", f"/{stranger['group']}", {"name": "Mine now"}))[0] == 404
    assert (await api("DELETE", f"/{stranger['group']}"))[0] == 404
    assert (await api("PUT", f"/conversations/{mine}", {"groupId": stranger["group"]}))[0] == 404
    assert (await api("PUT", f"/conversations/{theirs}", {"groupId": work}))[0] == 404
    assert (await api("PUT", "/workflows/wf-theirs", {"groupId": work}))[0] == 404
    assert (await api("PUT", "/workflows/wf-theirs", {"groupId": None}))[0] == 204  # nothing of mine to take out
    await api("PUT", "/order", {"groupIds": [stranger["group"], work]})

    assert await _names(api) == ["Work"]
    assert (await api("GET", "/conversations"))[1]["items"] == []
    async with session_factory() as db:
        group = await db.get(ConversationGroupTable, stranger["group"])
        assert (group.name, group.position) == ("Theirs", 0)
        assert (await db.get(ConversationGroupWorkflowTable, "wf-theirs")).group_id == stranger["group"]
        assert (await db.get(ConversationTable, theirs)).group_id == stranger["group"]
        assert (await db.get(ConversationTable, mine)).group_id is None


async def test_every_change_needs_csrf(app, api, chat):
    group, one = await _new(api, "Work"), await chat("One")
    del app.dependency_overrides[require_csrf_protection]
    for method, path, body in (
        ("POST", "", {"name": "x"}), ("PATCH", f"/{group}", {"name": "x"}), ("DELETE", f"/{group}", None),
        ("PUT", "/order", {"groupIds": [group]}), ("PUT", f"/conversations/{one}", {"groupId": group}),
        ("PUT", f"/workflows/{WORKFLOW}", {"groupId": None}),
    ):
        assert (await api(method, path, body))[0] in (401, 403), path
    assert await _names(api) == ["Work"]


async def test_the_other_screens_are_told(api, chat, seeded_user):
    """On the stream their list follows: a moved conversation as its row, the groups whole."""
    one, work = await chat("One"), await _new(api, "Work")
    await api("PUT", f"/conversations/{one}", {"groupId": work})
    await api("DELETE", f"/{work}")

    entries = await conversation_channel._client.xrange(rows_key(seeded_user.id))
    made, moved, deleted = [json.loads(fields["payload"]) for _, fields in entries]
    assert (made["type"], [group["name"] for group in made["groups"]]) == ("conversation_groups", ["Work"])
    assert (moved["type"], moved["conversation"]["groupId"]) == ("conversation", work)
    assert (deleted["type"], deleted["groups"]) == ("conversation_groups", [])


async def test_a_fork_starts_in_no_group(api, client, conversation_factory, seeded_user, session_factory):
    made = await conversation_factory(title="One", messages=[{"sender": "ai", "content": "Hello"}])
    one, work = made["conversation_id"], await _new(api, "Work")
    await api("PUT", f"/conversations/{one}", {"groupId": work})
    async with session_factory() as db:
        await db.execute(update(ConversationTable).values(is_trial=False))
        await db.commit()
    forked = await client.post(
        f"/v1/conversations/{seeded_user.id}/{one}/fork", json={"messageId": made["message_ids"][0]}
    )
    assert forked.status_code == 201 and forked.json()["groupId"] is None


def _workflow() -> dict:
    """One workflow as the agents service answers it."""
    return {
        "id": WORKFLOW, "name": "Flow", "description": "", "spec": None, "draft": None, "draft_rev": 0,
        "latest_version_no": 0, "live_version_no": None, "unpublished_changes": False, "origin": "user",
        "status": "active", "source_conversation_id": None, "notify": {"mode": "never", "email": False},
        "created_at": "2026-12-01T10:00:00", "updated_at": "2026-12-02T10:00:00",
    }
