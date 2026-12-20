"""Custom model servers, the flows (plan 47 §3.12): add, rename or move, set a context window, remove.

Settings → Providers → **Add a custom server**: a name, an ``http(s)://``
base URL and an optional API key. The server becomes one more provider of
that user, ``endpoint:custom-<16 hex>``, with the built-ins' lifecycle
(saved → tested with ``GET {base}/models`` → turned on / off / broken /
removed; ``engine.account.providers``), and its models join that user's
pickers. Nobody else ever sees it: every query here is scoped to the owner.

Security:

* **The URL is checked before it is saved** (``utils.public_url``): http or https
  on any port, no credentials, query or fragment, no private / loopback /
  link-local / CGNAT IP literal and no local-only name (private and local
  hosts are allowed by default; the egress proxy refuses them on Dennis). The agents service
  reaches it only through the stack's egress proxy, the real guard against a
  name that resolves inside.
* **Key writes need the fresh sign-in** (plan 46's window): adding a server
  with a key, moving a server that has a key to another URL (the key would
  follow it there), and removing a server (its key goes). A rename, a context
  window and a keyless add do not.
* A rejected key stores nothing: the add is one transaction with the test,
  rolled back whole (``422 provider_key_rejected``).
* At most ``CUSTOM_MODEL_SERVERS_MAX`` (10) servers per user.
"""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import UserModelServerTable
from core.logging import get_logger, hash_identifier
from core.settings import settings
from engine.account import embedding_model, model_servers
from engine.account.providers import lifecycle as provider_lifecycle
from engine.account.providers import records as provider_records
from engine.account.providers import validation as provider_validation
from engine.account.providers import views as provider_views
from engine.account.step_up import STEP_UP_REQUIRED, has_secrets_window
from schema import CustomServerCreate, CustomServerModelWrite, CustomServerUpdate, ProviderOut
from utils.public_url import PublicUrlRefused, normalize_server_url

logger = get_logger(__name__)

CODE_URL_INVALID = "custom_server_url_invalid"
CODE_NAME_TAKEN = "custom_server_name_taken"
CODE_LIMIT = "custom_server_limit"
CODE_NOT_FOUND = "custom_server_not_found"
CODE_MODEL_UNKNOWN = "custom_model_unknown"


def _utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _url(raw: str) -> str:
    """The normalized base URL, or ``422 custom_server_url_invalid`` with the reason it was refused."""
    try:
        return normalize_server_url(raw, allow_private=settings.providers.custom_servers_allow_private)
    except PublicUrlRefused as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail={"code": CODE_URL_INVALID, "message": str(exc)}) from exc


def _name_taken() -> HTTPException:
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                         detail={"code": CODE_NAME_TAKEN, "message": "You already have a server with this name."})


async def _require_window(session_id: str) -> None:
    if not await has_secrets_window(session_id):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=dict(STEP_UP_REQUIRED))


async def _check_name_free(db: AsyncSession, user_id: str, name: str, *, except_id: str | None = None) -> None:
    query = select(UserModelServerTable.id).where(
        UserModelServerTable.user_id == user_id, func.lower(UserModelServerTable.name) == name.lower()
    )
    if except_id is not None:
        query = query.where(UserModelServerTable.id != except_id)
    if (await db.execute(query.limit(1))).first() is not None:
        raise _name_taken()


async def _require_server(db: AsyncSession, user_id: str, server_id: str) -> UserModelServerTable:
    row = await model_servers.server_row(db, user_id, server_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND,
                            detail={"code": CODE_NOT_FOUND, "message": "No such custom server."})
    return row


async def create_server(db: AsyncSession, user_id: str, body: CustomServerCreate, session_id: str) -> ProviderOut:
    """Add a server, save its key (if any) and test it at once — one transaction.

    The answer is the provider object: ``validated`` after a passed test,
    ``configured`` when the server could not be reached (Test later). A key
    (or a keyless server) the server refuses stores nothing at all.
    """
    key = body.apiKey.get_secret_value().strip() if body.apiKey is not None else ""
    if key:
        await _require_window(session_id)
    base_url = _url(body.baseUrl)
    count = (await db.execute(
        select(func.count(UserModelServerTable.id)).where(UserModelServerTable.user_id == user_id)
    )).scalar_one()
    if count >= settings.providers.custom_servers_max:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": CODE_LIMIT,
                    "message": f"You can add up to {settings.providers.custom_servers_max} custom servers."},
        )
    await _check_name_free(db, user_id, body.name)
    now = _utcnow()
    server = UserModelServerTable(id=model_servers.new_server_id(), user_id=user_id, name=body.name,
                                  base_url=base_url, needs_key=bool(key), models=None,
                                  created_at=now, updated_at=now)
    db.add(server)
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        raise _name_taken() from exc
    provider_id = model_servers.provider_id_of(server.id)
    logger.info("custom_server_added", "A user added a custom model server", provider=provider_id,
                with_key=bool(key), user_ref=hash_identifier(user_id))
    # Seals the key, tests it and commits; a rejection rolls the server back too.
    return await provider_lifecycle.save_key(db, user_id, provider_id, key, session_id)


async def update_server(
    db: AsyncSession, user_id: str, server_id: str, body: CustomServerUpdate, session_id: str
) -> ProviderOut:
    """Rename a server and/or move it to another base URL.

    A new URL switches the server off and tests it again (``configured`` until
    a test passes, then ``validated``: the user turns it on). When a key is
    saved, moving needs the fresh sign-in, since the key would go to the new host.
    """
    server = await _require_server(db, user_id, server_id)
    provider_id = model_servers.provider_id_of(server.id)
    now = _utcnow()
    moved = False
    if body.baseUrl is not None:
        base_url = _url(body.baseUrl)
        if base_url != server.base_url:
            row = await provider_records.provider_row(db, user_id, provider_id)
            if row is not None and row.secret_id:
                await _require_window(session_id)
            server.base_url = base_url
            moved = True
            if row is not None:
                # Never on at a host that has not passed a test.
                provider_validation.reset_to_untested(row, now)
    if body.name is not None and body.name != server.name:
        await _check_name_free(db, user_id, body.name, except_id=server.id)
        server.name = body.name
    server.updated_at = now
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise _name_taken() from exc
    logger.info("custom_server_updated", "A user changed a custom model server", provider=provider_id,
                moved=moved, user_ref=hash_identifier(user_id))
    if moved and await provider_records.provider_row(db, user_id, provider_id) is not None:
        return await provider_lifecycle.retest_provider(db, user_id, provider_id, session_id)
    return await provider_views.provider_out(db, user_id, provider_id, session_id)


async def set_model_context(
    db: AsyncSession, user_id: str, server_id: str, body: CustomServerModelWrite, session_id: str
) -> ProviderOut:
    """Set (or clear, with null) the context window the user typed for one of the server's models.

    Only for a model the server listed at its last test (``422
    custom_model_unknown`` otherwise). A window the server or models.dev
    states still wins; the user's fills the gap, and makes the model offered.
    """
    server = await _require_server(db, user_id, server_id)
    models = model_servers.server_models(server)
    if body.model not in models:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail={"code": CODE_MODEL_UNKNOWN,
                                    "message": "This server did not list that model at its last test."})
    entry = dict(models[body.model])
    if body.contextWindow is None:
        entry.pop("user_context_window", None)
    else:
        entry["user_context_window"] = body.contextWindow
    # A new dict, so the JSON column is seen as changed.
    server.models = {**models, body.model: entry}
    server.updated_at = _utcnow()
    await db.commit()
    logger.info("custom_server_model_context_set", "A user set a custom model's context window",
                provider=model_servers.provider_id_of(server.id), cleared=body.contextWindow is None,
                user_ref=hash_identifier(user_id))
    return await provider_views.provider_out(db, user_id, model_servers.provider_id_of(server.id), session_id)


async def delete_server(db: AsyncSession, user_id: str, server_id: str) -> None:
    """Remove the server, its provider row and its key; its models stop working at once.

    Through ``embedding_model.remove_provider``, so a server that held the
    embedding model hands conversation search to the next provider that can embed.
    """
    server = await _require_server(db, user_id, server_id)
    await embedding_model.remove_provider(db, user_id, model_servers.provider_id_of(server.id))


__all__ = [
    "CODE_LIMIT",
    "CODE_MODEL_UNKNOWN",
    "CODE_NAME_TAKEN",
    "CODE_NOT_FOUND",
    "CODE_URL_INVALID",
    "create_server",
    "delete_server",
    "set_model_context",
    "update_server",
]
