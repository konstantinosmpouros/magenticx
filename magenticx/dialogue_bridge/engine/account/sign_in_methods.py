"""Sign-in methods: the IdP identities that open one account (Settings → Security).

An account is created by its first sign-in; that identity is its **primary**
method (``users.oidc_issuer`` / ``oidc_subject``) and cannot be removed. When
several identity providers are configured (``IDENTITY_PROVIDERS``), the person
may **link** another one: while signed in they start a sign-in at that IdP
(fresh credentials, ``prompt=login``), and its callback adds the identity to
``user_identities`` for the account that started it. From then on either IdP
opens the same account.

Linking is the only way two identities meet. A matching email never merges
accounts: whoever controls one IdP could otherwise mint an account with
someone else's email there and walk into their account here. The link step
also refuses an identity that already opens any account — its own or another.

The router stays thin; the state of a started link lives in the sign-in flow
record (``core.auth.oidc``), so a lost record fails closed.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from core.database.models import UserIdentityTable, UserTable, identity_owner_id
from core.logging import get_logger
from core.settings import settings
from core.vendors.identity import factory as identity_factory
from core.vendors.identity.base import AuthIdentity
from schema import SignInMethodOut, SignInMethodsResponse, SignInProviderOut

logger = get_logger(__name__)

#: Linked methods an account may hold (besides its primary). One per provider
#: is enforced too, so this only matters with many providers configured.
MAX_LINKED_METHODS = 7

#: How a finished link went; the SPA maps each to a message (``/?link=<..>``).
LinkOutcome = Literal["done", "already", "in_use", "mismatch", "failed"]


class LinkRefused(Exception):
    """A link cannot be started; ``code`` is the client-facing reason."""

    def __init__(self, code: Literal["unknown_provider", "already_linked", "limit"]) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class _Provider:
    id: str
    label: str
    kind: Literal["entra", "oidc"]
    brand: str | None

    def out(self) -> SignInProviderOut:
        return SignInProviderOut(id=self.id, label=self.label, kind=self.kind, brand=self.brand)


def _configured() -> list[_Provider]:
    ident = settings.identity
    return [
        _Provider(pid, ident.provider_label(pid), ident.provider_kind(pid), ident.provider_brand(pid))
        for pid in ident.provider_ids
    ]


def configured_providers() -> list[SignInProviderOut]:
    """Every configured IdP for the login page, in display order."""
    return [p.out() for p in _configured()]


def primary_provider(user: UserTable) -> str | None:
    """The configured IdP the account's own identity belongs to (``None`` if it is no longer configured)."""
    return identity_factory.provider_for_issuer(user.oidc_issuer)


async def _linked(db: AsyncSession, user_id: str) -> list[UserIdentityTable]:
    result = await db.execute(
        select(UserIdentityTable)
        .where(UserIdentityTable.user_id == user_id)
        .order_by(UserIdentityTable.created_at)
        .limit(MAX_LINKED_METHODS)
    )
    return list(result.scalars())


async def list_methods(db: AsyncSession, user: UserTable) -> SignInMethodsResponse:
    """The account's sign-in methods and the configured IdPs it could still link."""
    providers = {p.id: p for p in _configured()}
    primary_id = primary_provider(user)
    primary = providers.get(primary_id) if primary_id else None
    methods = [
        SignInMethodOut(
            id=None,
            provider=primary_id or "",
            label=primary.label if primary else "Original sign-in",
            kind=primary.kind if primary else None,
            brand=primary.brand if primary else None,
            email=user.email,
            primary=True,
            created_at=user.created_at,
            last_used_at=None,
        )
    ]
    linked = await _linked(db, user.id)
    for row in linked:
        known = providers.get(row.provider)
        methods.append(
            SignInMethodOut(
                id=row.id,
                provider=row.provider,
                label=known.label if known else row.provider,
                kind=known.kind if known else None,
                brand=known.brand if known else None,
                email=row.email,
                primary=False,
                created_at=row.created_at,
                last_used_at=row.last_used_at,
            )
        )
    taken = {primary_id, *(row.provider for row in linked)}
    linkable = (
        [p.out() for p in providers.values() if p.id not in taken]
        if len(linked) < MAX_LINKED_METHODS
        else []
    )
    return SignInMethodsResponse(methods=methods, linkable=linkable, max_linked=MAX_LINKED_METHODS)


async def check_can_link(db: AsyncSession, user: UserTable, provider: str) -> None:
    """Refuse a link the account cannot take (``LinkRefused``) before the IdP round trip."""
    if provider not in settings.identity.provider_ids:
        raise LinkRefused("unknown_provider")
    if provider == primary_provider(user):
        raise LinkRefused("already_linked")
    linked = await _linked(db, user.id)
    if any(row.provider == provider for row in linked):
        raise LinkRefused("already_linked")
    if len(linked) >= MAX_LINKED_METHODS:
        raise LinkRefused("limit")


async def complete_link(db: AsyncSession, user_id: str, identity: AuthIdentity, provider: str) -> LinkOutcome:
    """Add a verified identity to ``user_id``'s account; commits on success.

    ``already`` when it already opens this account, ``in_use`` when it opens
    another one (refused: an identity opens one account only). The
    ``(issuer, subject)`` and ``(user, provider)`` unique indexes close the race
    of two links at once; the loser reads as ``in_use`` / ``already``.
    """
    owner = await identity_owner_id(db, identity)
    if owner == user_id:
        return "already"
    if owner is not None:
        logger.warning(
            "sign_in_link_in_use",
            "A link named an identity that already opens another account",
            user_id=user_id,
            failure_reason="identity_in_use",
        )
        return "in_use"
    user = await db.get(UserTable, user_id)
    if user is None or not user.is_active:
        return "mismatch"
    try:
        await check_can_link(db, user, provider)
    except LinkRefused as exc:
        return "already" if exc.code == "already_linked" else "failed"
    db.add(
        UserIdentityTable(
            user_id=user_id,
            provider=provider,
            issuer=identity.issuer,
            subject=identity.subject,
            email=identity.email,
            last_used_at=func.now(),
        )
    )
    providers = {p for p in (user.auth_providers or "").split(",") if p}
    providers.add(provider)
    user.auth_providers = ",".join(sorted(providers))
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        return "in_use"
    logger.info("sign_in_method_linked", "A sign-in method was linked to an account", user_id=user_id, provider=provider)
    return "done"


async def unlink(db: AsyncSession, user_id: str, method_id: str) -> bool:
    """Remove one linked method of ``user_id``'s account; ``False`` if it has none by that id.

    The primary method is not a row here, so it can never be removed — an
    account always keeps the identity it was created with.
    """
    result = await db.execute(
        delete(UserIdentityTable)
        .where(UserIdentityTable.id == method_id, UserIdentityTable.user_id == user_id)
        .returning(UserIdentityTable.provider)
    )
    provider = result.scalar_one_or_none()
    if provider is None:
        await db.rollback()
        return False
    await db.commit()
    logger.info("sign_in_method_unlinked", "A sign-in method was removed from an account", user_id=user_id, provider=provider)
    return True
