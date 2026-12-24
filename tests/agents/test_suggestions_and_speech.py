from __future__ import annotations

import importlib
import json
from types import SimpleNamespace

import httpx

from pydantic import SecretStr


async def test_generate_conversation_suggestions_route_returns_model_output(
    client,
    agents_service,
    internal_headers,
    monkeypatch,
):
    async def fake_generate_suggestions(req, credentials):
        return agents_service.schemas.ConversationSuggestions(
            suggestions=["Review revenue", "Compare regions"]
        )

    monkeypatch.setattr(agents_service.router_generation, "generate_suggestions", fake_generate_suggestions)

    response = await client.post(
        "/suggestions/generate",
        headers=internal_headers,
        json={"user_input": [{"role": "user", "content": "Suggest next prompts"}], "model": "openai:gpt-test"},
    )

    assert response.status_code == 200
    assert response.json() == {"suggestions": ["Review revenue", "Compare regions"]}


async def test_the_realtime_reader_opens_on_the_caller_s_key_and_never_listens(
    client, agents_service, internal_headers, monkeypatch,
):
    """The browser's offer goes to OpenAI with a session that only reads: audio out, no turn detection."""
    speaker = importlib.import_module("utils.realtime_speaker")
    sent: dict = {}

    class _Client:
        def __init__(self, *_a, **_k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_exc):
            return False

        async def post(self, url, *, headers, files):
            sent.update(url=url, auth=headers["Authorization"], session=json.loads(files["session"][1]),
                        sdp=files["sdp"][1])
            return httpx.Response(201, text="v=0 answer", request=httpx.Request("POST", url))

    monkeypatch.setattr(speaker.httpx, "AsyncClient", _Client)
    response = await client.post("/voice/speaker-session", headers=internal_headers,
                                 json={"sdp": "v=0 offer", "voice": "marin"})
    assert response.status_code == 200, response.text
    assert response.json() == {"sdp": "v=0 answer", "model": "gpt-realtime-2.1-mini", "voice": "marin"}
    assert sent["auth"] == "Bearer test-openai-key" and sent["sdp"] == "v=0 offer"
    session = sent["session"]
    assert session["model"] == "gpt-realtime-2.1-mini"
    assert session["output_modalities"] == ["audio"]
    assert session["audio"]["input"]["turn_detection"] is None
    assert "word for word" in session["instructions"]


async def test_the_realtime_reader_marks_a_refused_key(client, agents_service, internal_headers, monkeypatch):
    speaker = importlib.import_module("utils.realtime_speaker")

    class _Refusing:
        def __init__(self, *_a, **_k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_exc):
            return False

        async def post(self, url, **_kwargs):
            return httpx.Response(401, text="bad key", request=httpx.Request("POST", url))

    monkeypatch.setattr(speaker.httpx, "AsyncClient", _Refusing)
    response = await client.post("/voice/speaker-session", headers=internal_headers, json={"sdp": "v=0 offer"})
    assert response.status_code == 401
