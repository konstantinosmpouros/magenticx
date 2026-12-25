"""The ``entra`` identity provider: Microsoft Entra ID through MSAL (auth code + PKCE).

MSAL is synchronous (it uses ``requests``), so every call that can hit the
network — app construction (authority discovery), the authorize-URL build and
the code redemption (token endpoint + JWKS) — runs in a worker thread. MSAL
validates the id_token's signature, issuer, audience, nonce and expiry; this
module then gates on group membership and maps the claims: the user is the
token's ``oid`` within its issuer (the tenant), never the mutable email.
"""
from __future__ import annotations

import asyncio

import msal

from core.logging import get_logger
from core.settings import EntraSettings
from core.vendors.identity.base import (
    AuthIdentity,
    AuthorizationRequest,
    IdentityDisabledError,
    IdentityError,
    enforce_groups,
)

logger = get_logger(__name__)


class EntraProvider:
    """Microsoft Entra ID as the identity provider."""

    name = "entra"
    #: Microsoft asks which account itself (``prompt=select_account``).
    offers_account_choice = False

    def __init__(self, cfg: EntraSettings) -> None:
        if not cfg.enabled:
            raise IdentityDisabledError("Entra sign-in is not configured.")
        self._cfg = cfg
        #: Where this tenant's accounts are recorded (``users.oidc_issuer``).
        self.issuer = cfg.issuer
        self._app: msal.ConfidentialClientApplication | None = None
        self._app_lock = asyncio.Lock()

    def _build_app(self) -> msal.ConfidentialClientApplication:
        return msal.ConfidentialClientApplication(
            client_id=self._cfg.client_id,
            client_credential=self._cfg.client_secret.get_secret_value(),
            authority=self._cfg.authority,
        )

    async def _get_app(self) -> msal.ConfidentialClientApplication:
        """The MSAL app, built once; construction performs authority discovery off the loop."""
        if self._app is not None:
            return self._app
        async with self._app_lock:
            if self._app is None:
                self._app = await asyncio.to_thread(self._build_app)
        return self._app

    async def authorization_request(self, redirect_uri: str, *, force_login: bool) -> AuthorizationRequest:
        app = await self._get_app()
        # prompt=select_account lets the user pick which Microsoft account to use;
        # prompt=login forces a fresh credential entry for a re-authentication.
        flow = await asyncio.to_thread(
            app.initiate_auth_code_flow,
            [],
            redirect_uri=redirect_uri,
            prompt="login" if force_login else "select_account",
        )
        state = flow.get("state")
        auth_uri = flow.get("auth_uri")
        if not state or not auth_uri:
            raise IdentityError("MSAL did not return a usable authorization request.")
        return AuthorizationRequest(url=auth_uri, state=state, flow=flow)

    async def redeem(self, flow: dict, callback: dict) -> AuthIdentity:
        app = await self._get_app()
        result = await asyncio.to_thread(app.acquire_token_by_auth_code_flow, flow, callback)
        if "error" in result:
            # error_description can carry PII/token hints — log the code only.
            logger.warning(
                "oidc_token_exchange_failed",
                "Entra token exchange failed",
                oidc_error=result.get("error"),
                failure_reason="oidc_token_exchange_failed",
            )
            raise IdentityError(result.get("error") or "Token exchange failed.")

        claims = result.get("id_token_claims") or {}
        enforce_groups(
            claims.get("groups") or (),
            self._cfg.allowed_groups,
            # The user is in too many groups for Entra to inline them.
            unverifiable=bool("_claim_names" in claims or "_claim_sources" in claims or claims.get("hasgroups")),
        )

        subject = claims.get("oid") or claims.get("sub")
        if not subject:
            raise IdentityError("id_token is missing a subject (oid/sub).")
        issuer = claims.get("iss") or ""
        if not issuer:
            raise IdentityError("id_token is missing its issuer.")
        email = (claims.get("email") or claims.get("preferred_username") or claims.get("upn") or "").strip().lower() or None
        return AuthIdentity(
            subject=subject,
            issuer=issuer,
            username=claims.get("preferred_username") or email or subject,
            provider=self.name,
            email=email,
            groups=tuple(claims.get("groups") or ()),
            claims={"name": claims.get("name"), "tid": claims.get("tid")},
        )
