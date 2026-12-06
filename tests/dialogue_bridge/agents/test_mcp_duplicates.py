"""One server, one row: the duplicate check and the catalogue replace (``engine.agents.mcp_duplicates``).

Pinned here:

* a catalogue add after a custom server at its URL, a custom add after the
  catalogue server, and a second custom add at the same address are refused
  with ``409 mcp_server_duplicate`` naming the server already there (and the
  catalogue entry, when the address is one's);
* the address ignores the host's case and a trailing slash, not the path;
* another user's servers never match;
* the listing marks an entry added by URL;
* the replace moves the key (re-sealed for the catalogue server), the tool
  list, Trusted and the per-agent choices, and removes the custom row; a key
  in another header than the entry's is not carried and the answer says so;
* the replace needs the CSRF token and, for a server that holds a key, the
  fresh sign-in.
"""
from __future__ import annotations

import dataclasses

import pytest
from sqlalchemy import select

from core.auth.session import require_csrf_protection
from core.database import UserAgentToolPrefTable, UserMcpServerTable, UserSecretTable, UserTable
from engine.account import user_secrets
from engine.agents.mcp_duplicates import address_key

from mcp_fakes import FakeMcpServer, tool

TOKEN = "tvly-0123456789abcdef"
GITHUB_URL = "https://api.githubcopilot.com/mcp/"


def _base(user_id: str) -> str:
    return f"/v1/plugins/{user_id}/mcp-servers"


@pytest.fixture
def github(mcp_net):
    return FakeMcpServer("api.githubcopilot.com", tools=[tool("get_me", read_only=True), tool("create_issue")],
                         token=TOKEN).attach(mcp_net)


async def _ids(session_factory, user_id: str) -> list[str]:
    async with session_factory() as db:
        return sorted((await db.execute(select(UserMcpServerTable.server_id)
                                        .where(UserMcpServerTable.user_id == user_id))).scalars().all())


async def _purposes(session_factory, user_id: str) -> list[str]:
    async with session_factory() as db:
        return sorted((await db.execute(select(UserSecretTable.purpose)
                                        .where(UserSecretTable.user_id == user_id))).scalars().all())


async def _add_by_url(client, mcp_session, user_id: str, url: str = GITHUB_URL, name: str = "My GitHub"):
    await mcp_session.window()
    response = await client.post(_base(user_id), json={"name": name, "url": url, "authorization_token": TOKEN})
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.parametrize("a,b,same", [
    ("https://mcp.tavily.com/mcp/", "https://MCP.Tavily.com/mcp", True),
    ("https://mcp.tavily.com/mcp", "https://mcp.tavily.com/mcp/?x=1", True),
    ("https://mcp.tavily.com/mcp", "https://mcp.tavily.com:443/mcp", True),
    ("https://mcp.tavily.com/mcp", "https://mcp.tavily.com/sse", False),
    ("https://mcp.tavily.com/mcp", "https://tavily.com/mcp", False),
])
def test_the_address_is_scheme_host_and_path(a, b, same):
    assert (address_key(a) == address_key(b)) is same


async def test_a_catalogue_add_after_the_same_server_by_url_is_refused(
    client, mcp_session, catalogue, github, seeded_user, session_factory,
):
    await _add_by_url(client, mcp_session, seeded_user.id)
    response = await client.post(_base(seeded_user.id), json={"catalogue_id": "github"})
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert detail == {
        "code": "mcp_server_duplicate",
        "message": "You already have My GitHub (added by URL): it is the same server.",
        "existingServerId": "r-my-github", "existingKind": "remote", "name": "My GitHub", "catalogueId": "github",
    }
    assert await _ids(session_factory, seeded_user.id) == ["r-my-github"]


async def test_a_url_add_after_the_catalogue_server_is_refused(
    client, mcp_session, catalogue, github, seeded_user, session_factory,
):
    assert (await client.post(_base(seeded_user.id), json={"catalogue_id": "github"})).status_code == 201
    await mcp_session.window()
    response = await client.post(_base(seeded_user.id), json={
        "name": "Copilot", "url": "https://API.githubcopilot.com/mcp", "authorization_token": TOKEN})
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert (detail["existingServerId"], detail["existingKind"], detail["catalogueId"]) == (
        "github", "catalogue", "github")
    assert TOKEN not in response.text and "githubcopilot" not in detail["message"]
    assert await _ids(session_factory, seeded_user.id) == ["github"]
    assert await _purposes(session_factory, seeded_user.id) == []


async def test_the_same_url_twice_is_refused_and_another_path_is_not(
    client, mcp_session, catalogue, mcp_net, seeded_user, session_factory,
):
    FakeMcpServer("tools.example.com", tools=[tool("a")]).attach(mcp_net)
    first = await client.post(_base(seeded_user.id), json={"name": "Tools", "url": "https://tools.example.com/mcp"})
    again = await client.post(_base(seeded_user.id), json={"name": "Tools 2", "url": "https://TOOLS.example.com/mcp/"})
    other = await client.post(_base(seeded_user.id), json={"name": "Tools 3", "url": "https://tools.example.com/v2/mcp"})
    assert first.status_code == 201
    assert again.status_code == 409 and again.json()["detail"]["existingServerId"] == "r-tools"
    assert "catalogueId" not in again.json()["detail"]
    assert other.status_code == 201
    # A URL change onto another server's address is refused too.
    moved = await client.patch(f"{_base(seeded_user.id)}/r-tools-3", json={"url": "https://tools.example.com/mcp/"})
    assert moved.status_code == 409 and moved.json()["detail"]["code"] == "mcp_server_duplicate"


async def test_another_users_servers_never_match(
    client, mcp_session, catalogue, github, seeded_user, session_factory,
):
    async with session_factory() as db:
        other = UserTable(username="other", oidc_subject="oid-other", is_active=True)
        db.add(other)
        await db.flush()
        db.add(UserMcpServerTable(user_id=other.id, server_id="r-theirs", kind="remote", display_name="Theirs",
                                  url=GITHUB_URL, auth_type="none", health="ok"))
        await db.commit()
    assert (await client.post(_base(seeded_user.id), json={"catalogue_id": "github"})).status_code == 201
    listing = (await client.get(_base(seeded_user.id))).json()
    assert [s["id"] for s in listing["servers"]] == ["github"]


async def test_the_listing_marks_an_entry_added_by_url(client, mcp_session, catalogue, github, seeded_user):
    await _add_by_url(client, mcp_session, seeded_user.id)
    entry = next(e for e in (await client.get(_base(seeded_user.id))).json()["catalogue"] if e["id"] == "github")
    assert (entry["added"], entry["added_by_url"], entry["added_server_id"]) == (True, True, "r-my-github")
    notion = next(e for e in (await client.get(_base(seeded_user.id))).json()["catalogue"] if e["id"] == "notion")
    assert (notion["added"], notion["added_by_url"], notion["added_server_id"]) == (False, False, None)


async def test_replace_moves_the_key_tools_trust_and_choices_and_removes_the_url_row(
    client, mcp_session, catalogue, github, seeded_user, session_factory,
):
    added = await _add_by_url(client, mcp_session, seeded_user.id)
    assert added["health"] == "ok"
    await client.patch(f"{_base(seeded_user.id)}/r-my-github", json={"trusted": True})
    async with session_factory() as db:
        db.add(UserAgentToolPrefTable(user_id=seeded_user.id, agent_slug="assistant",
                                      tool_key="r-my-github/get_me", state="enabled", requires_approval=False))
        await db.commit()
    github.seen_headers.clear()

    response = await client.post(_base(seeded_user.id), json={
        "catalogue_id": "github", "replace_server_id": "r-my-github"})
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["id"] == "github" and body["kind"] == "catalogue" and body["trusted"] is True
    assert body["secret"]["state"] == "saved" and body["health"] == "ok"
    assert sorted(t["name"] for t in body["tools"]) == ["create_issue", "get_me"]
    assert body["replaced"] == {"server_id": "r-my-github", "key_carried": True, "key_required": False,
                                "prefs_moved": 1}
    assert TOKEN not in response.text
    assert github.seen_headers == []          # nothing called: the same server, its list kept
    assert await _ids(session_factory, seeded_user.id) == ["github"]
    assert await _purposes(session_factory, seeded_user.id) == ["mcp_server:github:var:GITHUB_TOKEN"]
    async with session_factory() as db:
        keys = (await db.execute(select(UserAgentToolPrefTable.tool_key)
                                 .where(UserAgentToolPrefTable.user_id == seeded_user.id))).scalars().all()
        assert keys == ["github/get_me"]
        # The moved key opens under its new purpose (sealed again, not copied).
        assert await user_secrets.read_for_call(
            db, user_id=seeded_user.id, purpose="mcp_server:github:var:GITHUB_TOKEN", reason="test") == TOKEN


async def test_a_key_in_another_header_is_not_carried(
    client, mcp_session, catalogue, mcp_net, seeded_user, session_factory,
):
    FakeMcpServer("api.githubcopilot.com", tools=[tool("get_me")]).attach(mcp_net)
    await mcp_session.window()
    created = await client.post(_base(seeded_user.id), json={
        "name": "Hub", "url": GITHUB_URL, "custom_header": {"name": "X-Api-Key", "value": TOKEN}})
    assert created.status_code == 201, created.text
    response = await client.post(_base(seeded_user.id), json={"catalogue_id": "github", "replace_server_id": "r-hub"})
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["replaced"]["key_carried"] is False and body["replaced"]["key_required"] is True
    assert body["secret"]["state"] == "missing" and body["health"] == "unknown"
    assert await _purposes(session_factory, seeded_user.id) == []


async def test_replace_needs_the_window_for_a_key_and_a_matching_url_server(
    client, mcp_session, catalogue, github, mcp_net, seeded_user, session_factory,
):
    async with session_factory() as db:
        db.add(UserMcpServerTable(user_id=seeded_user.id, server_id="r-elsewhere", kind="remote",
                                  display_name="Elsewhere", url="https://tools.example.com/mcp", auth_type="none"))
        await db.commit()
    mismatch = await client.post(_base(seeded_user.id), json={
        "catalogue_id": "github", "replace_server_id": "r-elsewhere"})
    assert mismatch.status_code == 422 and mismatch.json()["detail"]["code"] == "replace_mismatch"
    missing = await client.post(_base(seeded_user.id), json={"catalogue_id": "github", "replace_server_id": "r-nope"})
    assert missing.status_code == 404
    shape = await client.post(_base(seeded_user.id), json={"name": "X", "url": GITHUB_URL,
                                                          "replace_server_id": "r-elsewhere"})
    assert shape.status_code == 422

    await _add_by_url(client, mcp_session, seeded_user.id)
    # A session without the fresh sign-in: the custom server holds a key.
    mcp_session.ctx = dataclasses.replace(mcp_session.ctx, id="sid-no-window")
    refused = await client.post(_base(seeded_user.id), json={
        "catalogue_id": "github", "replace_server_id": "r-my-github"})
    assert refused.status_code == 403 and refused.json()["detail"]["code"] == "step_up_required"
    assert await _ids(session_factory, seeded_user.id) == ["r-elsewhere", "r-my-github"]


async def test_replace_needs_the_csrf_token(app, client, mcp_session, catalogue, github, seeded_user, session_factory):
    await _add_by_url(client, mcp_session, seeded_user.id)
    app.dependency_overrides.pop(require_csrf_protection)
    response = await client.post(_base(seeded_user.id), json={
        "catalogue_id": "github", "replace_server_id": "r-my-github"})
    assert response.status_code == 403
    assert await _ids(session_factory, seeded_user.id) == ["r-my-github"]
