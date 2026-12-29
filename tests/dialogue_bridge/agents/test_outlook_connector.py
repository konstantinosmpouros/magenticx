"""Outlook: a connector whose server is the platform's own (``mcp_servers``), signed in at Microsoft.

The entry comes from its migration, so what is pinned is what is shipped:

* the sign-in goes to Microsoft's own addresses, asks for the chosen level's
  permissions and never sends ``resource``, which Microsoft refuses;
* Microsoft's answer is read as it writes it: permissions in another form, no
  ``offline_access``, a work account with no ``email`` claim;
* our server is reached at its own address, which no user may ever give;
* ``mcp.json`` with Outlook in it can still be applied;
* a disconnect is honest: Microsoft gives apps no way to cancel the access;
* the container serves exactly the tools the entry has rules for.
"""
from __future__ import annotations

import base64
import importlib
import json
import re
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

import router.agents.mcp_oauth as oauth_router
from core.database import McpCatalogueEntryTable
from core.security.mcp_egress import McpEgressRefused, mcp_http_client
from core.settings import settings
from engine.agents import mcp_oauth
from engine.agents import mcp_registry as registry
from engine.agents.mcp_access import build_bundle
from engine.agents.mcp_duplicates import address_key
from engine.agents.mcp_snapshot import ServedTool, build_snapshot
from mcp_fakes import FakeMcpServer, tool

seed = importlib.import_module("core.database.migrations.versions.0102_outlook_connector")
SERVER = "http://mcp_servers:8101/mcp"
TOOLS_FILE = Path(__file__).resolve().parents[3] / "magenticx/mcp_gateway/servers/outlook/tools.txt"


def _names(*rules: str) -> set[str]:
    return {name for name, (_, rule) in seed.TOOLS.items() if rule in rules}


@pytest.fixture
async def outlook(client, session_factory, mcp_net, mcp_session, seeded_user, monkeypatch):
    """Connect Outlook: ``await outlook(access="write", …)`` → the authorize URL's query; ``forms`` are the token calls."""
    async def session(_request):
        return mcp_session.ctx

    monkeypatch.setattr(oauth_router, "require_session", session)
    monkeypatch.setattr(settings.mcp, "oauth_clients", {"microsoft": {"client_id": "ms-1", "client_secret": "ms-s"}})
    async with session_factory() as db:
        db.add(McpCatalogueEntryTable(
            id="outlook", kind="vendor_remote", display_name="Outlook", description="Mail.", url=SERVER,
            auth_type="oauth", oauth={"registration": ["preregistered"]}, connector=seed.PROFILE,
            tools_preview=seed.PREVIEW, tools_hint=[], web_search=False, site="outlook.com", category="comms"))
        await db.commit()
    base = f"/v1/plugins/{seeded_user.id}/mcp-servers"
    forms: list[dict[str, str]] = []

    def microsoft(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/common/oauth2/v2.0/token", "nothing else of Microsoft's is asked"
        forms.append({k: v[0] for k, v in parse_qs(request.content.decode()).items()})
        claims = base64.urlsafe_b64encode(json.dumps(run.claims).encode()).rstrip(b"=").decode()
        return httpx.Response(200, json={
            "token_type": "Bearer", "access_token": "ms-token", "refresh_token": "ms-refresh", "expires_in": 3600,
            "scope": run.granted, "id_token": f"e30.{claims}.c2ln"})

    async def run(*, access: str = "read", granted: str = "https://graph.microsoft.com/mail.read Calendars.Read",
                  claims: dict | None = None, expect: str = "ok=1") -> dict[str, str]:
        run.granted, run.claims = granted, claims or {"email": "maria@outlook.com"}
        mcp_net.add("login.microsoftonline.com", microsoft)
        FakeMcpServer("mcp_servers", tools=[tool(name) for name in seed.TOOLS], token="ms-token").attach(mcp_net)
        await client.post(base, json={"catalogue_id": "outlook"})
        await mcp_session.window()
        started = await client.post(f"{base}/outlook/oauth/start", params={"popup": 1, "access": access})
        assert started.status_code == 200, started.text
        url = started.json()["authorize_url"]
        assert url.startswith("https://login.microsoftonline.com/common/oauth2/v2.0/authorize?")
        query = {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}
        done = await client.get("/v1/plugins/oauth/callback", params={"state": query["state"], "code": "c-1"})
        assert expect in done.headers["location"], done.headers["location"]
        return query

    run.base, run.forms = base, forms
    return run


async def _bundle(session_factory, user_id: str):
    async with session_factory() as db:
        return next(s for s in (await build_bundle(db, user_id)).servers if s.id == "outlook")


async def test_the_sign_in_is_microsofts_and_never_sends_resource(outlook):
    query = await outlook()
    assert query["client_id"] == "ms-1" and query["code_challenge_method"] == "S256"
    assert set(query["scope"].split()) == {"openid", "email", "profile", "offline_access", "Mail.Read", "Calendars.Read"}
    [form] = outlook.forms
    assert "resource" not in query and "resource" not in form
    assert form["client_secret"] == "ms-s" and form["code_verifier"]


async def test_read_and_write_asks_for_more_and_guards_what_leaves(outlook, session_factory, seeded_user):
    query = await outlook(access="write", granted="Mail.ReadWrite Mail.Send Calendars.ReadWrite")
    assert {"Mail.ReadWrite", "Mail.Send", "Calendars.ReadWrite"} <= set(query["scope"].split())
    server = await _bundle(session_factory, seeded_user.id)
    assert server.url == SERVER and server.kind == "catalogue" and server.disabled_tools == []
    assert set(server.guarded_tools) == _names("guarded") and set(server.read_tools) == _names("read")


async def test_read_only_withholds_every_change(outlook, session_factory, seeded_user):
    await outlook()
    server = await _bundle(session_factory, seeded_user.id)
    assert set(server.disabled_tools) == _names("write", "guarded")
    assert server.headers == {"Authorization": "Bearer ms-token"}


async def test_a_permission_left_out_fails_the_connection(outlook):
    await outlook(granted="Mail.Read", expect="permissions_missing")


async def test_a_work_account_without_an_email_claim_is_named_by_its_sign_in(client, outlook):
    await outlook(claims={"preferred_username": "maria@contoso.com"})
    [server] = [s for s in (await client.get(outlook.base)).json()["servers"] if s["id"] == "outlook"]
    assert server["oauth"] == {"state": "connected", "account": "maria@contoso.com", "access": "read"}
    # The page keeps our own short lines once connected, not the server's.
    assert {t["name"]: t["description"] for t in server["tools"]} == {
        name: text for name, (text, rule) in seed.TOOLS.items() if rule == "read"}


async def test_a_refresh_sends_no_resource_either(outlook, session_factory, seeded_user):
    await outlook()
    async with session_factory() as db:
        [row] = [r for r in await registry.user_rows(db, seeded_user.id) if r.server_id == "outlook"]
        assert await mcp_oauth.refresh(db, seeded_user.id, row) == "ms-token"
    assert outlook.forms[-1]["grant_type"] == "refresh_token" and "resource" not in outlook.forms[-1]


async def test_a_disconnect_deletes_here_and_says_so(client, outlook, mcp_net):
    await outlook()
    [entry] = [e for e in (await client.get(outlook.base)).json()["catalogue"] if e["id"] == "outlook"]
    assert entry["ends_at_provider"] is False and entry["access_by_sign_in"] is True
    calls = len(mcp_net.to("login.microsoftonline.com"))
    assert (await client.delete(f"{outlook.base}/outlook")).status_code in (200, 204)
    assert len(mcp_net.to("login.microsoftonline.com")) == calls


async def test_no_user_can_name_our_server(client, outlook, mcp_net, mcp_session):
    await mcp_session.window()
    for path, body in (("", {"name": "Mine", "url": SERVER}), ("/test", {"url": SERVER})):
        answer = await client.post(f"{outlook.base}{path}", json=body)
        assert answer.status_code >= 400 or answer.json().get("ok") is False, answer.text
    assert mcp_net.to("mcp_servers") == []


async def test_the_json_view_with_outlook_in_it_reviews_clean(client, outlook, mcp_session):
    await outlook()
    await mcp_session.window()
    text = (await client.get(f"{outlook.base}/config")).json()["json"]
    assert SERVER in text
    review = await client.post(f"{outlook.base}/config/preview", json={"json": text})
    assert review.status_code == 200, review.text
    assert review.json()["errors"] == [] and review.json()["changes"] == []


async def test_each_client_goes_only_where_it_is_for(mcp_net):
    async with mcp_http_client(local=True) as local, mcp_http_client() as remote:
        for client, url in ((local, "https://example.com/"), (local, "http://redis:6379/"), (remote, SERVER)):
            with pytest.raises(McpEgressRefused):
                await client.get(url)
    assert mcp_net.calls == []


def _nested(depth: int) -> dict:
    schema: dict = {"type": "object"}
    while depth > 1:
        schema, depth = {"properties": schema}, depth - 1
    return schema


def test_only_our_own_servers_may_nest_their_definitions_deeper():
    """An email inside ``send-mail`` goes 13 deep; a stranger's list keeps the strict cap."""
    served = [ServedTool(name="send-mail", description="", input_schema=_nested(13), read_only_hint=None,
                         destructive_hint=None)]
    assert [t["name"] for t in build_snapshot(served, own=True).tools] == ["send-mail"]
    assert build_snapshot(served).tools == []


def test_two_of_our_servers_are_two_addresses():
    assert address_key(SERVER) != address_key(SERVER.replace("8101", "8102"))
    assert address_key("https://mcp.notion.com:443/mcp") == address_key("https://mcp.notion.com/mcp/")


def test_the_container_serves_exactly_the_reviewed_tools():
    lines = [line.strip() for line in TOOLS_FILE.read_text(encoding="utf-8").splitlines()]
    patterns = [line for line in lines if line and not line.startswith("#")]
    assert all(re.fullmatch(r"\^[a-z-]+\$", line) for line in patterns)
    assert {line[1:-1] for line in patterns} == set(seed.TOOLS) and len(patterns) == len(seed.TOOLS)
