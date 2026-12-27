"""``/btw``: a question answered on the side from the branch on screen.

Pins what the answer is written from (this branch only, attachments by name,
the newest messages when it is long, a running answer's text and tools without
its thoughts), whose key it runs on, and that nothing is stored.
"""
from __future__ import annotations

import json
from types import SimpleNamespace

import httpx
from sqlalchemy import func, select

import engine.conversations.side_questions as side
from core.database import ConversationTable, MessageTable
from tests.dialogue_bridge.inference.test_provider_credentials import (  # noqa: F401 (run_env is a fixture)
    ANTHROPIC_KEY,
    OPENAI_KEY,
    _branches,
    _creds,
    run_env,
)


def _row(message_id, sender, content, *, files=(), kind=None):
    return SimpleNamespace(id=message_id, sender=sender, content=content, kind=kind,
                           attachments=[SimpleNamespace(file_name=name) for name in files])


def test_the_text_names_files_and_leaves_out_platform_rows():
    text = side.conversation_text([
        _row("1", "user", "Read this", files=["report.pdf"]), _row("2", "user", "task done", kind="task_notification"),
        _row("3", "ai", "It says\n- one"),
    ])
    assert text == "User: Read this\n(attached: report.pdf)\n\nAgent: It says\n- one"
    assert side.conversation_text([_row("1", "ai", "")]) is None


def test_the_newest_messages_are_kept_when_it_is_long(monkeypatch):
    monkeypatch.setattr(side, "CONVERSATION_MAX_CHARS", 40)
    text = side.conversation_text([_row("1", "user", "old " * 9), _row("2", "ai", "new answer"), _row("3", "user", "and now?")])
    assert text == "[earlier messages left out]\n\nAgent: new answer\n\nUser: and now?"


def test_a_running_answer_is_read_from_its_live_run(monkeypatch):
    events = [
        {"type": "THINKING_TEXT_MESSAGE_CONTENT", "delta": "secret thought"},
        {"type": "TEXT_MESSAGE_CONTENT", "delta": "Let me look."},
        {"type": "TOOL_CALL_START", "toolCallId": "t1", "toolCallName": "search"},
        {"type": "TOOL_CALL_ARGS", "toolCallId": "t1", "delta": '{"q":"Rome"}'},
        {"type": "TOOL_CALL_RESULT", "toolCallId": "t1", "content": "x" * 5_000},
        {"type": "CUSTOM", "name": "SUBAGENT_EVENT", "value": {}},
    ]
    monkeypatch.setattr(side.inference_run_manager, "live_events", lambda run_id: events if run_id == "r" else None)
    text = side.conversation_text([_row("1", "user", "Plan Rome"), _row("r", "ai", "")])
    assert text.startswith("User: Plan Rome\n\nAgent (still working, so far):\nLet me look.\n[used the tool search] with {\"q\":\"Rome\"}\n→ xxx")
    assert "secret thought" not in text and len(text) < 2_000


async def test_the_answer_comes_from_the_branch_on_the_main_model_and_is_not_stored(
        client, run_env, session_factory, seeded_user, seeded_agent):  # noqa: F811
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    await run_env.activate(uid, "anthropic", ANTHROPIC_KEY, models=["claude-opus-5"])
    run_env.slots(uid)
    seen: list[httpx.Request] = []
    run_env.agents.on("POST", "/side-questions/answer",
                      lambda r: (seen.append(r), httpx.Response(200, json={"answer": "Crete, in **May**."}))[1])
    conversation_id, _leaf_a, leaf_b = await _branches(session_factory, seeded_user, seeded_agent)
    async with session_factory() as db:
        before = await db.scalar(select(func.count()).select_from(MessageTable))
    url = f"/v1/conversations/{uid}/{conversation_id}/side-question"
    response = await client.post(url, json={"leafMessageId": leaf_b, "question": "Where to?"})
    assert response.status_code == 200, response.text
    assert response.json() == {"answer": "Crete, in **May**."}
    [call] = seen
    assert _creds(call) == {"openai": OPENAI_KEY}
    body = json.loads(call.content)
    assert body["model"] == "openai:gpt-6" and body["question"] == "Where to?"
    assert "Answer B" in body["conversation"] and "Answer A" not in body["conversation"]
    async with session_factory() as db:
        assert await db.scalar(select(func.count()).select_from(MessageTable)) == before
        assert (await db.get(ConversationTable, conversation_id)).title == "Old"
    # Not a message of it, someone else's conversation, an empty question.
    assert (await client.post(url, json={"leafMessageId": "nope", "question": "?"})).status_code == 404
    assert (await client.post(f"/v1/conversations/{uid}/not-mine/side-question",
                              json={"leafMessageId": leaf_b, "question": "?"})).status_code == 404
    assert (await client.post(url, json={"leafMessageId": leaf_b, "question": ""})).status_code == 422
    assert len(seen) == 1


async def test_a_provider_that_is_off_a_refused_key_and_a_failure(
        client, run_env, session_factory, seeded_user, seeded_agent):  # noqa: F811
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    run_env.slots(uid)
    conversation_id, leaf_a, _ = await _branches(session_factory, seeded_user, seeded_agent)
    ask = lambda: client.post(f"/v1/conversations/{uid}/{conversation_id}/side-question",  # noqa: E731
                              json={"leafMessageId": leaf_a, "question": "?"})
    for answer in (httpx.Response(204), httpx.Response(502, json={"detail": "x"}), httpx.Response(200, json={"answer": ""})):
        run_env.agents.on("POST", "/side-questions/answer", lambda r, answer=answer: answer)
        assert (await ask()).status_code == 502
    run_env.agents.on("POST", "/side-questions/answer", lambda r: httpx.Response(
        401, json={"detail": {"code": "provider_key_invalid", "provider": "openai"}}))
    refused = await ask()
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "provider_key_invalid"
    # Marked broken: the next one is refused before any call.
    assert (await ask()).status_code == 409
