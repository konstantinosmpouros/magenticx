"""The provider lifecycle writes (plan 47 §3.2): save a key, test, turn on/off, remove.

Plus the provider refusing a key during a call: :func:`mark_broken` and the
helpers that read an agents ``401 provider_key_invalid`` answer. Audit events
carry keyed hashes of the user, never a key, a hint or a server's URL.
"""
from __future__ import annotations

from typing import Optional

import httpx
from fastapi import HTTPException, status
from sqlalchemy import delete, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import SessionLocal, UserProviderTable
from core.logging import get_logger, hash_identifier
from engine.account import user_secrets
from engine.account.providers.access import (
    CODE_INVALID,
    CODE_MISSING,
    CODE_NOT_VALIDATED,
    CODE_OPTION_UNSUPPORTED,
    CODE_REJECTED,
    ProviderAccessError,
)
from engine.account.providers.offering import (
    _server_for,
    is_known_provider_id,
    require_offered,
    secret_purpose,
)
from engine.account.providers.records import (
    _PROVIDER_OPTIONS,
    _utcnow,
    provider_row,
    provider_state,
    row_options,
)
from engine.account.providers.validation import (
    _apply_pass,
    _apply_rejection,
    _broken_reason,
    _probe,
    _validate_with_agents,
    reset_to_untested,
)
from engine.account.providers.views import provider_out
from schema import ProviderOut

logger = get_logger(__name__)


async def save_key(db: AsyncSession, user_id: str, provider_id: str, api_key: str, session_id: str,
                   *, workspace_id: str | None = None) -> ProviderOut:
    """Seal the key, test it at once, keep it only when the provider accepted it — and turn it on.

    One transaction: the sealed secret and the row are written, the test runs,
    and a rejection rolls both back — a rejected key is never stored, and a key
    it was replacing stays exactly as it was. A provider that **refuses** the
    request (401/403, or its own error such as Anthropic's "not scoped to a
    workspace") is a rejection too, and its own words come back as
    ``providerMessage``. A provider that cannot be reached (timeout, 5xx)
    leaves the key saved but ``configured`` and off (an untested key is never
    on); a pass makes it ``active`` at once — one step, the user may turn it
    off later. ``workspace_id`` (Anthropic only) is stored on the row as a
    non-secret option, sent with the test and every later call.
    """
    info = await require_offered(db, user_id, provider_id)
    server = await _server_for(db, user_id, provider_id)
    key = api_key.strip()
    if info.needs_key and not key:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail={"code": "provider_key_empty", "message": "Paste the key first."})
    if workspace_id and "workspace_id" not in _PROVIDER_OPTIONS.get(provider_id, ()):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail={"code": CODE_OPTION_UNSUPPORTED,
                                    "message": f"{info.name} takes no workspace id."})
    options = {"workspace_id": workspace_id} if workspace_id else None
    now = _utcnow()
    try:
        meta = await user_secrets.put(db, user_id=user_id, purpose=secret_purpose(provider_id), value=key) if key else None
    except user_secrets.UserSecretsError as exc:
        await db.rollback()
        raise exc.to_http() from exc
    row = await provider_row(db, user_id, provider_id)
    if row is None:
        row = UserProviderTable(user_id=user_id, provider_id=provider_id, enabled=False, validation="unchecked",
                                created_at=now, updated_at=now)
        db.add(row)
    row.secret_id = meta.id if meta is not None else None
    row.options = options
    if server is not None and key:
        server.needs_key = True
    await db.flush()

    result = await _validate_with_agents(provider_id, key, _probe(server), options)
    if result.reason in ("auth", "refused"):
        await db.rollback()
        logger.info("provider_key_rejected", "A provider rejected a key; nothing was stored",
                    provider=provider_id, reason=result.reason, user_ref=hash_identifier(user_id))
        message = (f"{info.name} rejected this key. Check it and try again." if key
                   else f"{info.name} asks for an API key. Add one and try again.")
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail={"code": CODE_REJECTED, "message": message, "providerMessage": result.message})
    if result.reason == "ok":
        _apply_pass(row, result, now, server)
        # One step: a key that passed its test is on (the user can turn it off).
        row.enabled = True
        row.disabled_at = None
    else:
        # Saved but not tested: never on until a test passes.
        reset_to_untested(row, now)
        row.last_checked_at = now
    await db.commit()
    logger.info("provider_key_saved", "A provider key was saved and tested", provider=provider_id,
                outcome=result.reason, state=provider_state(row), user_ref=hash_identifier(user_id))
    return await provider_out(db, user_id, provider_id, session_id)


async def retest_provider(db: AsyncSession, user_id: str, provider_id: str, session_id: str) -> ProviderOut:
    """Run the test call again with the stored key; update the state and the model list."""
    info = await require_offered(db, user_id, provider_id)
    server = await _server_for(db, user_id, provider_id)
    row = await provider_row(db, user_id, provider_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND,
                            detail={"code": "provider_not_configured", "message": "Set this provider up first."})
    key = ""
    if info.needs_key or row.secret_id:
        try:
            key = await user_secrets.read_for_call(
                db, user_id=user_id, purpose=secret_purpose(provider_id), reason="validate"
            ) or ""
        except user_secrets.UserSecretsError as exc:
            raise exc.to_http() from exc
        if info.needs_key and not key:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT,
                                detail={"code": CODE_MISSING, "message": "No key is saved for this provider."})
    result = await _validate_with_agents(provider_id, key, _probe(server), row_options(row))
    now = _utcnow()
    if result.reason == "ok":
        _apply_pass(row, result, now, server)
    elif result.reason in ("auth", "refused"):
        _apply_rejection(row, result, now, user_id=user_id, source="test")
    else:
        row.last_checked_at = now
        row.updated_at = now
    await db.commit()
    logger.info("provider_tested", "A provider key was tested", provider=provider_id, outcome=result.reason,
                user_ref=hash_identifier(user_id))
    return await provider_out(db, user_id, provider_id, session_id)


async def set_enabled(db: AsyncSession, user_id: str, provider_id: str, enabled: bool, session_id: str) -> ProviderOut:
    """Turn a provider on (needs a passed test) or off (always, at once)."""
    await require_offered(db, user_id, provider_id)
    row = await provider_row(db, user_id, provider_id)
    if row is None:
        if not enabled:
            return await provider_out(db, user_id, provider_id, session_id)
        raise HTTPException(status_code=status.HTTP_409_CONFLICT,
                            detail={"code": CODE_NOT_VALIDATED, "message": "Test the key before turning it on."})
    now = _utcnow()
    if enabled:
        if row.validation != "passed":
            raise HTTPException(status_code=status.HTTP_409_CONFLICT,
                                detail={"code": CODE_NOT_VALIDATED, "message": "Test the key before turning it on."})
        row.enabled = True
        row.disabled_at = None
    else:
        row.enabled = False
        row.disabled_at = now
    row.updated_at = now
    await db.commit()
    logger.info("provider_toggled", "A provider was turned on" if enabled else "A provider was turned off",
                provider=provider_id, enabled=enabled, user_ref=hash_identifier(user_id))
    return await provider_out(db, user_id, provider_id, session_id)


async def remove_provider(db: AsyncSession, user_id: str, provider_id: str) -> None:
    """Delete the key and the row: the provider is ``not_configured`` and unused at once.

    A custom server has no ``not_configured``: removing it deletes the server too.
    """
    await require_offered(db, user_id, provider_id)
    server = await _server_for(db, user_id, provider_id)
    if server is not None:
        await db.delete(server)
    try:
        await user_secrets.remove(db, user_id=user_id, purpose=secret_purpose(provider_id))
    except user_secrets.UserSecretsError as exc:
        raise exc.to_http() from exc
    await db.execute(
        delete(UserProviderTable).where(
            UserProviderTable.user_id == user_id, UserProviderTable.provider_id == provider_id
        )
    )
    await db.commit()
    logger.info("provider_removed", "A provider and its key were removed", provider=provider_id,
                user_ref=hash_identifier(user_id))


async def mark_broken(user_id: str, provider_id: str, *, reason: str = "provider_401", source: str = "call") -> bool:
    """A provider refused the user's key during a call: mark it ``broken`` (own session).

    Only a ``passed`` row moves (an untested one stays as it is); ``enabled``
    is kept, so a replaced key returns to ``active`` if it was on. Never
    raises: a failure to record it costs the banner, not the caller's answer.
    """
    if not is_known_provider_id(provider_id):
        return False
    now = _utcnow()
    try:
        async with SessionLocal() as db:
            result = await db.execute(
                update(UserProviderTable)
                .where(
                    UserProviderTable.user_id == user_id,
                    UserProviderTable.provider_id == provider_id,
                    UserProviderTable.validation == "passed",
                )
                .values(validation="failed_auth", broken_at=now, last_checked_at=now, updated_at=now,
                        broken_reason=_broken_reason(reason))
            )
            await db.commit()
    except SQLAlchemyError as exc:
        logger.warning("provider_broken_not_recorded", "Could not mark a provider broken",
                       provider=provider_id, error_type=type(exc).__name__)
        return False
    if result.rowcount:
        logger.warning("provider_broken", "A provider rejected the user's key", provider=provider_id,
                       reason=reason, source=source, user_ref=hash_identifier(user_id))
    return bool(result.rowcount)


async def broken_from_response(user_id: str, response: httpx.Response, *, source: str) -> Optional[str]:
    """If an agents response is ``401 provider_key_invalid``, mark that provider broken; its id."""
    if response.status_code != status.HTTP_401_UNAUTHORIZED:
        return None
    try:
        detail = (response.json() or {}).get("detail")
    except ValueError:
        return None
    if isinstance(detail, dict) and detail.get("code") == CODE_INVALID and isinstance(detail.get("provider"), str):
        await mark_broken(user_id, detail["provider"], source=source)
        return detail["provider"]
    return None


async def raise_if_key_rejected(user_id: str, response: httpx.Response, *, source: str) -> None:
    """For a route: an agents ``401 provider_key_invalid`` marks the provider broken and is its ``409``."""
    broken = await broken_from_response(user_id, response, source=source)
    if broken:
        raise ProviderAccessError(CODE_INVALID, [broken]).to_http()

