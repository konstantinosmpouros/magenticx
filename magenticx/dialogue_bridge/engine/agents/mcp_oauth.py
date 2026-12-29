"""The bridge as an MCP OAuth client (plan 46 §4.4, MCP authorization spec 2026-07-28).

Users stay in our app: the bridge discovers the server's authorization
server, registers itself, sends the browser to the provider, takes the code
back, stores the tokens in ``user_secrets`` and keeps them fresh.

**Discovery** (every URL through the URL rules and ``mcp_gateway``):

1. The server's protected-resource metadata (RFC 9728): the URL its ``401``
   challenge names (``WWW-Authenticate: Bearer resource_metadata=…``, on the
   server's own host), else ``/.well-known/oauth-protected-resource`` with and
   without the path. A server without one (the 2025-03 spec) is its own
   authorization server.
2. The authorization server's metadata (RFC 8414, then OpenID Discovery), whose
   ``issuer`` must equal the one asked for, and which must offer PKCE ``S256``.

**Client registration**, in the spec's order: a **pre-registered** client
(``MCP_OAUTH_CLIENTS``, per catalogue entry) → a **Client ID Metadata
Document** (our client id is the https URL of the document we publish, when
the server supports it) → **Dynamic Client Registration** (the issued client
id and secret are stored in ``user_secrets``) → otherwise ``oauth_unsupported``.
(The spec's last resort, a client id the user pastes, has no field in the
Plugins API yet.)

**The flow**: PKCE ``S256``, the RFC 8707 ``resource`` on the authorize, token
and refresh requests, and a single-use ``state`` in Redis for 10 minutes bound
to the user, the server and the session (a hash of its id) and carrying the
``popup`` flag. The callback checks the session, the ``state``, and the RFC 9207
``iss`` (required when the server advertises it, compared whenever present),
exchanges the code, stores the tokens with their issuer, lists the server's
tools, and redirects to a static page (the CSP allows no inline script).

**Afterwards**: an access token with less than ``MCP_OAUTH_REFRESH_LEEWAY_SECONDS``
left is refreshed before a run or a test uses it (and by the background
sweep); a refresh the server refuses marks the server "Reconnect needed".
Removing a server, or the account, revokes its tokens at the provider
(RFC 7009, best effort) before they are deleted.

Never logged: a token, a code, a verifier, a client secret, a full URL.
"""
from __future__ import annotations

import base64
import hashlib
import json
import secrets
from dataclasses import dataclass
from datetime import timedelta
from typing import Any
from urllib.parse import quote, urlencode, urlsplit, urlunsplit

import httpx
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.cache import LazyRedis
from core.database import McpCatalogueEntryTable, UserMcpServerTable
from core.logging import get_logger, hash_identifier
from core.security.mcp_egress import McpEgressRefused, McpEgressUnavailable, mcp_http_client
from core.settings import settings
from engine.account import user_secrets
from engine.agents import connector_profiles as profiles
from engine.agents import mcp_registry as registry
from engine.agents.mcp_probe import probe_server
from engine.agents.mcp_url_guard import McpUrlError, check_url, check_url_static

logger = get_logger(__name__)

#: Where the callback lands: the static pages of the UI (the CSP forbids inline script).
POPUP_DONE_PAGE = "/mcp-oauth-done.html"
PLUGINS_PAGE = "/plugins"
_STATE_PREFIX = "mcp:oauth:state:"
_MAX_DOCUMENT_BYTES = 64 * 1024
_MAX_TOKEN_CHARS = 8192
_CALLBACK_PATH = "/v1/plugins/oauth/callback"
_METADATA_PATH = "/v1/plugins/oauth/client-metadata.json"
_SIGN_IN_CALLBACK_PATH = "/v1/auth/oidc/callback"


class McpOAuthError(Exception):
    """An OAuth step that failed. ``code`` is what the UI is told (no detail beyond it)."""

    def __init__(self, code: str, message: str = "") -> None:
        super().__init__(message or code)
        self.code = code


# ---------------------------------------------------------------------------
# Our public addresses
# ---------------------------------------------------------------------------
def _api_base() -> str:
    """The browser-facing API base (``https://agents.magenticx.com/api``), from the sign-in redirect URI."""
    callback = (settings.identity.redirect_uri or "").strip()
    if callback.endswith(_SIGN_IN_CALLBACK_PATH):
        return callback[: -len(_SIGN_IN_CALLBACK_PATH)]
    parts = urlsplit(callback)
    return urlunsplit((parts.scheme, parts.netloc, "/api", "", "")) if parts.netloc else ""


def redirect_uri() -> str:
    """The OAuth callback every MCP authorization server sends the browser back to."""
    return settings.mcp.oauth_redirect_uri.strip() or f"{_api_base()}{_CALLBACK_PATH}"


def client_metadata_url() -> str:
    """Our Client ID Metadata Document's URL — also our client id under CIMD."""
    callback = redirect_uri()
    if callback.endswith(_CALLBACK_PATH):
        return f"{callback[: -len(_CALLBACK_PATH)]}{_METADATA_PATH}"
    return f"{_api_base()}{_METADATA_PATH}"


def client_metadata_document() -> dict[str, Any]:
    """The public CIMD document (served at :func:`client_metadata_url`)."""
    origin = urlsplit(redirect_uri())
    return {
        "client_id": client_metadata_url(),
        "client_name": settings.mcp.oauth_client_name,
        "client_uri": urlunsplit((origin.scheme, origin.netloc, "/", "", "")),
        "redirect_uris": [redirect_uri()],
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
    }


# ---------------------------------------------------------------------------
# The single-use state (Redis)
# ---------------------------------------------------------------------------
class McpOAuthStateStore(LazyRedis):
    """``mcp:oauth:state:<state>`` → the started connection, read once."""

    async def put(self, state: str, data: dict[str, Any]) -> None:
        client = await self._get_client()
        await client.set(f"{_STATE_PREFIX}{state}", json.dumps(data), ex=settings.mcp.oauth_state_ttl_seconds)

    async def take(self, state: str) -> dict[str, Any] | None:
        """The state's data, deleted in the same step; None when unknown, used or expired."""
        if not state or len(state) > 128:
            return None
        try:
            client = await self._get_client()
            raw = await client.getdel(f"{_STATE_PREFIX}{state}")
        except RedisError:
            logger.warning("mcp_oauth_state_unavailable", "Could not read an OAuth state; refusing the callback")
            return None
        if raw is None:
            return None
        try:
            data = json.loads(raw)
        except ValueError:
            return None
        return data if isinstance(data, dict) else None


state_store = McpOAuthStateStore()


def session_digest(session_id: str) -> str:
    """What the state holds of the session: its hash, never the id."""
    return hashlib.sha256(session_id.encode("utf-8")).hexdigest()


# ---------------------------------------------------------------------------
# HTTP helpers (through mcp_gateway)
# ---------------------------------------------------------------------------
async def _fetch_json(url: str) -> dict[str, Any] | None:
    """GET a metadata document: None for a 404/410 (try the next candidate), else the JSON object."""
    checked = await check_url(url)
    async with mcp_http_client(headers={"Accept": "application/json"}) as client:
        response = await client.get(checked.url)
    if response.status_code in (404, 410, 405):
        return None
    if response.status_code != 200 or len(response.content) > _MAX_DOCUMENT_BYTES:
        raise McpOAuthError("discovery_failed")
    try:
        data = response.json()
    except ValueError as exc:
        raise McpOAuthError("discovery_failed") from exc
    if not isinstance(data, dict):
        raise McpOAuthError("discovery_failed")
    return data


async def _post_form(url: str, form: dict[str, str], *, basic: tuple[str, str] | None = None) -> httpx.Response:
    """POST a form to a token / revocation endpoint (checked again, through the proxy)."""
    checked = await check_url(url)
    headers = {"Accept": "application/json"}
    if basic is not None:
        raw = f"{basic[0]}:{basic[1]}".encode("utf-8")
        headers["Authorization"] = f"Basic {base64.b64encode(raw).decode('ascii')}"
    async with mcp_http_client(headers=headers) as client:
        return await client.post(checked.url, data=form)


def _origin(url: str) -> str:
    parts = urlsplit(url)
    return urlunsplit((parts.scheme, parts.netloc, "", "", ""))


# ---------------------------------------------------------------------------
# Discovery
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class AuthServer:
    """The parts of an authorization server's metadata we use."""

    issuer: str
    authorization_endpoint: str
    token_endpoint: str
    registration_endpoint: str | None
    revocation_endpoint: str | None
    cimd_supported: bool
    iss_required: bool
    auth_methods: tuple[str, ...]


@dataclass(frozen=True)
class Discovery:
    resource: str
    auth_server: AuthServer
    scopes: tuple[str, ...]


def _endpoint(value: Any, *, required: bool) -> str | None:
    """An endpoint the metadata named, through the static URL rules."""
    if value is None and not required:
        return None
    if not isinstance(value, str):
        raise McpOAuthError("discovery_failed")
    try:
        return check_url_static(value).url
    except McpUrlError as exc:
        raise McpOAuthError("address_not_allowed") from exc


async def _challenge_metadata_url(server_url: str) -> str | None:
    """The ``resource_metadata`` an unauthenticated request's 401 names, if on the server's host."""
    result = await probe_server(server_url)
    hint = result.resource_metadata
    if hint and urlsplit(hint).hostname == urlsplit(server_url).hostname:
        return hint
    return None


async def _protected_resource(server_url: str) -> dict[str, Any] | None:
    parts = urlsplit(server_url)
    path = parts.path.rstrip("/")
    candidates = []
    hint = await _challenge_metadata_url(server_url)
    if hint:
        candidates.append(hint)
    base = f"https://{parts.netloc}/.well-known/oauth-protected-resource"
    candidates += [f"{base}{path}"] if path else []
    candidates.append(base)
    for candidate in dict.fromkeys(candidates):
        document = await _fetch_json(candidate)
        if document is not None:
            return document
    return None


async def _authorization_server(issuer: str) -> AuthServer:
    parts = urlsplit(issuer)
    path = parts.path.rstrip("/")
    root = f"https://{parts.netloc}"
    candidates = (
        [f"{root}/.well-known/oauth-authorization-server{path}", f"{root}/.well-known/openid-configuration{path}",
         f"{root}{path}/.well-known/openid-configuration"]
        if path else
        [f"{root}/.well-known/oauth-authorization-server", f"{root}/.well-known/openid-configuration"]
    )
    for candidate in candidates:
        document = await _fetch_json(candidate)
        if document is None:
            continue
        if str(document.get("issuer") or "").rstrip("/") != issuer.rstrip("/"):
            raise McpOAuthError("issuer_mismatch")
        methods = document.get("code_challenge_methods_supported")
        if not isinstance(methods, list) or "S256" not in methods:
            raise McpOAuthError("oauth_unsupported")
        auth_methods = document.get("token_endpoint_auth_methods_supported")
        return AuthServer(
            issuer=str(document["issuer"]),
            authorization_endpoint=_endpoint(document.get("authorization_endpoint"), required=True) or "",
            token_endpoint=_endpoint(document.get("token_endpoint"), required=True) or "",
            registration_endpoint=_endpoint(document.get("registration_endpoint"), required=False),
            revocation_endpoint=_endpoint(document.get("revocation_endpoint"), required=False),
            cimd_supported=document.get("client_id_metadata_document_supported") is True,
            iss_required=document.get("authorization_response_iss_parameter_supported") is True,
            auth_methods=tuple(m for m in auth_methods if isinstance(m, str))
            if isinstance(auth_methods, list) else ("client_secret_basic",),
        )
    raise McpOAuthError("discovery_failed")


def _named_auth_server(profile: profiles.ConnectorProfile | None) -> Discovery | None:
    """The sign-in a reviewed connector's profile names, for a server of ours that has none to discover.

    No ``resource``: the token is the provider's own API's (Microsoft Graph),
    which refuses the parameter, and our server is not one it knows.
    """
    named = profile.auth_server if profile is not None else None
    if named is None:
        return None
    return Discovery(
        resource="",
        auth_server=AuthServer(
            issuer=named["issuer"], authorization_endpoint=named["authorization_endpoint"],
            token_endpoint=named["token_endpoint"], registration_endpoint=None, revocation_endpoint=None,
            cimd_supported=False, iss_required=False, auth_methods=("client_secret_post",),
        ),
        scopes=(),
    )


async def discover(server_url: str) -> Discovery:
    """The server's resource, its authorization server and the scopes to ask for."""
    resource = await _protected_resource(server_url)
    if resource is None:
        issuer = _origin(server_url)
        return Discovery(resource=server_url, auth_server=await _authorization_server(issuer), scopes=())
    servers = resource.get("authorization_servers")
    if not isinstance(servers, list) or not servers or not isinstance(servers[0], str):
        raise McpOAuthError("discovery_failed")
    issuer = _endpoint(servers[0], required=True) or ""
    named = resource.get("resource")
    # RFC 9728 §3.3: the metadata must be about this server.
    if isinstance(named, str) and _origin(named) != _origin(server_url):
        raise McpOAuthError("discovery_failed")
    scopes = resource.get("scopes_supported")
    return Discovery(
        resource=named if isinstance(named, str) else server_url,
        auth_server=await _authorization_server(issuer),
        scopes=tuple(s for s in scopes if isinstance(s, str)) if isinstance(scopes, list) else (),
    )


# ---------------------------------------------------------------------------
# Client registration
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class Client:
    client_id: str
    client_secret: str | None
    registration: str
    auth_method: str


def _registration_order(entry: McpCatalogueEntryTable | None) -> list[str]:
    oauth = entry.oauth if entry is not None and isinstance(entry.oauth, dict) else {}
    order = oauth.get("registration")
    if isinstance(order, list) and order:
        return [str(step) for step in order]
    return ["cimd", "dcr"]


def _secret_method(server: AuthServer) -> str:
    return "client_secret_basic" if "client_secret_basic" in server.auth_methods else "client_secret_post"


async def _dcr(db: AsyncSession, user_id: str, row: UserMcpServerTable, server: AuthServer) -> Client:
    """Dynamic Client Registration (RFC 7591), reusing a client this server already issued us."""
    previous = row.oauth if isinstance(row.oauth, dict) else {}
    if previous.get("registration") == "dcr" and previous.get("issuer") == server.issuer:
        client_id = await user_secrets.read_for_call(
            db, user_id=user_id, purpose=registry.oauth_purpose(row.server_id, registry.OAUTH_CLIENT_ID),
            reason="validate")
        if client_id:
            client_secret = await user_secrets.read_for_call(
                db, user_id=user_id,
                purpose=registry.oauth_purpose(row.server_id, registry.OAUTH_CLIENT_SECRET), reason="validate")
            return Client(client_id, client_secret, "dcr", str(previous.get("auth_method") or "none"))
    checked = await check_url(server.registration_endpoint or "")
    metadata = {key: value for key, value in client_metadata_document().items() if key != "client_id"}
    async with mcp_http_client(headers={"Accept": "application/json"}) as client:
        response = await client.post(checked.url, json=metadata)
    if response.status_code not in (200, 201):
        raise McpOAuthError("registration_failed")
    try:
        issued = response.json()
    except ValueError as exc:
        raise McpOAuthError("registration_failed") from exc
    client_id = issued.get("client_id") if isinstance(issued, dict) else None
    if not isinstance(client_id, str) or not client_id or len(client_id) > 512:
        raise McpOAuthError("registration_failed")
    client_secret = issued.get("client_secret") if isinstance(issued.get("client_secret"), str) else None
    await user_secrets.put(db, user_id=user_id, purpose=registry.oauth_purpose(row.server_id, registry.OAUTH_CLIENT_ID),
                           value=client_id, hint=False, issuer=server.issuer)
    if client_secret:
        await user_secrets.put(db, user_id=user_id,
                               purpose=registry.oauth_purpose(row.server_id, registry.OAUTH_CLIENT_SECRET),
                               value=client_secret, hint=False, issuer=server.issuer)
    method = str(issued.get("token_endpoint_auth_method") or ("client_secret_basic" if client_secret else "none"))
    return Client(client_id, client_secret, "dcr", method)


async def _register(
    db: AsyncSession, user_id: str, row: UserMcpServerTable, entry: McpCatalogueEntryTable | None, server: AuthServer
) -> Client:
    for step in _registration_order(entry):
        if step == "preregistered" and entry is not None:
            configured = settings.mcp.oauth_clients.get(profiles.client_key(entry)) or {}
            if configured.get("client_id"):
                secret = configured.get("client_secret") or None
                profile = profiles.profile_of(entry)
                method = (profile.auth_method if profile else None) or _secret_method(server)
                return Client(configured["client_id"], secret, "preregistered", method if secret else "none")
        elif step == "cimd" and server.cimd_supported and client_metadata_url().startswith("https://"):
            return Client(client_metadata_url(), None, "cimd", "none")
        elif step == "dcr" and server.registration_endpoint:
            return await _dcr(db, user_id, row, server)
    raise McpOAuthError("oauth_unsupported")


async def _client_secret(db: AsyncSession, user_id: str, row: UserMcpServerTable, registration: str,
                         reason: str) -> str | None:
    """The client secret for a token call: the platform's (pre-registered) or the DCR one."""
    if registration == "preregistered" and row.catalogue_id:
        key = (row.oauth or {}).get("client_key") or row.catalogue_id
        return (settings.mcp.oauth_clients.get(key) or {}).get("client_secret") or None
    if registration == "dcr":
        return await user_secrets.read_for_call(
            db, user_id=user_id, purpose=registry.oauth_purpose(row.server_id, registry.OAUTH_CLIENT_SECRET),
            reason=reason)
    return None


def _with_client_auth(form: dict[str, str], client_id: str, client_secret: str | None,
                      method: str) -> tuple[dict[str, str], tuple[str, str] | None]:
    """The form and Basic credentials for the client's token-endpoint auth method."""
    if client_secret and method == "client_secret_basic":
        return form, (client_id, client_secret)
    form = {**form, "client_id": client_id}
    if client_secret:
        form["client_secret"] = client_secret
    return form, None


# ---------------------------------------------------------------------------
# Start
# ---------------------------------------------------------------------------
def _pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(64)[:96]
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode()
    return verifier, challenge


def _scopes(entry: McpCatalogueEntryTable | None, discovery: Discovery, access: str | None) -> str:
    """The scopes to ask for: the chosen access level's, else the entry's, else what the server names."""
    profile = profiles.profile_of(entry)
    if profile is not None:
        # A reviewed connector asks for its own scopes only: none where the provider takes none (a GitHub App).
        return " ".join(profile.scopes[access]) if access is not None else ""
    configured = (entry.oauth or {}).get("scopes") if entry is not None and isinstance(entry.oauth, dict) else None
    scopes = [s for s in configured if isinstance(s, str)] if isinstance(configured, list) and configured else []
    return " ".join(scopes or discovery.scopes)


async def start(
    db: AsyncSession, *, user_id: str, session_id: str, row: UserMcpServerTable,
    entry: McpCatalogueEntryTable | None, server_url: str, popup: bool, access: str | None = None,
    switch_account: bool = False,
) -> str:
    """Discover, register and park the flow; the authorize URL to send the browser to.

    ``access`` is the level a connector with levels is connected at; unnamed, a
    sign-in again keeps the level it has, and a new one the level last asked for
    or else the least. It becomes the account's only when the sign-in completes,
    so an abandoned "Allow changes" leaves a connected account as it was; before
    the first one it is kept as ``asked_access``, so trying again asks the same.

    A connected account stays that account: unless ``switch_account``, the
    sign-in must come back as the one already there (see :func:`complete`).

    The caller commits (a DCR registration stores its client id and secret).
    """
    profile = profiles.profile_of(entry)
    discovery = _named_auth_server(profile) or await discover(server_url)
    server = discovery.auth_server
    client = await _register(db, user_id, row, entry, server)
    verifier, challenge = _pkce()
    state = secrets.token_urlsafe(32)
    previous = row.oauth if isinstance(row.oauth, dict) else {}
    levels = profile.levels if profile is not None else []
    current = previous.get("access") or previous.get("asked_access")
    level = next((name for name in (access, current) if name in levels), levels[0]) if levels else None
    # Without levels of the provider's own, the choice is only ours to keep: it changes no scope.
    choice = access if entry is not None and access in profiles.levels_of(entry) else current
    if choice is None and profile is not None:
        choice = profiles.ACCESS_LEVELS[0]   # reviewed, and never chosen: the least
    scope = _scopes(entry, discovery, level)
    asked = level or choice
    account = previous.get("account") if previous.get("connected_at") and not switch_account else None
    revocation_endpoint = server.revocation_endpoint
    revocation_method = None
    if revocation_endpoint is None and profile is not None and profile.revoke_url:
        revocation_endpoint = profile.revoke_url.replace("{client_id}", quote(client.client_id, safe=""))
        revocation_method = profile.revoke_method
    await state_store.put(state, {
        "user_id": user_id, "server_id": row.server_id, "sid": session_digest(session_id), "popup": popup,
        "verifier": verifier, "issuer": server.issuer, "iss_required": server.iss_required,
        "token_endpoint": server.token_endpoint, "revocation_endpoint": revocation_endpoint,
        "registration": client.registration, "client_id": client.client_id, "auth_method": client.auth_method,
        "resource": discovery.resource, "scope": scope, "server_url": server_url, "access": asked,
        "granted_by_scope": level is not None,
        "account": profile.account if profile is not None else None,
        "account_url": profile.account_url if profile is not None else None,
        "expected_account": account,
    })
    row.oauth = {
        **{key: previous[key] for key in ("access", "account", "connected_at") if key in previous},
        **({"asked_access": asked} if asked and not previous.get("connected_at") else {}),
        "issuer": server.issuer, "token_endpoint": server.token_endpoint,
        "revocation_endpoint": revocation_endpoint, "registration": client.registration,
        **({"revocation_method": revocation_method} if revocation_method else {}),
        "auth_method": client.auth_method, "resource": discovery.resource,
        **({"client_id": client.client_id} if client.registration != "dcr" else {}),
        **({"client_key": profiles.client_key(entry)} if client.registration == "preregistered" and entry else {}),
    }
    row.updated_at = registry.utcnow()
    params = {
        **(profile.authorize if profile is not None else {}),
        "response_type": "code", "client_id": client.client_id, "redirect_uri": redirect_uri(),
        "code_challenge": challenge, "code_challenge_method": "S256", "state": state,
        **({"resource": discovery.resource} if discovery.resource else {}),
        **({"scope": scope} if scope else {}),
        # Points the provider's page at the account this one is (OpenID Connect Core 3.1.2.1); checked on the way back.
        **({"login_hint": account} if account and profile is not None and profile.account == "id_token" else {}),
    }
    logger.info("mcp_oauth_started", "Started an MCP OAuth connection",
                server_ref=hash_identifier(f"{user_id}:{row.server_id}"), registration=client.registration)
    return f"{server.authorization_endpoint}?{urlencode(params)}"


# ---------------------------------------------------------------------------
# Tokens
# ---------------------------------------------------------------------------
def _token(value: Any) -> str | None:
    """A token fit for a header: a string with no line breaks, bounded."""
    if not isinstance(value, str) or not value or len(value) > _MAX_TOKEN_CHARS:
        return None
    return None if any(ch in value for ch in "\r\n\x00") else value


async def _current_connection(db: AsyncSession, user_id: str, server_id: str) -> dict[str, Any] | None:
    """The row's OAuth facts as committed now, the row held until this transaction ends; None once it is gone.

    A sign-in and a refresh of the old token may run at the same time. Both pass
    here before they write a token, so one waits for the other and sees its result.
    """
    row = (await db.execute(
        select(UserMcpServerTable.oauth)
        .where(UserMcpServerTable.user_id == user_id, UserMcpServerTable.server_id == server_id)
        .with_for_update()
    )).first()
    if row is None:
        return None
    return row[0] if isinstance(row[0], dict) else {}


async def _store_tokens(db: AsyncSession, user_id: str, server_id: str, issuer: str,
                        payload: dict[str, Any], *, new_grant: bool = False) -> str:
    """Save an access token (and a refresh token, when given); the access token is returned.

    ``new_grant``: a sign-in, not a refresh. A refresh token already there then
    belongs to the sign-in before it, perhaps another account's, so without a new
    one it goes: using it later would bring that account back.
    """
    access = _token(payload.get("access_token"))
    # "user" is Slack's word for a bearer token that acts as the user.
    if access is None or str(payload.get("token_type") or "bearer").lower() not in ("bearer", "user"):
        raise McpOAuthError("token_exchange_failed")
    expires_in = payload.get("expires_in")
    expires_at = (
        registry.utcnow() + timedelta(seconds=int(expires_in))
        if isinstance(expires_in, (int, float)) and 0 < expires_in < 10 * 365 * 86400 else None
    )
    await user_secrets.put(db, user_id=user_id, purpose=registry.oauth_purpose(server_id, registry.OAUTH_ACCESS),
                           value=access, hint=False, issuer=issuer, expires_at=expires_at)
    refresh = _token(payload.get("refresh_token"))
    if refresh is not None:
        await user_secrets.put(db, user_id=user_id, purpose=registry.oauth_purpose(server_id, registry.OAUTH_REFRESH),
                               value=refresh, hint=False, issuer=issuer)
    elif new_grant:
        await user_secrets.remove(db, user_id=user_id, purpose=registry.oauth_purpose(server_id, registry.OAUTH_REFRESH))
    return access


#: Scopes that open nothing of the user's: they name the account, or ask for a refresh token.
#: Providers answer them under other names, or leave them out.
_IDENTITY_SCOPES = frozenset({"openid", "email", "profile", "offline_access"})
#: Microsoft may answer ``Mail.Read`` with its API in front, in any letter case.
_GRAPH = "https://graph.microsoft.com/"


def _scopes_refused(payload: dict[str, Any], asked: str) -> bool:
    """Whether the user left out a permission the chosen access level needs.

    Google lets people untick single permissions and still answers with a
    token, which would be a connector whose tools fail one by one. A server
    that does not say what it granted granted what was asked (RFC 6749 §5.1).
    """
    granted = payload.get("scope")
    if not isinstance(granted, str) or not granted.strip():
        return False
    given = {scope.casefold().removeprefix(_GRAPH) for scope in granted.replace(",", " ").split()}
    return any(scope.casefold() not in given for scope in asked.split() if scope not in _IDENTITY_SCOPES)


def _printable(value: Any) -> str | None:
    """A provider's name for an account, fit to show: one short line, or None."""
    if not isinstance(value, str):
        return None
    return "".join(ch for ch in value if ch.isprintable()).strip()[:120] or None


def _account(payload: dict[str, Any], source: str | None) -> str | None:
    """Who signed in, read from the token answer where the profile says it is.

    ``id_token``: the ``email`` claim of an OpenID token, or the sign-in name
    where it has none (a Microsoft work account). It comes straight from
    the token endpoint over TLS, which is what vouches for it (OpenID Connect
    Core 3.1.3.7). It is shown, and compared with the account already connected;
    it never gives anyone access to anything.
    ``team``: the workspace's name (Slack).
    """
    value: Any = None
    if source == "id_token" and isinstance(payload.get("id_token"), str):
        parts = payload["id_token"].split(".")
        if len(parts) == 3 and len(parts[1]) <= _MAX_TOKEN_CHARS:
            try:
                claims = json.loads(base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4)))
            except (ValueError, UnicodeDecodeError):
                claims = None
            value = (claims.get("email") or claims.get("preferred_username")) if isinstance(claims, dict) else None
    elif source == "team" and isinstance(payload.get("team"), dict):
        value = payload["team"].get("name")
    return _printable(value)


async def _account_at(url: str, name: str, access: str) -> str | None:
    """Who signed in, asked of the provider (GitHub: its token answer does not say); None when it does not tell."""
    checked = await check_url(url)
    async with mcp_http_client(headers={"Accept": "application/json", "Authorization": f"Bearer {access}"}) as client:
        response = await client.get(checked.url)
    if response.status_code != 200 or len(response.content) > _MAX_DOCUMENT_BYTES:
        return None
    try:
        data = response.json()
    except ValueError:
        return None
    return _printable(data.get(name)) if isinstance(data, dict) else None


@dataclass(frozen=True)
class CallbackOutcome:
    """Where the callback sends the browser."""

    server_id: str | None
    ok: bool
    error_code: str | None
    popup: bool | None

    def location(self) -> str:
        """The static page (popup) or the Plugins page (full-page sign-in)."""
        if self.popup is False:
            return f"{PLUGINS_PAGE}?{urlencode({'tab': 'installed', 'oauth': 'done' if self.ok else 'failed'})}"
        query: dict[str, str] = {"server_id": self.server_id or "", "ok": "1" if self.ok else "0"}
        if not self.ok:
            query["error_code"] = self.error_code or "failed"
        if self.popup:
            query["popup"] = "1"
        return f"{POPUP_DONE_PAGE}?{urlencode(query)}"


async def complete(
    db: AsyncSession, *, params: dict[str, str], session: tuple[str, str] | None,
) -> CallbackOutcome:
    """Finish a connection from the provider's redirect. ``session`` is (session id, user id), if any.

    Fails closed at every check; the state is spent on the first read either
    way, so a callback URL cannot be replayed.
    """
    data = await state_store.take(params.get("state") or "")
    if data is None:
        return CallbackOutcome(None, False, "state_mismatch", None)
    server_id, popup = str(data.get("server_id") or ""), bool(data.get("popup"))
    user_id = str(data.get("user_id") or "")

    def failed(code: str) -> CallbackOutcome:
        logger.warning("mcp_oauth_failed", "An MCP OAuth connection failed", reason=code,
                       server_ref=hash_identifier(f"{user_id}:{server_id}"))
        return CallbackOutcome(server_id, False, code, popup)

    if session is None or session[1] != user_id or session_digest(session[0]) != data.get("sid"):
        return failed("state_mismatch")
    if params.get("error"):
        return failed("access_denied" if params.get("error") == "access_denied" else "authorization_failed")
    iss = params.get("iss")
    if (iss is None and data.get("iss_required")) or (iss is not None and iss.rstrip("/") != str(data["issuer"]).rstrip("/")):
        return failed("issuer_mismatch")
    code = params.get("code")
    if not code or len(code) > 4096:
        return failed("token_exchange_failed")
    row = await db.get(UserMcpServerTable, {"user_id": user_id, "server_id": server_id})
    if row is None:
        return failed("state_mismatch")

    try:
        client_secret = await _client_secret(db, user_id, row, str(data["registration"]), "validate")
        form, basic = _with_client_auth(
            {"grant_type": "authorization_code", "code": code, "redirect_uri": redirect_uri(),
             "code_verifier": str(data["verifier"]),
             **({"resource": str(data["resource"])} if data["resource"] else {})},
            str(data["client_id"]), client_secret, str(data["auth_method"]),
        )
        response = await _post_form(str(data["token_endpoint"]), form, basic=basic)
        if response.status_code != 200:
            return failed("token_exchange_failed")
        try:
            payload = response.json()
        except ValueError:
            return failed("token_exchange_failed")
        if not isinstance(payload, dict):
            return failed("token_exchange_failed")
        # Only for our own access levels: elsewhere the provider's page decides.
        if data.get("granted_by_scope") and _scopes_refused(payload, str(data.get("scope") or "")):
            return failed("permissions_missing")
        account_url, token = data.get("account_url"), _token(payload.get("access_token"))
        account = (
            await _account_at(str(account_url), str(data["account"]), token)
            if account_url and token else _account(payload, data.get("account"))
        )
        expected = data.get("expected_account")
        if expected and (account or "").casefold() != str(expected).casefold():
            return failed("account_mismatch")
        if await _current_connection(db, user_id, server_id) is None:
            return failed("state_mismatch")
        access = await _store_tokens(db, user_id, server_id, str(data["issuer"]), payload, new_grant=True)
        if row.kind == registry.KIND_CATALOGUE:
            # A connector that took a key before it had a sign-in: the key is not read any more.
            await user_secrets.remove(
                db, user_id=user_id, purpose=registry.var_purpose(server_id, registry.token_variable(server_id)))
    except McpOAuthError as exc:
        return failed(exc.code)
    except (user_secrets.UserSecretsError, McpUrlError, McpEgressRefused, McpEgressUnavailable, httpx.HTTPError):
        return failed("token_exchange_failed")

    kept = {k: v for k, v in (row.oauth or {}).items() if k not in ("access", "asked_access", "account")}
    row.oauth = {
        **kept, "issuer": str(data["issuer"]), "connected_at": registry.iso(registry.utcnow()),
        **({"access": data["access"]} if data.get("access") else {}), **({"account": account} if account else {}),
    }
    row.auth_type = registry.AUTH_OAUTH
    result = await probe_server(str(data.get("server_url") or data["resource"]),
                                {"Authorization": f"Bearer {access}"})
    registry.record_probe(row, result, fresh=row.tools_hash is None)
    await db.commit()
    logger.info("mcp_oauth_connected", "Connected an MCP server with OAuth",
                server_ref=hash_identifier(f"{user_id}:{server_id}"), tools_ok=result.ok)
    return CallbackOutcome(server_id, True, None, popup)


def _mark_reconnect(row: UserMcpServerTable) -> None:
    row.health = "auth_required"
    row.last_error_code = "sign_in_failed"
    row.updated_at = registry.utcnow()


async def refresh(db: AsyncSession, user_id: str, row: UserMcpServerTable) -> str | None:
    """Refresh the server's access token; the new one, or None (the caller commits).

    A refusal from the server (``400``/``401``) marks the server "Reconnect
    needed"; a network failure changes nothing (the next try may succeed). When a
    new sign-in completed in the meantime, the answer is about the one before it:
    it is dropped, and the new sign-in's token is returned.
    """
    oauth = row.oauth if isinstance(row.oauth, dict) else {}
    token_endpoint, issuer = oauth.get("token_endpoint"), oauth.get("issuer")
    if not token_endpoint or not issuer:
        return None
    refresh_token = await user_secrets.read_for_call(
        db, user_id=user_id, purpose=registry.oauth_purpose(row.server_id, registry.OAUTH_REFRESH),
        reason="oauth_refresh")
    if not refresh_token:
        _mark_reconnect(row)
        return None
    registration = str(oauth.get("registration") or "")
    client_id = oauth.get("client_id") or await user_secrets.read_for_call(
        db, user_id=user_id, purpose=registry.oauth_purpose(row.server_id, registry.OAUTH_CLIENT_ID),
        reason="oauth_refresh")
    if not client_id:
        _mark_reconnect(row)
        return None
    client_secret = await _client_secret(db, user_id, row, registration, "oauth_refresh")
    resource = str(oauth.get("resource") or row.url or "")
    form, basic = _with_client_auth(
        {"grant_type": "refresh_token", "refresh_token": refresh_token, **({"resource": resource} if resource else {})},
        str(client_id), client_secret, str(oauth.get("auth_method") or "none"),
    )
    server_ref = hash_identifier(f"{user_id}:{row.server_id}")
    try:
        response = await _post_form(str(token_endpoint), form, basic=basic)
    except (McpUrlError, McpEgressRefused, McpEgressUnavailable, httpx.HTTPError) as exc:
        logger.warning("mcp_oauth_refresh_unavailable", "Could not reach the token endpoint to refresh",
                       server_ref=server_ref, exception_type=type(exc).__name__)
        return None
    current = await _current_connection(db, user_id, row.server_id)
    if current is None:
        return None
    if current.get("connected_at") != oauth.get("connected_at"):
        logger.info("mcp_oauth_refresh_superseded", "Dropped a refresh: the server was signed in to again meanwhile",
                    server_ref=server_ref)
        return await user_secrets.read_for_call(
            db, user_id=user_id, purpose=registry.oauth_purpose(row.server_id, registry.OAUTH_ACCESS),
            reason="oauth_refresh")
    if response.status_code != 200:
        if response.status_code in (400, 401):
            _mark_reconnect(row)
        logger.warning("mcp_oauth_failed", "An MCP OAuth refresh was refused", reason="refresh_refused",
                       server_ref=server_ref, status_code=response.status_code)
        return None
    try:
        payload = response.json()
        access = await _store_tokens(db, user_id, row.server_id, str(issuer), payload if isinstance(payload, dict) else {})
    except (ValueError, McpOAuthError):
        _mark_reconnect(row)
        return None
    if row.health == "auth_required":
        row.health = "ok" if row.tools_hash else "unknown"
        row.last_error_code = None
    logger.info("mcp_oauth_refreshed", "Refreshed an MCP OAuth token", server_ref=server_ref)
    return access


async def access_token(db: AsyncSession, user_id: str, row: UserMcpServerTable, *, reason: str) -> str | None:
    """A usable access token for the server, refreshed first when it is about to expire."""
    metas = await user_secrets.list_meta(db, user_id=user_id, purpose_prefix=registry.secret_prefix(row.server_id))
    access_meta = next((m for m in metas if m.purpose == registry.oauth_purpose(row.server_id, registry.OAUTH_ACCESS)), None)
    if access_meta is None:
        return None
    leeway = timedelta(seconds=settings.mcp.oauth_refresh_leeway_seconds)
    if access_meta.expires_at is not None and access_meta.expires_at - registry.utcnow() < leeway:
        refreshed = await refresh(db, user_id, row)
        if refreshed is not None:
            return refreshed
        if access_meta.expires_at <= registry.utcnow():
            return None
    return await user_secrets.read_for_call(
        db, user_id=user_id, purpose=registry.oauth_purpose(row.server_id, registry.OAUTH_ACCESS), reason=reason)


async def refresh_if_due(db: AsyncSession, user_id: str, row: UserMcpServerTable, *, within: timedelta) -> bool:
    """Refresh the server's access token when it expires within ``within`` (the sweep).

    Opens nothing unless a refresh is due. True when a refresh was attempted.
    """
    metas = await user_secrets.list_meta(db, user_id=user_id, purpose_prefix=registry.secret_prefix(row.server_id))
    purposes = {m.purpose: m for m in metas}
    access = purposes.get(registry.oauth_purpose(row.server_id, registry.OAUTH_ACCESS))
    if access is None or access.expires_at is None or registry.oauth_purpose(row.server_id, registry.OAUTH_REFRESH) not in purposes:
        return False
    if access.expires_at - registry.utcnow() >= within:
        return False
    await refresh(db, user_id, row)
    return True


async def _shares_grant(db: AsyncSession, user_id: str, row: UserMcpServerTable) -> bool:
    """Whether another connected server of the user holds the same grant: the same shared app, the same account."""
    oauth = row.oauth if isinstance(row.oauth, dict) else {}
    key = oauth.get("client_key")
    if not key or key == row.catalogue_id:
        return False
    return any(
        other.server_id != row.server_id
        and isinstance(other.oauth, dict)
        and other.oauth.get("client_key") == key
        and other.oauth.get("connected_at")
        # Another account is another grant; an unnamed one may be this one.
        and (other.oauth.get("account") or oauth.get("account")) == (oauth.get("account") or other.oauth.get("account"))
        for other in await registry.user_rows(db, user_id)
    )


async def _delete_grant(db: AsyncSession, user_id: str, row: UserMcpServerTable, endpoint: str,
                        client_id: str, client_secret: str) -> None:
    """GitHub's way to end a sign-in: delete the user's grant to our app, named by a token that still works."""
    token = await access_token(db, user_id, row, reason="revoke")
    if not token or not client_id:
        return
    checked = await check_url(endpoint)
    async with mcp_http_client(headers={"Accept": "application/json"}) as client:
        response = await client.request("DELETE", checked.url, json={"access_token": token},
                                        auth=(client_id, client_secret))
    response.raise_for_status()


async def revoke(db: AsyncSession, user_id: str, row: UserMcpServerTable, *, all_connections: bool = False) -> None:
    """Revoke the server's tokens at the provider (RFC 7009), best effort; never raises for the provider.

    ``all_connections``: every connection of the user goes (the account purge),
    so a grant shared with another of them is revoked too.
    """
    oauth = row.oauth if isinstance(row.oauth, dict) else {}
    endpoint = oauth.get("revocation_endpoint")
    if not endpoint or not settings.mcp.enabled:
        return
    server_ref = hash_identifier(f"{user_id}:{row.server_id}")
    if not all_connections and await _shares_grant(db, user_id, row):
        # Google revokes the user's whole grant to our app, whichever token is
        # sent: disconnecting Gmail would cut Drive too. The tokens are deleted
        # here all the same, and the last account of the app revokes the grant.
        logger.info("mcp_oauth_revoke_skipped", "Kept a provider grant other connected accounts use",
                    server_ref=server_ref)
        return
    try:
        client_id = oauth.get("client_id") or await user_secrets.read_for_call(
            db, user_id=user_id, purpose=registry.oauth_purpose(row.server_id, registry.OAUTH_CLIENT_ID),
            reason="revoke")
        client_secret = await _client_secret(db, user_id, row, str(oauth.get("registration") or ""), "revoke")
        if oauth.get("revocation_method") == "delete_grant":
            await _delete_grant(db, user_id, row, str(endpoint), str(client_id or ""), client_secret or "")
            logger.info("mcp_oauth_revoked", "Revoked an MCP server's OAuth tokens", server_ref=server_ref)
            return
        for name, hint in ((registry.OAUTH_REFRESH, "refresh_token"), (registry.OAUTH_ACCESS, "access_token")):
            token = await user_secrets.read_for_call(
                db, user_id=user_id, purpose=registry.oauth_purpose(row.server_id, name), reason="revoke")
            if not token or not client_id:
                continue
            form, basic = _with_client_auth({"token": token, "token_type_hint": hint}, str(client_id),
                                            client_secret, str(oauth.get("auth_method") or "none"))
            await _post_form(str(endpoint), form, basic=basic)
    except (user_secrets.UserSecretsError, McpUrlError, McpEgressRefused, McpEgressUnavailable, httpx.HTTPError) as exc:
        logger.warning("mcp_oauth_revoke_failed", "Could not revoke an MCP server's OAuth tokens",
                       server_ref=server_ref, exception_type=type(exc).__name__)
        return
    logger.info("mcp_oauth_revoked", "Revoked an MCP server's OAuth tokens", server_ref=server_ref)


async def revoke_all_for_user(db: AsyncSession, user_id: str) -> int:
    """Revoke every OAuth connection the user holds (account purge, before the secrets go)."""
    count = 0
    for row in await registry.user_rows(db, user_id):
        if isinstance(row.oauth, dict) and row.oauth.get("revocation_endpoint"):
            await revoke(db, user_id, row, all_connections=True)
            count += 1
    return count


__all__ = [
    "AuthServer",
    "CallbackOutcome",
    "Discovery",
    "McpOAuthError",
    "McpOAuthStateStore",
    "access_token",
    "client_metadata_document",
    "client_metadata_url",
    "complete",
    "discover",
    "redirect_uri",
    "refresh",
    "refresh_if_due",
    "revoke",
    "revoke_all_for_user",
    "session_digest",
    "start",
    "state_store",
]
