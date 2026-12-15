"""A provider's refusal is not an outage, and Anthropic workspaces (plan 47 §3.2).

A key check sorts the list call's answer three ways: ``auth`` (401/403),
``refused`` (400/402/404/409/422, with the provider's own words, the key
scrubbed) and ``unreachable`` (429, 5xx, timeouts, connection failures). An
Anthropic key scoped to several workspaces names one through
``X-Provider-Options``; it is sent as ``anthropic-workspace-id`` on the list
call and on every chat call.
"""
from __future__ import annotations

import importlib
import json

import httpx
import pytest

KEYS = "X-Provider-Credentials"
OPTIONS = "X-Provider-Options"
KEY = "sk-ant-secret-key-1234567890"

_REAL_ASYNC_CLIENT = httpx.AsyncClient

WORKSPACE_MESSAGE = (
    "This API key is not scoped to a workspace. Pass the anthropic-workspace-id header "
    f"(key {KEY} was used)."
)


def _serve(monkeypatch, handler):
    """Serve the providers' list calls from ``handler``; record what was sent."""
    calls: list[httpx.Request] = []

    def respond(request):
        calls.append(request)
        return handler(request)

    monkeypatch.setattr(httpx, "AsyncClient",
                        lambda **kwargs: _REAL_ASYNC_CLIENT(transport=httpx.MockTransport(respond), **kwargs))
    return calls


def _headers(internal_headers: dict[str, str], *, options: object = None) -> dict[str, str]:
    headers = {k: v for k, v in internal_headers.items() if k != KEYS}
    headers[KEYS] = json.dumps({"anthropic": KEY})
    if options is not None:
        headers[OPTIONS] = options if isinstance(options, str) else json.dumps(options)
    return headers


async def test_a_400_is_refused_with_the_provider_s_words_and_the_key_scrubbed(client, internal_headers, monkeypatch):
    _serve(monkeypatch, lambda request: httpx.Response(400, json={
        "type": "error", "error": {"type": "invalid_request_error", "message": WORKSPACE_MESSAGE},
    }))
    response = await client.post("/providers/anthropic/validate", headers=_headers(internal_headers))
    body = response.json()
    assert body["valid"] is False and body["reason"] == "refused"
    assert body["message"].startswith("This API key is not scoped to a workspace.")
    assert KEY not in response.text and "***" in body["message"]


async def test_a_401_is_auth_with_the_provider_s_words(client, internal_headers, monkeypatch):
    _serve(monkeypatch, lambda request: httpx.Response(401, json={
        "type": "error", "error": {"type": "authentication_error", "message": "invalid x-api-key"},
    }))
    body = (await client.post("/providers/anthropic/validate", headers=_headers(internal_headers))).json()
    assert body["reason"] == "auth" and body["message"] == "invalid x-api-key"


@pytest.mark.parametrize("answer", [
    lambda request: httpx.Response(503, json={"error": {"message": "overloaded"}}),
    lambda request: httpx.Response(429, json={"error": {"message": "slow down"}}),
    lambda request: (_ for _ in ()).throw(httpx.ReadTimeout("timed out", request=request)),
    lambda request: (_ for _ in ()).throw(httpx.ConnectError("refused", request=request)),
    lambda request: httpx.Response(200, text="not json"),
])
async def test_an_outage_is_unreachable_without_a_message(client, internal_headers, monkeypatch, answer):
    _serve(monkeypatch, answer)
    body = (await client.post("/providers/anthropic/validate", headers=_headers(internal_headers))).json()
    assert body["reason"] == "unreachable" and body["message"] is None


def test_the_provider_message_is_cleaned_and_bounded():
    base = importlib.import_module("harness.models.providers.base")
    noisy = json.dumps({"error": {"message": "line one\n\tline\x07 two " + "x" * 500 + KEY}}).encode()
    text = base.provider_message(noisy, [KEY])
    assert "\n" not in text and "\x07" not in text and "line one line two" in text
    assert len(text) <= base.MAX_MESSAGE_CHARS and KEY not in text
    assert base.provider_message(b"Not found", []) == "Not found"
    assert base.provider_message(b"<html>gateway</html>", []) is None
    assert base.provider_message(json.dumps({"error": "plain"}).encode(), []) == "plain"


async def test_the_workspace_is_sent_on_the_list_call(client, internal_headers, monkeypatch):
    calls = _serve(monkeypatch, lambda request: httpx.Response(200, json={"data": [], "has_more": False}))
    headers = _headers(internal_headers, options={"anthropic": {"workspace_id": "wrkspc_01AbC-d"}})
    body = (await client.post("/providers/anthropic/validate", headers=headers)).json()
    assert body["reason"] == "ok"
    [request] = calls
    assert request.headers["anthropic-workspace-id"] == "wrkspc_01AbC-d"


async def test_without_a_workspace_no_header_is_sent(client, internal_headers, monkeypatch):
    calls = _serve(monkeypatch, lambda request: httpx.Response(200, json={"data": [], "has_more": False}))
    await client.post("/providers/anthropic/validate", headers=_headers(internal_headers))
    assert "anthropic-workspace-id" not in calls[0].headers


def test_the_workspace_is_sent_on_every_chat_call():
    factory = importlib.import_module("harness.models.factory")
    credentials = importlib.import_module("harness.models.credentials")
    creds = credentials.ProviderCredentials.from_header(
        json.dumps({"anthropic": KEY}), None, json.dumps({"anthropic": {"workspace_id": "wrkspc_1"}})
    )
    model = factory.build_chat_model("anthropic:claude-sonnet-4-6", creds)
    assert model.default_headers["anthropic-workspace-id"] == "wrkspc_1"
    plain = factory.build_chat_model("anthropic:claude-sonnet-4-6", credentials.ProviderCredentials({"anthropic": KEY}))
    assert "anthropic-workspace-id" not in (plain.default_headers or {})


@pytest.mark.parametrize("options", [
    {"anthropic": {"workspace_id": "bad value!secret-token"}},
    {"anthropic": {"workspace_id": "x" * 101}},
    {"anthropic": {"region": "eu"}},
    {"openai": {"workspace_id": "w1"}},
    {"anthropic": "w1"},
    ["anthropic"],
    "{not json",
    {"anthropic": {"workspace_id": "w" * 100}, "pad": "y" * 3000},
])
async def test_bad_options_are_refused_without_echo(client, internal_headers, options):
    response = await client.post("/providers/anthropic/validate", headers=_headers(internal_headers, options=options))
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "provider_options_invalid"
    assert "secret-token" not in response.text and "bad value" not in response.text


async def test_a_task_gets_its_owner_s_provider_options(agents_service, monkeypatch):
    access = importlib.import_module("utils.mcp_access")
    monkeypatch.setattr(importlib.import_module("core.http.peers"), "get_httpx_verify", lambda: True)
    _serve(monkeypatch, lambda request: httpx.Response(200, json={
        "mcp_access": None, "providers": {"anthropic": KEY}, "options": {"anthropic": {"workspace_id": "wrkspc_9"}},
    }))
    keys = await access.fetch_background_provider_credentials(user_id="u1", task_id="task-1")
    assert keys.options("anthropic") == {"workspace_id": "wrkspc_9"}
    assert dict(keys.options("openai")) == {}
    assert "wrkspc_9" not in repr(keys)


async def test_a_task_with_bad_options_gets_no_keys(agents_service, monkeypatch):
    access = importlib.import_module("utils.mcp_access")
    monkeypatch.setattr(importlib.import_module("core.http.peers"), "get_httpx_verify", lambda: True)
    _serve(monkeypatch, lambda request: httpx.Response(200, json={
        "providers": {"anthropic": KEY}, "options": {"anthropic": {"workspace_id": "no spaces allowed"}},
    }))
    assert not await access.fetch_background_provider_credentials(user_id="u1", task_id="task-1")


async def test_a_custom_server_s_refusal_through_the_egress_client(client, internal_headers, monkeypatch):
    endpoint_module = importlib.import_module("harness.models.providers.endpoint")
    custom = "endpoint:custom-0123456789abcdef"
    monkeypatch.setattr(endpoint_module, "mcp_http_client", lambda endpoint=False, **kwargs: _REAL_ASYNC_CLIENT(
        transport=httpx.MockTransport(lambda request: httpx.Response(404, text="no such route: /v1/models")),
        **kwargs))
    headers = {k: v for k, v in internal_headers.items() if k != KEYS}
    headers[KEYS] = json.dumps({custom: "sk-custom-secret-123"})
    headers["X-Provider-Endpoints"] = json.dumps(
        {custom: {"base_url": "https://llm.example.com/v1", "egress": True, "models": {}}})
    body = (await client.post(f"/providers/{custom}/validate", headers=headers)).json()
    assert body["reason"] == "refused" and body["message"] == "no such route: /v1/models"
