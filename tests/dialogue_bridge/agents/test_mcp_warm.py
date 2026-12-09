"""Opening a user's MCP sessions ahead of their next run (``POST /v1/inference/runs/{uid}/warm``).

The route builds the user's own access bundle and hands it to the agents
service off the request; a user with no servers has nothing to warm.
"""
from __future__ import annotations

import asyncio
from types import SimpleNamespace

from engine.agents import mcp_warm


async def test_warming_hands_the_user_s_bundle_to_the_agents_service(client, seeded_user, monkeypatch):
    posted: list[dict] = []

    async def fake_bundle(_db, user_id):
        assert user_id == seeded_user.id
        return SimpleNamespace(servers=[object()], wire=lambda: {"servers": ["s"]})

    async def fake_post(body, _request_id):
        posted.append(body)

    monkeypatch.setattr(mcp_warm, "build_bundle", fake_bundle)
    monkeypatch.setattr(mcp_warm, "_post_warm", fake_post)
    response = await client.post(f"/v1/inference/runs/{seeded_user.id}/warm")
    assert response.status_code == 202
    assert response.json() == {"warming": True}
    await asyncio.gather(*list(mcp_warm._warming))
    assert posted == [{"user_id": seeded_user.id, "mcp_access": {"servers": ["s"]}}]


async def test_no_mcp_servers_means_nothing_to_warm(client, seeded_user, monkeypatch):
    async def no_bundle(_db, _user_id):
        return None

    monkeypatch.setattr(mcp_warm, "build_bundle", no_bundle)
    response = await client.post(f"/v1/inference/runs/{seeded_user.id}/warm")
    assert response.status_code == 202
    assert response.json() == {"warming": False}


async def test_a_failed_warm_up_is_only_logged(monkeypatch):
    class _Refusing:
        def __init__(self, *_a, **_k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_exc):
            return False

        async def post(self, *_a, **_k):
            raise mcp_warm.httpx.ConnectError("down")

    monkeypatch.setattr(mcp_warm.httpx, "AsyncClient", _Refusing)
    await mcp_warm._post_warm({"user_id": "u", "mcp_access": {"servers": []}}, None)
