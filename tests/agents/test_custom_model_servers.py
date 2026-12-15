"""A user's own custom model server (plan 47 §3.12): the agents side.

The bridge sends the server's base URL and its models' facts in
``X-Provider-Endpoints`` next to the keys; this service holds them on the
call's ``ProviderCredentials`` only, reaches the server only through the
egress proxy (``MCP_GATEWAY_URL``), describes its models from the header (and
a models.dev match), and never writes anything about it to the platform
catalogue. Admin (``LLM_ENDPOINTS``) endpoints keep connecting directly.
"""
from __future__ import annotations

import importlib
import json

import httpx
import pytest
from pydantic import ValidationError

CUSTOM = "endpoint:custom-0123456789abcdef"
OTHER = "endpoint:custom-fedcba9876543210"
BASE = "https://llm.example.com/v1"
KEYS_HEADER = "X-Provider-Credentials"
ENDPOINTS_HEADER = "X-Provider-Endpoints"

_REAL_ASYNC_CLIENT = httpx.AsyncClient


def _endpoint(base_url: str = BASE, *, egress: object = True, models: dict | None = None) -> dict:
    return {"base_url": base_url, "egress": egress, "models": models or {}}


def _headers(internal_headers: dict[str, str], keys: dict, endpoints: dict | None) -> dict[str, str]:
    headers = {k: v for k, v in internal_headers.items() if k != KEYS_HEADER}
    headers[KEYS_HEADER] = json.dumps(keys)
    if endpoints is not None:
        headers[ENDPOINTS_HEADER] = json.dumps(endpoints)
    return headers


def _credentials(models: dict | None = None, *, key: str = "", provider: str = CUSTOM, base_url: str = BASE):
    credentials = importlib.import_module("harness.models.credentials")
    return credentials.ProviderCredentials.from_header(
        json.dumps({provider: key}), json.dumps({provider: _endpoint(base_url, models=models)})
    )


# --- the header ----------------------------------------------------------------------------

def test_a_valid_header_is_held_on_the_credentials_and_never_printed():
    creds = _credentials({"qwen": {"context_window": 32768}}, key="sk-custom")
    endpoint = creds.endpoint(CUSTOM)
    assert endpoint is not None and endpoint.base_url == BASE
    assert endpoint.models["qwen"].context_window == 32768
    assert creds.get(CUSTOM).get_secret_value() == "sk-custom"
    assert "llm.example.com" not in repr(creds) and "llm.example.com" not in repr(endpoint)
    assert "sk-custom" not in repr(creds)


@pytest.mark.parametrize("keys, endpoints", [
    ({CUSTOM: ""}, {CUSTOM: _endpoint("ftp://llm.example.com/v1")}),
    ({CUSTOM: ""}, {CUSTOM: _endpoint("https://user:pw@llm.example.com/v1")}),
    ({CUSTOM: ""}, {CUSTOM: _endpoint("file:///etc/passwd")}),
    ({CUSTOM: ""}, {CUSTOM: _endpoint("https://llm.example.com/v1?x=secret-query")}),
    ({CUSTOM: ""}, {CUSTOM: _endpoint("https://llm.example.com/v1#frag")}),
    ({CUSTOM: ""}, {CUSTOM: _endpoint(egress=False)}),
    ({CUSTOM: ""}, {CUSTOM: _endpoint(egress="true")}),
    ({"openai": "sk-x"}, {CUSTOM: _endpoint()}),
    ({"endpoint:vllm": ""}, {"endpoint:vllm": _endpoint()}),
    ({CUSTOM: ""}, {CUSTOM: {**_endpoint(), "extra": 1}}),
    ({CUSTOM: ""}, {CUSTOM: _endpoint(models={"bad model id": {}})}),
    ({CUSTOM: ""}, {CUSTOM: _endpoint(models={"m": {"context_window": -1}})}),
    ({CUSTOM: ""}, {CUSTOM: _endpoint(models={"m": {"unknown_fact": 1}})}),
    ({f"endpoint:custom-{i:016x}": "" for i in range(17)},
     {f"endpoint:custom-{i:016x}": _endpoint() for i in range(17)}),
])
async def test_a_bad_endpoints_header_is_refused_without_echoing_it(client, internal_headers, keys, endpoints):
    response = await client.post(f"/providers/{CUSTOM}/validate", headers=_headers(internal_headers, keys, endpoints))
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "provider_endpoints_invalid"
    for secret in ("llm.example.com", "user:pw", "secret-query", "bad model id"):
        assert secret not in response.text


async def test_a_malformed_endpoints_header_json_is_refused(client, internal_headers):
    headers = _headers(internal_headers, {CUSTOM: ""}, None)
    headers[ENDPOINTS_HEADER] = "{not json"
    response = await client.post(f"/providers/{CUSTOM}/validate", headers=headers)
    assert response.status_code == 422 and response.json()["detail"]["code"] == "provider_endpoints_invalid"


def test_admin_endpoints_may_not_use_the_custom_id_space(monkeypatch):
    settings_module = importlib.import_module("core.settings")
    monkeypatch.setenv("LLM_ENDPOINTS", json.dumps([{"id": "custom-abc", "name": "x", "base_url": "http://x:1/v1"}]))
    with pytest.raises(ValidationError):
        settings_module.ModelCatalogSettings()


# --- building models through the egress proxy -----------------------------------------------

def test_a_custom_chat_model_uses_the_header_base_url_and_the_egress_proxy(agents_service):
    factory = importlib.import_module("harness.models.factory")
    creds = _credentials({"qwen": {"context_window": 32768}}, key="sk-custom")
    model = factory.build_chat_model(f"{CUSTOM}:qwen", creds)
    assert str(model.openai_api_base) == BASE
    assert model.openai_api_key.get_secret_value() == "sk-custom"
    assert model.profile["max_input_tokens"] == 32768
    # LangChain turns streamed usage off for any custom base URL; usage
    # analytics and the context ring need it on (`stream_options.include_usage`).
    assert model.stream_usage is True
    gateway = agents_service.settings_module.settings.mcp.mcp_gateway_url
    for client in (model.http_async_client, model.http_client):
        assert client is not None and client._trust_env is False and client.follow_redirects is False
        [transport] = client._mounts.values()
        proxy = transport._pool._proxy_url
        assert f"{proxy.scheme.decode()}://{proxy.host.decode()}:{proxy.port}" == gateway


@pytest.mark.parametrize("base_url", [
    "http://192.168.1.20:8000/v1", "https://llm.example.com:8443/v1", "http://host.docker.internal:8000/v1",
])
def test_a_plain_http_or_own_port_custom_server_is_accepted(agents_service, base_url):
    """Self-hosted servers (vLLM, Ollama) speak http on their own port; the proxy judges the address."""
    credentials = importlib.import_module("harness.models.credentials")
    endpoints = credentials.parse_endpoints({CUSTOM: _endpoint(base_url)}, frozenset({CUSTOM}))
    assert endpoints[CUSTOM].base_url == base_url


def test_a_custom_server_client_allows_http_but_an_mcp_client_does_not(agents_service):
    egress = importlib.import_module("core.security.mcp_egress")
    assert str(egress.check_endpoint_url("http://vllm.example.com:8000/v1").scheme) == "http"
    with pytest.raises(egress.McpEgressRefused):
        egress.check_mcp_url("http://vllm.example.com:8000/v1")
    with pytest.raises(egress.McpEgressRefused):
        egress.check_endpoint_url("http://user:pw@vllm.example.com/v1")


def test_a_custom_server_is_unreachable_without_an_egress_proxy(agents_service, monkeypatch):
    factory = importlib.import_module("harness.models.factory")
    errors = importlib.import_module("harness.models.errors")
    monkeypatch.setattr(agents_service.settings_module.settings.mcp, "mcp_gateway_url", "")
    with pytest.raises(errors.EndpointEgressUnavailable) as caught:
        factory.build_chat_model(f"{CUSTOM}:qwen", _credentials({"qwen": {"context_window": 32768}}))
    assert errors.provider_error_code(caught.value) == ("endpoint_egress_unavailable", CUSTOM)


def test_a_custom_server_not_in_the_call_is_a_missing_key():
    factory = importlib.import_module("harness.models.factory")
    errors = importlib.import_module("harness.models.errors")
    credentials = importlib.import_module("harness.models.credentials")
    with pytest.raises(errors.ProviderKeyMissing):
        factory.build_chat_model(f"{CUSTOM}:qwen", credentials.ProviderCredentials({"openai": "k"}))


def test_a_custom_embedding_model_is_built_through_the_proxy():
    factory = importlib.import_module("harness.models.factory")
    creds = _credentials({"bge-m3": {"kind": "embedding", "dimensions": 1024}})
    embeddings = factory.build_embeddings(f"{CUSTOM}:bge-m3", creds)
    assert str(embeddings.openai_api_base) == BASE
    assert embeddings.http_async_client is not None and embeddings.http_async_client._trust_env is False


def test_an_admin_endpoint_still_connects_directly(monkeypatch):
    settings_module = importlib.import_module("core.settings")
    monkeypatch.setenv("LLM_ENDPOINTS", json.dumps([{
        "id": "vllm", "name": "Local vLLM", "base_url": "http://vllm:8000/v1", "needs_key": False,
        "models": {"llama": {"context_window": 131072}},
    }]))
    factory = importlib.import_module("harness.models.factory")
    providers = importlib.import_module("harness.models.providers")
    credentials = importlib.import_module("harness.models.credentials")
    monkeypatch.setattr(providers.settings, "model_catalog", settings_module.ModelCatalogSettings())
    model = factory.build_chat_model("endpoint:vllm:llama", credentials.ProviderCredentials({"endpoint:vllm": ""}))
    assert str(model.openai_api_base) == "http://vllm:8000/v1"
    assert model.http_async_client is None and model.http_client is None
    assert model.stream_usage is True
    assert not any(getattr(adapter, "egress", False) for adapter in providers.all_adapters())


def test_a_401_from_the_custom_host_names_the_custom_server_not_openai():
    errors = importlib.import_module("harness.models.errors")
    credentials = importlib.import_module("harness.models.credentials")
    request = httpx.Request("POST", f"{BASE}/chat/completions")
    response = httpx.Response(401, request=request)
    openai = importlib.import_module("openai")
    exc = openai.AuthenticationError("no", response=response, body=None)
    with credentials.credentials_bound(_credentials()):
        assert errors.auth_failure_provider(exc) == CUSTOM


# --- model facts ---------------------------------------------------------------------------

def test_model_facts_come_from_the_call_and_are_never_cached():
    catalog = importlib.import_module("harness.models.catalog")
    credentials = importlib.import_module("harness.models.credentials")
    spec = f"{CUSTOM}:qwen"
    with credentials.credentials_bound(_credentials({"qwen": {"context_window": 4096}})):
        facts = catalog.model_facts(spec)
        assert facts.context_window == 4096 and facts.chat_offered and facts.sources["context_window"] == "override"
    with credentials.credentials_bound(_credentials({"qwen": {"context_window": 8192, "effort_levels": ["low"]}})):
        facts = catalog.model_facts(spec)
        assert facts.context_window == 8192 and facts.effort_levels == ("low",)
    # Outside any call that carries the server: nothing is known about it.
    assert catalog.model_facts(spec).context_window is None
    assert spec not in catalog.CATALOG._cache and spec not in catalog.CATALOG.stored_specs()


def test_a_custom_model_takes_its_models_dev_match():
    catalog = importlib.import_module("harness.models.catalog")
    facts = catalog.model_facts(f"{CUSTOM}:openai/gpt-4o", _credentials({"openai/gpt-4o": {}}))
    assert facts.context_window == 128000 and facts.sources["context_window"] == "models.dev"
    assert catalog.CATALOG.dev_match("gpt-4o")[0] == "openai:gpt-4o"
    assert catalog.CATALOG.dev_match("nothing-like-it") is None


# --- validate ------------------------------------------------------------------------------

async def test_validate_goes_through_the_egress_client_and_reports_facts(
    agents_service, client, internal_headers, monkeypatch,
):
    endpoint_module = importlib.import_module("harness.models.providers.endpoint")
    providers_util = importlib.import_module("utils.providers")
    calls: list[httpx.Request] = []
    made: list[dict] = []

    def respond(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, json={"object": "list", "data": [
            {"id": "qwen", "max_model_len": 32768}, {"id": "openai/gpt-4o"}, {"id": "mystery"},
        ]})

    def egress_client(**kwargs):
        made.append(kwargs)
        assert kwargs.pop("endpoint") is True  # the custom-server URL rules, not MCP's
        return _REAL_ASYNC_CLIENT(transport=httpx.MockTransport(respond), **kwargs)

    async def never(*args, **kwargs):
        raise AssertionError("a custom server's list must never reach the platform catalogue")

    monkeypatch.setattr(endpoint_module, "mcp_http_client", egress_client)
    monkeypatch.setattr(providers_util, "record_provider_facts", never)
    headers = _headers(internal_headers, {CUSTOM: "sk-custom"}, {CUSTOM: _endpoint()})
    response = await client.post(f"/providers/{CUSTOM}/validate", headers=headers)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["valid"] is True and body["models"] == ["mystery", "openai/gpt-4o", "qwen"]
    assert body["facts"]["qwen"] == {"context_window": 32768, "context_source": "server"}
    gpt = body["facts"]["openai/gpt-4o"]
    assert gpt["context_window"] == 128000 and gpt["context_source"] == "models.dev" and gpt["name"] == "GPT-4o"
    assert body["facts"]["mystery"] == {"context_window": None, "context_source": None}
    [request] = calls
    assert str(request.url) == f"{BASE}/models" and request.headers["authorization"] == "Bearer sk-custom"
    assert len(made) == 1
    catalog = importlib.import_module("harness.models.catalog")
    assert not any(spec.startswith("endpoint:custom-") for spec in catalog.CATALOG.stored_specs())


async def test_validate_of_a_custom_server_without_a_proxy_is_unreachable(
    agents_service, client, internal_headers, monkeypatch,
):
    monkeypatch.setattr(agents_service.settings_module.settings.mcp, "mcp_gateway_url", "")
    headers = _headers(internal_headers, {CUSTOM: ""}, {CUSTOM: _endpoint()})
    response = await client.post(f"/providers/{CUSTOM}/validate", headers=headers)
    assert response.json() == {"valid": False, "reason": "unreachable", "models": [], "facts": {}, "message": None}


async def test_validate_of_a_custom_server_without_its_endpoint_is_404(client, internal_headers):
    headers = _headers(internal_headers, {CUSTOM: ""}, None)
    assert (await client.post(f"/providers/{CUSTOM}/validate", headers=headers)).status_code == 404


# --- background tasks ----------------------------------------------------------------------

async def test_a_task_gets_its_owner_s_custom_servers_from_the_bridge(agents_service, monkeypatch):
    access = importlib.import_module("utils.mcp_access")
    monkeypatch.setattr(importlib.import_module("core.http.peers"), "get_httpx_verify", lambda: True)
    answer = {"mcp_access": None, "providers": {CUSTOM: "sk-c", "openai": "sk-o"},
              "endpoints": {CUSTOM: _endpoint(models={"qwen": {"context_window": 32768}})}}
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: _REAL_ASYNC_CLIENT(
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json=answer)), **kwargs))
    keys = await access.fetch_background_provider_credentials(user_id="u1", task_id="task-1")
    assert keys.endpoint(CUSTOM).base_url == BASE and keys.endpoint(CUSTOM).models["qwen"].context_window == 32768


async def test_a_task_with_a_bad_endpoint_gets_no_keys(agents_service, monkeypatch):
    access = importlib.import_module("utils.mcp_access")
    monkeypatch.setattr(importlib.import_module("core.http.peers"), "get_httpx_verify", lambda: True)
    answer = {"providers": {CUSTOM: ""}, "endpoints": {CUSTOM: _endpoint("ftp://10.0.0.1/v1")}}
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: _REAL_ASYNC_CLIENT(
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json=answer)), **kwargs))
    assert not await access.fetch_background_provider_credentials(user_id="u1", task_id="task-1")


def test_a_saved_custom_model_is_the_bridge_s_to_vouch_for():
    user_agents = importlib.import_module("harness.abstractions.user_agents")
    credentials = importlib.import_module("harness.models.credentials")
    # A save carries no endpoints: the bridge already checked the server is the user's.
    assert user_agents.is_offered_model(f"{CUSTOM}:qwen")
    # A call that carries it judges by its facts: no window known, not usable.
    with credentials.credentials_bound(_credentials({"qwen": {}})):
        assert not user_agents.is_offered_model(f"{CUSTOM}:qwen")
    with credentials.credentials_bound(_credentials({"qwen": {"context_window": 4096}})):
        assert user_agents.is_offered_model(f"{CUSTOM}:qwen")
