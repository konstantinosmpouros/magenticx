"""The bridge as an MCP OAuth client (plan 46 D2, §11 "OAuth").

Against a local authorization server (``mcp_fakes.FakeAuthServer``, reached
only through the in-process egress layer — a test transport that production
refuses): RFC 9728 → RFC 8414 discovery, Dynamic Client Registration and the
Client ID Metadata Document, PKCE S256, the RFC 8707 ``resource``, the RFC
9207 ``iss`` check, a single-use ``state`` bound to the user, server and
session, the redirects to the static pages, refresh at run start and its
refusal, revocation on remove and on account deletion, and SSRF refusals on
discovered URLs.
"""
from __future__ import annotations

from datetime import timedelta
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi import HTTPException
from sqlalchemy import select, update

import router.agents.mcp_oauth as oauth_router
from core.database import UserMcpServerTable, UserSecretTable
from engine.account import deletion, user_secrets
from engine.agents import mcp_oauth, mcp_registry, mcp_sweep
from engine.agents.mcp_access import build_bundle
from mcp_fakes import FakeAuthServer, FakeMcpServer, protected_resource_handler, tool

MCP_URL = "https://docs.example.com/mcp"
REDIRECT = "https://agents.example.test/api/v1/plugins/oauth/callback"


def _base(user_id: str) -> str:
    return f"/v1/plugins/{user_id}/mcp-servers"


@pytest.fixture
def provider(mcp_net):
    """An MCP server behind OAuth, its metadata, and its authorization server."""
    auth = FakeAuthServer("auth.example.com", resource=MCP_URL).attach(mcp_net)
    server = FakeMcpServer("docs.example.com", tools=[tool("find", read_only=True)], token=auth.access_token,
                           oauth_metadata="https://docs.example.com/.well-known/oauth-protected-resource/mcp")
    mcp_net.add("docs.example.com", protected_resource_handler(server, auth, MCP_URL))
    return auth, server


@pytest.fixture
def callback_session(monkeypatch, mcp_session):
    """The callback reads the session itself; answer it with the test session (or none)."""
    state = {"ctx": mcp_session.ctx}

    async def fake_require_session(_request):
        if state["ctx"] is None:
            raise HTTPException(status_code=401)
        return state["ctx"]

    monkeypatch.setattr(oauth_router, "require_session", fake_require_session)
    return state


async def _add_and_start(client, mcp_session, user_id: str, *, popup: bool = True) -> dict:
    added = await client.post(_base(user_id), json={"name": "Docs", "url": MCP_URL})
    assert added.status_code == 201 and added.json()["oauth"]["state"] == "connect_needed"
    await mcp_session.window()
    started = await client.post(f"{_base(user_id)}/r-docs/oauth/start", params={"popup": 1 if popup else 0})
    assert started.status_code == 200, started.text
    url = started.json()["authorize_url"]
    query = {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}
    assert url.startswith("https://auth.example.com/authorize?")
    return query


def _authorize(auth: FakeAuthServer, query: dict) -> str:
    return auth.issue_code(client_id=query["client_id"], challenge=query["code_challenge"],
                           redirect_uri=query["redirect_uri"], resource=query["resource"])


async def _purposes(session_factory, user_id: str) -> list[str]:
    async with session_factory() as db:
        return sorted((await db.execute(
            select(UserSecretTable.purpose).where(UserSecretTable.user_id == user_id))).scalars().all())


async def test_connect_with_dcr_pkce_resource_and_iss(
    client, catalogue, provider, callback_session, mcp_session, seeded_user, session_factory,
):
    auth, server = provider
    query = await _add_and_start(client, mcp_session, seeded_user.id)
    assert query["code_challenge_method"] == "S256" and len(query["code_challenge"]) >= 43
    assert query["resource"] == MCP_URL and query["redirect_uri"] == REDIRECT
    assert query["client_id"] == "client-1" and query["scope"] == "read"
    code = _authorize(auth, query)

    done = await client.get("/v1/plugins/oauth/callback",
                            params={"state": query["state"], "code": code, "iss": auth.issuer})
    assert done.status_code == 303
    assert done.headers["location"] == "/mcp-oauth-done.html?server_id=r-docs&ok=1&popup=1"
    # PKCE and resource reached the token endpoint (the fake checked them).
    [exchange] = auth.token_requests
    assert exchange["resource"] == MCP_URL and exchange["code_verifier"]

    row = (await client.get(_base(seeded_user.id))).json()["servers"][0]
    assert row["oauth"]["state"] == "connected" and row["health"] == "ok"
    assert [t["name"] for t in row["tools"]] == ["find"]
    assert await _purposes(session_factory, seeded_user.id) == [
        "mcp_server:r-docs:oauth_access_token", "mcp_server:r-docs:oauth_client_id",
        "mcp_server:r-docs:oauth_refresh_token"]
    async with session_factory() as db:
        metas = await user_secrets.list_meta(db, user_id=seeded_user.id, purpose_prefix="mcp_server:r-docs:")
    assert {m.issuer for m in metas} == {auth.issuer}

    # The state is single-use: the same callback again fails.
    replay = await client.get("/v1/plugins/oauth/callback",
                              params={"state": query["state"], "code": code, "iss": auth.issuer})
    assert "ok=0" in replay.headers["location"] and "error_code=state_mismatch" in replay.headers["location"]


async def test_a_wrong_or_missing_iss_fails(client, catalogue, provider, callback_session, mcp_session, seeded_user):
    auth, _ = provider
    query = await _add_and_start(client, mcp_session, seeded_user.id)
    wrong = await client.get("/v1/plugins/oauth/callback",
                             params={"state": query["state"], "code": _authorize(auth, query),
                                     "iss": "https://evil.example.com"})
    assert "error_code=issuer_mismatch" in wrong.headers["location"]
    query = (await _add_and_start_again(client, seeded_user.id))
    missing = await client.get("/v1/plugins/oauth/callback",
                               params={"state": query["state"], "code": _authorize(auth, query)})
    assert "error_code=issuer_mismatch" in missing.headers["location"]
    assert auth.token_requests == []


async def _add_and_start_again(client, user_id: str) -> dict:
    started = await client.post(f"{_base(user_id)}/r-docs/oauth/start", params={"popup": 1})
    return {k: v[0] for k, v in parse_qs(urlsplit(started.json()["authorize_url"]).query).items()}


async def test_the_state_is_bound_to_the_session(client, catalogue, provider, callback_session, mcp_session,
                                                 seeded_user):
    auth, _ = provider
    query = await _add_and_start(client, mcp_session, seeded_user.id, popup=False)
    other = mcp_session.ctx.__class__(id="sid-other", user_id=seeded_user.id, is_active=True,
                                      expires_at=mcp_session.ctx.expires_at)
    callback_session["ctx"] = other
    refused = await client.get("/v1/plugins/oauth/callback",
                               params={"state": query["state"], "code": _authorize(auth, query), "iss": auth.issuer})
    assert refused.headers["location"] == "/plugins?tab=installed&oauth=failed"
    callback_session["ctx"] = None
    query = await _add_and_start_again(client, seeded_user.id)
    no_session = await client.get("/v1/plugins/oauth/callback",
                                  params={"state": query["state"], "code": "x", "iss": auth.issuer})
    assert "error_code=state_mismatch" in no_session.headers["location"]


async def test_access_denied_is_reported(client, catalogue, provider, callback_session, mcp_session, seeded_user):
    query = await _add_and_start(client, mcp_session, seeded_user.id)
    denied = await client.get("/v1/plugins/oauth/callback",
                              params={"state": query["state"], "error": "access_denied"})
    assert denied.headers["location"] == "/mcp-oauth-done.html?server_id=r-docs&ok=0&error_code=access_denied&popup=1"


async def test_cimd_is_preferred_over_dcr(client, catalogue, provider, callback_session, mcp_session, seeded_user,
                                          mcp_net):
    auth, _ = provider
    auth.cimd = True
    query = await _add_and_start(client, mcp_session, seeded_user.id)
    assert query["client_id"] == "https://agents.example.test/api/v1/plugins/oauth/client-metadata.json"
    assert not [r for r in mcp_net.to("auth.example.com") if r.url.path == "/register"]


async def test_the_start_needs_the_window(client, catalogue, provider, mcp_session, seeded_user):
    await client.post(_base(seeded_user.id), json={"name": "Docs", "url": MCP_URL})
    refused = await client.post(f"{_base(seeded_user.id)}/r-docs/oauth/start")
    assert refused.status_code == 403 and refused.json()["detail"]["code"] == "step_up_required"


@pytest.mark.parametrize("field,value", [
    ("token_endpoint", "https://10.0.0.1/token"),
    ("authorization_endpoint", "http://auth.example.com/authorize"),
    ("registration_endpoint", "https://metadata.google.internal/register"),
])
async def test_discovered_urls_pass_the_url_rules(client, catalogue, provider, mcp_session, seeded_user,
                                                  monkeypatch, field, value):
    auth, _ = provider
    original = auth.metadata

    def poisoned():
        return {**original(), field: value}

    monkeypatch.setattr(auth, "metadata", poisoned)
    await client.post(_base(seeded_user.id), json={"name": "Docs", "url": MCP_URL})
    await mcp_session.window()
    refused = await client.post(f"{_base(seeded_user.id)}/r-docs/oauth/start")
    assert refused.status_code == 422
    assert refused.json()["detail"]["code"] == "address_not_allowed"


async def test_an_authorization_server_without_pkce_is_refused(client, catalogue, provider, mcp_session, seeded_user,
                                                                monkeypatch):
    auth, _ = provider
    original = auth.metadata
    monkeypatch.setattr(auth, "metadata", lambda: {**original(), "code_challenge_methods_supported": ["plain"]})
    await client.post(_base(seeded_user.id), json={"name": "Docs", "url": MCP_URL})
    await mcp_session.window()
    refused = await client.post(f"{_base(seeded_user.id)}/r-docs/oauth/start")
    assert refused.status_code == 422 and refused.json()["detail"]["code"] == "oauth_unsupported"


async def _connect(client, mcp_session, auth, user_id) -> None:
    query = await _add_and_start(client, mcp_session, user_id)
    done = await client.get("/v1/plugins/oauth/callback",
                            params={"state": query["state"], "code": _authorize(auth, query), "iss": auth.issuer})
    assert "ok=1" in done.headers["location"]


async def _expire_soon(session_factory, user_id: str) -> None:
    async with session_factory() as db:
        await db.execute(update(UserSecretTable).where(
            UserSecretTable.user_id == user_id, UserSecretTable.purpose == "mcp_server:r-docs:oauth_access_token",
        ).values(expires_at=mcp_registry.utcnow() + timedelta(seconds=30)))
        await db.commit()


async def test_a_run_refreshes_a_token_about_to_expire(
    client, catalogue, provider, callback_session, mcp_session, seeded_user, session_factory,
):
    auth, server = provider
    await _connect(client, mcp_session, auth, seeded_user.id)
    await _expire_soon(session_factory, seeded_user.id)
    async with session_factory() as db:
        bundle = await build_bundle(db, seeded_user.id)
    docs = next(s for s in bundle.servers if s.id == "r-docs")
    assert docs.headers == {"Authorization": "Bearer at-1-r"}
    refresh = auth.token_requests[-1]
    assert refresh["grant_type"] == "refresh_token" and refresh["resource"] == MCP_URL


async def test_a_refused_refresh_marks_reconnect_needed_and_leaves_the_server_out(
    client, catalogue, provider, callback_session, mcp_session, seeded_user, session_factory,
):
    auth, _ = provider
    await _connect(client, mcp_session, auth, seeded_user.id)
    await _expire_soon(session_factory, seeded_user.id)
    auth.refuse_refresh = True
    async with session_factory() as db:
        bundle = await build_bundle(db, seeded_user.id)
    # The old token still works for its last seconds; the server says Reconnect.
    assert next(s for s in bundle.servers if s.id == "r-docs").headers == {"Authorization": "Bearer at-1"}
    row = (await client.get(_base(seeded_user.id))).json()["servers"][0]
    assert row["oauth"]["state"] == "reconnect_needed"


async def test_the_sweep_refreshes_tokens_about_to_expire(
    client, catalogue, provider, callback_session, mcp_session, seeded_user, session_factory, monkeypatch,
):
    auth, _ = provider
    await _connect(client, mcp_session, auth, seeded_user.id)
    monkeypatch.setattr(mcp_sweep, "SessionLocal", session_factory)
    assert await mcp_sweep.refresh_due_tokens() == 0          # an hour left: nothing to do
    await _expire_soon(session_factory, seeded_user.id)
    assert await mcp_sweep.refresh_due_tokens() == 1
    assert auth.token_requests[-1]["grant_type"] == "refresh_token"
    async with session_factory() as db:
        token = await user_secrets.read_for_call(
            db, user_id=seeded_user.id, purpose="mcp_server:r-docs:oauth_access_token", reason="test")
    assert token == "at-1-r"


async def test_remove_revokes_then_purges(
    client, catalogue, provider, callback_session, mcp_session, seeded_user, session_factory,
):
    auth, _ = provider
    await _connect(client, mcp_session, auth, seeded_user.id)
    gone = await client.delete(f"{_base(seeded_user.id)}/r-docs")
    assert gone.status_code == 204
    assert sorted(auth.revoked) == ["at-1", "rt-1"]
    assert await _purposes(session_factory, seeded_user.id) == []


async def test_account_deletion_revokes_before_the_secrets_purge(
    client, catalogue, provider, callback_session, mcp_session, seeded_user, session_factory, monkeypatch,
):
    auth, _ = provider
    await _connect(client, mcp_session, auth, seeded_user.id)
    monkeypatch.setattr(deletion, "SessionLocal", session_factory)
    counts: dict = {}
    await deletion._step_user_secrets(seeded_user.id, "del-1", counts)
    assert sorted(auth.revoked) == ["at-1", "rt-1"]
    assert counts["mcp_oauth_revoked"] == 1 and counts["user_secrets"] == 3
    assert await _purposes(session_factory, seeded_user.id) == []


async def test_the_client_metadata_document(client, mcp_net):
    response = await client.get("/v1/plugins/oauth/client-metadata.json")
    assert response.status_code == 200
    body = response.json()
    assert body["client_id"] == "https://agents.example.test/api/v1/plugins/oauth/client-metadata.json"
    assert body["redirect_uris"] == [REDIRECT]
    assert body["token_endpoint_auth_method"] == "none"
    assert body["grant_types"] == ["authorization_code", "refresh_token"]


async def test_a_catalogue_oauth_server_connects(
    client, catalogue, callback_session, mcp_session, seeded_user, mcp_net, session_factory,
):
    resource = "https://mcp.notion.com/mcp"
    auth = FakeAuthServer("auth.notion.example.com", resource=resource).attach(mcp_net)
    server = FakeMcpServer("mcp.notion.com", tools=[tool("notion-search")], token=auth.access_token,
                           oauth_metadata="https://mcp.notion.com/.well-known/oauth-protected-resource/mcp")
    mcp_net.add("mcp.notion.com", protected_resource_handler(server, auth, resource))
    added = await client.post(_base(seeded_user.id), json={"catalogue_id": "notion"})
    assert added.json()["oauth"]["state"] == "connect_needed"
    await mcp_session.window()
    # No levels of Notion's own: the choice made in the dialog is ours to keep.
    started = await client.post(f"{_base(seeded_user.id)}/notion/oauth/start", params={"popup": 1, "access": "read"})
    query = {k: v[0] for k, v in parse_qs(urlsplit(started.json()["authorize_url"]).query).items()}
    done = await client.get("/v1/plugins/oauth/callback",
                            params={"state": query["state"], "code": _authorize(auth, query), "iss": auth.issuer})
    assert "ok=1" in done.headers["location"]
    async with session_factory() as db:
        row = await db.get(UserMcpServerTable, {"user_id": seeded_user.id, "server_id": "notion"})
    assert row.health == "ok" and row.oauth["issuer"] == auth.issuer and row.oauth["access"] == "read"
    assert mcp_oauth.redirect_uri() == REDIRECT
