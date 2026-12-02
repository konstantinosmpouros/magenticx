"""The MCP registry's background sweep (plan 46 §4.4): OAuth refreshes and the daily tool re-list.

Started in the bridge lifespan; every ``MCP_SWEEP_INTERVAL_SECONDS``:

1. **Refresh** every enabled OAuth server whose access token expires within
   twice the run-start leeway, so a run rarely has to wait for one (a run
   still refreshes at start when it must). A refresh the provider refuses
   marks the server "Reconnect needed".
2. **Re-list** the tools of enabled servers last checked more than
   ``MCP_TOOLS_RECHECK_HOURS`` ago, ``MCP_SWEEP_BATCH_SIZE`` at a time, with
   their saved credentials. A list that differs from the approved one sets
   health ``changed`` and holds it as pending (the rug-pull check); the agents
   only ever drop a changed server's tools for one run, the review happens here.

Nothing runs when MCP is off (no egress proxy). One failure costs one server
(logged), never the loop.
"""
from __future__ import annotations

import asyncio
from datetime import timedelta

from sqlalchemy import or_, select
from sqlalchemy.exc import SQLAlchemyError

from core.database import SessionLocal, UserMcpServerTable
from core.logging import get_logger, hash_identifier
from core.security.mcp_egress import McpEgressUnavailable
from core.settings import settings
from engine.account import user_secrets
from engine.agents import mcp_oauth
from engine.agents import mcp_registry as registry
from engine.agents.mcp_access import CredentialsMissing, server_headers
from engine.agents.mcp_probe import probe_server

logger = get_logger(__name__)


async def refresh_due_tokens() -> int:
    """Refresh the OAuth tokens about to expire; how many refreshes were tried."""
    within = timedelta(seconds=2 * settings.mcp.oauth_refresh_leeway_seconds)
    tried = 0
    async with SessionLocal() as db:
        rows = (await db.execute(
            select(UserMcpServerTable).where(
                UserMcpServerTable.auth_type == registry.AUTH_OAUTH, UserMcpServerTable.enabled.is_(True))
            .order_by(UserMcpServerTable.user_id, UserMcpServerTable.server_id)
        )).scalars().all()
        for row in rows:
            try:
                if await mcp_oauth.refresh_if_due(db, row.user_id, row, within=within):
                    tried += 1
                await db.commit()
            except user_secrets.UserSecretsError as exc:
                await db.rollback()
                logger.warning("mcp_sweep_refresh_skipped", "Skipped an OAuth refresh: its secret could not be used",
                               server_ref=hash_identifier(f"{row.user_id}:{row.server_id}"), reason=exc.code)
    return tried


async def recheck_tools() -> int:
    """Re-list the tools of servers not checked for a day; how many were checked."""
    stale_before = registry.utcnow() - timedelta(hours=settings.mcp.tools_recheck_hours)
    checked = 0
    async with SessionLocal() as db:
        entries = await registry.catalogue(db)
        rows = (await db.execute(
            select(UserMcpServerTable).where(
                UserMcpServerTable.enabled.is_(True),
                UserMcpServerTable.health.in_(("ok", "unreachable")),
                UserMcpServerTable.tools_hash.is_not(None),
                or_(UserMcpServerTable.last_checked_at.is_(None),
                    UserMcpServerTable.last_checked_at < stale_before),
            ).order_by(UserMcpServerTable.last_checked_at).limit(settings.mcp.sweep_batch_size)
        )).scalars().all()
        for row in rows:
            entry = entries.get(row.catalogue_id or "")
            url = registry.server_url(row, entry)
            if registry.is_builtin(row, entry) or not url:
                continue
            try:
                headers = await server_headers(db, row.user_id, row, reason="test")
            except CredentialsMissing:
                continue
            except user_secrets.UserSecretsError as exc:
                logger.warning("mcp_sweep_recheck_skipped", "Skipped a tool re-list: its secret could not be used",
                               server_ref=hash_identifier(f"{row.user_id}:{row.server_id}"), reason=exc.code)
                continue
            registry.record_probe(row, await probe_server(url, headers))
            await db.commit()
            checked += 1
    return checked


async def run_mcp_sweep(stop_event: asyncio.Event) -> None:
    """Background loop (bridge lifespan); never dies on an error."""
    while not stop_event.is_set():
        if settings.mcp.enabled:
            try:
                refreshed = await refresh_due_tokens()
                rechecked = await recheck_tools()
                if refreshed or rechecked:
                    logger.info("mcp_sweep_pass", "MCP sweep pass", refreshed=refreshed, rechecked=rechecked)
            except McpEgressUnavailable:
                pass
            except SQLAlchemyError as exc:
                logger.warning("mcp_sweep_db_failed", "The MCP sweep could not reach the database; retrying later",
                               error_type=type(exc).__name__)
            except Exception:
                # A loop that dies stops every future refresh silently — far
                # worse than one logged failure (like the secrets maintenance).
                logger.error("mcp_sweep_unexpected_error", "Unexpected error in the MCP sweep", exc_info=True)
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=settings.mcp.sweep_interval_seconds)
        except asyncio.TimeoutError:
            pass


__all__ = ["recheck_tools", "refresh_due_tokens", "run_mcp_sweep"]
