"""What a user has set up, for the agent they are talking to (``user_setup``).

So that "can you send me my new mail every morning?" is answered from what is
there: which connectors are on, what already runs by itself, which agents and
providers the user has. Each part is read from the module that owns it; this one
only leaves out what an agent has no business with (keys, accounts, prompts).
"""
from __future__ import annotations

from datetime import timedelta
from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ScheduledTaskTable
from core.logging import get_logger
from engine.account import user_secrets
from engine.account.providers.offering import user_offered_providers
from engine.account.providers.records import provider_states
from engine.agents import connector_profiles, mcp_registry
from engine.agents.catalog import list_user_agents
from engine.agents.mcp_servers import server_view
from engine.automation.scheduled_task_views import last_run_result, scheduled_tasks_out
from engine.automation.workflow_schedules import attach_schedules
from engine.automation.workflows import list_workflows
from schema import (
    McpServerOut,
    SetupConnectorOut,
    SetupConnectorState,
    SetupItemOut,
    SetupProviderOut,
    SetupScheduleOut,
    SetupWorkflowOut,
    UserSetupOut,
)

logger = get_logger(__name__)

#: The most of one kind an agent is shown; the pages have the rest.
LIMIT = 50
_TITLE_CHARS = 80


def when_in_words(kind: str, spec: dict[str, Any] | None, timezone: str | None) -> str:
    """A schedule's rule on one line. The cron expression as it is: a model reads it."""
    spec = spec or {}
    if kind == "interval":
        return f"every {timedelta(seconds=int(spec.get('interval_seconds') or 0))} (h:mm:ss)"
    if kind == "cron":
        return f"cron {spec.get('cron_expr')}" + (f" ({timezone})" if timezone else "")
    return f"once, {spec.get('run_at')} UTC"  # a moment is stored in UTC, whatever the zone


def connector_state(server: McpServerOut) -> SetupConnectorState:
    """The one thing to know about a connector: it works, or what stands in the way."""
    if not server.enabled:
        return "off"
    if server.oauth is not None and server.oauth.state != "connected":
        return "sign_in_needed"
    if server.secret is not None and server.secret.state == "missing" and not (server.key and server.key.optional):
        return "key_needed"
    if server.health == "auth_required":
        return "key_needed"
    if server.pending_tool_change is not None or server.health == "changed":
        return "tools_changed"
    return "unreachable" if server.health in ("unreachable", "blocked") else "on"


async def _connectors(db: AsyncSession, user_id: str) -> tuple[list[SetupConnectorOut], list[SetupItemOut]]:
    """The user's connectors, and the services they could still add."""
    entries = await mcp_registry.catalogue(db)
    rows = await mcp_registry.user_rows(db, user_id)
    secrets = await user_secrets.list_meta(db, user_id=user_id, purpose_prefix=f"{mcp_registry.SCOPE}:")
    metas = {meta.purpose: meta for meta in secrets}
    servers = [server_view(row, entries.get(row.catalogue_id or ""), metas, window=False) for row in rows]
    added = {row.catalogue_id for row in rows}
    return (
        [
            SetupConnectorOut(id=server.id, name=server.name, state=connector_state(server),
                              access=server.oauth.access if server.oauth is not None else None)
            for server in servers[:LIMIT]
        ],
        [
            SetupItemOut(id=entry.id, name=entry.display_name)
            for entry in entries.values() if entry.id not in added and connector_profiles.is_available(entry)
        ],
    )


async def _schedules(db: AsyncSession, user_id: str) -> list[SetupScheduleOut]:
    rows = (await db.execute(
        select(ScheduledTaskTable).where(ScheduledTaskTable.user_id == user_id)
        .order_by(ScheduledTaskTable.created_at.desc()).limit(LIMIT)
    )).scalars().all()
    # The row keeps "running" from the start of a run on; how it went is in the answer itself.
    shown = await scheduled_tasks_out(db, rows)
    return [
        SetupScheduleOut(
            name=(row.title or row.prompt).strip()[:_TITLE_CHARS], agent=row.agent_name,
            when=when_in_words(row.schedule_kind, row.schedule_spec, row.timezone), status=row.status,
            next_run_at=row.next_run_at if row.status == "active" else None, last_run_status=last_run_result(out),
        )
        for row, out in zip(rows, shown, strict=True)
    ]


async def workflows_for_agent(db: AsyncSession, user_id: str) -> list[SetupWorkflowOut] | None:
    """The user's workflows; None when the agents service did not give them (the rest is still worth having)."""
    try:
        found = await list_workflows(user_id)
    except HTTPException as exc:
        logger.warning("setup_workflows_unavailable", "Left the workflows out of what the user has set up",
                       status_code=exc.status_code)
        return None
    kept = await attach_schedules(db, user_id, [item for item in found if item.status != "archived"][:LIMIT])
    return [
        SetupWorkflowOut(
            id=item.id, name=item.name, published=item.liveVersionNo is not None,
            when=when_in_words(item.schedule.kind, item.schedule.spec, item.schedule.timezone)
            if item.schedule is not None and item.schedule.status == "active" else None,
        )
        for item in kept
    ]


async def setup_for_agent(db: AsyncSession, user_id: str) -> UserSetupOut:
    """Everything the user has set up, as an agent may know it."""
    connectors, to_add = await _connectors(db, user_id)
    states = await provider_states(db, user_id)
    return UserSetupOut(
        limit=LIMIT,
        connectors=connectors,
        connectors_to_add=to_add,
        schedules=await _schedules(db, user_id),
        agents=[SetupItemOut(id=agent.id, name=agent.name) for agent in (await list_user_agents(db, user_id))[:LIMIT]],
        providers=[
            SetupProviderOut(name=info.name, state=states[info.id])
            for info in await user_offered_providers(db, user_id)
            if states.get(info.id, "not_configured") != "not_configured"
        ],
        # Last: the one part that is asked of another service.
        workflows=await workflows_for_agent(db, user_id),
    )
