"""What an identity provider is to magenticx: the interface, the identity it yields, its errors.

The bridge federates *identity* to an external IdP and keeps issuing its own
session JWTs. An IdP backend does two things: build the authorization request
the browser is sent to, and redeem the callback into a verified, normalized
:class:`AuthIdentity`. Everything around that — the single-use state in Redis,
the browser binding, re-authentication and add-account intents — is the same
for every IdP and lives in ``core.auth.oidc``.

A user is resolved by ``(issuer, subject)``, never by email: email and username
are mutable profile data at every IdP, and a subject is only unique within its
issuer.
"""
from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Protocol

from core.logging import get_logger

logger = get_logger(__name__)


class IdentityError(Exception):
    """The sign-in could not be started or completed (bad state, token error,
    invalid id_token). Surfaced by the router as a clean redirect back to the
    login screen, never a stack trace to the user."""


class IdentityDisabledError(IdentityError):
    """The configured identity provider is not fully configured."""


class IdentityAccessDeniedError(IdentityError):
    """Authentication succeeded but the user may not sign in (not in an allowed
    group, or membership cannot be verified). Distinct from a flow failure so the
    UI can say "you don't have access" rather than "something broke"."""


@dataclass(frozen=True)
class AuthIdentity:
    """Normalized identity returned by a completed sign-in.

    ``issuer`` + ``subject`` is the stable external id a user row is resolved by
    (Entra: the tenant's issuer and the ``oid``; any other OIDC IdP: ``iss`` and
    ``sub``). ``provider`` is the configured provider id (``entra``, ``oidc``,
    ``keycloak``, …) for the account's ``auth_providers`` record. ``email`` and ``username`` are profile
    data only and never decide *which* account a sign-in belongs to.
    """

    subject: str
    username: str
    provider: str
    issuer: str
    email: str | None = None
    groups: tuple[str, ...] = ()
    claims: dict | None = field(default=None)


@dataclass(frozen=True)
class OpenSession:
    """The session a browser already has at the IdP, read without showing the person anything.

    ``allowed`` is whether this identity may sign in here. ``id_token`` is only
    the hint the IdP's sign-out needs: used at once, never stored.
    """

    identity: AuthIdentity
    id_token: str = field(repr=False)
    allowed: bool = True


@dataclass(frozen=True)
class AuthorizationRequest:
    """Where to send the browser, and the opaque flow to keep until the callback.

    ``flow`` is JSON-serialisable (state, nonce, PKCE verifier, …) and is stored
    single-use in Redis against ``state`` by ``core.auth.oidc``.
    """

    url: str
    state: str
    flow: dict


class IdentityProvider(Protocol):
    """One IdP backend. Both methods may call the network and are async."""

    #: The provider id from ``IDENTITY_PROVIDERS`` (``entra``, ``oidc``, ``keycloak``, …),
    #: recorded on the account's sign-in methods.
    name: str
    #: The issuer this IdP's identities carry — how an account's recorded
    #: issuer is mapped back to the IdP that signs it in again.
    issuer: str
    #: Whether a sign-in first looks for an open session at the IdP and asks which
    #: account to use (``core.auth.account_choice``). Such an IdP also implements
    #: ``open_session`` and ``sign_out_url`` and takes ``silent=True`` below.
    offers_account_choice: bool

    async def authorization_request(self, redirect_uri: str, *, force_login: bool) -> AuthorizationRequest:
        """Build the authorization request; ``force_login`` asks for fresh credentials."""
        ...

    async def redeem(self, flow: dict, callback: dict) -> AuthIdentity:
        """Redeem the callback query for a verified identity, or raise ``IdentityError``."""
        ...


def enforce_groups(groups: Iterable[str], allowed: set[str], *, unverifiable: bool = False) -> None:
    """Fail closed unless the user is in one of the ``allowed`` groups.

    No allowed groups configured → no restriction. ``unverifiable`` is set when
    the token says the list is incomplete (Entra's groups "overage"): membership
    cannot be proven from the token, so the sign-in is denied.
    """
    if not allowed:
        return
    if unverifiable:
        logger.warning(
            "oidc_group_overage",
            "The groups claim is incomplete; membership cannot be verified from the token",
            failure_reason="oidc_group_overage",
        )
        raise IdentityAccessDeniedError("Group membership could not be verified (groups overage).")
    if {g for g in groups if g}.isdisjoint(allowed):
        logger.warning(
            "oidc_group_denied",
            "The user is not a member of any allowed group",
            failure_reason="oidc_group_denied",
        )
        raise IdentityAccessDeniedError("User is not a member of an allowed group.")
