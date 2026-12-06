from __future__ import annotations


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


async def test_read_aloud_route_streams_audio(
    client,
    agents_service,
    internal_headers,
    monkeypatch,
):
    async def fake_generate_read_aloud_audio(req, api_key):
        assert req.text == "Read this"
        assert req.voice == "alloy"
        return b"audio-bytes"

    monkeypatch.setattr(agents_service.router_voice, "generate_read_aloud_audio", fake_generate_read_aloud_audio)

    response = await client.post(
        "/speech/read-aloud",
        headers=internal_headers,
        json={"text": "Read this", "voice": "alloy"},
    )

    assert response.status_code == 200
    assert response.content == b"audio-bytes"
    assert response.headers["content-type"].startswith("audio/")
    assert "read-aloud" in response.headers["content-disposition"]
