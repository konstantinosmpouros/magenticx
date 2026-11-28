"""``PUT /v1/agents/{user}/{agent}/tools/enabled`` — the Tools tab's per-server switch.

Every tool of one MCP server flips on or off in one request and one transaction,
in the same ``user_agent_tool_prefs`` rows the single-tool ``POST`` edits.
Pinned here: the rows that result (a declared tool switched off is a stored
``disabled``, an undeclared gateway tool switched on a stored ``enabled``, back
to the default drops the row), one manifest fetch for the whole batch, the
single-row route's refusals (builtin → 400, unknown key → 404), that a refusal
or a failed write stores nothing, and the body's bounds.
"""
from __future__ import annotations

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select

from core.database import AgentTable, UserAgentToolPrefTable, UserMcpServerTable, UserTable
from engine.agents import tool_prefs as agent_tool_prefs
from engine.agents import tools as agent_tools_mod
from engine.agents.tool_prefs import STATE_DISABLED, STATE_ENABLED
from schema.agents.tools import TOOL_KEY_MAX_CHARS, TOOLS_ENABLED_MAX_KEYS

TOOLS = [
    {"key": "github/create_issue", "name": "create_issue", "kind": "mcp", "group": "github",
     "declared": True, "enabled": True, "approval": False, "approvalLocked": False},
    {"key": "github/list_issues", "name": "list_issues", "kind": "mcp", "group": "github",
     "declared": True, "enabled": True, "approval": False, "approvalLocked": False},
    {"key": "github/search_code", "name": "search_code", "kind": "mcp", "group": "github",
     "declared": False, "enabled": False, "approval": False, "approvalLocked": False},
    {"key": "write_file", "name": "write_file", "kind": "builtin", "group": "Filesystem",
     "declared": True, "enabled": True, "approval": True, "approvalLocked": False},
]
GITHUB = ["github/create_issue", "github/list_issues", "github/search_code"]


@pytest_asyncio.fixture
async def tools_upstream(agents_service, seeded_user, seeded_agent, session_factory):
    # The GitHub server is in the user's Plugins library (plan 39 B3), so its
    # undeclared tool is listed and switchable.
    async with session_factory() as session:
        session.add(UserMcpServerTable(user_id=seeded_user.id, server_id="github"))
        await session.commit()
    agents_service.on(
        "GET", f"/agents/{seeded_user.id}/{seeded_agent.slug}/tools",
        httpx.Response(200, json={"agentSlug": seeded_agent.slug, "tools": TOOLS}),
    )
    return agents_service


async def _stored(session_factory, user_id: str, slug: str) -> dict[str, str | None]:
    """The ``state`` axis of every stored row for this (user, agent)."""
    async with session_factory() as session:
        rows = (
            await session.execute(
                select(UserAgentToolPrefTable).where(
                    UserAgentToolPrefTable.user_id == user_id,
                    UserAgentToolPrefTable.agent_slug == slug,
                )
            )
        ).scalars().all()
        return {r.tool_key: r.state for r in rows}


async def _put(client, user_id: str, agent_id: str, tool_keys: list[str], enabled: bool):
    return await client.put(
        f"/v1/agents/{user_id}/{agent_id}/tools/enabled",
        json={"toolKeys": tool_keys, "enabled": enabled},
    )


def _enabled(response) -> dict[str, bool]:
    return {row["key"]: row["enabled"] for row in response.json()["tools"]}


async def test_switching_a_server_off_stores_every_choice_and_returns_fresh_rows(
    client, tools_upstream, seeded_user, seeded_agent, session_factory
):
    response = await _put(client, seeded_user.id, seeded_agent.id, GITHUB, False)

    assert response.status_code == 200
    assert response.json()["agentSlug"] == seeded_agent.slug
    assert _enabled(response) == {
        "github/create_issue": False,
        "github/list_issues": False,
        "github/search_code": False,
        "write_file": True,
    }
    # Declared tools off are overrides; the undeclared one was already off,
    # so it stores nothing.
    assert await _stored(session_factory, seeded_user.id, seeded_agent.slug) == {
        "github/create_issue": STATE_DISABLED,
        "github/list_issues": STATE_DISABLED,
    }
    # One manifest fetch for the whole batch, not one per tool.
    assert len(tools_upstream.called("GET", f"/agents/{seeded_user.id}/{seeded_agent.slug}/tools")) == 1


async def test_switching_a_server_on_enables_the_undeclared_gateway_tool(
    client, tools_upstream, seeded_user, seeded_agent, session_factory
):
    response = await _put(client, seeded_user.id, seeded_agent.id, GITHUB, True)

    assert response.status_code == 200
    assert _enabled(response)["github/search_code"] is True
    assert await _stored(session_factory, seeded_user.id, seeded_agent.slug) == {
        "github/search_code": STATE_ENABLED,
    }


async def test_back_to_the_default_drops_the_rows(
    client, tools_upstream, seeded_user, seeded_agent, session_factory
):
    await _put(client, seeded_user.id, seeded_agent.id, ["github/create_issue"], False)
    await _put(client, seeded_user.id, seeded_agent.id, ["github/search_code"], True)
    assert await _stored(session_factory, seeded_user.id, seeded_agent.slug) == {
        "github/create_issue": STATE_DISABLED,
        "github/search_code": STATE_ENABLED,
    }

    await _put(client, seeded_user.id, seeded_agent.id, ["github/create_issue"], True)
    response = await _put(client, seeded_user.id, seeded_agent.id, ["github/search_code"], False)

    assert response.status_code == 200
    assert _enabled(response)["github/create_issue"] is True
    assert _enabled(response)["github/search_code"] is False
    assert await _stored(session_factory, seeded_user.id, seeded_agent.slug) == {}


async def test_an_approval_choice_survives_the_state_going_back_to_default(
    client, tools_upstream, seeded_user, seeded_agent, session_factory
):
    """The row holds both axes: clearing ``state`` must keep a gate the user set."""
    await client.put(
        f"/v1/agents/{seeded_user.id}/{seeded_agent.id}/tools/approvals",
        json={"approvals": {"github/create_issue": True}},
    )
    await _put(client, seeded_user.id, seeded_agent.id, ["github/create_issue"], False)

    response = await _put(client, seeded_user.id, seeded_agent.id, ["github/create_issue"], True)

    row = next(r for r in response.json()["tools"] if r["key"] == "github/create_issue")
    assert row["enabled"] is True and row["approval"] is True
    assert await _stored(session_factory, seeded_user.id, seeded_agent.slug) == {
        "github/create_issue": None,
    }


async def test_a_builtin_key_is_400_and_writes_nothing(
    client, tools_upstream, seeded_user, seeded_agent, session_factory
):
    response = await _put(client, seeded_user.id, seeded_agent.id, ["github/create_issue", "write_file"], False)

    assert response.status_code == 400
    assert response.json()["detail"] == "Built-in tools are always available and cannot be switched off."
    assert await _stored(session_factory, seeded_user.id, seeded_agent.slug) == {}


async def test_an_unknown_key_is_404_and_writes_nothing(
    client, tools_upstream, seeded_user, seeded_agent, session_factory
):
    response = await _put(client, seeded_user.id, seeded_agent.id, ["github/create_issue", "no/such_tool"], False)

    assert response.status_code == 404
    assert response.json()["detail"] == "That tool is not available for this agent."
    assert await _stored(session_factory, seeded_user.id, seeded_agent.slug) == {}


async def test_a_failed_write_rolls_the_whole_batch_back(
    client, tools_upstream, seeded_user, seeded_agent, session_factory, monkeypatch
):
    """All or nothing even past validation: the second write fails, the first
    must not survive it."""
    real = agent_tool_prefs.set_enabled
    calls = {"n": 0}

    async def flaky(*args, **kwargs):
        calls["n"] += 1
        if calls["n"] == 2:
            raise RuntimeError("disk full")
        return await real(*args, **kwargs)

    monkeypatch.setattr(agent_tool_prefs, "set_enabled", flaky)

    async with session_factory() as session:
        with pytest.raises(RuntimeError):
            await agent_tools_mod.set_agent_tools_enabled(
                session, seeded_user.id, seeded_agent.id,
                ["github/create_issue", "github/list_issues"], False,
            )
        # Committing the same session afterwards would persist the first write
        # had the batch not rolled it back; closing alone would hide that.
        await session.commit()

    assert await _stored(session_factory, seeded_user.id, seeded_agent.slug) == {}


async def test_another_users_agent_is_404_before_upstream(
    client, agents_service, seeded_user, session_factory
):
    async with session_factory() as session:
        other = UserTable(username="tools-enabled-other", oidc_subject="oid-tools-enabled-other", is_active=True)
        session.add(other)
        await session.flush()
        row = AgentTable(owner_user_id=other.id, slug="private-bot", name="Private", description="",
                         icon="Bot", type="deep agent", is_active=True)
        session.add(row)
        await session.commit()
        agent_id = row.id

    response = await _put(client, seeded_user.id, agent_id, ["github/create_issue"], False)

    assert response.status_code == 404
    assert agents_service.calls == []


async def test_duplicate_keys_are_collapsed(
    client, tools_upstream, seeded_user, seeded_agent, session_factory
):
    response = await _put(
        client, seeded_user.id, seeded_agent.id,
        ["github/create_issue", "github/create_issue"], False,
    )

    assert response.status_code == 200
    assert await _stored(session_factory, seeded_user.id, seeded_agent.slug) == {
        "github/create_issue": STATE_DISABLED,
    }


@pytest.mark.parametrize(
    "body",
    [
        {"toolKeys": [], "enabled": False},
        {"toolKeys": [""], "enabled": False},
        {"toolKeys": ["x" * (TOOL_KEY_MAX_CHARS + 1)], "enabled": False},
        {"toolKeys": [f"s/t{i}" for i in range(TOOLS_ENABLED_MAX_KEYS + 1)], "enabled": False},
        {"toolKeys": ["github/create_issue"]},
    ],
    ids=["empty-list", "empty-key", "key-too-long", "too-many-keys", "no-enabled"],
)
async def test_an_out_of_bounds_body_is_422_before_upstream(
    client, agents_service, seeded_user, seeded_agent, session_factory, body
):
    response = await client.put(f"/v1/agents/{seeded_user.id}/{seeded_agent.id}/tools/enabled", json=body)

    assert response.status_code == 422
    assert agents_service.calls == []
    assert await _stored(session_factory, seeded_user.id, seeded_agent.slug) == {}
