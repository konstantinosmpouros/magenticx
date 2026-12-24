"""Fakes for the per-user MCP registry tests (plan 46 Part D): the egress network,
an MCP server, and an OAuth authorization server, all in-process."""
from __future__ import annotations

import base64
import hashlib
import json
import secrets
from dataclasses import dataclass, field
from typing import Any, Callable
from urllib.parse import parse_qs

import httpx

PUBLIC_IP = "93.184.216.34"


class FakeNet:
    """Every MCP / OAuth HTTP call of the bridge, dispatched by host; records requests."""

    def __init__(self) -> None:
        self.hosts: dict[str, Callable[[httpx.Request], httpx.Response]] = {}
        self.calls: list[httpx.Request] = []

    def add(self, host: str, handler: Callable[[httpx.Request], httpx.Response]) -> None:
        self.hosts[host] = handler

    async def handle(self, request: httpx.Request) -> httpx.Response:
        await request.aread()
        self.calls.append(request)
        handler = self.hosts.get(request.url.host)
        if handler is None:
            raise httpx.ConnectError("no route to host", request=request)
        return handler(request)

    def to(self, host: str) -> list[httpx.Request]:
        return [r for r in self.calls if r.url.host == host]


def _jsonrpc(request_id: Any, result: dict[str, Any], session: str | None = "sess-1") -> httpx.Response:
    headers = {"mcp-session-id": session} if session else {}
    return httpx.Response(200, json={"jsonrpc": "2.0", "id": request_id, "result": result}, headers=headers)


def tool(name: str, description: str = "", *, read_only: bool | None = None, schema: dict | None = None) -> dict:
    annotations = {} if read_only is None else {"readOnlyHint": read_only}
    out = {"name": name, "description": description, "inputSchema": schema or {"type": "object", "properties": {}}}
    if annotations:
        out["annotations"] = annotations
    return out


@dataclass
class FakeMcpServer:
    """A streamable-HTTP MCP server. ``token``: the bearer it wants (None: none).
    ``oauth_metadata``: answer 401 with that resource_metadata URL when unauthenticated."""

    host: str
    tools: list[dict] = field(default_factory=list)
    token: str | None = None
    oauth_metadata: str | None = None
    header: tuple[str, str] | None = None
    seen_headers: list[dict[str, str]] = field(default_factory=list)

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.seen_headers.append(dict(request.headers))
        if request.method == "GET":
            if request.url.path.startswith("/.well-known/"):
                return httpx.Response(404)
            return httpx.Response(405)
        if request.method == "DELETE":
            return httpx.Response(200)
        auth = request.headers.get("authorization")
        if self.oauth_metadata and auth != f"Bearer {self.token}":
            return httpx.Response(401, headers={
                "WWW-Authenticate": f'Bearer resource_metadata="{self.oauth_metadata}"'})
        if self.token and not self.oauth_metadata and auth != f"Bearer {self.token}":
            return httpx.Response(401, headers={"WWW-Authenticate": "Bearer"})
        if self.header and request.headers.get(self.header[0]) != self.header[1]:
            return httpx.Response(403)
        message = json.loads(request.content or b"{}")
        method = message.get("method")
        if method == "initialize":
            return _jsonrpc(message["id"], {
                "protocolVersion": message["params"]["protocolVersion"],
                "capabilities": {"tools": {}}, "serverInfo": {"name": "fake", "version": "1"},
            })
        if "id" not in message:
            return httpx.Response(202)
        if method == "tools/list":
            return _jsonrpc(message["id"], {"tools": self.tools})
        return _jsonrpc(message["id"], {})

    def attach(self, net: FakeNet) -> "FakeMcpServer":
        net.add(self.host, self.handle)
        return self


@dataclass
class FakeAuthServer:
    """A local OAuth 2.1 authorization server (DCR, PKCE, resource, refresh, revoke)."""

    host: str
    resource: str
    issuer: str = ""
    cimd: bool = False
    dcr: bool = True
    iss_param: bool = True
    access_token: str = "at-1"
    refresh_token: str = "rt-1"
    expires_in: int = 3600
    clients: dict[str, str | None] = field(default_factory=dict)
    codes: dict[str, dict[str, str]] = field(default_factory=dict)
    token_requests: list[dict[str, str]] = field(default_factory=list)
    revoked: list[str] = field(default_factory=list)
    refuse_refresh: bool = False
    #: More members of the token answer (an ``id_token``, ``scope``, Slack's ``team``).
    extra: dict[str, Any] = field(default_factory=dict)
    revocation: bool = True

    def __post_init__(self) -> None:
        self.issuer = self.issuer or f"https://{self.host}"

    def metadata(self) -> dict[str, Any]:
        doc = {
            "issuer": self.issuer,
            "authorization_endpoint": f"https://{self.host}/authorize",
            "token_endpoint": f"https://{self.host}/token",
            "revocation_endpoint": f"https://{self.host}/revoke",
            "code_challenge_methods_supported": ["S256"],
            "token_endpoint_auth_methods_supported": ["none", "client_secret_post"],
            "authorization_response_iss_parameter_supported": self.iss_param,
        }
        if not self.revocation:
            del doc["revocation_endpoint"]
        if self.dcr:
            doc["registration_endpoint"] = f"https://{self.host}/register"
        if self.cimd:
            doc["client_id_metadata_document_supported"] = True
        return doc

    def issue_code(self, *, client_id: str, challenge: str, redirect_uri: str, resource: str) -> str:
        code = secrets.token_urlsafe(8)
        self.codes[code] = {"client_id": client_id, "challenge": challenge, "redirect_uri": redirect_uri,
                            "resource": resource}
        return code

    def handle(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/.well-known/oauth-authorization-server":
            return httpx.Response(200, json=self.metadata())
        if path == "/register" and request.method == "POST":
            client_id = f"client-{len(self.clients) + 1}"
            self.clients[client_id] = None
            return httpx.Response(201, json={"client_id": client_id, "token_endpoint_auth_method": "none"})
        if path == "/token":
            form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
            self.token_requests.append(form)
            if form.get("grant_type") == "authorization_code":
                issued = self.codes.pop(form.get("code", ""), None)
                verifier = form.get("code_verifier", "")
                challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
                if (issued is None or issued["challenge"] != challenge or issued["client_id"] != form.get("client_id")
                        or form.get("resource") != self.resource or issued["redirect_uri"] != form.get("redirect_uri")):
                    return httpx.Response(400, json={"error": "invalid_grant"})
                return httpx.Response(200, json={"access_token": self.access_token, "token_type": "Bearer",
                                                 "expires_in": self.expires_in, "refresh_token": self.refresh_token,
                                                 **self.extra})
            if form.get("grant_type") == "refresh_token":
                if self.refuse_refresh or form.get("refresh_token") != self.refresh_token:
                    return httpx.Response(400, json={"error": "invalid_grant"})
                self.access_token = f"{self.access_token}-r"
                return httpx.Response(200, json={"access_token": self.access_token, "token_type": "Bearer",
                                                 "expires_in": 3600})
            return httpx.Response(400, json={"error": "unsupported_grant_type"})
        if path == "/revoke":
            form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
            self.revoked.append(form.get("token", ""))
            return httpx.Response(200)
        return httpx.Response(404)

    def attach(self, net: FakeNet) -> "FakeAuthServer":
        net.add(self.host, self.handle)
        return self


def protected_resource_handler(server: FakeMcpServer, auth: FakeAuthServer, resource: str):
    """The MCP server's host also serving its RFC 9728 metadata document."""

    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.path.startswith("/.well-known/oauth-protected-resource"):
            return httpx.Response(200, json={"resource": resource, "authorization_servers": [auth.issuer],
                                             "scopes_supported": ["read"]})
        return server.handle(request)

    return handle
