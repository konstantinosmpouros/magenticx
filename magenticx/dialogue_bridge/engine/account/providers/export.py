"""A user's providers in the data export (plan 27) and the account purge (plan 32).

Exported columns are named one by one: never the secret, its id or anything else.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any, Optional

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import UserModelServerTable, UserProviderTable
from engine.account.providers.records import provider_state

#: Exported columns, named one by one: never the secret, its id or anything else.
EXPORT_COLUMNS = (
    UserProviderTable.provider_id, UserProviderTable.enabled, UserProviderTable.validation,
    UserProviderTable.validated_at, UserProviderTable.last_checked_at, UserProviderTable.broken_at,
    UserProviderTable.disabled_at, UserProviderTable.broken_reason, UserProviderTable.models,
    UserProviderTable.models_fetched_at, UserProviderTable.embedding_model, UserProviderTable.options,
    UserProviderTable.created_at,
    UserProviderTable.updated_at,
)


@dataclass(frozen=True)
class _StateView:
    """The three columns :func:`provider_state` reads, from an exported row instead of an ORM row."""

    enabled: bool
    validation: str
    disabled_at: Optional[datetime]


def export_row(row: dict[str, Any]) -> dict[str, Any]:
    """One exported provider: its id, derived state, dates and model count."""
    models = row.pop("models", None) or []
    state = provider_state(_StateView(row["enabled"], row["validation"], row["disabled_at"]))  # type: ignore[arg-type]
    return {**row, "state": state, "model_count": len(models)}


#: A custom server's exported columns: never a key (it is not on this row).
EXPORT_SERVER_COLUMNS = (
    UserModelServerTable.id, UserModelServerTable.name, UserModelServerTable.base_url,
    UserModelServerTable.needs_key, UserModelServerTable.models, UserModelServerTable.created_at,
    UserModelServerTable.updated_at,
)


async def purge_user(db: AsyncSession, user_id: str) -> int:
    """Delete every provider row and custom server of the user (their keys go with ``user_secrets.purge_user``)."""
    result = await db.execute(delete(UserProviderTable).where(UserProviderTable.user_id == user_id))
    servers = await db.execute(delete(UserModelServerTable).where(UserModelServerTable.user_id == user_id))
    return (result.rowcount or 0) + (servers.rowcount or 0)
