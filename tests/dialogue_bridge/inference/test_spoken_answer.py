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
from engine.inference.spoken_answer import answer_text, speakable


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


async def test_the_route_speaks_the_cleaned_answer(client, seeded_user, conversation_factory, monkeypatch):
    spoken: list[str] = []

    async def fake(text, voice, **_):
        spoken.append(text)
        return b"audio", "audio/mpeg"

    monkeypatch.setattr(speech_router, "generate_read_aloud_audio", fake)
    conversation = await conversation_factory(
        title="Read aloud",
        messages=[{"sender": "ai", "type": "text", "content": "Working notes. See https://a.example/x for more."}],
    )
    response = await client.post(
        f"/v1/speech/read-aloud/{seeded_user.id}/{conversation['conversation_id']}/{conversation['message_ids'][0]}",
    )
    assert response.status_code == 200
    assert spoken == ["Working notes. See for more."]
