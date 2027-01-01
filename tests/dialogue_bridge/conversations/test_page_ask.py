"""A message from a live page's ask bar, the bridge's half.

Pinned:

* ``MessageIn.pageAsk`` takes the contract's shape and bounds, only on a user
  message, never with a command or a canvas edit, and never the token of an
  open page;
* a send takes folder, version and title from the stored version and stores
  nothing for a page that is not in the conversation; an edit keeps its words;
* a new conversation, the plain message route and a busy conversation refuse it;
* it comes back on ``MessageOut`` (null when unreadable), rides the run context
  on a send and on its retry, and a fork keeps it;
* a share has the quote, and none of the page's markup or headings.
"""
from __future__ import annotations

import uuid
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import selectinload

import engine.inference.composer_queue as composer_queue
import engine.inference.runs.manager as run_manager
import engine.inference.runs.state as run_state
import engine.inference.start as inference_start_module
from core.database import ConversationTable, MessageTable
from engine.conversations.conversations import _message_to_share_snapshot, clone_branch_to_conversation
from engine.conversations.live_pages import manifest as manifests
from engine.conversations.live_pages.ask import page_ask_context
from engine.inference.start import start_inference_flow
from schema import InferenceStartPayload, MessageIn, MessageOut

VERSION = str(uuid.UUID(int=7))
ELEMENT = {"kind": "button", "label": "Food", "path": "main > button", "html": '<button class="chip">'}


def _ask(**changes):
    return {"versionId": VERSION, "folder": "naxos", "version": 2, "title": "Naxos", "file": "index.html",
            "section": "Category", "inView": ["Trip", "Category"], "element": dict(ELEMENT), **changes}


def _message(words="make it green", **changes) -> MessageIn:
    return MessageIn(sender="user", content=words, pageAsk=_ask(**changes))


@pytest.fixture(autouse=True)
def forget_manifests():
    manifests._manifests.clear()
    yield
    manifests._manifests.clear()


@pytest.fixture
async def chat(monkeypatch, session_factory, agents_service, seeded_user, seeded_agent):
    """An answered conversation with the page in it, and how to start a run there."""
    async def agent_by_id(agent_id):
        return seeded_agent if agent_id == seeded_agent.id else None

    for module in (inference_start_module, run_manager, composer_queue):
        monkeypatch.setattr(module, "get_agent_by_id", agent_by_id)
    async with session_factory() as db:
        conversation = ConversationTable(user_id=seeded_user.id, agent_id=seeded_agent.id,
                                         agent_name=seeded_agent.name, title="t", is_private=False)
        db.add(conversation)
        await db.flush()
        question = MessageTable(conversation_id=conversation.id, sender="user", content="a page please")
        db.add(question)
        await db.flush()
        answer = MessageTable(conversation_id=conversation.id, sender="ai", content="here", agent_id=seeded_agent.id,
                              parent_message_id=question.id, streaming_status="completed")
        db.add(answer)
        await db.commit()
        ids = conversation.id, question.id, answer.id
    path = f"/users/{seeded_user.id}/conversations/{ids[0]}/pages/{VERSION}"
    agents_service.on("GET", path, httpx.Response(200, json={
        "id": VERSION, "folder": "naxos", "version": 3, "title": "Νάξος", "created_at": "2027-01-01T10:00:00Z",
        "files": [{"path": "output/naxos/index.html", "sha256": "a" * 64, "size": 1}], "inputs": [],
    }))

    async def start(**payload):
        fields = {"agentId": seeded_agent.id, "conversationId": ids[0], **payload}
        async with session_factory() as db:
            return await start_inference_flow(db=db, user=seeded_user, payload=InferenceStartPayload(**fields))

    async def prompt_of(run_id) -> MessageTable:
        async with session_factory() as db:
            run = await db.get(MessageTable, run_id)
            return await db.get(MessageTable, run.parent_message_id, options=[selectinload(MessageTable.attachments)])

    async def finish(run_id):
        async with session_factory() as db:
            (await db.get(MessageTable, run_id)).streaming_status = "completed"
            await db.commit()

    async def count() -> int:
        async with session_factory() as db:
            return len((await db.execute(select(MessageTable.id).where(
                MessageTable.conversation_id == ids[0]))).all())

    return SimpleNamespace(id=ids[0], question=ids[1], answer=ids[2], path=path, start=start, prompt_of=prompt_of,
                           finish=finish, count=count)


@pytest.mark.parametrize("changes", [
    {"versionId": "7"}, {"versionId": VERSION.replace("-", "")}, {"version": 0}, {"title": "t" * 201},
    {"section": "a\x00b"}, {"inView": ["h"] * 7}, {"inView": ["h" * 121]}, {"later": 1},
    {"element": {**ELEMENT, "kind": "script"}}, {"element": {**ELEMENT, "value": "typed"}},
    {"element": {**ELEMENT, "html": "h" * 401}},
])
def test_an_invalid_one_is_refused(changes):
    with pytest.raises(ValidationError):
        _message(**changes)


def test_only_a_users_message_that_asks_nothing_else_has_one():
    canvas = {"path": "/conversation/output/a.md", "version": 1, "selection": "s", "instruction": "i"}
    for extra in ({"sender": "ai"}, {"command": {"name": "explain"}}, {"canvasEdit": canvas}):
        with pytest.raises(ValidationError):
            MessageIn(**{"sender": "user", "content": "x", "pageAsk": _ask(), **extra})


def test_the_token_of_an_open_page_is_never_kept():
    address = "/api/v1/pages/live/SECRET.SIG/output/naxos/a.png"
    sent = _message(section=address, inView=[address], file=address,
                    element={**ELEMENT, "label": address, "path": address, "html": f'<img src="{address}">'})
    assert "SECRET" not in sent.model_dump_json()


async def test_a_send_takes_what_the_stored_version_says(chat):
    started = await chat.start(mode="send", parentMessageId=chat.answer,
                               message=_message(folder="other", version=9, title="made up", file="none.html"))
    prompt = await chat.prompt_of(started.message.id)
    assert prompt.content == "make it green"
    assert prompt.page_ask == _ask(version=3, title="Νάξος", file=None)
    assert MessageOut.model_validate(prompt).pageAsk.model_dump() == prompt.page_ask


async def test_a_send_about_a_page_that_is_not_here_stores_nothing(chat, agents_service):
    agents_service.on("GET", chat.path, httpx.Response(404))
    with pytest.raises(HTTPException) as refused:
        await chat.start(mode="send", parentMessageId=chat.answer, message=_message())
    assert refused.value.status_code == 404 and await chat.count() == 2


async def test_an_agents_service_that_is_away_is_a_503(chat, agents_service):
    def down(request):
        raise httpx.ConnectError("down", request=request)

    agents_service.on("GET", chat.path, down)
    with pytest.raises(HTTPException) as refused:
        await chat.start(mode="edit", targetMessageId=chat.question, message=_message())
    assert refused.value.status_code == 503 and await chat.count() == 2


@pytest.mark.parametrize("here", [True, False])
async def test_an_edit_keeps_the_page_or_at_least_the_words(chat, agents_service, here):
    if not here:
        agents_service.on("GET", chat.path, httpx.Response(404))
    started = await chat.start(mode="edit", targetMessageId=chat.question, message=_message("new words"))
    prompt = await chat.prompt_of(started.message.id)
    assert prompt.content == "new words"
    assert prompt.page_ask == (_ask(version=3, title="Νάξος") if here else None)


async def test_a_retry_asks_about_the_same_thing(chat):
    sent = await chat.start(mode="send", parentMessageId=chat.answer, message=_message())
    await chat.finish(sent.message.id)
    again = await chat.start(mode="retry", targetMessageId=sent.message.id)
    context = page_ask_context(await chat.prompt_of(again.message.id))["page_ask"]
    assert context == {"version_id": VERSION, "folder": "naxos", "version": 3, "title": "Νάξος", "file": "index.html",
                       "section": "Category", "in_view": ["Trip", "Category"], "element": ELEMENT}


async def test_it_is_refused_where_there_is_no_page_or_no_run(chat, client, seeded_user):
    with pytest.raises(HTTPException) as new:
        await chat.start(mode="new", conversationId=None, title="t", message=_message())
    plain = await client.post(f"/v1/messages/{seeded_user.id}/{chat.id}", json={
        "sender": "user", "content": "x", "parentMessageId": chat.answer, "pageAsk": _ask()})
    assert (new.value.status_code, plain.status_code) == (422, 422)


async def test_a_busy_conversation_does_not_queue_it(chat, session_factory, seeded_user, seeded_agent):
    async with session_factory() as db:
        db.add(MessageTable(conversation_id=chat.id, sender="ai", content="", parent_message_id=chat.question,
                            streaming_status="running", streaming_started_at=run_state._now()))
        await db.commit()
    payload = InferenceStartPayload(mode="send", agentId=seeded_agent.id, conversationId=chat.id,
                                    parentMessageId=chat.answer, message=_message(), queue_if_busy=True)
    async with session_factory() as db:
        with pytest.raises(HTTPException) as refused:
            await composer_queue.queue_if_busy(db, seeded_user, payload)
    assert refused.value.status_code == 409


@pytest.mark.parametrize("stored", [None, {}, [], "text", {"folder": "naxos"}, _ask(version="three")])
def test_an_unreadable_stored_value_is_nothing(stored):
    row = SimpleNamespace(id="m", parent_message_id=None, content="x", sender="user", liked=None, agent_id=None,
                          agent_name=None, created_at="2027-01-01T10:00:00", updated_at="2027-01-01T10:00:00",
                          attachments=[], page_ask=stored)
    assert MessageOut.model_validate(row).pageAsk is None
    assert page_ask_context(row) == {}


async def test_a_fork_keeps_it_and_a_share_shows_only_the_quote(chat, session_factory):
    sent = await chat.start(mode="send", parentMessageId=chat.answer, message=_message())
    prompt = await chat.prompt_of(sent.message.id)
    shared = _message_to_share_snapshot(prompt)["pageAsk"]
    assert shared == {"versionId": VERSION, "folder": "naxos", "version": 3, "title": "Νάξος", "section": "Category",
                      "element": {"kind": "button", "label": "Food"}}
    prompt.page_ask = _ask(element=None)
    assert _message_to_share_snapshot(prompt)["pageAsk"]["section"] is None  # the quote is the title alone
    async with session_factory() as db:
        row = await db.get(MessageTable, prompt.id, options=[selectinload(MessageTable.attachments)])
        forked = await clone_branch_to_conversation(
            db=db, source_conv=await db.get(ConversationTable, chat.id), branch=[row], forked_message_id=row.id)
        await db.commit()
        copy = await db.scalar(select(MessageTable).where(MessageTable.conversation_id == forked.id))
    assert copy.page_ask == _ask(version=3, title="Νάξος")
