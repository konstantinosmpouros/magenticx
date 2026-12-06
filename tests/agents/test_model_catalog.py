"""The model catalogue (plan 47 §3.10): collected, merged, offered, refreshed, never hand-written.

Pins: the merge order (override → provider → models.dev → LangChain profile);
a dated snapshot takes its base model's facts; non-chat and tool-less models
are not offered; a failed or malformed refresh keeps the last good rows and
skips bad entries; the outgoing fetch carries no key and no user data;
unknown effort levels mean no effort is offered.
"""
from __future__ import annotations

import json
from datetime import UTC, datetime

import httpx
import pytest

from core.settings import ModelOverride
from harness.models import ProviderCredentials, supported_efforts
from harness.models.catalog import (
    CATALOG,
    CatalogFetchFailed,
    ModelCatalog,
    model_facts,
    parse_models_dev,
    record_provider_facts,
    refresh_catalog,
)
from harness.models import catalog as catalog_module
from harness.models.credentials import credentials_bound
from harness.models.providers.anthropic import model_layer as anthropic_layer
from harness.models.providers.base import KeyCheck

NOW = datetime(2026, 12, 5, 12, 0, tzinfo=UTC)
#: The real client class, kept before any test patches the module attribute.
_REAL_ASYNC_CLIENT = httpx.AsyncClient

#: A models.dev document in the real shape (trimmed): our four providers and one we never read.
DEV = {
    "openai": {"id": "openai", "name": "OpenAI", "models": {
        "gpt-6-luna": {
            "id": "gpt-6-luna", "name": "GPT-6 Luna", "attachment": True, "reasoning": True,
            "reasoning_options": [{"type": "effort", "values": ["none", "low", "medium", "high", "xhigh", "max"]}],
            "tool_call": True, "temperature": True, "release_date": "2026-09-22",
            "modalities": {"input": ["text", "image", "pdf"], "output": ["text"]},
            "limit": {"context": 1050000, "input": 922000, "output": 128000},
            "cost": {"input": 0.1, "output": 0.5, "cache_read": 0.01},
            "experimental": {"modes": {"fast": {"provider": {"body": {"service_tier": "priority"}}}}},
        },
        "text-embedding-3-small": {
            "id": "text-embedding-3-small", "type": "embedding", "name": "text-embedding-3-small", "reasoning": False,
            "tool_call": False, "limit": {"context": 8191, "output": 1536}, "modalities": {"input": ["text"]},
        },
        "gpt-image-2": {
            "id": "gpt-image-2", "name": "gpt-image-2", "reasoning": False, "tool_call": False,
            "limit": {"context": 0, "input": 0, "output": 0},
        },
        # Malformed: skipped, never the whole refresh.
        "broken": {"id": "broken", "limit": "a lot"},
        "mismatched-key": {"id": "something-else", "name": "x"},
    }},
    "anthropic": {"id": "anthropic", "models": {
        "claude-haiku-4-5": {
            "id": "claude-haiku-4-5", "name": "Claude Haiku 4.5", "reasoning": True, "tool_call": True,
            # A toggle and a token budget, no effort: the model takes no effort level.
            "reasoning_options": [{"type": "toggle"}, {"type": "budget_tokens", "min": 1024}],
            "limit": {"context": 200000, "output": 64000}, "modalities": {"input": ["text", "image", "pdf"]},
        },
    }},
    "google": {"id": "google", "models": {
        "gemini-3.5-flash": {
            "id": "gemini-3.5-flash", "name": "Gemini 3.5 Flash", "reasoning": True, "tool_call": True,
            "reasoning_options": [{"type": "effort", "values": ["minimal", "low", "medium", "high", "turbo"]}],
            "limit": {"context": 1048576, "output": 65536},
            "modalities": {"input": ["text", "image", "video", "audio", "pdf"]},
        },
    }},
    "xai": {"id": "xai", "models": {
        "grok-4.6": {"id": "grok-4.6", "name": "Grok 4.6", "reasoning": True, "tool_call": True,
                     "limit": {"context": 500000, "output": 500000}},
    }},
    "someone-else": {"id": "someone-else", "models": {"x": {"id": "x", "name": "x", "tool_call": True}}},
}


@pytest.fixture
def fresh() -> ModelCatalog:
    """An empty catalogue of its own (the shared one is seeded by conftest)."""
    return ModelCatalog()


# --- models.dev ---------------------------------------------------------------------

def test_models_dev_is_read_for_our_providers_only_and_bad_entries_are_skipped():
    layers, skipped = parse_models_dev(DEV)
    assert skipped == 2
    assert set(layers) == {
        "openai:gpt-6-luna", "openai:text-embedding-3-small", "openai:gpt-image-2",
        "anthropic:claude-haiku-4-5", "google:gemini-3.5-flash", "xai:grok-4.6",
    }
    luna = layers["openai:gpt-6-luna"]
    # The input limit is the window, not the context shared with the output.
    assert luna["context_window"] == 922000 and luna["max_output"] == 128000
    assert luna["effort_levels"] == ["none", "low", "medium", "high", "xhigh", "max"]
    assert luna["price"] == {"input": 0.1, "output": 0.5}
    assert "experimental" not in luna  # unknown fields dropped
    # An unknown level is never kept; audio/video are not chat inputs.
    assert layers["google:gemini-3.5-flash"]["effort_levels"] == ["minimal", "low", "medium", "high"]
    assert layers["google:gemini-3.5-flash"]["inputs"] == ["text", "image", "pdf"]
    # 0 is "not a chat model", not a window.
    assert "context_window" not in layers["openai:gpt-image-2"]


@pytest.mark.parametrize("payload", [[], "nope", {"openai": {"models": "x"}}, {}])
def test_a_document_of_the_wrong_shape_fails_the_refresh(payload):
    with pytest.raises(CatalogFetchFailed):
        parse_models_dev(payload)


# --- merge --------------------------------------------------------------------------

def test_merge_order_is_override_then_provider_then_models_dev_then_langchain(fresh, monkeypatch):
    spec = "openai:gpt-4o"  # LangChain's bundled profile knows it too
    fresh.merge_dev({spec: {"context_window": 111, "max_output": 222, "name": "From models.dev"}}, NOW)
    fresh.merge_provider({spec: {"context_window": 333}}, NOW)
    monkeypatch.setitem(catalog_module.settings.model_catalog.overrides, spec, ModelOverride(name="Admin's name"))
    facts = fresh.facts(spec)
    assert facts.name == "Admin's name" and facts.sources["name"] == "override"
    assert facts.context_window == 333 and facts.sources["context_window"] == "provider"
    assert facts.max_output == 222 and facts.sources["max_output"] == "models.dev"
    # Nothing above states tool calling: the installed LangChain profile does.
    assert facts.tool_calling is True and facts.sources["tool_calling"] == "langchain"


def test_a_dated_snapshot_takes_its_base_model_s_facts(fresh):
    fresh.merge_dev({"openai:gpt-9": {"context_window": 500000, "tool_calling": True,
                                     "effort_levels": ["low", "high"]}}, NOW)
    snapshot = fresh.facts("openai:gpt-9-2026-11-01")
    assert snapshot.context_window == 500000 and snapshot.effort_levels == ("low", "high")
    assert snapshot.offered
    # Anthropic's eight-digit stamp too.
    fresh.merge_dev({"anthropic:claude-opus-9": {"context_window": 1, "tool_calling": True}}, NOW)
    assert fresh.facts("anthropic:claude-opus-9-20261101").context_window == 1


def test_a_snapshot_s_own_entry_wins_over_its_base(fresh):
    fresh.merge_dev({
        "openai:gpt-9": {"context_window": 500000},
        "openai:gpt-9-2026-11-01": {"context_window": 100000},
    }, NOW)
    assert fresh.facts("openai:gpt-9-2026-11-01").context_window == 100000


@pytest.mark.parametrize("layer, offered", [
    ({"context_window": 1000, "tool_calling": True}, True),
    ({"tool_calling": True}, False),               # no known window: compaction could not work
    ({"context_window": 1000, "tool_calling": False}, False),  # embedding, image, speech models
    ({"context_window": 1000}, False),            # tool calling unknown
])
def test_offered_needs_a_window_and_tool_calling(fresh, layer, offered):
    fresh.merge_dev({"xai:grok-test": layer}, NOW)
    assert fresh.facts("xai:grok-test").offered is offered


def test_an_admin_can_hide_a_model(fresh, monkeypatch):
    fresh.merge_dev({"xai:grok-test": {"context_window": 1000, "tool_calling": True}}, NOW)
    monkeypatch.setitem(catalog_module.settings.model_catalog.overrides, "xai:grok-test", ModelOverride(hidden=True))
    assert fresh.facts("xai:grok-test").offered is False


def test_unknown_effort_levels_mean_no_effort_is_offered():
    # A reasoning model whose levels nothing states runs on its default effort.
    CATALOG.merge_dev({"anthropic:claude-haiku-4-5": {"reasoning": True, "effort_levels": [],
                                                     "context_window": 200000, "tool_calling": True}}, NOW)
    assert supported_efforts("anthropic:claude-haiku-4-5") == ()
    assert model_facts("anthropic:claude-haiku-4-5").default_effort is None


def test_the_default_effort_is_medium_only_when_the_model_lists_it(fresh):
    fresh.merge_dev({"openai:a1": {"effort_levels": ["low", "medium", "high"]},
                     "openai:a2": {"effort_levels": ["high"]}}, NOW)
    assert fresh.facts("openai:a1").default_effort == "medium"
    assert fresh.facts("openai:a2").default_effort is None


def test_an_endpoint_s_models_are_described_by_the_admin(fresh, monkeypatch):
    endpoints = [{"id": "vllm", "name": "Local vLLM", "base_url": "http://vllm:8000/v1",
                  "models": {"llama-3.3-70b": {"context_window": 131072, "tool_calling": True}}}]
    monkeypatch.setenv("LLM_ENDPOINTS", json.dumps(endpoints))
    monkeypatch.setattr(catalog_module.settings, "model_catalog", type(catalog_module.settings.model_catalog)())
    facts = fresh.facts("endpoint:vllm:llama-3.3-70b")
    assert facts.provider == "endpoint:vllm" and facts.offered
    assert facts.sources["context_window"] == "override"
    assert "endpoint:vllm:llama-3.3-70b" in {row.spec for row in fresh.all()}


def test_a_bad_spec_has_no_facts(fresh):
    assert fresh.facts("not a spec") is None
    assert fresh.facts("mistral:large") is None


# --- the provider's own facts ----------------------------------------------------------

def test_anthropic_s_model_list_describes_its_models():
    layer = anthropic_layer({
        "id": "claude-sonnet-5-5", "display_name": "Claude Sonnet 5.5", "created_at": "2026-09-28T00:00:00Z",
        "max_input_tokens": 1000000, "max_tokens": 128000, "type": "model",
        "capabilities": {
            "thinking": {"supported": True, "types": {}},
            "effort": {"supported": True, "low": {"supported": True}, "medium": {"supported": True},
                       "high": {"supported": True}, "max": {"supported": True}, "xhigh": {"supported": False}},
            "image_input": {"supported": True}, "pdf_input": {"supported": True},
        },
    })
    assert layer == {
        "name": "Claude Sonnet 5.5", "context_window": 1000000, "max_output": 128000, "reasoning": True,
        "effort_levels": ["low", "medium", "high", "max"], "inputs": ["text", "image", "pdf"],
        "release_date": "2026-09-28",
    }


async def test_a_validated_key_s_list_adds_its_ids_and_its_facts_win():
    CATALOG.merge_dev({"anthropic:claude-x": {"context_window": 100, "tool_calling": True}}, NOW)
    await record_provider_facts("anthropic", KeyCheck(
        valid=True, reason="ok", models=["claude-x", "claude-x-20261101"],
        facts={"claude-x": {"context_window": 200}},
    ))
    assert model_facts("anthropic:claude-x").context_window == 200
    assert model_facts("anthropic:claude-x").sources["context_window"] == "provider"
    # The listed snapshot is now a row, described by its base model.
    assert model_facts("anthropic:claude-x-20261101").context_window == 200
    assert "anthropic:claude-x-20261101" in CATALOG.stored_specs()


# --- the refresh ---------------------------------------------------------------------

def _models_dev(monkeypatch, respond):
    """Serve the refresh's GET from ``respond``; record every request it sends."""
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return respond(request)

    def client_factory(**kwargs):
        return _REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kwargs)

    monkeypatch.setattr(catalog_module.httpx, "AsyncClient", client_factory)
    return calls


async def test_a_refresh_stores_what_models_dev_says(monkeypatch):
    _models_dev(monkeypatch, lambda request: httpx.Response(200, json=DEV))
    result = await refresh_catalog()
    assert (result.updated, result.skipped, result.failed) == (6, 2, False)
    luna = model_facts("openai:gpt-6-luna")
    assert luna.effort_levels == ("none", "low", "medium", "high", "xhigh", "max")
    assert luna.sources["effort_levels"] == "models.dev"


async def test_the_fetch_sends_no_key_and_no_user_data(monkeypatch):
    calls = _models_dev(monkeypatch, lambda request: httpx.Response(200, json=DEV))
    secret = "sk-user-secret-must-not-leave"
    with credentials_bound(ProviderCredentials({"openai": secret, "anthropic": secret})):
        await refresh_catalog()
    [request] = calls
    assert request.method == "GET" and str(request.url) == catalog_module.settings.model_catalog.source_url
    assert request.content == b""
    sent = " ".join(f"{k}: {v}" for k, v in request.headers.items())
    assert secret not in sent and secret not in str(request.url)
    for header in ("authorization", "cookie", "x-api-key", "x-provider-credentials", "x-user-id"):
        assert header not in request.headers


@pytest.mark.parametrize("respond", [
    lambda request: httpx.Response(500, text="down"),
    lambda request: httpx.Response(200, text="<html>not json</html>"),
    lambda request: httpx.Response(200, json={"openai": {"models": {"x": {"name": "no id"}}}}),
    lambda request: (_ for _ in ()).throw(httpx.ConnectTimeout("slow")),
])
async def test_a_failed_refresh_keeps_the_last_good_rows(monkeypatch, respond):
    before = model_facts("openai:gpt-6-luna")
    saved: list = []

    class Store:
        async def save(self, catalog, specs):
            saved.append(list(specs))
            return 0

    monkeypatch.setattr(catalog_module, "_store", Store())
    _models_dev(monkeypatch, respond)
    result = await refresh_catalog()
    assert result.failed is True and result.updated == 0
    assert saved == []  # nothing written
    assert model_facts("openai:gpt-6-luna") == before


async def test_a_response_over_the_size_cap_is_refused_whole(monkeypatch):
    monkeypatch.setattr(catalog_module.settings.model_catalog, "max_bytes", 1000)
    _models_dev(monkeypatch, lambda request: httpx.Response(200, json=DEV))
    assert (await refresh_catalog()).failed is True


async def test_an_entry_that_turns_bad_keeps_its_last_good_layer(monkeypatch):
    _models_dev(monkeypatch, lambda request: httpx.Response(200, json=DEV))
    await refresh_catalog()
    worse = json.loads(json.dumps(DEV))
    worse["xai"]["models"]["grok-4.6"] = {"id": "grok-4.6", "limit": "broken"}
    _models_dev(monkeypatch, lambda request: httpx.Response(200, json=worse))
    result = await refresh_catalog()
    assert result.skipped == 3 and not result.failed
    assert model_facts("xai:grok-4.6").context_window == 500000


async def test_every_row_is_written_to_the_table_with_its_layers(monkeypatch):
    executed: list = []

    class Cursor:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def executemany(self, sql, params):
            executed.append((sql, params))

    class Tx(Cursor):
        pass

    class Conn:
        def cursor(self):
            return Cursor()

        def transaction(self):
            return Tx()

    class Pool:
        def connection(self):
            conn = Conn()

            class Ctx:
                async def __aenter__(self):
                    return conn

                async def __aexit__(self, *exc):
                    return False
            return Ctx()

    monkeypatch.setattr(catalog_module, "_store", catalog_module.CatalogStore(Pool()))
    _models_dev(monkeypatch, lambda request: httpx.Response(200, json=DEV))
    await refresh_catalog()
    [(sql, params)] = executed
    assert sql.startswith("INSERT INTO model_catalog") and "ON CONFLICT (spec)" in sql
    rows = {row[0]: row for row in params}
    luna = rows["openai:gpt-6-luna"]
    assert luna[1:3] == ("openai", "gpt-6-luna")
    assert luna[3].obj["effort_levels"] == ["none", "low", "medium", "high", "xhigh", "max"]  # dev_facts
    assert luna[5].obj["offered"] is True and luna[6].obj["context_window"] == "models.dev"


# --- the routes ------------------------------------------------------------------------

async def test_the_refresh_route_answers_the_contract(client, internal_headers, monkeypatch):
    # ``httpx`` is one module for every copy of the catalogue: this serves the live app's fetch too.
    _models_dev(monkeypatch, lambda request: httpx.Response(200, json=DEV))
    response = await client.post("/catalog/models/refresh", headers=internal_headers)
    assert response.status_code == 200
    assert response.json() == {"updated": 6, "skipped": 2, "failed": False}
    rows = {row["spec"]: row for row in (await client.get("/catalog/models", headers=internal_headers)).json()}
    assert set(rows["openai:gpt-6-luna"]) == {
        "spec", "provider", "model", "name", "context_window", "max_output", "reasoning", "effort_levels",
        "default_effort", "tool_calling", "inputs", "release_date", "price", "kind", "dimensions", "offered",
        "sources", "fetched_at",
    }
    assert rows["openai:gpt-image-2"]["offered"] is False
    embedding = rows["openai:text-embedding-3-small"]
    assert (embedding["kind"], embedding["dimensions"], embedding["offered"]) == ("embedding", 1536, True)
