"""rag_service runs on the caller's key (plan 47): no platform OpenAI key anywhere.

Pins: the service boots with no ``OPENAI_API_KEY`` in its settings; ``/retrieve``
answers ``428 provider_key_missing`` without the caller's OpenAI key and ``422``
(without echoing it) for a malformed header; the embeddings client is built per
request on exactly that key; OpenAI refusing the key is ``401 provider_key_invalid``;
``/excel/*`` needs no key at all.
"""
from __future__ import annotations

import json

import httpx
import openai
import pytest

HEADER = "X-Provider-Credentials"


class _Retriever:
    def __init__(self, embedding_function):
        self.embedding_function = embedding_function

    async def ainvoke(self, query):
        return await self.embedding_function.ainvoke(query)


def _chroma(seen: list, behaviour):
    class _Chroma:
        def __init__(self, *, client, collection_name, embedding_function):
            seen.append(embedding_function)
            self.embedding_function = embedding_function

        def as_retriever(self, search_kwargs):
            retriever = _Retriever(self.embedding_function)
            retriever.ainvoke = behaviour  # type: ignore[method-assign]
            return retriever

    return _Chroma


def test_the_service_has_no_platform_model_key(rag_service):
    assert not hasattr(rag_service.settings.settings, "api_keys")


@pytest.mark.parametrize("header", [None, "{}", json.dumps({"anthropic": "k"})])
async def test_retrieve_needs_the_caller_s_openai_key(client, internal_headers, header):
    headers = dict(internal_headers)
    if header is not None:
        headers[HEADER] = header
    response = await client.post("/retrieve/col", headers=headers, json={"query": "q", "k": 1})
    assert response.status_code == 428
    assert response.json()["detail"] == {"code": "provider_key_missing", "providers": ["openai"]}


@pytest.mark.parametrize("raw", ["not json", "[]", json.dumps({"openai": "a secret b"})])
async def test_a_malformed_header_is_refused_without_echoing_it(client, internal_headers, raw):
    response = await client.post("/retrieve/col", headers={**internal_headers, HEADER: raw},
                                 json={"query": "q", "k": 1})
    assert response.status_code == 422
    assert "secret" not in response.text


async def test_the_query_is_embedded_on_the_caller_s_key(client, rag_service, internal_headers, monkeypatch):
    seen: list = []

    async def found(query):
        return [rag_service.main.Document(page_content="hit", metadata={})]

    monkeypatch.setattr(rag_service.main.chromadb, "HttpClient", lambda **kwargs: object())
    monkeypatch.setattr(rag_service.main, "Chroma", _chroma(seen, found))
    for key in ("key-of-alice", "key-of-bob"):
        response = await client.post("/retrieve/col", headers={**internal_headers, HEADER: json.dumps({"openai": key})},
                                     json={"query": "q", "k": 1})
        assert response.status_code == 200
    assert [client_.openai_api_key.get_secret_value() for client_ in seen] == ["key-of-alice", "key-of-bob"]
    assert seen[0] is not seen[1] and seen[0].model == "text-embedding-3-large"


async def test_a_rejected_key_is_provider_key_invalid(client, rag_service, internal_headers, monkeypatch):
    async def refused(query):
        request = httpx.Request("POST", "https://api.openai.com/v1/embeddings")
        raise openai.AuthenticationError("no", response=httpx.Response(401, request=request), body=None)

    monkeypatch.setattr(rag_service.main.chromadb, "HttpClient", lambda **kwargs: object())
    monkeypatch.setattr(rag_service.main, "Chroma", _chroma([], refused))
    response = await client.post("/retrieve/col", headers={**internal_headers, HEADER: json.dumps({"openai": "bad"})},
                                 json={"query": "q", "k": 1})
    assert response.status_code == 401
    assert response.json()["detail"] == {"code": "provider_key_invalid", "provider": "openai"}


async def test_excel_needs_no_key(client, internal_headers):
    response = await client.get("/excel/financial_sample/schema", headers=internal_headers)
    assert response.status_code == 200
