"""The daily re-test of every active provider (a bridge lifespan loop).

A revoked key would otherwise look active until a run trips on it.
"""
from __future__ import annotations

import asyncio
from datetime import timedelta

from sqlalchemy import or_, select
from sqlalchemy.exc import SQLAlchemyError

from core.database import SessionLocal, UserProviderTable
from core.logging import get_logger
from core.settings import settings
from engine.account import user_secrets
from engine.account.providers.offering import _server_for, secret_purpose, user_provider_info
from engine.account.providers.records import _utcnow, provider_row, row_options
from engine.account.providers.validation import (
    Validation,
    _apply_pass,
    _apply_rejection,
    _probe,
    _validate_with_agents,
)

logger = get_logger(__name__)


async def check_due_providers_once() -> int:
    """Re-test one batch of active providers not checked within the interval; returns how many.

    A pass refreshes the model list; a rejection marks the provider ``broken``;
    an unreachable provider is only stamped (checked again next interval). Each
    row is tested with no transaction open, then written in its own.
    """
    cutoff = _utcnow() - timedelta(hours=settings.providers.check_interval_hours)
    async with SessionLocal() as db:
        due = (
            await db.execute(
                select(UserProviderTable.id, UserProviderTable.user_id, UserProviderTable.provider_id)
                .where(
                    UserProviderTable.enabled.is_(True),
                    UserProviderTable.validation == "passed",
                    or_(UserProviderTable.last_checked_at.is_(None), UserProviderTable.last_checked_at < cutoff),
                )
                .order_by(UserProviderTable.last_checked_at.asc().nullsfirst(), UserProviderTable.id)
                .limit(settings.providers.check_batch_size)
            )
        ).all()
    checked = 0
    for row_id, user_id, provider_id in due:
        try:
            async with SessionLocal() as db:
                info = await user_provider_info(db, user_id, provider_id)
                server = await _server_for(db, user_id, provider_id)
                probe = _probe(server)
                options = row_options(await provider_row(db, user_id, provider_id))
                key = await user_secrets.read_for_call(
                    db, user_id=user_id, purpose=secret_purpose(provider_id), reason="validate"
                ) or ""
        except user_secrets.UserSecretsError as exc:
            logger.warning("provider_check_key_unavailable", "Could not open a provider key for the daily check",
                           provider=provider_id, error_type=type(exc).__name__)
            continue
        if info is None or (info.needs_key and not key):
            result = Validation("unreachable")
        else:
            result = await _validate_with_agents(provider_id, key, probe, options)
        del key
        now = _utcnow()
        async with SessionLocal() as db:
            row = await db.get(UserProviderTable, row_id)
            if row is None or row.validation != "passed":
                continue
            if result.reason == "ok":
                _apply_pass(row, result, now, await _server_for(db, user_id, provider_id))
            elif result.reason in ("auth", "refused"):
                _apply_rejection(row, result, now, user_id=user_id, source="daily_check")
            else:
                row.last_checked_at = now
            await db.commit()
        checked += 1
    if checked:
        logger.info("provider_daily_check", "Checked active providers", checked=checked)
    return checked


async def run_provider_daily_check(stop_event: asyncio.Event) -> None:
    """Background loop (bridge lifespan): the daily re-test of every active provider.

    Wakes every ``PROVIDER_CHECK_LOOP_SECONDS``; a full batch looks again at
    once. Errors are logged and the loop lives on — a dead loop would leave
    revoked keys looking active until a run trips on them.
    """
    while not stop_event.is_set():
        checked = 0
        try:
            checked = await check_due_providers_once()
        except SQLAlchemyError as exc:
            logger.warning("provider_daily_check_failed", "The provider check could not reach the database",
                           error_type=type(exc).__name__)
        except Exception:
            # The loop's last guard (like the MCP sweep's): a dead loop would leave
            # revoked keys looking active, far worse than one logged failure.
            logger.error("provider_daily_check_unexpected_error", "Unexpected error in the provider check",
                         exc_info=True)
        if checked >= settings.providers.check_batch_size:
            continue
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=settings.providers.check_loop_seconds)
        except asyncio.TimeoutError:
            pass
