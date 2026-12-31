"""Nested conversations: ``/btw`` opens one under the conversation it is typed in.

Pinned here: it is an ordinary, kept conversation that its parent never sees;
its agent gets the parent's branch up to where it was opened (a running answer
as far as it is), the parent's uploads and files; the sidebar lists it under
its parent; and archiving, saving and deleting the parent takes it along.
"""
from __future__ import annotations

import base64
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select, update

import engine.conversations.auto_archive as auto_archive
import engine.conversations.nested as nested
import engine.conversations.runtime_reaps as runtime_reaps
import engine.inference.start as inference_start
from core.database import ConversationTable, MessageTable, PendingRuntimeReapTable
from engine.conversations.conversations import clone_branch_to_conversation, init_attachments
from engine.conversations.inputs import list_input_files, read_input_file
from engine.conversations.search import search_workspace_data
from engine.inference.runs.run_request import plan_run_history
from engine.inference.start import start_inference_flow
from schema import AttachmentIn, InferenceStartPayload, MessageIn
from utils.validators import validate_convId_full

NOW = datetime.now(timezone.utc).replace(tzinfo=None)


@pytest.fixture()
def copied(monkeypatch, seeded_agent):
    """Starts resolve the seeded agent; what is asked to be copied is recorded."""
    calls: list[tuple] = []

    async def agent_by_id(agent_id):
        return seeded_agent if agent_id == seeded_agent.id else None

    async def files(user_id, source_id, target_id, *, branch, answers):
        calls.append(("files", source_id, target_id, branch.thread_id, answers))

    async def sources(user_id, source_id, target_id):
        calls.append(("sources", source_id, target_id))

    monkeypatch.setattr(inference_start, "get_agent_by_id", agent_by_id)
    monkeypatch.setattr(nested, "copy_conversation_files", files)
    monkeypatch.setattr(nested, "copy_conversation_sources", sources)
    return calls


@pytest.fixture()
def live(monkeypatch):
    """The events of the answers being written now, by message id."""
    runs: dict[str, list[dict]] = {}
    monkeypatch.setattr(nested.run_manager.inference_run_manager, "live_events", runs.get)
    return runs


def _upload(name: str, data: bytes) -> AttachmentIn:
    return AttachmentIn(name=name, mime="text/plain", dataB64=base64.b64encode(data).decode())


@pytest.fixture()
def parent(session_factory, seeded_user, seeded_agent):
    """Make a conversation: a question with a file, its answer, a second question and an empty answer."""

    async def make(**values) -> dict[str, str]:
        async with session_factory() as db:
            conversation = ConversationTable(
                user_id=seeded_user.id, agent_id=seeded_agent.id, agent_name=seeded_agent.name,
                **{"title": "Trip", "is_private": False, "approval_mode": "autopilot", "updated_at": NOW, **values},
            )
            db.add(conversation)
            await db.flush()
            made = {"id": conversation.id}
            above = None
            for index, (name, sender, content) in enumerate(
                [("asked", "user", "Plan Rome"), ("answered", "ai", "Three days."),
                 ("again", "user", "And food?"), ("running", "ai", "")]
            ):
                row = MessageTable(
                    conversation_id=conversation.id, parent_message_id=above, sender=sender, content=content,
                    created_at=NOW - timedelta(minutes=9 - index),
                    checkpoint_thread_id="thread-1" if sender == "ai" else None,
                )
                db.add(row)
                await db.flush()
                made[name] = above = row.id
            await init_attachments(db, conversation.id, made["asked"], [_upload("map.txt", b"the map")])
            await db.commit()
            return made

    return make


@pytest.fixture()
def btw(session_factory, seeded_user, seeded_agent, copied):
    """Open a nested conversation; returns (its id, its answer's id)."""

    async def ask(conversation_id: str, message_id: str, question: str = "What is it called?", files=()):
        async with session_factory() as db:
            started = await start_inference_flow(db=db, user=seeded_user, payload=InferenceStartPayload(
                mode="new", agentId=seeded_agent.id, title="Aside", isPrivate=False,
                message=MessageIn(sender="user", content=question, attachments=list(files)),
                nestedIn={"conversationId": conversation_id, "messageId": message_id},
            ))
        return started.detail.id, started.message.id

    return ask


async def _get(session_factory, conversation_id: str) -> ConversationTable | None:
    async with session_factory() as db:
        return await db.get(ConversationTable, conversation_id)


async def _history(session_factory, user, conversation_id: str, answer_id: str) -> tuple[str, list[tuple[str, str]]]:
    async with session_factory() as db:
        conversation = await validate_convId_full(user.id, conversation_id, db)
        run = await db.get(MessageTable, answer_id)
        plan = await plan_run_history(db, run, conversation, is_deep_agent=True)
    text = lambda content: content if isinstance(content, str) else content[0]["text"]  # noqa: E731
    return plan.payload_mode, [(entry["role"], text(entry["content"])) for entry in plan.history]


async def test_it_opens_under_its_parent_and_is_kept(parent, btw, copied, session_factory, seeded_user):
    main = await parent(allowed_tools=["execute"])
    child_id, _ = await btw(main["id"], main["answered"])
    child = await _get(session_factory, child_id)
    assert child.allowed_tools is None  # allowed for the parent's chat alone
    assert (child.nested_parent_id, child.nested_message_id) == (main["id"], main["answered"])
    assert (child.is_private, child.approval_mode, child.forked_parent_id) == (False, "autopilot", None)
    assert copied == [("files", main["id"], child_id, "thread-1", [main["answered"]]), ("sources", main["id"], child_id)]
    async with session_factory() as db:
        assert len((await validate_convId_full(seeded_user.id, main["id"], db)).messages) == 4
        assert len((await validate_convId_full(seeded_user.id, child_id, db)).messages) == 2


async def test_its_agent_knows_the_parent_up_to_there(parent, btw, live, session_factory, seeded_user):
    main = await parent()
    child_id, answer_id = await btw(main["id"], main["answered"])
    mode, history = await _history(session_factory, seeded_user, child_id, answer_id)
    assert mode == "full_seed"
    assert [role for role, _ in history] == ["user", "ai", "user", "user"]
    assert "Plan Rome" in history[0][1] and history[1][1] == "Three days."
    assert history[2][1].startswith("<side_conversation>") and history[3][1] == "What is it called?"
    # The parent's own runs know nothing of it.
    _, parents = await _history(session_factory, seeded_user, main["id"], main["running"])
    assert "What is it called?" not in str(parents)
    # Once its answer is committed, a follow-up sends only itself.
    async with session_factory() as db:
        await db.execute(update(MessageTable).where(MessageTable.id == answer_id).values(checkpoint_id="cp-1", content="Roma"))
        follow = MessageTable(conversation_id=child_id, parent_message_id=answer_id, sender="user", content="And then?")
        db.add(follow)
        await db.flush()
        thread = (await db.get(MessageTable, answer_id)).checkpoint_thread_id
        answer = MessageTable(conversation_id=child_id, parent_message_id=follow.id, sender="ai", content="",
                              checkpoint_thread_id=thread)
        db.add(answer)
        await db.commit()
        second = answer.id
    mode, history = await _history(session_factory, seeded_user, child_id, second)
    assert mode == "delta_resume" and history == [("user", "And then?")]


async def test_an_answer_still_being_written_is_given_as_far_as_it_is(parent, btw, live, session_factory, seeded_user):
    main = await parent()
    live[main["running"]] = [
        {"type": "THINKING_TEXT_MESSAGE_CONTENT", "delta": "secret thought"},
        {"type": "TEXT_MESSAGE_CONTENT", "delta": "Let me look."},
        {"type": "TOOL_CALL_START", "toolCallId": "t1", "toolCallName": "search"},
        {"type": "TOOL_CALL_ARGS", "toolCallId": "t1", "delta": '{"q":"Rome"}'},
        {"type": "TOOL_CALL_RESULT", "toolCallId": "t1", "content": "x" * 5_000},
        {"type": "CUSTOM", "name": "SUBAGENT_EVENT", "value": {}},
    ]
    child_id, answer_id = await btw(main["id"], main["running"])
    _, history = await _history(session_factory, seeded_user, child_id, answer_id)
    so_far = history[3][1]
    assert so_far.startswith("(I am still working on this answer there. So far:)\nLet me look.\n[used the tool search]")
    assert 'with {"q":"Rome"}\n→ xxx' in so_far and "secret thought" not in so_far and len(so_far) < 2_000
    # One that stopped before its first word is left out.
    live.clear()
    _, history = await _history(session_factory, seeded_user, child_id, answer_id)
    assert [role for role, _ in history] == ["user", "ai", "user", "user", "user"]


async def test_the_parents_uploads_are_readable_up_to_there(parent, btw, session_factory, seeded_user):
    main = await parent()
    async with session_factory() as db:
        await init_attachments(db, main["id"], main["again"], [_upload("later.txt", b"later")])
        await db.commit()
    child_id, answer_id = await btw(main["id"], main["answered"], files=[_upload("map.txt", b"another map")])
    async with session_factory() as db:
        files = await list_input_files(db, child_id, seeded_user.id, answer_id)
        # A new file of the same name does not hide the parent's.
        assert [entry["name"] for entry in files] == ["map.txt", "map_1.txt"]
        read = [await read_input_file(db, child_id, seeded_user.id, answer_id, entry["attachment_id"]) for entry in files]
        assert read == [b"the map", b"another map"]
        assert await list_input_files(db, child_id, "someone-else", answer_id) == []
        # The other way round nothing is shared.
        assert len(await list_input_files(db, main["id"], seeded_user.id, main["running"])) == 2


async def test_the_sidebar_lists_it_under_its_parent(client, parent, btw, session_factory, seeded_user):
    old, main = await parent(title="Old", updated_at=NOW - timedelta(days=2)), await parent(updated_at=NOW - timedelta(days=1))
    first, _ = await btw(old["id"], old["answered"], "One")
    second, _ = await btw(old["id"], old["running"], "Two")
    url = f"/v1/conversations/{seeded_user.id}"
    page = (await client.get(url)).json()
    # Used through its nested ones, so it moved to the top.
    assert [(row["id"], [child["id"] for child in row["nested"]]) for row in page["items"]] == [
        (old["id"], [first, second]), (main["id"], [])]
    assert page["total"] == 2
    assert page["items"][0]["nested"][0]["nestedParentId"] == old["id"]
    assert page["items"][0]["nested"][0]["isStreaming"] is True
    # Pinning is for the parent; the nested ones go with it.
    assert (await client.patch(f"{url}/{first}/pin")).status_code == 409
    assert (await client.patch(f"{url}/{old['id']}/pin")).status_code == 200
    pinned = (await client.get(f"{url}/pinned")).json()["items"]
    assert [child["id"] for child in pinned[0]["nested"]] == [first, second]
    # One archived on its own leaves the list and shows in the archive.
    assert (await client.patch(f"{url}/{first}/archive")).status_code == 200
    assert [child["id"] for child in (await client.get(f"{url}/pinned")).json()["items"][0]["nested"]] == [second]
    assert [row["id"] for row in (await client.get(f"{url}/archived")).json()["items"]] == [first]


async def test_it_is_out_of_sight_with_an_archived_parent(client, parent, btw, session_factory, seeded_user):
    main = await parent()
    child_id, _ = await btw(main["id"], main["answered"], "Zanzibar?")
    url = f"/v1/conversations/{seeded_user.id}"

    async def found() -> set[str]:
        async with session_factory() as db:
            hits = await search_workspace_data(db=db, current_user=seeded_user, query="Zanzibar", limit=10)
        return {hit.conversationId for hit in hits}

    assert await found() == {child_id}
    await client.patch(f"{url}/{main['id']}/archive")
    assert (await client.get(url)).json()["items"] == [] and await found() == set()
    # The archive has one row for both.
    assert [row["id"] for row in (await client.get(f"{url}/archived")).json()["items"]] == [main["id"]]
    await client.patch(f"{url}/{main['id']}/unarchive")
    assert [child["id"] for child in (await client.get(url)).json()["items"][0]["nested"]] == [child_id]
    # Taking an archived nested one out brings its parent along.
    for conversation_id in (child_id, main["id"]):
        await client.patch(f"{url}/{conversation_id}/archive")
    await client.patch(f"{url}/{child_id}/unarchive")
    assert (await _get(session_factory, main["id"])).is_archived is False


async def test_auto_archive_leaves_it_to_its_parent(parent, btw, session_factory, monkeypatch):
    monkeypatch.setattr(auto_archive, "SessionLocal", session_factory)
    main = await parent()
    child_id, _ = await btw(main["id"], main["answered"])
    long_ago = NOW - timedelta(days=90)
    async with session_factory() as db:
        await db.execute(update(ConversationTable).values(updated_at=long_ago, active_assistant_message_id=None))
        await db.commit()
    assert await auto_archive.archive_unused_chats() == 1
    assert (await _get(session_factory, main["id"])).is_archived is True
    assert (await _get(session_factory, child_id)).is_archived is False


async def test_a_private_parent_is_saved_with_it(client, parent, btw, session_factory, seeded_user):
    main = await parent(is_private=True)
    child_id, _ = await btw(main["id"], main["answered"])
    assert (await _get(session_factory, child_id)).is_private is True
    url = f"/v1/conversations/{seeded_user.id}"
    assert (await client.patch(f"{url}/{child_id}/visibility", json={"isPrivate": False})).status_code == 409
    assert (await client.patch(f"{url}/{main['id']}/visibility", json={"isPrivate": False})).status_code == 200
    assert (await _get(session_factory, child_id)).is_private is False


async def test_deleting_the_parent_deletes_it_and_its_runtime(client, parent, btw, session_factory, seeded_user, monkeypatch):
    reaped = []

    async def send(_client, row):
        reaped.append((row.conversation_id, len(row.thread_ids)))

    monkeypatch.setattr(runtime_reaps, "SessionLocal", session_factory)
    monkeypatch.setattr(runtime_reaps, "_send", send)
    main = await parent()
    child_id, _ = await btw(main["id"], main["answered"])
    other = await parent()
    assert (await client.delete(f"/v1/conversations/{seeded_user.id}/{main['id']}")).status_code == 204
    assert sorted(reaped) == sorted([(main["id"], 1), (child_id, 1)])
    async with session_factory() as db:
        assert list(await db.scalars(select(ConversationTable.id))) == [other["id"]]
        assert list(await db.scalars(select(PendingRuntimeReapTable))) == []


async def test_a_fork_of_it_stays_beside_it(parent, btw, session_factory, seeded_user):
    main = await parent()
    child_id, answer_id = await btw(main["id"], main["answered"])
    async with session_factory() as db:
        await db.execute(update(MessageTable).where(MessageTable.id == answer_id).values(
            content="Roma", streaming_status="completed"))
        await db.commit()
        source = await validate_convId_full(seeded_user.id, child_id, db)
        fork = await clone_branch_to_conversation(
            db=db, source_conv=source, branch=source.messages, forked_message_id=answer_id)
        assert (fork.nested_parent_id, fork.nested_message_id) == (main["id"], main["answered"])


async def test_where_it_cannot_be_opened(parent, btw, session_factory):
    main, other = await parent(), await parent(title="Other")
    child_id, answer_id = await btw(main["id"], main["answered"])
    for conversation_id, message_id, refused in (
        (child_id, answer_id, 409),  # one level only
        (main["id"], other["answered"], 404),
        ("not-mine", main["answered"], 404),
    ):
        with pytest.raises(HTTPException) as error:
            await btw(conversation_id, message_id)
        assert error.value.status_code == refused
    async with session_factory() as db:
        assert len(list(await db.scalars(select(ConversationTable.id)))) == 3
    with pytest.raises(ValidationError):
        InferenceStartPayload(mode="send", conversationId="c", nestedIn={"conversationId": "c", "messageId": "m"})
