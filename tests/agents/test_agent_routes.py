from __future__ import annotations

from contextlib import asynccontextmanager
from types import SimpleNamespace


def fake_mcp_sessions(tools):
    """Stands in for ``open_mcp_sessions``: yields these tools, opens nothing."""

    @asynccontextmanager
    async def open_sessions(_bundle, *, owner=None, can_ask=False):
        yield SimpleNamespace(tools=list(tools), entries=list(tools), available=True)

    return open_sessions


class _FakeTranscriptionAPI:
    def create(self, model, file):
        return SimpleNamespace(text="meeting transcript")


class _FakeOpenAIClient:
    def __init__(self):
        self.audio = SimpleNamespace(transcriptions=_FakeTranscriptionAPI())


class _FakeAgent:
    def __init__(self, config=None):
        self.config = config
        self.tools_names = []

    def attach_tools(self, tools):
        self.tools_names = [tool.get("name", "") for tool in tools]

    async def astream(self, payload):
        yield b"data: start\n\n"
        yield b"data: done\n\n"

    def _encode_run_error(self, exc):
        return f"data: error {exc}\n\n".encode()


class _FailingStreamAgent(_FakeAgent):
    async def astream(self, payload):
        raise RuntimeError("stream broke")
        yield b""


def _patch_agent_resolver(agents_service, monkeypatch, registry):
    """Point the inference router's agent lookup at a fake registry.

    The router resolves through `resolve_agent_definition(slug, owner_user_id)`
    so a user-authored agent can be loaded from its owner's rows, so tests patch
    that seam rather than a module-level registry dict. `owner_user_id` is
    ignored here — these tests exercise platform agents.

    The seam is **async**: a user-authored definition is a database read, so the
    lookup awaits even though the platform branch it serves here is a dict hit.
    """

    async def _resolve(slug, owner_user_id=None):
        return registry.get(slug)

    monkeypatch.setattr(
        agents_service.router_inference, "resolve_agent_definition", _resolve
    )


class _FailingInitAgent(_FakeAgent):
    def __init__(self, config=None):
        raise RuntimeError("bad config")


async def test_agents_manifest_route_returns_sorted_manifests(client, agents_service, internal_headers, monkeypatch):
    definition = agents_service.schemas.AgentDefinition
    registry = {
        "z-agent": definition(slug="z-agent", manifest={"id": "2", "slug": "z-agent", "name": "Z Agent", "type": "langgraph", "description": "Zed", "icon": "z"}),
        "a-agent": definition(slug="a-agent", manifest={"id": "1", "slug": "a-agent", "name": "A Agent", "type": "langgraph", "description": "Alpha", "icon": "a"}),
    }
    monkeypatch.setattr(agents_service.router_catalog, "AGENT_REGISTRY", registry)

    response = await client.get("/agents", headers=internal_headers)

    assert response.status_code == 200
    assert [item["name"] for item in response.json()] == ["A Agent", "Z Agent"]


async def test_dictation_route_transcribes_audio(client, agents_service, internal_headers, monkeypatch):
    keys: list[str] = []

    def client_for(api_key):
        keys.append(api_key.get_secret_value())
        return _FakeOpenAIClient()

    monkeypatch.setattr(agents_service.router_voice, "sdk_client", client_for)

    response = await client.post(
        "/dictate/transcribe",
        headers=internal_headers,
        files={"file": ("memo.wav", b"wave-data", "audio/wav")},
    )

    assert response.status_code == 200
    assert response.json() == {"text": "meeting transcript"}
    # The caller's own OpenAI key, from X-Provider-Credentials.
    assert keys == ["test-openai-key"]


async def test_dictation_route_forwards_voice_modes_language_hint(client, agents_service, internal_headers, monkeypatch):
    calls: list[dict] = []

    class _Recording:
        def create(self, **kwargs):
            calls.append(kwargs)
            return SimpleNamespace(text="γεια")

    monkeypatch.setattr(
        agents_service.router_voice, "sdk_client",
        lambda api_key: SimpleNamespace(audio=SimpleNamespace(transcriptions=_Recording())),
    )
    hinted = await client.post(
        "/dictate/transcribe", headers=internal_headers,
        files={"file": ("turn.wav", b"wave", "audio/wav")},
        data={"prompt": "The speaker speaks Greek or English."},
    )
    plain = await client.post(
        "/dictate/transcribe", headers=internal_headers, files={"file": ("memo.wav", b"wave", "audio/wav")},
    )
    assert hinted.status_code == plain.status_code == 200
    assert calls[0]["prompt"] == "The speaker speaks Greek or English."
    assert "prompt" not in calls[1]  # dictation: no hint, no lock


async def test_gpt_transcribe_gets_the_languages_as_codes(client, agents_service, internal_headers, monkeypatch):
    calls: list[dict] = []

    class _Recording:
        def create(self, **kwargs):
            calls.append(kwargs)
            return SimpleNamespace(text="γεια")

    monkeypatch.setattr(
        agents_service.router_voice, "sdk_client",
        lambda api_key: SimpleNamespace(audio=SimpleNamespace(transcriptions=_Recording())),
    )
    settings = agents_service.settings_module.settings
    form = {"prompt": "The speaker speaks Greek or English.", "languages": "el,en,<x>,toolong"}
    monkeypatch.setattr(settings.runtime_models, "dictation", "gpt-transcribe")
    await client.post("/dictate/transcribe", headers=internal_headers,
                      files={"file": ("turn.wav", b"wave", "audio/wav")}, data=form)
    # An older model has no such field: the prompt alone carries the hint.
    monkeypatch.setattr(settings.runtime_models, "dictation", "gpt-4o-transcribe")
    await client.post("/dictate/transcribe", headers=internal_headers,
                      files={"file": ("turn.wav", b"wave", "audio/wav")}, data=form)
    assert calls[0]["languages"] == ["el", "en"]  # only well-formed codes pass
    assert "languages" not in calls[1] and calls[1]["prompt"].startswith("The speaker")


async def test_dictation_route_rejects_empty_audio(client, internal_headers):
    response = await client.post(
        "/dictate/transcribe",
        headers=internal_headers,
        files={"file": ("empty.wav", b"", "audio/wav")},
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "The uploaded audio file is empty."


async def test_stream_route_rejects_unknown_agent(client, agents_service, internal_headers):
    response = await client.post(
        "/agents/missing-agent/stream",
        headers=internal_headers,
        json={"messages": [{"role": "user", "content": "Hello"}], "config": {}},
    )

    assert response.status_code == 404
    assert response.json()["detail"] == "Unknown agent."


async def test_stream_route_forwards_chunks_from_agent_runtime(
    client,
    agents_service,
    internal_headers,
    monkeypatch,
):
    registry = {
        "demo-agent": agents_service.schemas.AgentDefinition(
            slug="demo-agent",
            cls=_FakeAgent,
            manifest={"id": "1", "slug": "demo-agent", "name": "Demo Agent", "type": "langgraph", "description": "Demo", "icon": "bot"},
        )
    }
    _patch_agent_resolver(agents_service, monkeypatch, registry)
    monkeypatch.setattr(agents_service.router_inference, "open_mcp_sessions", fake_mcp_sessions([{"name": "sql_query"}]))

    response = await client.post(
        "/agents/demo-agent/stream",
        headers=internal_headers,
        json={
            "messages": [{"role": "user", "content": "Hello"}],
            "config": {"context": {"user_id": "u1", "conversation_id": "c1"}},
        },
    )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.text == "data: start\n\ndata: done\n\n"


async def test_stream_route_returns_400_when_agent_initialization_fails(
    client,
    agents_service,
    internal_headers,
    monkeypatch,
):
    registry = {
        "bad-agent": agents_service.schemas.AgentDefinition(
            slug="bad-agent",
            cls=_FailingInitAgent,
            manifest={"id": "1", "slug": "bad-agent", "name": "Bad Agent", "type": "langgraph", "description": "Bad", "icon": "bot"},
        )
    }
    _patch_agent_resolver(agents_service, monkeypatch, registry)

    response = await client.post(
        "/agents/bad-agent/stream",
        headers=internal_headers,
        json={"messages": [{"role": "user", "content": "Hello"}], "config": {}},
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "Failed to initialise the requested agent."


async def test_stream_route_encodes_runtime_errors(
    client,
    agents_service,
    internal_headers,
    monkeypatch,
):
    registry = {
        "demo-agent": agents_service.schemas.AgentDefinition(
            slug="demo-agent",
            cls=_FailingStreamAgent,
            manifest={"id": "1", "slug": "demo-agent", "name": "Demo Agent", "type": "langgraph", "description": "Demo", "icon": "bot"},
        )
    }
    _patch_agent_resolver(agents_service, monkeypatch, registry)
    monkeypatch.setattr(agents_service.router_inference, "open_mcp_sessions", fake_mcp_sessions([]))

    response = await client.post(
        "/agents/demo-agent/stream",
        headers=internal_headers,
        json={"messages": [{"role": "user", "content": "Hello"}], "config": {}},
    )

    assert response.status_code == 200
    assert response.text == "data: error stream broke\n\n"


async def test_routes_require_internal_caller(client):
    response = await client.get("/agents")

    assert response.status_code == 403
    assert response.json()["detail"] == "Forbidden"
