"""The JSON view: the universal ``mcp.json`` of a user's servers (plan 46 §4.5, §11 "JSON view").

Pinned here: the render holds no value and only universal fields (built-in
servers left out); render → apply unchanged changes nothing; Claude Code,
Cursor, VS Code and Windsurf snippets are accepted and written back in the
universal form; an unsaved ``${VAR}`` is asked for (and, left empty, the
server is added as Key needed); a ``command`` entry is refused with its line;
a literal header value becomes a variable and is never echoed; removal purges
secrets; and one bad entry applies nothing.
"""
from __future__ import annotations

import json

import pytest
from sqlalchemy import select

from core.database import UserMcpServerTable, UserSecretTable
from engine.account import user_secrets
from mcp_fakes import FakeMcpServer, tool

LITERAL = "ghp_0123456789abcdefABCDEF"


def _base(user_id: str) -> str:
    return f"/v1/plugins/{user_id}/mcp-servers"


@pytest.fixture
def servers(mcp_net):
    return {
        "tools": FakeMcpServer("tools.example.com", tools=[tool("search")], header=("X-Api-Key", "k-123")).attach(mcp_net),
        "open": FakeMcpServer("open.example.com", tools=[tool("a")]).attach(mcp_net),
        "github": FakeMcpServer("api.githubcopilot.com", tools=[tool("get_me")], token=LITERAL).attach(mcp_net),
    }


async def _purposes(session_factory, user_id: str) -> list[str]:
    async with session_factory() as db:
        return sorted((await db.execute(
            select(UserSecretTable.purpose).where(UserSecretTable.user_id == user_id))).scalars().all())


async def _ids(session_factory, user_id: str) -> list[str]:
    async with session_factory() as db:
        return sorted((await db.execute(
            select(UserMcpServerTable.server_id).where(UserMcpServerTable.user_id == user_id))).scalars().all())


async def _preview(client, user_id, document) -> dict:
    text = document if isinstance(document, str) else json.dumps(document, indent=2)
    response = await client.post(f"{_base(user_id)}/config/preview", json={"json": text})
    assert response.status_code == 200, response.text
    return response.json()


async def _apply(client, user_id, document, variables=None):
    text = document if isinstance(document, str) else json.dumps(document, indent=2)
    return await client.put(f"{_base(user_id)}/config", json={"json": text, "variables": variables or {}})


async def test_render_holds_no_value_only_universal_fields_and_no_builtin(
    client, mcp_session, catalogue, servers, seeded_user, session_factory,
):
    await mcp_session.window()
    await client.put(f"{_base(seeded_user.id)}/tavily")
    await client.post(_base(seeded_user.id), json={
        "name": "my-tools", "url": "https://tools.example.com/mcp",
        "custom_header": {"name": "X-Api-Key", "value": "k-123"}})
    await client.post(_base(seeded_user.id), json={"catalogue_id": "github"})
    await client.patch(f"{_base(seeded_user.id)}/github", json={"authorization_token": LITERAL})

    view = (await client.get(f"{_base(seeded_user.id)}/config")).json()
    document = json.loads(view["json"])
    assert document == {"mcpServers": {
        "my-tools": {"type": "http", "url": "https://tools.example.com/mcp",
                     "headers": {"X-Api-Key": "${MY_TOOLS_X_API_KEY}"}},
        "github": {"type": "http", "url": "https://api.githubcopilot.com/mcp/",
                   "headers": {"Authorization": "Bearer ${GITHUB_TOKEN}"}},
    }}
    assert LITERAL not in view["json"] and "k-123" not in view["json"]
    assert {(v["name"], v["state"]) for v in view["variables"]} == {
        ("MY_TOOLS_X_API_KEY", "saved"), ("GITHUB_TOKEN", "saved")}

    # Render → apply unchanged = no change.
    preview = await _preview(client, seeded_user.id, view["json"])
    assert preview == {"changes": [], "errors": [], "needs_variables": [], "needs_step_up": False}


@pytest.mark.parametrize("document", [
    # Claude Code
    {"mcpServers": {"open": {"type": "http", "url": "https://open.example.com/mcp"}}},
    # Cursor (no type, ${env:X})
    {"mcpServers": {"open": {"url": "https://open.example.com/mcp", "headers": {"Authorization": "Bearer ${env:OPEN_TOKEN}"}}}},
    # VS Code ("servers", "inputs", ${input:x})
    {"inputs": [{"id": "open_token", "type": "promptString"}],
     "servers": {"open": {"type": "streamable-http", "url": "https://open.example.com/mcp",
                          "headers": {"Authorization": "Bearer ${input:open_token}"}}}},
    # Windsurf ("serverUrl")
    {"mcpServers": {"open": {"serverUrl": "https://open.example.com/mcp"}}},
    {"mcpServers": {"open": {"type": "sse", "url": "https://open.example.com/mcp"}}},
])
async def test_other_clients_spellings_are_accepted(client, mcp_session, catalogue, servers, seeded_user, document):
    preview = await _preview(client, seeded_user.id, document)
    assert preview["errors"] == []
    assert [(c["server"], c["action"]) for c in preview["changes"]] == [("open", "add")]


async def test_an_unsaved_variable_is_asked_for_and_left_empty_the_server_is_key_needed(
    client, mcp_session, catalogue, servers, seeded_user, session_factory,
):
    document = {"mcpServers": {"open": {"url": "https://open.example.com/mcp",
                                        "headers": {"Authorization": "Bearer ${OPEN_TOKEN}"}}}}
    preview = await _preview(client, seeded_user.id, document)
    assert preview["needs_variables"] == ["OPEN_TOKEN"] and preview["needs_step_up"] is True
    applied = await _apply(client, seeded_user.id, document)
    assert applied.status_code == 200, applied.text
    servers_ = (await client.get(_base(seeded_user.id))).json()["servers"]
    assert servers_[0]["id"] == "r-open" and servers_[0]["secret"]["state"] == "missing"
    assert await _purposes(session_factory, seeded_user.id) == []


async def test_a_value_given_for_a_variable_is_stored_behind_the_window(
    client, mcp_session, catalogue, servers, seeded_user, session_factory,
):
    document = {"mcpServers": {"open": {"url": "https://open.example.com/mcp",
                                        "headers": {"Authorization": "Bearer ${OPEN_TOKEN}"}}}}
    refused = await _apply(client, seeded_user.id, document, {"OPEN_TOKEN": "open-secret-value"})
    assert refused.status_code == 403 and refused.json()["detail"]["code"] == "step_up_required"
    assert await _ids(session_factory, seeded_user.id) == []
    await mcp_session.window()
    applied = await _apply(client, seeded_user.id, document, {"OPEN_TOKEN": "open-secret-value"})
    assert applied.status_code == 200
    assert "open-secret-value" not in applied.text
    assert await _purposes(session_factory, seeded_user.id) == ["mcp_server:r-open:var:OPEN_TOKEN"]


async def test_a_literal_key_becomes_a_variable_and_is_never_echoed(
    client, mcp_session, catalogue, servers, seeded_user, session_factory,
):
    document = {"mcpServers": {"github": {"type": "http", "url": "https://api.githubcopilot.com/mcp/",
                                          "headers": {"Authorization": f"Bearer {LITERAL}"}}}}
    preview_response = await client.post(f"{_base(seeded_user.id)}/config/preview",
                                         json={"json": json.dumps(document)})
    assert LITERAL not in preview_response.text
    preview = preview_response.json()
    assert preview["needs_step_up"] is True
    assert any("${GITHUB_TOKEN}" in note for note in preview["changes"][0]["notes"])
    await mcp_session.window()
    applied = await _apply(client, seeded_user.id, document)
    assert applied.status_code == 200 and LITERAL not in applied.text
    assert json.loads(applied.json()["json"])["mcpServers"]["github"]["headers"] == {
        "Authorization": "Bearer ${GITHUB_TOKEN}"}
    assert await _purposes(session_factory, seeded_user.id) == ["mcp_server:github:var:GITHUB_TOKEN"]
    async with session_factory() as db:
        assert await user_secrets.read_for_call(
            db, user_id=seeded_user.id, purpose="mcp_server:github:var:GITHUB_TOKEN", reason="test") == LITERAL
    # The vendor URL made it the catalogue server, tested with the pasted key.
    row = (await client.get(_base(seeded_user.id))).json()["servers"][0]
    assert (row["kind"], row["health"]) == ("catalogue", "ok")


async def test_a_local_server_is_refused_with_its_line(client, mcp_session, catalogue, servers, seeded_user):
    text = '{\n  "mcpServers": {\n    "fs": {\n      "command": "npx",\n      "args": ["x"]\n    }\n  }\n}'
    preview = await _preview(client, seeded_user.id, text)
    assert preview["errors"] == [
        {"line": 3, "message": "\"fs\": Local servers can't run in the cloud: use the server's remote URL."}]


@pytest.mark.parametrize("document,line,needle", [
    ('{\n  "mcpServers": {\n    "x": {"url": "http://open.example.com/mcp"}\n  }\n}', 3, "https"),
    ('{\n  "mcpServers": {\n    "x": {\n      "url": "https://open.example.com/mcp",\n      "foo": 1\n    }\n  }\n}',
     5, "unknown field"),
    ('{\n  "mcpServers": {\n    "x": {\n      "url": "https://chat_postgres/mcp"\n    }\n  }\n}', 4, "not a local"),
    ('{ "mcpServers": { "x": { "url": ', 1, "not valid JSON"),
    ('{\n  "mcpServers": {\n    "x": {"url": "https://open.example.com/mcp",\n'
     '      "headers": {"Authorization": "Basic abc"}}\n  }\n}', 4, "Bearer"),
])
async def test_errors_carry_their_line(client, mcp_session, catalogue, servers, seeded_user, document, line, needle):
    preview = await _preview(client, seeded_user.id, document)
    assert preview["errors"] and preview["errors"][0]["line"] == line
    assert needle.lower() in preview["errors"][0]["message"].lower()


async def test_one_bad_entry_applies_nothing(client, mcp_session, catalogue, servers, seeded_user, session_factory):
    document = {"mcpServers": {
        "open": {"url": "https://open.example.com/mcp"},
        "bad": {"command": "python"},
    }}
    response = await _apply(client, seeded_user.id, document)
    assert response.status_code == 422 and response.json()["detail"]["code"] == "invalid_config"
    assert await _ids(session_factory, seeded_user.id) == []


async def test_removal_purges_secrets_and_a_rename_keeps_the_server(
    client, mcp_session, catalogue, servers, seeded_user, session_factory,
):
    await mcp_session.window()
    await client.post(_base(seeded_user.id), json={
        "name": "my-tools", "url": "https://tools.example.com/mcp",
        "custom_header": {"name": "X-Api-Key", "value": "k-123"}})
    await client.post(_base(seeded_user.id), json={"name": "open", "url": "https://open.example.com/mcp"})
    document = {"mcpServers": {"Renamed": {"url": "https://open.example.com/mcp"}}}
    preview = await _preview(client, seeded_user.id, document)
    actions = {(c["server"], c["action"]) for c in preview["changes"]}
    assert actions == {("Renamed", "change"), ("my-tools", "remove")}
    assert preview["needs_step_up"] is True
    applied = await _apply(client, seeded_user.id, document)
    assert applied.status_code == 200
    assert await _ids(session_factory, seeded_user.id) == ["r-open"]
    assert await _purposes(session_factory, seeded_user.id) == []
    assert list(json.loads(applied.json()["json"])["mcpServers"]) == ["Renamed"]


async def test_the_server_cap_and_the_builtin_name(client, mcp_session, catalogue, servers, seeded_user, monkeypatch):
    monkeypatch.setattr("core.settings.settings.mcp.max_servers_per_user", 1)
    two = {"mcpServers": {"a": {"url": "https://open.example.com/mcp"}, "b": {"url": "https://tools.example.com/mcp"}}}
    assert "up to 1" in (await _preview(client, seeded_user.id, two))["errors"][0]["message"]
    builtin = {"mcpServers": {"tavily": {"url": "https://open.example.com/mcp"}}}
    monkeypatch.setattr("core.settings.settings.mcp.max_servers_per_user", 20)
    assert "built into the app" in (await _preview(client, seeded_user.id, builtin))["errors"][0]["message"]
