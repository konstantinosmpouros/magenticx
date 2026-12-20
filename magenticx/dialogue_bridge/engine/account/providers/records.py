"""The ``user_providers`` rows and the state derived from them (plan 47 §4).

One row per (user, provider), no row = ``not_configured``. The state is
derived by :func:`provider_state`, never stored, so it can never disagree
with itself; only ``active`` feeds the pickers, the runs and the side calls.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import UserProviderTable
from engine.account import model_servers
from engine.account.providers.offering import user_offered_providers

#: The providers that take options, and which.
_PROVIDER_OPTIONS = {"anthropic": ("workspace_id",)}

def provider_state(row: UserProviderTable | None) -> str:
    """The derived state (§4): never stored, so it can never disagree with itself."""
    if row is None:
        return "not_configured"
    if row.validation == "failed_auth":
        return "broken"
    if row.validation == "passed":
        if row.enabled:
            return "active"
        return "inactive" if row.disabled_at is not None else "validated"
    return "configured"


def _utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


async def _rows(db: AsyncSession, user_id: str) -> dict[str, UserProviderTable]:
    rows = (await db.execute(select(UserProviderTable).where(UserProviderTable.user_id == user_id))).scalars()
    return {row.provider_id: row for row in rows}


async def provider_row(db: AsyncSession, user_id: str, provider_id: str) -> UserProviderTable | None:
    """The user's lifecycle row for one provider (``None`` = ``not_configured``)."""
    return (
        await db.execute(
            select(UserProviderTable).where(
                UserProviderTable.user_id == user_id, UserProviderTable.provider_id == provider_id
            )
        )
    ).scalar_one_or_none()


async def provider_states(db: AsyncSession, user_id: str) -> dict[str, str]:
    """Every provider this user can set up, with its state (``not_configured`` without a row)."""
    rows = await _rows(db, user_id)
    return {info.id: provider_state(rows.get(info.id)) for info in await user_offered_providers(db, user_id)}


async def provider_names(db: AsyncSession, user_id: str) -> dict[str, str]:
    """Display names of every provider this user can set up (their custom servers' too)."""
    return {info.id: info.name for info in await user_offered_providers(db, user_id)}


async def active_provider_models(db: AsyncSession, user_id: str) -> dict[str, list[str]]:
    """The user's active providers → the model ids each one's key listed, in side-call order.

    Custom servers come last, oldest first: the order of the user's list.
    """
    rows = await _rows(db, user_id)
    infos = await user_offered_providers(db, user_id)
    return {
        info.id: _listed_models(rows[info.id])
        for info in infos
        if provider_state(rows.get(info.id)) == "active"
    }


async def custom_catalog_rows(db: AsyncSession, user_id: str) -> dict[str, dict[str, Any]]:
    """This user's custom servers' models as catalogue rows (``spec`` → row), for the pickers and checks."""
    rows: dict[str, dict[str, Any]] = {}
    for server in await model_servers.user_servers(db, user_id):
        rows.update(model_servers.catalog_rows(server))
    return rows

def row_options(row: UserProviderTable | None) -> dict[str, str]:
    """A provider row's non-secret options (``{"workspace_id": …}``), only the known ones."""
    raw = row.options if row is not None and isinstance(row.options, dict) else {}
    allowed = _PROVIDER_OPTIONS.get(row.provider_id, ()) if row is not None else ()
    return {k: v for k, v in raw.items() if k in allowed and isinstance(v, str) and v}


def _listed_models(row: UserProviderTable | None) -> list[str]:
    """The model ids a provider's key listed at its last check (none without a row)."""
    return [m for m in (row.models or []) if isinstance(m, str)] if row is not None else []

