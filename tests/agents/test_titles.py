from __future__ import annotations


async def test_generate_conversation_title_route_returns_model_output(
    client,
    agents_service,
    internal_headers,
    monkeypatch,
):
    async def fake_generate_title(req, credentials):
        return agents_service.schemas.ConversationTitle(
            titles=["Quarterly sales review", "Sales by region", "Revenue trend analysis"]
        )

    monkeypatch.setattr(agents_service.router_generation, "generate_title", fake_generate_title)

    response = await client.post(
        "/titles/generate",
        headers=internal_headers,
        json={"user_input": [{"role": "user", "content": "Summarize sales"}], "model": "openai:gpt-test"},
    )

    assert response.status_code == 200
    assert response.json() == {
        "titles": ["Quarterly sales review", "Sales by region", "Revenue trend analysis"]
    }
