"""Workflow fetch steps' secret header values and response masking (plan 50 §9, R11).

Pins, on the agents side:

* the run header ``X-Workflow-Header-Secrets`` parses strictly, never prints
  or pickles its values, and a malformed one is a 422 without an echo;
* a ``[saved secret]`` header is swapped for the leg's value only when the
  request is sent — the stored ``node_input`` still masks it — and a missing
  value fails the step ``fetch_secret_missing``;
* the stored ``node_output`` masks token-looking fields of the response body
  while the run's state keeps the real response for later steps;
* ``scrub_spec`` / ``blank_literal_secrets`` keep references and templates,
  and the key derivation matches the bridge's;
* the data export carries no literal secret header value.
"""
from __future__ import annotations

import base64
import importlib
import json
import pickle
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException
from langgraph.checkpoint.memory import InMemorySaver
from starlette.requests import Request

TOKEN = "Bearer sk-live-0123456789abcdef"
PUBLIC_IP = "93.184.216.34"


@pytest.fixture
def wf(agents_service):
    return SimpleNamespace(
        hs=importlib.import_module("harness.workflows.header_secrets"),
        fetch=importlib.import_module("harness.workflows.nodes.fetch"),
        base=importlib.import_module("harness.workflows.nodes.base"),
        spec=importlib.import_module("harness.workflows.spec"),
        errors=importlib.import_module("harness.workflows.errors"),
        ssrf=importlib.import_module("harness.workflows.ssrf"),
        compiler=importlib.import_module("harness.workflows.compiler"),
        runner=importlib.import_module("harness.workflows.runner"),
    )


def _encode(values: dict) -> str:
    return base64.urlsafe_b64encode(json.dumps(values).encode()).decode().rstrip("=")


def _mount(wf, monkeypatch, handler):
    """Route the fetch node to ``handler``; returns the list of sent requests."""
    sent: list[httpx.Request] = []

    def record(request: httpx.Request) -> httpx.Response:
        sent.append(request)
        return handler(request)

    transport = httpx.MockTransport(record)

    async def resolve(host, port):
        return [PUBLIC_IP]

    monkeypatch.setattr(wf.ssrf, "resolve_host", resolve)
    monkeypatch.setattr(wf.fetch, "make_client",
                        lambda timeout: httpx.AsyncClient(transport=transport, follow_redirects=False, trust_env=False))
    return sent


async def _run_fetch(wf, config):
    spec = wf.spec.WorkflowSpec.model_validate({"version": 1, "name": "t", "nodes": [{"id": "start", "kind": "trigger.manual"}]})
    node = wf.fetch.FetchNode(wf.spec.NodeSpec(id="get", kind="fetch", config=config), spec)
    ctx = wf.base.NodeContext(
        node_id="get", execution_id="get#1", iteration=1, parent_execution_id=None,
        run=wf.base.RunInfo("r", "t", "u", "w", 1), config=node.config, scope={}, emitter=None, writer=None,
        timeout_seconds=node.effective_timeout(),
    )
    return node, await node.run({}, ctx)


# -- the run header ---------------------------------------------------------------


def test_the_header_parses_and_never_shows_its_values(wf):
    secrets = wf.hs.HeaderSecrets.from_header(_encode({"get:authorization": TOKEN}))
    assert secrets.get("get", "AUTHORIZATION") == TOKEN and secrets.get("other", "Authorization") is None
    assert "sk-live" not in repr(secrets) and "sk-live" not in str(secrets)
    with pytest.raises(TypeError):
        pickle.dumps(secrets)
    assert len(wf.hs.HeaderSecrets.from_header(None)) == 0


@pytest.mark.parametrize("raw", [
    "%%%", _encode(["x"]), _encode({"get:authorization": 1}), _encode({"bad key": "v"}),
    _encode({"get:authorization": "a\nb"}), "A" * (24 * 1024 + 1),
])
def test_a_malformed_header_is_refused_without_an_echo(wf, raw):
    with pytest.raises(ValueError) as caught:
        wf.hs.HeaderSecrets.from_header(raw)
    assert "sk-live" not in str(caught.value)


async def test_the_route_dependency_binds_or_422s(wf):
    def request(value: str) -> Request:
        return Request({"type": "http", "headers": [(wf.hs.HEADER.lower().encode(), value.encode())]})

    await wf.hs.bind_request_header_secrets(request(_encode({"get:authorization": TOKEN})))
    assert wf.hs.resolve("get", "Authorization") == TOKEN
    with pytest.raises(HTTPException) as caught:
        await wf.hs.bind_request_header_secrets(request("%%%"))
    assert caught.value.status_code == 422 and caught.value.detail["code"] == "header_secrets_invalid"


def test_the_key_matches_the_bridge_rule(wf):
    assert wf.hs.secret_key("get", "X-Api-Key") == "get:x-api-key"
    hashed = wf.hs.secret_key("get", "X-Weird#Key")
    assert hashed.startswith("get:h-") and len(hashed) == len("get:h-") + 24
    assert wf.hs.secret_key("a" * 64, "x-" + "k" * 40).startswith("a" * 64 + ":h-")


# -- the fetch step ----------------------------------------------------------------


async def test_a_saved_secret_is_sent_but_never_shown(wf, monkeypatch):
    sent = _mount(wf, monkeypatch, lambda r: httpx.Response(200, json={"ok": True}))
    config = {"url": "https://api.acme.test/v1", "headers": {"Authorization": wf.hs.SECRET_REF, "Accept": "a/b"}}
    with wf.hs.header_secrets_bound(wf.hs.HeaderSecrets({"get:authorization": TOKEN})):
        node, result = await _run_fetch(wf, config)
    assert sent[0].headers["authorization"] == TOKEN and sent[0].headers["accept"] == "a/b"
    assert result.output["ok"] is True
    assert node.input_view(config)["headers"]["Authorization"] == wf.fetch.MASK


async def test_a_reference_without_a_value_fails_the_step(wf, monkeypatch):
    sent = _mount(wf, monkeypatch, lambda r: httpx.Response(200, json={}))
    with pytest.raises(wf.errors.NodeExecutionError) as caught:
        await _run_fetch(wf, {"url": "https://api.acme.test/v1", "headers": {"X-Api-Key": wf.hs.SECRET_REF}})
    assert caught.value.code == "fetch_secret_missing" and not sent


@pytest.mark.parametrize("body, masked", [
    ({"access_token": "t1", "author": "Ann", "key": "PROJ-1", "max_tokens": 5},
     {"access_token": "MASK", "author": "Ann", "key": "PROJ-1", "max_tokens": 5}),
    ({"data": [{"apiKey": "k", "id": 1}], "refreshToken": "r", "nextPageToken": None},
     {"data": [{"apiKey": "MASK", "id": 1}], "refreshToken": "MASK", "nextPageToken": None}),
    ({"Set-Cookie": "sid=1", "session_id": "s", "password": "p", "credentials": {"a": 1}},
     {"Set-Cookie": "MASK", "session_id": "MASK", "password": "MASK", "credentials": "MASK"}),
    ("access_token=abc&expires_in=3600", "access_token=MASK&expires_in=3600"),
    ("HTTP/1.1 200\nSet-Cookie: sid=abc; Path=/\nX: 1", "HTTP/1.1 200\nSet-Cookie: MASK\nX: 1"),
    ("plain text with a token word", "plain text with a token word"),
])
def test_the_stored_output_masks_credentials_in_the_body(wf, body, masked):
    node = wf.fetch.FetchNode(
        wf.spec.NodeSpec(id="get", kind="fetch", config={"url": "https://api.acme.test/"}),
        wf.spec.WorkflowSpec.model_validate({"version": 1, "name": "t", "nodes": [{"id": "start", "kind": "trigger.manual"}]}),
    )
    expected = json.loads(json.dumps(masked).replace("MASK", wf.fetch.MASK))
    view = node.output_view({"status": 200, "ok": True, "url": "u", "contentType": "x", "body": body})
    assert view["body"] == expected


async def test_events_are_masked_while_later_steps_get_the_real_response(wf, monkeypatch):
    _mount(wf, monkeypatch, lambda r: httpx.Response(200, json={"access_token": "tok-123456", "user": "ann"}))
    raw = {
        "version": 1, "name": "t",
        "nodes": [
            {"id": "start", "kind": "trigger.manual", "config": {}},
            {"id": "login", "kind": "fetch", "config": {"url": "https://api.acme.test/login"}},
            {"id": "done", "kind": "end", "config": {"outputs": {"len": "{{nodes.login.output.body.access_token}}"}}},
        ],
        "edges": [{"id": "e1", "source": "start", "target": "login"}, {"id": "e2", "source": "login", "target": "done"}],
    }
    compiled = wf.compiler.compile_workflow(wf.spec.WorkflowSpec.model_validate(raw), checkpointer=InMemorySaver())
    prepared = await wf.runner.prepare_run(
        compiled, run_id="run-1", thread_id="t1", owner_user_id="u1",
        workflow_id="11111111-1111-1111-1111-111111111111", version_no=1, inputs={}, resume=None, store=None,
    )
    events = []
    async for frame in prepared.stream():
        for line in frame.decode().splitlines():
            if line.startswith("data:"):
                events.append(json.loads(line[5:].strip()))
    outputs = {e["workflow"]["nodeId"]: e["value"] for e in events
               if e["type"] == "CUSTOM" and e["name"] == "workflow.node_output"}
    assert outputs["login"]["output"]["body"] == {"access_token": wf.fetch.MASK, "user": "ann"}
    # The end step read the real token from the run's state.
    assert outputs["done"]["output"] == {"len": "tok-123456"}


# -- spec helpers -------------------------------------------------------------------


def _spec(wf, headers):
    return {"version": 1, "name": "t", "nodes": [
        {"id": "start", "kind": "trigger.manual"},
        {"id": "get", "kind": "fetch", "config": {"url": "https://a.test/", "headers": headers}},
    ]}


def test_scrub_and_blank_keep_references_and_templates(wf):
    headers = {"Authorization": TOKEN, "X-Api-Key": wf.hs.SECRET_REF, "X-Token": "Bearer {{input.t}}", "Accept": "a"}
    scrubbed = wf.hs.scrub_spec(_spec(wf, headers))["nodes"][1]["config"]["headers"]
    assert scrubbed == {**headers, "Authorization": wf.hs.SECRET_REF}
    spec = _spec(wf, dict(headers))
    assert wf.hs.blank_literal_secrets(spec) == [("get", "Authorization")]
    assert spec["nodes"][1]["config"]["headers"]["Authorization"] == ""
    assert wf.hs.stored_headers(spec) == [("get", "X-Api-Key")]
    assert wf.hs.scrub_spec(None) is None and wf.hs.scrub_spec({"name": "x"}) == {"name": "x"}
