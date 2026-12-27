"""A question the platform asks about a conversation: the text it is answered from, and its failures."""
from __future__ import annotations

from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException

import engine.conversations.side_questions as side
from tests.dialogue_bridge.inference.test_provider_credentials import (  # noqa: F401 (run_env is a fixture)
    OPENAI_KEY,
    _branches,
    run_env,
)
from utils.validators import validate_convId_full


def _row(message_id, sender, content, *, files=(), kind=None):
    return SimpleNamespace(id=message_id, sender=sender, content=content, kind=kind,
                           attachments=[SimpleNamespace(file_name=name) for name in files])


def test_the_text_names_files_and_leaves_out_platform_rows():
    text = side.conversation_text([
        _row("1", "user", "Read this", files=["report.pdf"]), _row("2", "user", "task done", kind="task_notification"),
        _row("3", "ai", "It says\n- one"),
    ], 1_000)
    assert text == "User: Read this\n(attached: report.pdf)\n\nAgent: It says\n- one"
    assert side.conversation_text([_row("1", "ai", "")], 1_000) is None


def test_the_newest_messages_are_kept_when_it_is_long():
    text = side.conversation_text([_row("1", "user", "old " * 9), _row("2", "ai", "new answer"), _row("3", "user", "and now?")], 40)
    assert text == "[earlier messages left out]\n\nAgent: new answer\n\nUser: and now?"


async def test_a_provider_that_is_off_a_refused_key_and_a_failure(
        client, run_env, session_factory, seeded_user, seeded_agent):  # noqa: F811
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    run_env.slots(uid)
    conversation_id, _leaf_a, _leaf_b = await _branches(session_factory, seeded_user, seeded_agent)

    async def refusal() -> HTTPException:
        async with session_factory() as db:
            conversation = await validate_convId_full(uid, conversation_id, db)
            with pytest.raises(HTTPException) as error:
                await side.ask_about(db, uid, conversation, "User: hi", "?")
        return error.value

    for answer in (httpx.Response(204), httpx.Response(502, json={"detail": "x"}), httpx.Response(200, json={"answer": ""})):
        run_env.agents.on("POST", "/side-questions/answer", lambda r, answer=answer: answer)
        assert (await refusal()).status_code == 502
    run_env.agents.on("POST", "/side-questions/answer", lambda r: httpx.Response(
        401, json={"detail": {"code": "provider_key_invalid", "provider": "openai"}}))
    refused = await refusal()
    assert refused.status_code == 409 and refused.detail["code"] == "provider_key_invalid"
    # Marked broken: the next one is refused before any call.
    asked = len(run_env.agents.called("POST", "/side-questions/answer"))
    assert (await refusal()).status_code == 409
    assert len(run_env.agents.called("POST", "/side-questions/answer")) == asked
