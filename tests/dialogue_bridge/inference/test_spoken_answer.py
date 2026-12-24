"""Read aloud says the answer the chat shows — not the agent's working notes,
and never an address.

The chat folds everything up to the agent's last step (a thought, a tool call)
into its "Worked for …" row and shows the text after it as the answer
(agentic_ui ``splitWorkedBlocks``). Read aloud speaks exactly that text, with
links read as their text, images as their description, and URLs, citation
markers and Markdown marks left out.
"""
from __future__ import annotations

import router.inference.speech as speech_router
from engine.inference.spoken_answer import answer_text, capped, speakable


def _text(delta, **extra):
    return {"type": "TEXT_MESSAGE_CHUNK", "delta": delta, **extra}


EVENTS = [
    {"type": "THINKING_START"},
    _text("I'll try Tavily's image search. "),
    {"type": "TOOL_CALL_START", "toolCallId": "t1"},
    {"type": "TOOL_CALL_END", "toolCallId": "t1"},
    _text("The first search was off. Trying a narrower one."),
    {"type": "THINKING_TEXT_MESSAGE_START"},
    {"type": "TOOL_CALL_START", "toolCallId": "t2"},
    _text("Here is the diagram. "),
    _text("It is a generic Docker one."),
    _text(" (a sub-agent's words)", namespace="sub:1"),
]


def test_only_the_text_after_the_last_step_is_the_answer():
    assert answer_text(EVENTS, "everything") == "Here is the diagram. It is a generic Docker one."


def test_a_plain_reply_is_all_its_text_and_old_rows_fall_back_to_content():
    assert answer_text([_text("Hi "), _text("there.")], "x") == "Hi there."
    assert answer_text(None, "stored content") == "stored content"
    assert answer_text([{"type": "TOOL_CALL_START"}], "stored content") == "stored content"


def test_no_address_is_ever_read_out():
    said = speakable(
        "Tavily found [the gateway docs](https://docs.docker.com/mcp) [src:ab12cd].\n\n"
        "![Docker MCP Gateway architecture diagram](https://www.docker.com/a/fig.png)\n\n"
        "More at https://www.docker.com/blog and <https://x.example/y>. **Bold** and `code`."
    )
    assert "http" not in said and "www." not in said and "src:" not in said
    assert "the gateway docs" in said
    assert "Docker MCP Gateway architecture diagram" in said
    assert "Bold and code." in said


def test_what_is_made_for_the_eye_is_passed_over():
    said = speakable(
        "## The plan 🚀\n\n- **First** the *setup* of my_file_name\n- [x] Done[^1]\n\n"
        "```mermaid\ngraph TD; A-->B\n```\n\nThen this:\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n---\n\n"
        "  ~~~python\nprint('```')\n  ~~~\nWhere $$E=mc^2$$ costs $5.<br>\n$$\n\\frac{a}{b}\n$$\nThe end."
    )
    assert said == (
        "The plan\n\nFirst the setup of my_file_name\nDone\n\nThen this:\n\nWhere E=mc^2 costs $5.\n\nThe end."
    )


def test_a_block_that_never_closes_and_an_answer_of_only_code():
    assert speakable("Look:\n```python\nx = 1") == "Look:"
    assert speakable("```\nx = 1\n```") == ""
    assert speakable("```npm i``` installs it") == "npm i installs it"


def test_a_very_long_answer_ends_at_a_sentence_and_says_where_the_rest_is():
    assert capped("Short.", 500) == "Short."
    said = capped("One sentence here. " * 100, 500)
    assert said.endswith("One sentence here.\nThe rest of the answer is in the chat.")
    assert len(said) < 560
    assert "συζήτηση" in capped("Μία πρόταση εδώ. " * 100, 500)


async def test_the_route_streams_the_cleaned_answer(client, seeded_user, conversation_factory, monkeypatch):
    spoken: list[str] = []

    async def sound():
        yield b"\x00\x01"
        yield b"\x02\x03"

    async def fake(text, voice, *, user_id):
        spoken.append(text)
        return sound()

    monkeypatch.setattr(speech_router, "open_speech", fake)
    conversation = await conversation_factory(
        title="Read aloud",
        messages=[{"sender": "ai", "type": "text", "content": "Working notes. See https://a.example/x for more."}],
    )
    response = await client.post(
        f"/v1/speech/read-aloud/{seeded_user.id}/{conversation['conversation_id']}/{conversation['message_ids'][0]}",
    )
    assert response.status_code == 200
    assert response.content == b"\x00\x01\x02\x03"
    assert response.headers["content-type"].startswith("audio/pcm")
    assert response.headers["x-accel-buffering"] == "no"
    assert spoken == ["Working notes. See for more."]


async def test_an_answer_with_nothing_to_say_is_refused_before_anything_is_paid(client, seeded_user, conversation_factory):
    conversation = await conversation_factory(
        title="Only code", messages=[{"sender": "ai", "type": "text", "content": "```\nx = 1\n```"}],
    )
    response = await client.post(
        f"/v1/speech/read-aloud/{seeded_user.id}/{conversation['conversation_id']}/{conversation['message_ids'][0]}",
    )
    assert response.status_code == 400
