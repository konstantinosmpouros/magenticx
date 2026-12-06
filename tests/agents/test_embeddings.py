"""Embeddings on the user's own provider (plan 47 phase 4): the catalogue's kinds and ``POST /embed``.

Pins: models.dev's ``type`` and Google's generation methods give a model its
kind; an embedding model is offered to the embedding picker only (never to the
chat pickers); ``/embed`` builds the client per request on the caller's key for
the spec in the body, refuses a chat model or a provider without embeddings
(422), answers 401 ``provider_key_invalid`` on a rejected key, and records the
dimensions of a model no source described.
"""
from __future__ import annotations

import importlib
import json
from datetime import UTC, datetime

import openai
import httpx
import pytest

from harness.models import ProviderCredentials
from harness.models.catalog import CATALOG, dev_layer, _DevModel
from harness.models.errors import EmbeddingsUnsupported, ProviderKeyMissing
from harness.models.factory import build_embeddings
from harness.models.providers.google import model_layer
from harness.abstractions.user_agents import agent_model_options, is_offered_model

HEADER = "X-Provider-Credentials"


# --- the catalogue's kinds -------------------------------------------------------------

def test_models_dev_types_become_kinds_with_dimensions():
    small = dev_layer(_DevModel.model_validate({
        "id": "text-embedding-3-small", "type": "embedding", "name": "text-embedding-3-small",
        "tool_call": False, "limit": {"context": 8191, "output": 1536},
    }))
    assert small["kind"] == "embedding" and small["dimensions"] == 1536 and "max_output" not in small
    gemini = dev_layer(_DevModel.model_validate({
        "id": "gemini-embedding-001", "type": "embedding", "limit": {"context": 2048, "output": 1},
    }))
    assert gemini["kind"] == "embedding" and "dimensions" not in gemini  # 1 is models.dev's "unknown"
    assert dev_layer(_DevModel.model_validate({"id": "gpt-x", "limit": {"context": 1000}}))["kind"] == "chat"
    assert dev_layer(_DevModel.model_validate({"id": "tts-x", "type": "speech"}))["kind"] == "other"


def test_google_says_which_models_only_embed():
    embed = model_layer({"displayName": "Gemini Embedding", "inputTokenLimit": 2048,
                         "supportedGenerationMethods": ["embedContent", "countTokens"]})
    assert embed == {"name": "Gemini Embedding", "kind": "embedding"}
    chat = model_layer({"inputTokenLimit": 1000, "supportedGenerationMethods": ["generateContent"]})
    assert "kind" not in chat and chat["context_window"] == 1000


def test_an_embedding_model_is_offered_to_its_own_picker_only():
    facts = CATALOG.facts("openai:text-embedding-3-small")
    assert facts.kind == "embedding" and facts.dimensions == 1536 and facts.offered
    assert not facts.chat_offered and not is_offered_model("openai:text-embedding-3-small")
    assert "openai:text-embedding-3-small" not in {row["id"] for row in agent_model_options()}
    luna = CATALOG.facts("openai:gpt-6-luna")
    assert luna.kind == "chat" and luna.chat_offered


# --- building the client ---------------------------------------------------------------

def test_the_client_is_built_per_request_on_the_caller_s_key():
    one = build_embeddings("openai:text-embedding-3-small", ProviderCredentials({"openai": "key-one"}))
    two = build_embeddings("openai:text-embedding-3-small", ProviderCredentials({"openai": "key-two"}))
    assert one is not two
    assert one.openai_api_key.get_secret_value() == "key-one"
    assert two.openai_api_key.get_secret_value() == "key-two"


def test_only_an_embedding_model_on_a_provider_with_a_key_is_built(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-from-the-environment")
    with pytest.raises(ProviderKeyMissing):
        build_embeddings("openai:text-embedding-3-small", ProviderCredentials({"google": "k"}))
    with pytest.raises(EmbeddingsUnsupported):
        build_embeddings("openai:gpt-6-luna", ProviderCredentials({"openai": "k"}))
    with pytest.raises(EmbeddingsUnsupported):
        build_embeddings("anthropic:claude-sonnet-4-6", ProviderCredentials({"anthropic": "k"}))


# --- POST /embed ------------------------------------------------------------------------

def _headers(internal_headers, **keys: str) -> dict[str, str]:
    return {**{k: v for k, v in internal_headers.items() if k != HEADER}, HEADER: json.dumps(keys)}


class _FakeEmbeddings:
    def __init__(self, key: str, vectors: list[list[float]] | Exception) -> None:
        self.key = key
        self.vectors = vectors

    async def aembed_documents(self, texts: list[str]) -> list[list[float]]:
        if isinstance(self.vectors, Exception):
            raise self.vectors
        return self.vectors[: len(texts)]


def _patch_openai(monkeypatch, vectors, seen: list[str]) -> None:
    provider = importlib.import_module("harness.models.providers.openai")

    def build(self, model, api_key, facts):
        seen.append(api_key.get_secret_value())
        return _FakeEmbeddings(api_key.get_secret_value(), vectors)

    monkeypatch.setattr(provider.OpenAIProvider, "build_embeddings", build)


async def test_embed_answers_with_the_vectors_the_model_and_their_length(client, internal_headers, monkeypatch):
    seen: list[str] = []
    _patch_openai(monkeypatch, [[0.1, 0.2, 0.3], [0.4, 0.5, 0.6]], seen)
    response = await client.post(
        "/embed", headers=_headers(internal_headers, openai="key-of-alice"),
        json={"texts": ["a", "b"], "model": "openai:text-embedding-3-small"},
    )
    assert response.status_code == 200
    assert response.json() == {"embeddings": [[0.1, 0.2, 0.3], [0.4, 0.5, 0.6]],
                               "model": "openai:text-embedding-3-small", "dimensions": 3}
    assert seen == ["key-of-alice"]


@pytest.mark.parametrize("model", ["openai:gpt-6-luna", "anthropic:claude-sonnet-4-6", "mistral:embed", "nope"])
async def test_embed_refuses_what_is_not_an_embedding_model(client, internal_headers, model):
    response = await client.post("/embed", headers=_headers(internal_headers, openai="k", anthropic="k"),
                                 json={"texts": ["a"], "model": model})
    assert response.status_code == 422


async def test_embed_needs_the_key_of_the_model_s_provider(client, internal_headers):
    response = await client.post("/embed", headers=_headers(internal_headers, google="k"),
                                 json={"texts": ["a"], "model": "openai:text-embedding-3-small"})
    assert response.status_code == 428
    assert response.json()["detail"] == {"code": "provider_key_missing", "providers": ["openai"]}


async def test_a_rejected_key_is_provider_key_invalid(client, internal_headers, monkeypatch):
    request = httpx.Request("POST", "https://api.openai.com/v1/embeddings")
    refused = openai.AuthenticationError("no", response=httpx.Response(401, request=request), body=None)
    _patch_openai(monkeypatch, refused, [])
    response = await client.post("/embed", headers=_headers(internal_headers, openai="bad"),
                                 json={"texts": ["a"], "model": "openai:text-embedding-3-small"})
    assert response.status_code == 401
    assert response.json()["detail"] == {"code": "provider_key_invalid", "provider": "openai"}


async def test_the_first_answer_records_unknown_dimensions(client, internal_headers, monkeypatch,
                                                          _model_catalog_and_keys):
    # The service's live catalogue (the conftest reloads the service's modules).
    catalog = _model_catalog_and_keys
    catalog.merge_dev({"openai:text-embedding-9": {"kind": "embedding", "name": "text-embedding-9"}},
                      datetime.now(UTC))
    assert catalog.facts("openai:text-embedding-9").dimensions is None
    _patch_openai(monkeypatch, [[0.0] * 8], [])
    response = await client.post("/embed", headers=_headers(internal_headers, openai="k"),
                                 json={"texts": ["a"], "model": "openai:text-embedding-9"})
    assert response.status_code == 200 and response.json()["dimensions"] == 8
    facts = catalog.facts("openai:text-embedding-9")
    assert facts.dimensions == 8 and facts.sources["dimensions"] == "provider"
