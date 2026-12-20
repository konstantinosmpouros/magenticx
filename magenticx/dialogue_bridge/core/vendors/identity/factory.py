"""The identity providers people sign in with: ``IDENTITY_PROVIDERS`` lists them.

``entra`` is Microsoft Entra ID; every other id is a standard OpenID Connect
IdP (``oidc`` from ``OIDC_*``, a named one from ``OIDC_<ID>_*``). The rest of
the bridge asks this module for a provider by id and never names a vendor.
Each provider is built once per process; building makes no network call
(discovery happens on its first sign-in).
"""
from __future__ import annotations

from core.settings import EntraSettings, settings
from core.vendors.identity.base import IdentityDisabledError, IdentityProvider
from core.vendors.identity.entra import EntraProvider
from core.vendors.identity.oidc import OidcProvider

_providers: dict[str, IdentityProvider] = {}


def provider_ids() -> tuple[str, ...]:
    """The configured provider ids, in login-page order."""
    return settings.identity.provider_ids


def get_identity_provider(provider_id: str | None = None) -> IdentityProvider:
    """One configured identity provider (the first listed when ``provider_id`` is None).

    ``IdentityDisabledError`` for an id ``IDENTITY_PROVIDERS`` does not list —
    a request can never reach an IdP the operator did not configure.
    """
    cfg = settings.identity
    pid = provider_id or cfg.default_provider
    provider = _providers.get(pid)
    if provider is None:
        try:
            section = cfg.provider_settings(pid)
        except KeyError as exc:
            raise IdentityDisabledError(f"Unknown identity provider {pid!r}.") from exc
        if isinstance(section, EntraSettings):
            provider = EntraProvider(section)
        else:
            provider = OidcProvider(section, name=pid)
        _providers[pid] = provider
    return provider


def provider_for_issuer(issuer: str | None) -> str | None:
    """The configured provider whose identities carry ``issuer``, if any.

    ``None`` (an account from before issuers were recorded) is always Entra's.
    """
    ids = provider_ids()
    if issuer is None:
        return "entra" if "entra" in ids else None
    for pid in ids:
        if settings.identity.provider_settings(pid).issuer == issuer:
            return pid
    return None
