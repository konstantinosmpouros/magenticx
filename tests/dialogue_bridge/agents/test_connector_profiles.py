"""Connectors with a reviewed profile (plan 53): Gmail, Drive, Calendar and Slack.

The entries come from migration 0089 itself, against a local authorization
server, so what is pinned is what is shipped:

* an entry whose platform app is not configured is listed as not available and
  can be neither added nor connected;
* the access level decides the scopes asked for, is stored only when the
  sign-in completes, and "Read only" withholds every tool that changes anything;
* the account shown comes from the token answer; a permission left unticked
  fails the connection instead of leaving a half-working one;
* the run bundle carries our rules, never the server's hints; a blocked tool is
  never offered; a run asks for no read of a reviewed connector;
* one Google app serves three connectors, so the grant is revoked only with the
  last of them, and always when the account is deleted;
* Slack: its own revocation address, and every tool we do not know is guarded.
"""
from __future__ import annotations

import base64
import importlib
import json
from urllib.parse import parse_qs, urlsplit

import pytest

import router.agents.mcp_oauth as oauth_router
from core.database import McpCatalogueEntryTable, UserMcpServerTable
from core.settings import settings
from engine.agents import connector_profiles as profiles
from engine.agents import mcp_oauth
from engine.agents.connectors import connector_tool_keys
from engine.agents.mcp_access import ask_first_tool_keys, build_bundle
from engine.agents.mcp_snapshot import valid_tool_name
from mcp_fakes import FakeAuthServer, FakeMcpServer, protected_resource_handler, tool

seed = importlib.import_module("core.database.migrations.versions.0088_google_slack_connectors")
ENTRIES = {entry["id"]: entry for entry in seed.ENTRIES}
APPS = {"google": {"client_id": "g-1", "client_secret": "g-s"}, "slack": {"client_id": "s-1", "client_secret": "s-s"}}


def _id_token(email: str) -> str:
    claims = base64.urlsafe_b64encode(json.dumps({"email": email}).encode()).rstrip(b"=").decode()
    return f"e30.{claims}.c2ln"


@pytest.fixture
async def shipped(session_factory):
    """The four entries as the migration writes them."""
    async with session_factory() as db:
        for entry in seed.ENTRIES:
            db.add(McpCatalogueEntryTable(
                id=entry["id"], kind="vendor_remote", display_name=entry["display_name"],
                description=entry["description"], url=entry["url"], auth_type="oauth", site=entry["site"],
                category=entry["category"], oauth={"registration": ["preregistered"]}, tools_hint=entry["hint"],
                tools_preview=seed._preview(entry["tools"]) if entry["tools"] else None,
                connector=entry["connector"], web_search=False,
            ))
        await db.commit()


@pytest.fixture
def apps(monkeypatch):
    monkeypatch.setattr(settings.mcp, "oauth_clients", APPS)


@pytest.fixture
def connect(client, shipped, apps, mcp_net, mcp_session, seeded_user, monkeypatch):
    """Connect one of the entries: ``await connect("gmail", access="write", …)`` → the authorize query, the server."""
    async def session(_request):
        return mcp_session.ctx

    monkeypatch.setattr(oauth_router, "require_session", session)
    base = f"/v1/plugins/{seeded_user.id}/mcp-servers"

    async def run(entry_id: str, *, access: str | None = None, email: str = "maria@example.com",
                  extra: dict | None = None, names: list[str] | None = None, expect: str = "ok=1", revocation=True):
        entry = ENTRIES[entry_id]
        parts = urlsplit(entry["url"])
        auth = FakeAuthServer(f"auth.{entry_id}.example.com", resource=entry["url"], dcr=False, revocation=revocation,
                              access_token=f"at-{entry_id}", refresh_token=f"rt-{entry_id}",
                              extra=extra if extra is not None else {"id_token": _id_token(email)}).attach(mcp_net)
        served = names or [*(entry["tools"] or {}), "brand_new"]
        # Every tool claims to be a harmless read: the claim must change nothing.
        server = FakeMcpServer(parts.hostname, tools=[tool(name, read_only=True) for name in served],
                               token=auth.access_token,
                               oauth_metadata=f"https://{parts.hostname}/.well-known/oauth-protected-resource{parts.path}")
        mcp_net.add(parts.hostname, protected_resource_handler(server, auth, entry["url"]))
        await client.post(base, json={"catalogue_id": entry_id})
        await mcp_session.window()
        started = await client.post(f"{base}/{entry_id}/oauth/start",
                                    params={"popup": 1, **({"access": access} if access else {})})
        assert started.status_code == 200, started.text
        query = {k: v[0] for k, v in parse_qs(urlsplit(started.json()["authorize_url"]).query).items()}
        code = auth.issue_code(client_id=query["client_id"], challenge=query["code_challenge"],
                               redirect_uri=query["redirect_uri"], resource=query["resource"])
        done = await client.get("/v1/plugins/oauth/callback",
                                params={"state": query["state"], "code": code, "iss": auth.issuer})
        assert expect in done.headers["location"], done.headers["location"]
        return query, auth

    run.base = base
    return run


async def _listed(client, base: str) -> tuple[dict, dict]:
    body = (await client.get(base)).json()
    return {s["id"]: s for s in body["servers"]}, {e["id"]: e for e in body["catalogue"]}


async def test_without_the_platforms_app_an_entry_is_listed_but_cannot_be_added(client, shipped, mcp_session,
                                                                                seeded_user, monkeypatch):
    monkeypatch.setattr(settings.mcp, "oauth_clients", {"google": APPS["google"]})
    base = f"/v1/plugins/{seeded_user.id}/mcp-servers"
    _, entries = await _listed(client, base)
    assert {i: e["available"] for i, e in entries.items()} == {
        "gmail": True, "google-drive": True, "google-calendar": True, "slack": False}
    refused = await client.post(base, json={"catalogue_id": "slack"})
    assert refused.status_code == 422 and refused.json()["detail"]["code"] == "not_available"


async def test_an_entry_shows_its_tools_and_levels_before_connecting(client, shipped, apps, mcp_session, seeded_user):
    _, entries = await _listed(client, f"/v1/plugins/{seeded_user.id}/mcp-servers")
    gmail = entries["gmail"]
    assert gmail["access_levels"] == ["read", "write"]
    rules = {t["name"]: t["rule"] for t in gmail["tools_preview"]}
    assert (rules["search_threads"], rules["create_draft"], rules["send_message"]) == ("read", "write", "guarded")
    assert "create_filter" not in rules


async def test_read_only_asks_for_read_scopes_and_offers_only_reads(client, connect, session_factory, seeded_user):
    query, auth = await connect("gmail")
    assert query["client_id"] == "g-1" and query["access_type"] == "offline" and "consent" in query["prompt"]
    assert query["scope"].split() == ["openid", "email", "https://www.googleapis.com/auth/gmail.readonly"]
    assert auth.token_requests[0]["client_secret"] == "g-s"
    servers, _ = await _listed(client, connect.base)
    assert servers["gmail"]["oauth"] == {"state": "connected", "account": "maria@example.com", "access": "read"}
    reads = {name for name, (_, rule) in seed.GMAIL.items() if rule == "read"}
    assert {t["name"] for t in servers["gmail"]["tools"]} == reads
    async with session_factory() as db:
        [server] = (await build_bundle(db, seeded_user.id)).servers
        assert set(server.read_tools) == reads
        assert {"send_message", "create_draft", "create_filter", "brand_new"} <= set(server.disabled_tools)
        keys = await connector_tool_keys(db, seeded_user.id)
        assert set(keys["gmail"]) == {f"gmail/{name}" for name in reads}


async def test_read_and_write_guards_what_leaves_and_never_offers_a_filter(client, connect, session_factory,
                                                                           seeded_user):
    query, _ = await connect("gmail", access="write")
    assert "https://www.googleapis.com/auth/gmail.modify" in query["scope"].split()
    async with session_factory() as db:
        [server] = (await build_bundle(db, seeded_user.id)).servers
        asks = await ask_first_tool_keys(db, seeded_user.id)
    assert server.disabled_tools == ["create_filter"]
    assert {"send_message", "reply", "forward", "trash_message"} <= set(server.guarded_tools)
    # A tool the vendor adds later is a change, whatever it says about itself.
    assert "brand_new" not in {*server.read_tools, *server.guarded_tools}
    assert "gmail/brand_new" in asks["gmail"] and "gmail/search_threads" not in asks["gmail"]


async def test_changing_the_access_waits_for_the_sign_in(client, connect, mcp_session):
    await connect("gmail")
    await mcp_session.window()
    started = await client.post(f"{connect.base}/gmail/oauth/start", params={"popup": 1, "access": "write"})
    assert started.status_code == 200
    servers, _ = await _listed(client, connect.base)
    assert servers["gmail"]["oauth"] == {"state": "connected", "account": "maria@example.com", "access": "read"}
    await connect("gmail", access="write")
    servers, _ = await _listed(client, connect.base)
    assert servers["gmail"]["oauth"]["access"] == "write"


async def test_an_unticked_permission_fails_the_connection(client, connect):
    await connect("gmail", expect="error_code=permissions_missing",
                  extra={"scope": "openid https://www.googleapis.com/auth/userinfo.email"})
    servers, _ = await _listed(client, connect.base)
    assert servers["gmail"]["oauth"]["state"] == "connect_needed"


async def test_a_shared_google_grant_is_revoked_with_its_last_connector(client, connect):
    _, gmail = await connect("gmail")
    _, drive = await connect("google-drive")
    assert (await client.delete(f"{connect.base}/gmail")).status_code == 204
    assert gmail.revoked == []
    assert (await client.delete(f"{connect.base}/google-drive")).status_code == 204
    assert sorted(drive.revoked) == ["at-google-drive", "rt-google-drive"]


async def test_another_google_account_is_another_grant(client, connect):
    _, gmail = await connect("gmail", email="maria@example.com")
    await connect("google-drive", email="work@example.com")
    assert (await client.delete(f"{connect.base}/gmail")).status_code == 204
    assert sorted(gmail.revoked) == ["at-gmail", "rt-gmail"]


async def test_deleting_the_account_revokes_a_shared_grant_too(connect, session_factory, seeded_user):
    _, gmail = await connect("gmail")
    _, drive = await connect("google-drive")
    async with session_factory() as db:
        assert await mcp_oauth.revoke_all_for_user(db, seeded_user.id) == 2
    assert gmail.revoked and drive.revoked


async def test_slack_guards_every_tool_it_does_not_name(client, connect, session_factory, seeded_user):
    query, _ = await connect("slack", access="write", revocation=False,
                             extra={"token_type": "user", "team": {"id": "T1", "name": "Acme"}},
                             names=["slack_read_channel", "slack_send_message", "slack_surprise"])
    assert query["client_id"] == "s-1" and "chat:write" in query["scope"].split()
    servers, _ = await _listed(client, connect.base)
    assert servers["slack"]["oauth"]["account"] == "Acme"
    async with session_factory() as db:
        [server] = (await build_bundle(db, seeded_user.id)).servers
        row = await db.get(UserMcpServerTable, {"user_id": seeded_user.id, "server_id": "slack"})
    assert server.read_tools == ["slack_read_channel"]
    assert set(server.guarded_tools) == {"slack_send_message", "slack_surprise"}
    assert row.oauth["revocation_endpoint"] == "https://slack.com/api/auth.revoke"


@pytest.mark.parametrize("raw", [None, [], "x", {}, {"scopes": "read", "tools": [1], "authorize": 3}])
def test_a_malformed_profile_grants_nothing(raw):
    entry = McpCatalogueEntryTable(id="x", connector=raw)
    profile = profiles.profile_of(entry)
    assert profile is None or (profile.levels == [] and profile.rule("anything") == profiles.RULE_WRITE)


def test_every_shipped_tool_has_one_rule_and_a_description():
    for entry in seed.ENTRIES:
        for name, (description, rule) in (entry["tools"] or {}).items():
            assert description and rule in {"read", "write", "guarded", "blocked"}, (entry["id"], name)


def test_the_documented_previews_are_well_formed_and_reviewed_entries_keep_their_own():
    previews = importlib.import_module("core.database.migrations.versions.0089_connector_tool_previews")
    assert not set(previews.TOOLS) & set(ENTRIES)
    for entry_id, tools in previews.TOOLS.items():
        names = [name for name, _, _ in tools]
        assert names and len(names) == len(set(names)), entry_id
        for item in previews.preview(tools):
            assert valid_tool_name(item["name"]) and len(item["description"]) <= 120, (entry_id, item)
            assert item["read_only"] != item["destructive"]


async def test_an_access_the_provider_grants_changes_only_with_a_sign_in(client, connect):
    await connect("gmail")
    assert (await client.patch(f"{connect.base}/gmail", json={"access": "write"})).status_code == 422
    servers, entries = await _listed(client, connect.base)
    assert servers["gmail"]["oauth"]["access"] == "read" and entries["gmail"]["access_by_sign_in"] is True
