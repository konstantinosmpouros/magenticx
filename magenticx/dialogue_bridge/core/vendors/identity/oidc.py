"""The ``oidc`` identity provider: any standard OpenID Connect IdP (Okta, Keycloak, Auth0, Google, …).

Authorization-code flow with PKCE (S256), a fresh ``state`` and ``nonce`` per
sign-in, and full id_token validation here, because no vendor library does it
for us:

* the provider's metadata comes from ``<issuer>/.well-known/openid-configuration``
  and must name the configured issuer exactly; every endpoint must be https;
* the id_token's signature is checked against the IdP's JWKS (refetched once when
  an unknown ``kid`` appears — the IdP rotated), with an asymmetric algorithm
  only: ``none`` and the HMAC family are refused, so a token can never be signed
  with our own client secret;
* ``iss``, ``aud`` (and ``azp`` when several audiences), ``exp`` / ``iat`` and the
  ``nonce`` must match; a re-authentication also needs a recent ``auth_time``;
* the callback's ``iss`` parameter, when the IdP sends one (RFC 9207), must be
  our issuer — the defence against an IdP mix-up.

Email is kept only when the IdP does not say it is unverified, and it is
profile data anyway: the user is ``(iss, sub)``.

Some IdPs (OCI Identity Domains) put no email or groups in the id_token and
serve them only at the UserInfo endpoint. When the id_token lacks what the
access rule needs, the profile claims are read from there with the access
token, and only when UserInfo's ``sub`` is the id_token's (OIDC Core 5.3.2);
the id_token's own values always win.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import secrets
import time
from urllib.parse import urlencode

import httpx
import jwt

from core.logging import get_logger
from core.settings import OidcSettings
from core.vendors.identity.base import (
    AuthIdentity,
    AuthorizationRequest,
    IdentityAccessDeniedError,
    IdentityDisabledError,
    IdentityError,
    OpenSession,
    enforce_groups,
)

logger = get_logger(__name__)

#: Signature algorithms an id_token may use. Asymmetric only.
ALLOWED_ALGORITHMS = frozenset({"RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"})
#: Clock skew tolerated on exp / iat / auth_time.
LEEWAY_SECONDS = 60
#: How fresh the credentials of a re-authentication must be.
REAUTH_MAX_AGE_SECONDS = 600
#: How long discovery metadata and the JWKS are trusted before a refetch.
_METADATA_TTL_SECONDS = 3600
#: At most one JWKS refetch for an unknown kid per this many seconds.
_JWKS_REFETCH_FLOOR_SECONDS = 60
#: The profile claims UserInfo may add; never protocol claims (iss, aud, nonce, …).
_USERINFO_CLAIMS = ("email", "email_verified", "preferred_username", "name")
#: How an IdP says that a silent request (``prompt=none``) found nobody signed in (OIDC Core 3.1.2.6).
_NO_SESSION_ERRORS = frozenset({"login_required", "interaction_required", "account_selection_required"})


def _b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _https(url: object, what: str) -> str:
    if not isinstance(url, str) or not url.startswith("https://"):
        raise IdentityError(f"The identity provider's {what} is not an https:// URL.")
    return url


class OidcProvider:
    """A standard OpenID Connect IdP as the identity provider."""

    def __init__(
        self, cfg: OidcSettings, *, name: str = "oidc", http: httpx.AsyncClient | None = None
    ) -> None:
        if not cfg.enabled:
            raise IdentityDisabledError("OIDC sign-in is not configured.")
        #: The provider id from ``IDENTITY_PROVIDERS`` (``oidc``, ``keycloak``, …).
        self.name = name
        self.issuer = cfg.issuer or ""
        self.offers_account_choice = cfg.post_logout_redirect_uri is not None
        self._cfg = cfg
        self._issuer = cfg.issuer or ""
        self._http = http or httpx.AsyncClient(timeout=cfg.timeout_seconds, follow_redirects=False)
        self._lock = asyncio.Lock()
        self._metadata: dict | None = None
        self._metadata_at = 0.0
        self._jwks: jwt.PyJWKSet | None = None
        self._jwks_at = 0.0

    async def _get_json(self, url: str, what: str) -> dict:
        try:
            response = await self._http.get(url, headers={"Accept": "application/json"})
            response.raise_for_status()
            data = response.json()
        except httpx.HTTPError as exc:
            raise IdentityError(f"Could not fetch the identity provider's {what} ({type(exc).__name__}).") from exc
        except ValueError as exc:
            raise IdentityError(f"The identity provider's {what} is not JSON.") from exc
        if not isinstance(data, dict):
            raise IdentityError(f"The identity provider's {what} is not a JSON object.")
        return data

    async def _discovery(self) -> dict:
        """The issuer's metadata, cached; it must name exactly the configured issuer."""
        async with self._lock:
            if self._metadata is not None and time.monotonic() - self._metadata_at < _METADATA_TTL_SECONDS:
                return self._metadata
            url = self._cfg.discovery_url or f"{self._issuer.rstrip('/')}/.well-known/openid-configuration"
            metadata = await self._get_json(url, "discovery document")
            if metadata.get("issuer") != self._issuer:
                raise IdentityError("The discovery document names a different issuer.")
            for name in ("authorization_endpoint", "token_endpoint", "jwks_uri"):
                _https(metadata.get(name), name)
            self._metadata, self._metadata_at = metadata, time.monotonic()
            return metadata

    async def _signing_key(self, kid: str | None) -> jwt.PyJWK:
        """The JWKS key for ``kid``; one refetch when it is unknown (the IdP rotated)."""
        metadata = await self._discovery()
        for attempt in range(2):
            async with self._lock:
                now = time.monotonic()
                stale = self._jwks is None or now - self._jwks_at >= _METADATA_TTL_SECONDS
                may_refetch = attempt == 1 and now - self._jwks_at >= _JWKS_REFETCH_FLOOR_SECONDS
                if stale or may_refetch:
                    data = await self._get_json(metadata["jwks_uri"], "JWKS")
                    try:
                        self._jwks = jwt.PyJWKSet.from_dict(data)
                    except jwt.PyJWTError as exc:
                        raise IdentityError("The identity provider's JWKS has no usable key.") from exc
                    self._jwks_at = now
                keys = list(self._jwks.keys) if self._jwks else []
            matches = [k for k in keys if k.key_id == kid] if kid else keys
            if len(matches) == 1:
                return matches[0]
        raise IdentityError("The id_token is signed with a key the identity provider does not publish.")

    async def authorization_request(
        self, redirect_uri: str, *, force_login: bool, silent: bool = False
    ) -> AuthorizationRequest:
        """The authorization request. ``silent`` asks only about an open session: the IdP shows no page."""
        metadata = await self._discovery()
        state = secrets.token_urlsafe(32)
        nonce = secrets.token_urlsafe(32)
        verifier = secrets.token_urlsafe(64)
        params = {
            "response_type": "code",
            "client_id": self._cfg.client_id,
            "redirect_uri": redirect_uri,
            "scope": self._cfg.scopes,
            "state": state,
            "nonce": nonce,
            "code_challenge": _b64url(hashlib.sha256(verifier.encode("ascii")).digest()),
            "code_challenge_method": "S256",
        }
        if silent:
            params["prompt"] = "none"
        elif force_login:
            # A re-authentication must prove the credentials again, not ride an
            # IdP session: prompt=login, and auth_time is checked on return.
            # max_age is our own freshness bound, not 0: Authelia never treats
            # a confirmed password as fresh enough for max_age=0 and loops.
            # An IdP that rejects prompt=login (Google) gets max_age alone; the
            # auth_time check on return still proves a fresh sign-in.
            params["max_age"] = str(REAUTH_MAX_AGE_SECONDS)
            if self._cfg.reauth_prompt == "login":
                params["prompt"] = "login"
        elif self._cfg.always_ask_login or self.offers_account_choice:
            # A preference, not a proof: nothing checks auth_time on return. With the
            # account choice the form must really ask, even if a sign-out there failed.
            params["prompt"] = "login"
        endpoint = metadata["authorization_endpoint"]
        url = f"{endpoint}{'&' if '?' in endpoint else '?'}{urlencode(params)}"
        flow = {
            "state": state,
            "nonce": nonce,
            "code_verifier": verifier,
            "redirect_uri": redirect_uri,
            "force_login": force_login,
            "started_at": int(time.time()),
        }
        return AuthorizationRequest(url=url, state=state, flow=flow)

    async def _exchange(self, metadata: dict, flow: dict, code: str) -> tuple[str, str | None]:
        """Redeem the code at the token endpoint; returns the raw id_token and the access token."""
        data = {
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": flow["redirect_uri"],
            "code_verifier": flow["code_verifier"],
        }
        secret = self._cfg.client_secret.get_secret_value()
        auth: tuple[str, str] | None = None
        if self._cfg.token_auth_method == "client_secret_post":
            data.update({"client_id": self._cfg.client_id or "", "client_secret": secret})
        else:
            auth = (self._cfg.client_id or "", secret)
        try:
            response = await self._http.post(metadata["token_endpoint"], data=data, auth=auth)
            body = response.json()
        except httpx.HTTPError as exc:
            raise IdentityError(f"The token endpoint could not be reached ({type(exc).__name__}).") from exc
        except ValueError as exc:
            raise IdentityError("The token endpoint did not answer JSON.") from exc
        if response.status_code != 200 or not isinstance(body, dict) or "error" in body:
            # The error code only: a description can carry token hints.
            error = body.get("error") if isinstance(body, dict) else None
            logger.warning(
                "oidc_token_exchange_failed",
                "The OIDC token exchange failed",
                oidc_error=error if isinstance(error, str) else None,
                status_code=response.status_code,
                failure_reason="oidc_token_exchange_failed",
            )
            raise IdentityError("Token exchange failed.")
        id_token = body.get("id_token")
        if not isinstance(id_token, str) or not id_token:
            raise IdentityError("The token response has no id_token.")
        access_token = body.get("access_token")
        return id_token, access_token if isinstance(access_token, str) and access_token else None

    def _needs_userinfo(self, claims: dict) -> bool:
        """Whether the id_token lacks what the access rule reads (email, or the groups claim).

        With ``access_by_idp`` the email is not a rule, but the account still
        wants it, so a token without one asks UserInfo too.
        """
        if (self._cfg.allowed_emails or self._cfg.access_by_idp) and "email" not in claims:
            return True
        return bool(self._cfg.allowed_groups) and self._cfg.groups_claim not in claims

    async def _with_userinfo(self, metadata: dict, access_token: str | None, claims: dict) -> dict:
        """The id_token claims plus the profile claims UserInfo adds; the id_token wins.

        Fails closed: UserInfo unreachable, not JSON, or for another ``sub`` is a
        refused sign-in, never a sign-in on the id_token alone.
        """
        endpoint = metadata.get("userinfo_endpoint")
        if not endpoint or not access_token:
            return claims
        try:
            response = await self._http.get(
                _https(endpoint, "userinfo endpoint"),
                headers={"Accept": "application/json", "Authorization": f"Bearer {access_token}"},
            )
            response.raise_for_status()
            info = response.json()
        except httpx.HTTPError as exc:
            raise IdentityError(f"Could not read the identity provider's userinfo ({type(exc).__name__}).") from exc
        except ValueError as exc:
            raise IdentityError("The identity provider's userinfo is not JSON.") from exc
        if not isinstance(info, dict) or info.get("sub") != claims["sub"]:
            raise IdentityError("The userinfo is not for the signed-in subject.")
        added = {k: info[k] for k in (*_USERINFO_CLAIMS, self._cfg.groups_claim) if k in info}
        return {**added, **claims}

    async def _verify(self, id_token: str, flow: dict) -> dict:
        """Validate the id_token in full and return its claims."""
        try:
            header = jwt.get_unverified_header(id_token)
        except jwt.PyJWTError as exc:
            raise IdentityError("The id_token is malformed.") from exc
        algorithm = header.get("alg")
        if algorithm not in ALLOWED_ALGORITHMS:
            raise IdentityError("The id_token uses a signature algorithm we do not accept.")
        key = await self._signing_key(header.get("kid"))
        try:
            claims = jwt.decode(
                id_token,
                key=key.key,
                algorithms=[algorithm],
                audience=self._cfg.client_id,
                issuer=self._issuer,
                leeway=LEEWAY_SECONDS,
                options={"require": ["exp", "iat", "iss", "aud", "sub"]},
            )
        except jwt.PyJWTError as exc:
            raise IdentityError(f"The id_token is not valid ({type(exc).__name__}).") from exc
        audiences = claims["aud"] if isinstance(claims["aud"], list) else [claims["aud"]]
        if len(audiences) > 1 and claims.get("azp") != self._cfg.client_id:
            raise IdentityError("The id_token has several audiences but is not for us (azp).")
        nonce = claims.get("nonce")
        if not isinstance(nonce, str) or not hmac.compare_digest(nonce, flow["nonce"]):
            raise IdentityError("The id_token nonce does not match the sign-in.")
        if flow.get("force_login"):
            auth_time = claims.get("auth_time")
            if not isinstance(auth_time, (int, float)) or time.time() - auth_time > REAUTH_MAX_AGE_SECONDS + LEEWAY_SECONDS:
                raise IdentityError("The re-authentication did not ask for the credentials again.")
        return claims

    def _groups(self, claims: dict) -> tuple[str, ...]:
        """The configured groups claim: a list, a space/comma separated string, or an object.

        An object counts by its keys: Zitadel sends project roles as
        ``{"<role>": {"<org id>": "<org domain>"}}``.
        """
        raw = claims.get(self._cfg.groups_claim)
        if isinstance(raw, str):
            return tuple(g for g in raw.replace(",", " ").split() if g)
        if isinstance(raw, dict):
            raw = list(raw)
        if isinstance(raw, list):
            return tuple(str(g) for g in raw if isinstance(g, (str, int)) and str(g))
        return ()

    def _email_allowed(self, claims: dict) -> bool:
        """Whether the id_token's verified email, or its domain, is on the allow-list.

        Only an email the IdP marks verified counts (Cognito sends ``"true"`` as a
        string), or anyone could type an allowed address into a self-service IdP.
        """
        allowed = self._cfg.allowed_emails
        if not allowed or claims.get("email_verified") not in (True, "true"):
            return False
        email = claims.get("email")
        if not isinstance(email, str) or email.count("@") != 1:
            return False
        email = email.strip().lower()
        return email in allowed or f"@{email.split('@', 1)[1]}" in allowed

    def _enforce_access(self, groups: tuple[str, ...], claims: dict) -> None:
        """Fail closed unless an allowed email or an allowed group lets the person in.

        With no lists and ``access_by_idp`` set, the IdP already decided: it
        issued this token only to a user assigned to the app.
        """
        if self._email_allowed(claims):
            return
        if self._cfg.allowed_groups:
            enforce_groups(groups, self._cfg.allowed_groups)
            return
        if self._cfg.access_by_idp and not self._cfg.allowed_emails:
            return
        # Settings refuse to boot without a rule; this guards a hand-built config.
        logger.warning(
            "oidc_access_denied",
            "The user matches no allowed email or group",
            failure_reason="oidc_access_denied",
        )
        raise IdentityAccessDeniedError("User is not allowed to sign in here.")

    async def _redeem_claims(self, flow: dict, callback: dict) -> tuple[dict, str]:
        """The verified claims of a callback, and the raw id_token they came in."""
        if callback.get("error"):
            # The IdP refused (user cancelled, consent denied, …): the code only.
            raise IdentityError(str(callback.get("error"))[:64])
        state = callback.get("state")
        if not isinstance(state, str) or not hmac.compare_digest(state, flow.get("state", "")):
            raise IdentityError("The callback state does not match the sign-in.")
        returned_issuer = callback.get("iss")
        if returned_issuer is not None and returned_issuer != self._issuer:
            raise IdentityError("The callback comes from another issuer.")
        code = callback.get("code")
        if not isinstance(code, str) or not code:
            raise IdentityError("The callback has no authorization code.")

        metadata = await self._discovery()
        id_token, access_token = await self._exchange(metadata, flow, code)
        claims = await self._verify(id_token, flow)
        if self._needs_userinfo(claims):
            claims = await self._with_userinfo(metadata, access_token, claims)
        return claims, id_token

    async def redeem(self, flow: dict, callback: dict) -> AuthIdentity:
        claims, _id_token = await self._redeem_claims(flow, callback)
        self._enforce_access(self._groups(claims), claims)
        return self._identity(claims)

    async def open_session(self, flow: dict, callback: dict) -> OpenSession | None:
        """Who is signed in at the IdP, from the callback of a silent request; ``None`` for nobody.

        Someone who may not sign in here is still named (``allowed`` is false):
        the person has to know which session stands in their way.
        """
        if callback.get("error") in _NO_SESSION_ERRORS:
            return None
        claims, id_token = await self._redeem_claims(flow, callback)
        try:
            self._enforce_access(self._groups(claims), claims)
            allowed = True
        except IdentityAccessDeniedError:
            allowed = False
        return OpenSession(identity=self._identity(claims), id_token=id_token, allowed=allowed)

    async def sign_out_url(self, id_token: str) -> str:
        """Where the browser ends its session at the IdP and comes back (RP-initiated logout)."""
        endpoint = _https((await self._discovery()).get("end_session_endpoint"), "end_session_endpoint")
        query = urlencode(
            {"post_logout_redirect_uri": self._cfg.post_logout_redirect_uri or "", "id_token_hint": id_token}
        )
        return f"{endpoint}{'&' if '?' in endpoint else '?'}{query}"

    def _identity(self, claims: dict) -> AuthIdentity:
        subject = claims["sub"]
        email = None
        if claims.get("email_verified") is not False:
            email = (claims.get("email") or "").strip().lower() or None
        return AuthIdentity(
            subject=subject,
            issuer=self._issuer,
            username=claims.get("preferred_username") or email or subject,
            provider=self.name,
            email=email,
            groups=self._groups(claims),
            claims={"name": claims.get("name")},
        )
