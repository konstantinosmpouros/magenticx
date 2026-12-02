"""Fixtures for the per-user MCP registry tests (plan 46 Part D).

* ``mcp_net`` — the egress layer driven in-process: ``MCP_GATEWAY_URL`` set,
  every MCP / OAuth client routed to :class:`FakeNet` (an ``httpx``
  transport that dispatches by host), and DNS answered from a table (public
  addresses for the fake hosts) so the URL rules run for real.
* :class:`FakeMcpServer` — a streamable-HTTP MCP server (``initialize``,
  ``tools/list``) that can demand a bearer token or an OAuth sign-in.
* :class:`FakeAuthServer` — a local OAuth authorization server: RFC 9728 /
  8414 metadata, DCR, a token endpoint that checks PKCE, ``resource`` and the
  client, refresh and revocation.
* ``catalogue`` — the rows migrations 0058 / 0059 seed (the test database is
  built from the models, not the migrations).
* ``mcp_session`` — the session the routes see (``require_session``), with
  ``window(True|False)`` for the fresh-sign-in window.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import httpx
import pytest

import engine.account.user_secrets as user_secrets
import engine.agents.mcp_url_guard as url_guard
from core.auth.session import AuthContext, require_session
from core.database import McpCatalogueEntryTable
from core.security import mcp_egress
from core.settings import settings
from engine.account.step_up import grant_secrets_window
from mcp_fakes import PUBLIC_IP, FakeNet

@pytest.fixture
def mcp_net(monkeypatch):
    """The egress proxy and DNS, in-process (see the module doc)."""
    net = FakeNet()
    dns: dict[str, list[str]] = {}

    async def resolve(host: str) -> list[str]:
        if host in dns:
            return dns[host]
        if host in net.hosts:
            return [PUBLIC_IP]
        raise OSError("not found")

    monkeypatch.setattr(settings.mcp, "gateway_url", "http://mcp_gateway:4750")
    monkeypatch.setattr(settings.mcp, "oauth_redirect_uri", "https://agents.example.test/api/v1/plugins/oauth/callback")
    monkeypatch.setattr(url_guard, "resolve_host", resolve)
    mcp_egress.set_test_transport(httpx.MockTransport(net.handle))
    net.dns = dns  # type: ignore[attr-defined]
    try:
        yield net
    finally:
        mcp_egress.set_test_transport(None)


VENDORS = (
    ("github", "vendor_remote", "GitHub", "https://api.githubcopilot.com/mcp/", "token",
     {"registration": ["preregistered"], "scopes": []}),
    ("notion", "vendor_remote", "Notion", "https://mcp.notion.com/mcp", "oauth",
     {"registration": ["preregistered", "cimd", "dcr"], "scopes": []}),
)


@pytest.fixture
async def catalogue(session_factory):
    """The catalogue rows the migrations seed (a subset: a token vendor and an OAuth vendor)."""
    async with session_factory() as db:
        for entry_id, kind, name, url, auth_type, oauth in VENDORS:
            # No seeded vendor entry is a web search server (a test adds one where it needs it).
            db.add(McpCatalogueEntryTable(id=entry_id, kind=kind, display_name=name, description=f"{name}.",
                                          url=url, auth_type=auth_type, oauth=oauth, tools_hint=["x"],
                                          web_search=False))
        await db.commit()


class SessionControl:
    """The route's session: its id, and its fresh-sign-in window."""

    def __init__(self, user_id: str) -> None:
        self.ctx = AuthContext(id="sid-test", user_id=user_id, is_active=True,
                               expires_at=datetime.now(timezone.utc) + timedelta(hours=1))

    async def window(self, open_: bool = True) -> None:
        if open_:
            await grant_secrets_window(self.ctx.id)


@pytest.fixture
def mcp_session(app, seeded_user, monkeypatch, session_factory):
    """``require_session`` answers a fixed session of the seeded user; secrets on the test DB."""
    control = SessionControl(seeded_user.id)

    async def session_override():
        return control.ctx

    app.dependency_overrides[require_session] = session_override
    monkeypatch.setattr(user_secrets, "SessionLocal", session_factory)
    return control
