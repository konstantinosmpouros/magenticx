"""Which identity provider signs people in: ``IDENTITY_PROVIDER`` picks the backend.

``entra`` (Microsoft Entra ID) or ``oidc`` (any standard OpenID Connect IdP).
The rest of the bridge asks this module for "the identity provider" and never
names a vendor. The provider is built once per process; building makes no
network call (discovery happens on the first sign-in).
"""
from __future__ import annotations

from core.settings import settings
from core.vendors.identity.base import IdentityDisabledError, IdentityProvider
from core.vendors.identity.entra import EntraProvider
from core.vendors.identity.oidc import OidcProvider

_provider: IdentityProvider | None = None


def get_identity_provider() -> IdentityProvider:
    """The process-wide identity provider; ``IdentityDisabledError`` when unconfigured."""
    global _provider
    if _provider is None:
        cfg = settings.identity
        if cfg.provider == "entra":
            _provider = EntraProvider(cfg.entra)
        elif cfg.provider == "oidc":
            _provider = OidcProvider(cfg.oidc)
        else:
            raise IdentityDisabledError(f"Unknown IDENTITY_PROVIDER {cfg.provider!r}.")
    return _provider
