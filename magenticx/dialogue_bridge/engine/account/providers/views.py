"""The provider objects Settings → Providers shows.

The key hint and the dates appear only inside the user's secrets window; a
custom server's URL host and model facts come from its own row.
"""
from __future__ import annotations

from collections.abc import Iterable
from typing import Any

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

# A module object: model_availability imports this package too (a cycle resolves at call time).
import engine.agents.model_availability as model_availability
from core.database import UserModelServerTable, UserProviderTable
from engine.account import model_servers, user_secrets
from engine.account.providers.offering import (
    ProviderInfo,
    _server_for,
    _user_offering,
    require_offered,
    secret_purpose,
)
from engine.account.providers.records import (
    _listed_models,
    _rows,
    provider_row,
    provider_state,
    row_options,
)
from engine.account.step_up import has_secrets_window
from schema import CustomServerModelOut, ProviderOut, ProvidersResponse
from utils.public_url import url_host


def _server_models_out(server: UserModelServerTable) -> list[CustomServerModelOut]:
    out = []
    for model in sorted(model_servers.server_models(server)):
        window, source = model_servers.effective_window(model_servers.server_models(server)[model])
        out.append(CustomServerModelOut(id=model, contextWindow=window, contextSource=source))  # type: ignore[arg-type]
    return out

def _offered_count(provider_id: str, row: UserProviderTable | None,
                   catalog: dict[str, dict[str, Any]] | None) -> int:
    """How many chat models the pickers offer from this provider (every listed id without a catalogue)."""
    listed = _listed_models(row)
    if catalog is None:
        return len(listed)
    return len(model_availability.offered_rows(catalog, provider_id, listed, "chat"))


async def _catalog_for(db: AsyncSession, user_id: str, rows: Iterable[UserProviderTable]) -> dict[str, dict[str, Any]] | None:
    """The user's catalogue when some row lists models (to count the offered ones); None if unreadable."""
    if not any(row.models for row in rows):
        return {}
    try:
        return await model_availability.user_catalog(db, user_id)
    except HTTPException:
        return None


async def _out(db: AsyncSession, info: ProviderInfo, row: UserProviderTable | None, *, window: bool,
               metas: dict[str, user_secrets.UserSecretMeta] | None = None,
               server: UserModelServerTable | None = None,
               catalog: dict[str, dict[str, Any]] | None = None) -> ProviderOut:
    meta = (metas or {}).get(secret_purpose(info.id))
    if window and metas is None and row is not None and row.secret_id:
        found = await user_secrets.list_meta(db, user_id=row.user_id, purpose_prefix=f"llm_provider:{info.id}:")
        meta = next((m for m in found if m.purpose == secret_purpose(info.id)), None)
    return ProviderOut(
        id=info.id,
        name=info.name,
        kind=info.kind,  # type: ignore[arg-type]
        needsKey=info.needs_key,
        state=provider_state(row),  # type: ignore[arg-type]
        brokenReason=row.broken_reason if row is not None and row.validation == "failed_auth" else None,
        validatedAt=row.validated_at if row is not None else None,
        lastCheckedAt=row.last_checked_at if row is not None else None,
        modelCount=_offered_count(info.id, row, catalog),
        workspaceId=row_options(row).get("workspace_id"),
        keyHint=meta.hint if window and meta is not None else None,
        createdAt=(row.created_at if window and row is not None else None),
        baseUrl=server.base_url if server is not None else None,
        baseUrlHost=url_host(server.base_url) if server is not None else None,
        serverModels=_server_models_out(server) if server is not None else None,
    )


async def list_providers(db: AsyncSession, user_id: str, session_id: str) -> ProvidersResponse:
    """Every offered provider with the user's state; the hint and dates only inside the window."""
    window = await has_secrets_window(session_id)
    rows = await _rows(db, user_id)
    infos, servers = await _user_offering(db, user_id)
    metas: dict[str, user_secrets.UserSecretMeta] = {}
    if window:
        metas = {m.purpose: m for m in await user_secrets.list_meta(db, user_id=user_id, purpose_prefix="llm_provider:")}
    catalog = await _catalog_for(db, user_id, rows.values())
    return ProvidersResponse(
        providers=[
            await _out(db, info, rows.get(info.id), window=window, metas=metas, server=servers.get(info.id),
                       catalog=catalog)
            for info in infos
        ]
    )


async def provider_out(db: AsyncSession, user_id: str, provider_id: str, session_id: str) -> ProviderOut:
    """One provider object, as the list shows it (after a write)."""
    info = await require_offered(db, user_id, provider_id)
    window = await has_secrets_window(session_id)
    row = await provider_row(db, user_id, provider_id)
    return await _out(db, info, row, window=window, server=await _server_for(db, user_id, provider_id),
                      catalog=await _catalog_for(db, user_id, [row] if row is not None else []))

