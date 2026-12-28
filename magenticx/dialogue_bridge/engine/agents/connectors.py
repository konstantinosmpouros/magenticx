"""Connectors (plans 53 and 58): every MCP server a user added, whichever way it signs in.

A connector is a row of the user's registry (``engine.agents.mcp_registry``):
a service of the catalogue we reviewed, or a server the user added by its URL.
Whether it asks for an account, a key or nothing is a detail of the row. One
rule covers them all:

* **On for every agent.** The user adds a service, not its tools one by one,
  so whatever the connector's page leaves on is on for every agent; one agent
  can still give a tool up.
* **One switch.** ``user_mcp_servers.enabled``, the same in Plugins and in a
  chat's "+" menu: off is off for every agent and every chat.

"Ask first" is what holds an unreviewed one: every tool of a server the user
added asks by default, except the reads of a connector we reviewed
(``engine.agents.connector_profiles``).
"""
from __future__ import annotations

from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from engine.agents import connector_profiles as profiles
from engine.agents import mcp_registry as registry


async def connector_tool_keys(db: AsyncSession, user_id: str) -> dict[str, list[str]]:
    """``server_id → tool keys`` of the connectors a run could open now, without the tools off in Plugins or not offered."""
    entries = await registry.catalogue(db)
    out: dict[str, list[str]] = {}
    for row in await registry.user_rows(db, user_id):
        if not registry.runnable(row):
            continue
        tools = registry.approved_tools(row)
        names = [str(tool["name"]) for tool in tools]
        off = profiles.withheld_tools(row, entries.get(row.catalogue_id or ""), tools).union(registry.disabled_tools(row))
        out[row.server_id] = [f"{row.server_id}/{name}" for name in names if name not in off]
    return out


def switch_on(tool_config: dict[str, Any], keys: dict[str, list[str]]) -> dict[str, Any]:
    """``tool_config`` with the connectors' tools on: ``keys``, what each connector's own page leaves on.

    The user's per-agent ``disabled`` keys are untouched: the agent takes them
    away after ``enabled``, so a tool switched off for one agent stays off for it.
    """
    enabled = {*(tool_config.get("enabled") or []), *(key for tools in keys.values() for key in tools)}
    return {**tool_config, "enabled": sorted(enabled)}


__all__ = [
    "connector_tool_keys",
    "switch_on",
]
