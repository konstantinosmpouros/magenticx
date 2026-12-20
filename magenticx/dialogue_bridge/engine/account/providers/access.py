"""Blocking a model call on a provider that is not active (plan 47 §3.4, §3.8).

The error codes of the model-backed routes, :class:`ProviderAccessError` (the
refusal and its user-facing message) and :func:`check_states`, the one rule
that decides whether a call may start.
"""
from __future__ import annotations

from collections.abc import Iterable
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from engine.account import model_servers
from engine.account.providers.offering import provider_info, provider_order
from engine.account.providers.records import provider_names, provider_states

#: Error codes on the model-backed routes (plan 47 §5).
CODE_INACTIVE = "provider_inactive"
CODE_INVALID = "provider_key_invalid"
CODE_MISSING = "provider_key_missing"
CODE_REJECTED = "provider_key_rejected"
CODE_NOT_VALIDATED = "provider_not_validated"
CODE_OPTION_UNSUPPORTED = "provider_option_unsupported"
#: The codes that block a model call before it starts.
PROVIDER_BLOCK_CODES = frozenset({CODE_INACTIVE, CODE_INVALID, CODE_MISSING})

#: Coarse reasons a provider turned ``broken`` — never the provider's text.
BROKEN_REASONS = frozenset({"provider_401", "provider_403", "provider_refused", "revoked"})

def block_code(exc: Exception) -> str | None:
    """The provider code (``PROVIDER_BLOCK_CODES``) of a start refused for a provider, else None.

    Lets the headless starters (scheduled fires, queued sends, task wake-ups)
    tell "a provider is off" — never fixed by waiting — from a busy conversation.
    """
    detail = getattr(exc, "detail", None)
    code = detail.get("code") if isinstance(detail, dict) else None
    return code if code in PROVIDER_BLOCK_CODES else None

def _name(provider_id: str, names: dict[str, str] | None) -> str:
    if names and provider_id in names:
        return names[provider_id]
    info = provider_info(provider_id)
    if info is not None:
        return info.name
    return "Your custom server" if model_servers.is_custom_provider_id(provider_id) else provider_id


def _names(provider_ids: Iterable[str], names: dict[str, str] | None = None) -> str:
    found = [_name(p, names) for p in provider_ids]
    return " and ".join(found) if len(found) <= 2 else ", ".join(found[:-1]) + f" and {found[-1]}"


class ProviderAccessError(Exception):
    """A call needs a provider that is not active: blocked before anything is sent (§3.4, §3.8).

    ``names`` gives the display names of the user's own custom servers (the
    platform's are known here); the message never shows a raw id.
    """

    def __init__(self, code: str, providers: Iterable[str] = (), *, agent_id: str | None = None,
                 names: dict[str, str] | None = None) -> None:
        self.code = code
        self.providers = sorted(set(providers), key=provider_order)
        self.agent_id = agent_id
        self.names = dict(names or {})
        super().__init__(code)

    @property
    def status_code(self) -> int:
        return status.HTTP_428_PRECONDITION_REQUIRED if self.code == CODE_MISSING else status.HTTP_409_CONFLICT

    @property
    def message(self) -> str:
        if self.code == CODE_MISSING:
            return "Set up a model provider in Settings → Providers to use this."
        names = _names(self.providers, self.names)
        if self.code == CODE_INVALID:
            return f"{names} rejected your key. Replace it in Settings → Providers or pick another model."
        verb = "is" if len(self.providers) == 1 else "are"
        return f"{names} {verb} off. Turn it on or pick another model."

    def detail(self) -> dict[str, Any]:
        """The contract's ``detail`` object (plus a readable ``message``)."""
        if self.code == CODE_MISSING:
            return {"code": CODE_MISSING, "message": self.message}
        return {"code": self.code, "providers": self.providers, "agentId": self.agent_id, "message": self.message}

    def to_http(self, *, agent_id: str | None = None) -> HTTPException:
        if agent_id is not None:
            self.agent_id = agent_id
        return HTTPException(status_code=self.status_code, detail=self.detail())


def check_states(needed: Iterable[str], states: dict[str, str], names: dict[str, str] | None = None) -> None:
    """Raise :class:`ProviderAccessError` unless every needed provider is ``active``.

    A broken one wins (``provider_key_invalid``: the user must replace a key);
    then nothing set up to use (``428 provider_key_missing``: no provider is
    active and none of the needed ones is even configured — §3.8's "nothing is
    configured"); then the ones that are off (``provider_inactive``: "OpenAI
    is off", which names what to turn on). An unknown provider counts as off.
    """
    needed = list(dict.fromkeys(p for p in needed if p))
    broken = [p for p in needed if states.get(p) == "broken"]
    if broken:
        raise ProviderAccessError(CODE_INVALID, broken, names=names)
    nothing_active = not any(state == "active" for state in states.values())
    if nothing_active and all(states.get(p, "not_configured") == "not_configured" for p in needed):
        raise ProviderAccessError(CODE_MISSING)
    inactive = [p for p in needed if states.get(p) != "active"]
    if inactive:
        raise ProviderAccessError(CODE_INACTIVE, inactive, names=names)


async def require_active(db: AsyncSession, user_id: str, needed: Iterable[str]) -> None:
    """The check alone, on the caller's session (save-free paths: workflow start)."""
    check_states(needed, await provider_states(db, user_id), await provider_names(db, user_id))
