"""Authentication: session lifecycle, JWT issuance and signing, the sign-in flow.

Re-exports the public surface so callers can use ``from core.auth import ...``;
submodules (``session``, ``tokens``, ``signing``, ``oidc``, ``parked``) remain
importable directly for the less common symbols. The sign-in flow (``oidc``) is
the only way in and works with whichever identity provider is configured;
``signing`` owns the session-token keyring. The vendors behind both live in
``core.vendors``. There is no Vault dependency left (plan 29).
"""
from core.auth.session import (
    AuthContext,
    AuthUser,
    require_bound_user_id,
    require_csrf_protection,
    require_current_user,
)
from core.auth.tokens import IssuedTokens, TokenError, mint_tokens, verify
from core.vendors.identity.base import AuthIdentity
