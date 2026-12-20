"""Custom model servers per user (plan 47 §3.12, decision 1).

Pinned here:

* the **URL shape check** before saving: https on 443 only, no userinfo,
  query or fragment, no private / loopback / link-local / CGNAT IP literal,
  no ``localhost``, single-label, ``.internal`` or ``.local`` name — refused
  with ``422 custom_server_url_invalid`` and nothing stored or called;
* **add** = server row + provider row (+ sealed key) + an immediate test, one
  transaction: a rejected key stores nothing; a key needs the fresh sign-in,
  a keyless add does not; 10 per user; names unique per user;
* the **lifecycle** of the built-ins (validated → on → off → broken → removed)
  on the server's provider id, and the model facts of the test (the server's
  own window, a models.dev match, or the window the user typed);
* **ownership**: another user cannot see, test, key, edit, remove or use a
  server, and it never appears in their pickers;
* **delivery**: ``X-Provider-Endpoints`` is built from the owner's row at send
  time (base URL, ``egress: true``, only the models the call needs), next to
  the key; the background answer carries the same; never a key in it;
* moving a server switches it off and re-tests it (fresh sign-in with a key);
* the export rows (no key) and the purge.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import select

from engine.account.data_export import archive as export_archive
from engine.account.data_export import limits as export_limits
from engine.account.data_export import queries as export_queries
from engine.account.data_export import stream as export_stream
import engine.account.model_servers as model_servers
from engine.account.providers import access as provider_access
from engine.account.providers import daily_check as provider_daily_check
from engine.account.providers import delivery as provider_delivery
from engine.account.providers import lifecycle as provider_lifecycle
from engine.account.providers import export as provider_export
import engine.account.user_secrets as user_secrets
from core.auth.session import AuthContext, require_session
from core.database import UserModelServerTable, UserProviderTable, UserSecretTable, UserTable
from core.settings import ProviderSettings, settings
from engine.account.step_up import grant_secrets_window
from engine.agents import model_availability
from utils.public_url import PublicUrlRefused, normalize_server_url

SERVER_ID = "custom-0123456789abcdef"
PROVIDER = f"endpoint:{SERVER_ID}"
KEY = "sk-custom-server-key-0123456789"
VERSIONS = (
    Path(__file__).resolve().parents[3] / "magenticx" / "dialogue_bridge" / "core" / "database" / "migrations" / "versions"
)


def _url(user_id: str, *rest: str) -> str:
    return "/".join([f"/v1/providers/{user_id}", *rest])


# ---------------------------------------------------------------------------
# The URL shape check
# ---------------------------------------------------------------------------
@pytest.mark.parametrize("raw, expected", [
    ("https://llm.example.com/v1", "https://llm.example.com/v1"),
    ("HTTPS://LLM.Example.COM/v1/", "https://llm.example.com/v1"),
    ("https://llm.example.com:443", "https://llm.example.com"),
    ("https://openrouter.ai/api/v1", "https://openrouter.ai/api/v1"),
    ("https://8.8.8.8/v1", "https://8.8.8.8/v1"),
    ("http://llm.example.com/v1", "http://llm.example.com/v1"),          # plain http (vLLM, Ollama)
    ("HTTP://LLM.example.com:80/v1/", "http://llm.example.com/v1"),
    ("http://8.8.8.8:8000/v1", "http://8.8.8.8:8000/v1"),                 # their own port
    ("https://llm.example.com:8443/v1", "https://llm.example.com:8443/v1"),
])
def test_a_public_url_is_kept_in_canonical_form(raw, expected):
    assert normalize_server_url(raw) == expected


@pytest.mark.parametrize("raw", [
    "https://user:pass@llm.example.com/v1",        # credentials in the URL
    "http://llm.example.com:0/v1",                 # no such port
    "https://llm.example.com/v1?key=1",            # query
    "https://llm.example.com/v1#x",                # fragment
    "https://localhost/v1",
    "https://api.localhost/v1",
    "https://127.0.0.1/v1",                        # loopback
    "http://10.0.0.5:8000/v1",                     # private
    "https://192.168.1.20/v1",
    "https://172.16.0.1/v1",
    "https://169.254.169.254/latest",              # link-local (cloud metadata)
    "https://100.64.0.1/v1",                       # CGNAT (Tailscale)
    "https://[::1]/v1",
    "https://[fd00::1]/v1",                        # IPv6 unique local
    "https://[::ffff:10.0.0.1]/v1",                # IPv4-mapped private
    "https://0.0.0.0/v1",
    "http://vllm:8000/v1",                         # a single label: a Docker service name
    "https://agents/v1",
    "https://model.internal/v1",
    "https://printer.local/v1",
    "https://127.1/v1",                            # IPv4 in disguise
    "https://0x7f.1/v1",
    "ftp://llm.example.com",
    "",
])
def test_a_private_local_or_malformed_url_is_refused(raw):
    with pytest.raises(PublicUrlRefused):
        normalize_server_url(raw, allow_private=False)


@pytest.mark.parametrize("raw, expected", [
    ("http://host.docker.internal:8000/v1", "http://host.docker.internal:8000/v1"),
    ("http://192.168.1.20:8000/v1", "http://192.168.1.20:8000/v1"),
    ("http://vllm:8000/v1", "http://vllm:8000/v1"),
    ("http://localhost:11434/v1", "http://localhost:11434/v1"),
])
def test_the_local_stack_may_use_a_laptop_or_lan_server(raw, expected):
    assert normalize_server_url(raw, allow_private=True) == expected


@pytest.mark.parametrize("raw", [
    "http://169.254.169.254/latest",               # cloud metadata, never
    "http://[fe80::1]/v1",
    "http://0.0.0.0:8000/v1",
    "http://224.0.0.1/v1",
    "http://user:pw@192.168.1.20/v1",
])
def test_even_the_local_stack_refuses_metadata_and_non_hosts(raw):
    with pytest.raises(PublicUrlRefused):
        normalize_server_url(raw, allow_private=True)


def test_private_servers_may_be_saved_by_default():
    # The egress proxy, not this check, keeps them unreachable on Dennis.
    assert ProviderSettings().custom_servers_allow_private is True


def test_an_admin_endpoint_may_not_use_the_custom_prefix(monkeypatch):
    monkeypatch.setenv("LLM_ENDPOINTS", json.dumps([{"id": "custom-abc", "name": "Sneaky"}]))
    with pytest.raises(ValueError):
        ProviderSettings()


def test_the_migration_follows_the_embedding_model_one():
    text = (VERSIONS / "0069_user_model_servers.py").read_text(encoding="utf-8")
    assert 'revision: str = "0069_user_model_servers"' in text
    assert 'down_revision: str | None = "0068_user_embedding_model"' in text
    assert 'ondelete="CASCADE"' in text


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------
class Session:
    """The route's session (switchable between users) and its fresh-sign-in window."""

    def __init__(self, user_id: str) -> None:
        self.ctx = AuthContext(id="sid-custom-servers", user_id=user_id, is_active=True,
                               expires_at=datetime.now(timezone.utc) + timedelta(hours=1))

    async def window(self) -> None:
        await grant_secrets_window(self.ctx.id)


@pytest.fixture
def session(app, seeded_user, monkeypatch, session_factory, real_providers):
    control = Session(seeded_user.id)

    async def session_override():
        return control.ctx

    app.dependency_overrides[require_session] = session_override
    monkeypatch.setattr(user_secrets, "SessionLocal", session_factory)
    for provider_module in (provider_delivery, provider_lifecycle, provider_daily_check):
        monkeypatch.setattr(provider_module, "SessionLocal", session_factory)
    ids = iter([SERVER_ID, "custom-1111111111111111", "custom-2222222222222222", "custom-3333333333333333"])
    monkeypatch.setattr(model_servers, "new_server_id", lambda: next(ids))
    return control


@pytest.fixture
def server_api(agents_service):
    """The agents service's validate route for the custom server: answers per key, records the calls."""
    state: dict[str, Any] = {"answer": {"valid": True, "reason": "ok", "models": [], "facts": {}}, "calls": []}

    def handler(request: httpx.Request) -> httpx.Response:
        state["calls"].append(request)
        return httpx.Response(200, json=state["answer"])

    for server_id in (SERVER_ID, "custom-1111111111111111", "custom-2222222222222222"):
        agents_service.on("POST", f"/providers/endpoint:{server_id}/validate", handler)
    agents_service.on("GET", "/catalog/models", httpx.Response(200, json=[]))

    def answer(reason: str = "ok", models: list[str] | None = None, facts: dict | None = None) -> None:
        state["answer"] = {"valid": reason == "ok", "reason": reason, "models": models or [], "facts": facts or {}}

    answer.calls = state["calls"]  # type: ignore[attr-defined]
    return answer


@pytest.fixture
async def stranger(session_factory):
    async with session_factory() as db:
        user = UserTable(username="custom-server-stranger", oidc_subject="oid-stranger", is_active=True)
        db.add(user)
        await db.commit()
        await db.refresh(user)
        return user


LLAMA_FACTS = {
    "llama-3.3-70b": {"context_window": 131072, "context_source": "server"},
    "openai/gpt-4o": {"context_window": 128000, "context_source": "models.dev", "reasoning": False,
                      "tool_calling": True, "inputs": ["text", "image"]},
    "mystery-model": {"context_window": None, "context_source": None},
}


async def _add(client, user_id: str, *, name: str = "Team vLLM", url: str = "https://llm.example.com/v1/",
               key: str | None = None) -> httpx.Response:
    body: dict[str, Any] = {"name": name, "baseUrl": url}
    if key is not None:
        body["apiKey"] = key
    return await client.post(_url(user_id, "custom-servers"), json=body)


async def _server(session_factory, server_id: str = SERVER_ID) -> UserModelServerTable | None:
    async with session_factory() as db:
        return await db.get(UserModelServerTable, server_id)


async def _secrets(session_factory, user_id: str) -> list[str]:
    async with session_factory() as db:
        return list((await db.execute(select(UserSecretTable.purpose).where(
            UserSecretTable.user_id == user_id))).scalars())


# ---------------------------------------------------------------------------
# Add
# ---------------------------------------------------------------------------
async def test_adding_a_keyless_server_tests_it_through_the_egress_definition(
    client, session, seeded_user, session_factory, server_api,
):
    server_api(models=list(LLAMA_FACTS), facts=LLAMA_FACTS)
    response = await _add(client, seeded_user.id)
    assert response.status_code == 201, response.text
    body = response.json()
    assert (body["id"], body["kind"], body["name"], body["state"], body["needsKey"]) == (
        PROVIDER, "custom", "Team vLLM", "active", False)
    assert (body["baseUrl"], body["baseUrlHost"], body["modelCount"]) == (
        "https://llm.example.com/v1", "llm.example.com", 2)  # offered chat models: mystery-model has no window
    assert body["serverModels"] == [
        {"id": "llama-3.3-70b", "contextWindow": 131072, "contextSource": "server"},
        {"id": "mystery-model", "contextWindow": None, "contextSource": None},
        {"id": "openai/gpt-4o", "contextWindow": 128000, "contextSource": "models.dev"},
    ]
    # The test call: an empty key, and the server's definition (no models) in the second header.
    [call] = server_api.calls
    assert json.loads(call.headers["x-provider-credentials"]) == {PROVIDER: ""}
    assert json.loads(call.headers["x-provider-endpoints"]) == {
        PROVIDER: {"base_url": "https://llm.example.com/v1", "egress": True, "models": {}}
    }
    assert await _secrets(session_factory, seeded_user.id) == []


async def test_adding_a_server_with_a_key_needs_the_fresh_sign_in(
    client, session, seeded_user, session_factory, server_api,
):
    refused = await _add(client, seeded_user.id, key=KEY)
    assert refused.status_code == 403 and refused.json()["detail"]["code"] == "step_up_required"
    assert await _server(session_factory) is None and server_api.calls == []
    await session.window()
    server_api(models=["llama-3.3-70b"], facts={"llama-3.3-70b": LLAMA_FACTS["llama-3.3-70b"]})
    added = await _add(client, seeded_user.id, key=KEY)
    assert added.status_code == 201 and added.json()["needsKey"] is True
    assert KEY not in added.text
    assert json.loads(server_api.calls[-1].headers["x-provider-credentials"]) == {PROVIDER: KEY}
    assert await _secrets(session_factory, seeded_user.id) == [f"llm_provider:{PROVIDER}:api_key"]


async def test_a_rejected_key_stores_no_server_no_row_and_no_secret(
    client, session, seeded_user, session_factory, server_api,
):
    await session.window()
    server_api(reason="auth")
    response = await _add(client, seeded_user.id, key=KEY)
    assert response.status_code == 422 and response.json()["detail"]["code"] == "provider_key_rejected"
    assert await _server(session_factory) is None
    assert await _secrets(session_factory, seeded_user.id) == []
    async with session_factory() as db:
        assert (await db.execute(select(UserProviderTable))).first() is None


async def test_a_refused_url_stores_nothing_and_calls_nobody(client, session, seeded_user, session_factory, server_api):
    for url in ("ftp://llm.example.com/v1", "http://169.254.169.254/v1", "http://0.0.0.0:8000/v1", "https://a.example.com/v1?k=1"):
        response = await _add(client, seeded_user.id, url=url)
        assert response.status_code == 422
        assert response.json()["detail"]["code"] == "custom_server_url_invalid"
        assert response.json()["detail"]["message"]
    assert await _server(session_factory) is None and server_api.calls == []


async def test_names_are_unique_per_user_and_servers_are_limited(
    client, session, seeded_user, session_factory, server_api, monkeypatch,
):
    assert (await _add(client, seeded_user.id)).status_code == 201
    taken = await _add(client, seeded_user.id, name="team VLLM", url="https://other.example.com")
    assert taken.status_code == 422 and taken.json()["detail"]["code"] == "custom_server_name_taken"
    monkeypatch.setattr(settings.providers, "custom_servers_max", 1)
    limit = await _add(client, seeded_user.id, name="Second", url="https://other.example.com")
    assert limit.status_code == 409 and limit.json()["detail"]["code"] == "custom_server_limit"


# ---------------------------------------------------------------------------
# Lifecycle, pickers, context windows
# ---------------------------------------------------------------------------
async def test_the_server_joins_the_pickers_once_on_and_a_typed_window_makes_a_model_offered(
    client, session, seeded_user, session_factory, server_api, agents_service,
):
    server_api(models=list(LLAMA_FACTS), facts=LLAMA_FACTS)
    uid = seeded_user.id
    await _add(client, uid)
    off = await client.patch(_url(uid, PROVIDER), json={"enabled": False})
    assert off.json()["state"] == "inactive"
    assert (await client.get(_url(uid, "models"))).json() == {"providers": []}  # off: not in the pickers
    on = await client.patch(_url(uid, PROVIDER), json={"enabled": True})
    assert on.json()["state"] == "active"

    groups = (await client.get(_url(uid, "models"))).json()["providers"]
    assert [(g["id"], g["name"]) for g in groups] == [(PROVIDER, "Team vLLM")]
    specs = [m["spec"] for m in groups[0]["models"]]
    assert sorted(specs) == [f"{PROVIDER}:llama-3.3-70b", f"{PROVIDER}:openai/gpt-4o"]  # no window → not offered

    typed = await client.patch(_url(uid, "custom-servers", SERVER_ID, "models"),
                               json={"model": "mystery-model", "contextWindow": 32768})
    assert typed.status_code == 200
    assert {"id": "mystery-model", "contextWindow": 32768, "contextSource": "user"} in typed.json()["serverModels"]
    groups = (await client.get(_url(uid, "models"))).json()["providers"]
    assert f"{PROVIDER}:mystery-model" in [m["spec"] for m in groups[0]["models"]]
    # A save naming one of them passes the picker rule; an unknown model does not.
    async with session_factory() as db:
        await model_availability.check_specs_offered(db, uid, [f"{PROVIDER}:mystery-model"])
        with pytest.raises(Exception) as refused:
            await model_availability.check_specs_offered(db, uid, [f"{PROVIDER}:not-listed"])
    assert getattr(refused.value, "status_code", None) == 422

    unknown = await client.patch(_url(uid, "custom-servers", SERVER_ID, "models"),
                                 json={"model": "nope", "contextWindow": 32768})
    assert unknown.status_code == 422 and unknown.json()["detail"]["code"] == "custom_model_unknown"
    # A re-test keeps the window the user typed.
    await client.post(_url(uid, PROVIDER, "test"))
    entry = model_servers.server_models(await _server(session_factory))["mystery-model"]
    assert entry["user_context_window"] == 32768


async def test_turn_off_broken_and_remove_like_any_provider(
    client, session, seeded_user, session_factory, server_api,
):
    uid = seeded_user.id
    await session.window()
    server_api(models=["llama-3.3-70b"], facts={"llama-3.3-70b": LLAMA_FACTS["llama-3.3-70b"]})
    await _add(client, uid, key=KEY)
    await client.patch(_url(uid, PROVIDER), json={"enabled": True})
    assert (await client.patch(_url(uid, PROVIDER), json={"enabled": False})).json()["state"] == "inactive"
    await client.patch(_url(uid, PROVIDER), json={"enabled": True})
    server_api(reason="auth")
    assert (await client.post(_url(uid, PROVIDER, "test"))).json()["state"] == "broken"
    with pytest.raises(provider_access.ProviderAccessError) as blocked:
        await provider_delivery.credentials_for(uid, [PROVIDER])
    assert blocked.value.code == "provider_key_invalid"
    assert "Team vLLM" in blocked.value.message  # the server's name, never its id

    removed = await client.delete(_url(uid, "custom-servers", SERVER_ID))
    assert removed.status_code == 204
    assert await _server(session_factory) is None
    assert await _secrets(session_factory, uid) == []
    listing = (await client.get(_url(uid))).json()["providers"]
    assert PROVIDER not in [p["id"] for p in listing]


async def test_removing_a_server_needs_the_fresh_sign_in(client, session, seeded_user, session_factory, server_api):
    await _add(client, seeded_user.id)
    refused = await client.delete(_url(seeded_user.id, "custom-servers", SERVER_ID))
    assert refused.status_code == 403
    assert await _server(session_factory) is not None


async def test_moving_a_keyed_server_needs_the_sign_in_switches_it_off_and_retests(
    client, session, seeded_user, session_factory, server_api, monkeypatch,
):
    uid = seeded_user.id
    await session.window()
    server_api(models=["llama-3.3-70b"], facts={"llama-3.3-70b": LLAMA_FACTS["llama-3.3-70b"]})
    await _add(client, uid, key=KEY)
    await client.patch(_url(uid, PROVIDER), json={"enabled": True})

    async def closed(_sid):
        return False

    monkeypatch.setattr("engine.account.custom_servers.has_secrets_window", closed)
    refused = await client.patch(_url(uid, "custom-servers", SERVER_ID), json={"baseUrl": "https://new.example.org/v1"})
    assert refused.status_code == 403
    assert (await _server(session_factory)).base_url == "https://llm.example.com/v1"
    # A rename needs no sign-in.
    renamed = await client.patch(_url(uid, "custom-servers", SERVER_ID), json={"name": "Lab vLLM"})
    assert (renamed.status_code, renamed.json()["name"], renamed.json()["state"]) == (200, "Lab vLLM", "active")

    async def open_window(_sid):
        return True

    monkeypatch.setattr("engine.account.custom_servers.has_secrets_window", open_window)
    moved = await client.patch(_url(uid, "custom-servers", SERVER_ID), json={"baseUrl": "https://new.example.org/v1"})
    assert moved.status_code == 200
    assert (moved.json()["state"], moved.json()["baseUrlHost"]) == ("validated", "new.example.org")  # off, re-tested
    assert json.loads(server_api.calls[-1].headers["x-provider-endpoints"])[PROVIDER]["base_url"] == (
        "https://new.example.org/v1")
    bad = await client.patch(_url(uid, "custom-servers", SERVER_ID), json={"baseUrl": "http://169.254.169.254"})
    assert bad.status_code == 422 and bad.json()["detail"]["code"] == "custom_server_url_invalid"


# ---------------------------------------------------------------------------
# Ownership
# ---------------------------------------------------------------------------
async def test_another_user_can_neither_see_nor_touch_nor_use_the_server(
    client, session, seeded_user, stranger, session_factory, server_api, agents_service,
):
    server_api(models=list(LLAMA_FACTS), facts=LLAMA_FACTS)
    await _add(client, seeded_user.id)
    await client.patch(_url(seeded_user.id, PROVIDER), json={"enabled": True})

    # The stranger signs in.
    session.ctx = AuthContext(id="sid-stranger", user_id=stranger.id, is_active=True,
                              expires_at=datetime.now(timezone.utc) + timedelta(hours=1))
    await session.window()
    sid = stranger.id
    listing = (await client.get(_url(sid))).json()["providers"]
    assert PROVIDER not in [p["id"] for p in listing]
    assert (await client.get(_url(sid, "models"))).json() == {"providers": []}
    calls_before = len(server_api.calls)
    assert (await client.post(_url(sid, PROVIDER, "test"))).status_code == 404
    assert (await client.put(_url(sid, PROVIDER, "key"), json={"apiKey": KEY})).status_code == 404
    assert (await client.patch(_url(sid, PROVIDER), json={"enabled": True})).status_code == 404
    assert (await client.patch(_url(sid, "custom-servers", SERVER_ID), json={"name": "Mine"})).status_code == 404
    assert (await client.patch(_url(sid, "custom-servers", SERVER_ID, "models"),
                               json={"model": "mystery-model", "contextWindow": 4096})).status_code == 404
    assert (await client.delete(_url(sid, "custom-servers", SERVER_ID))).status_code == 404
    assert (await client.delete(_url(sid, PROVIDER))).status_code == 404
    assert (await client.put(_url(sid, "embedding-model"), json={"spec": f"{PROVIDER}:llama-3.3-70b"})).status_code == 404
    assert len(server_api.calls) == calls_before
    # Never delivered for another user: their call is refused before any key or URL is read.
    with pytest.raises(provider_access.ProviderAccessError):
        await provider_delivery.credentials_for(sid, [PROVIDER])
    assert (await provider_delivery.all_active_credentials(sid, run_id=None, needed=[PROVIDER])).endpoints == {}
    async with session_factory() as db:
        assert (await db.get(UserModelServerTable, SERVER_ID)).name == "Team vLLM"


# ---------------------------------------------------------------------------
# Delivery
# ---------------------------------------------------------------------------
async def test_delivery_reads_the_owners_row_at_send_time_and_sends_only_needed_models(
    client, session, seeded_user, session_factory, server_api,
):
    uid = seeded_user.id
    await session.window()
    server_api(models=list(LLAMA_FACTS), facts=LLAMA_FACTS)
    await _add(client, uid, key=KEY)
    await client.patch(_url(uid, PROVIDER), json={"enabled": True})

    keys = await provider_delivery.credentials_for(uid, [PROVIDER], run_id="run-1", specs=[f"{PROVIDER}:llama-3.3-70b"])
    assert dict(keys) == {PROVIDER: KEY}
    assert keys.endpoints == {PROVIDER: {"base_url": "https://llm.example.com/v1", "egress": True,
                                         "models": {"llama-3.3-70b": {"kind": "chat", "context_window": 131072}}}}
    headers = provider_delivery.credentials_header(keys)
    assert json.loads(headers["X-Provider-Endpoints"]) == keys.endpoints
    assert KEY not in headers["X-Provider-Endpoints"] and KEY not in repr(keys)
    assert "llm.example.com" not in repr(keys)

    # The definition is the row's at send time: a moved server is sent with its new URL.
    async with session_factory() as db:
        row = await db.get(UserModelServerTable, SERVER_ID)
        row.base_url = "https://moved.example.com/v1"
        await db.commit()
    again = await provider_delivery.credentials_for(uid, [PROVIDER], specs=[f"{PROVIDER}:llama-3.3-70b"])
    assert again.endpoints[PROVIDER]["base_url"] == "https://moved.example.com/v1"

    # Every offered model when the call names none (a background task's body); never an unoffered one.
    background = await provider_delivery.all_active_credentials(uid, run_id="task-1", needed=[PROVIDER])
    assert sorted(background.endpoints[PROVIDER]["models"]) == ["llama-3.3-70b", "openai/gpt-4o"]
    # A side call on a custom server's model (the agent's main model) gets that server alone.
    side = await provider_delivery.side_call_credentials(uid, f"{PROVIDER}:llama-3.3-70b", kind="title")
    assert dict(side) == {PROVIDER: KEY}
    assert list(side.endpoints[PROVIDER]["models"]) == ["llama-3.3-70b"]
    # A platform provider alone sends no second header.
    assert "X-Provider-Endpoints" not in provider_delivery.credentials_header({"openai": "sk-x"})


# ---------------------------------------------------------------------------
# Export and purge
# ---------------------------------------------------------------------------
async def test_export_rows_carry_no_key_and_the_purge_removes_the_servers(
    client, session, seeded_user, session_factory, server_api, monkeypatch,
):
    uid = seeded_user.id
    await session.window()
    server_api(models=["llama-3.3-70b"], facts={"llama-3.3-70b": LLAMA_FACTS["llama-3.3-70b"]})
    await _add(client, uid, key=KEY)
    for export_module in (export_limits, export_queries, export_archive, export_stream):
        monkeypatch.setattr(export_module, "SessionLocal", session_factory)
    rows = [row async for row in export_queries._model_server_rows(uid)]
    assert [(r["id"], r["name"], r["base_url"], r["needs_key"]) for r in rows] == [
        (SERVER_ID, "Team vLLM", "https://llm.example.com/v1", True)]
    assert KEY not in json.dumps(rows, default=str)
    async with session_factory() as db:
        removed = await provider_export.purge_user(db, uid)
        await db.commit()
    assert removed == 2  # the provider row and the server
    assert await _server(session_factory) is None
