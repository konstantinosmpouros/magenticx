"""What we reviewed about a connector (plan 53): its access levels, its tools' rules, its sign-in.

Every connector offers two **access levels**, "Read only" and "Read & write".
What stands behind them depends on whether we reviewed it. A catalogue entry
may carry a **profile** (``mcp_catalogue_entries.connector``, written by
migrations only). Without one the sign-in gives whatever the provider's own
page grants, "Read only" keeps the tools the server itself marks as reading,
and every tool asks first. With one:

* **access levels** — ``read`` and ``write``, each the OAuth scopes to ask
  for. The user picks one when connecting; under ``read`` the tools that
  change anything are withheld as well, so neither the token nor the tool
  list allows a change;
* **tool rules**, by the server's own tool names — ``read`` tools run without
  asking in "Ask before changes"; ``guarded`` ones (send, share, delete) ask in
  every mode, Autopilot included; ``blocked`` ones are never offered. Any
  other tool, a new one of the vendor's included, is a change and asks by the
  mode, or always where ``others`` says ``guarded`` (a vendor that publishes no
  list of its tool names, so a send could hide behind a name we do not know).
  The names are ours to judge: a server's hints never relax anything;
* **the sign-in** — ``client`` names the platform's own app at the provider in
  ``MCP_OAUTH_CLIENTS`` (one Google app serves Gmail, Drive and Calendar),
  ``authorize`` adds the provider's own parameters (Google gives a refresh
  token only for ``access_type=offline``), ``auth_method`` settles how the
  client authenticates where the metadata does not say, ``revoke_url`` names a
  revocation the metadata leaves out (Slack; GitHub's own kind has a
  ``revoke_method``), and ``account`` says where the token answer names who
  signed in, or the field to read at ``account_url`` when it does not.
  ``auth_server`` names the sign-in's own addresses for a server of ours
  (Outlook), which has none to discover: it only passes the user's token on.

A profile without scopes (GitHub, whose permissions are fixed on our app) gives
the same rules, but its levels are ours to keep and change without a sign-in.
There ``repositories_url`` is the provider's page where the user picks what the
app may reach.

An entry that needs the platform's own app is **available** only once that app
is configured: until then the page lists it as coming, never as a dead button.
"""
from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any, Literal
from urllib.parse import quote

from core.database import McpCatalogueEntryTable, UserMcpServerTable
from core.settings import settings
from engine.agents import mcp_registry as registry

Access = Literal["read", "write"]
#: Least first: the default when the user names none.
ACCESS_LEVELS: tuple[Access, ...] = ("read", "write")

RULE_READ = "read"
RULE_WRITE = "write"
RULE_GUARDED = "guarded"

_AUTH_SERVER = ("issuer", "authorization_endpoint", "token_endpoint")


def _names(value: Any) -> tuple[str, ...]:
    return tuple(item for item in value if isinstance(item, str) and item) if isinstance(value, list) else ()


@dataclass(frozen=True)
class ConnectorProfile:
    """One entry's reviewed profile, parsed; malformed parts read as absent."""

    client: str | None = None
    scopes: dict[str, tuple[str, ...]] = field(default_factory=dict)
    read_tools: frozenset[str] = frozenset()
    guarded_tools: frozenset[str] = frozenset()
    blocked_tools: frozenset[str] = frozenset()
    others_guarded: bool = False
    authorize: dict[str, str] = field(default_factory=dict)
    auth_method: str | None = None
    revoke_url: str | None = None
    revoke_method: str | None = None
    account: str | None = None
    account_url: str | None = None
    repositories_url: str | None = None
    #: ``issuer``, ``authorization_endpoint`` and ``token_endpoint``; all three or None.
    auth_server: dict[str, str] | None = None

    @property
    def levels(self) -> list[Access]:
        """The access levels the user may choose, least first; empty when the provider's page decides."""
        return [level for level in ACCESS_LEVELS if self.scopes.get(level)]

    def rule(self, tool: str) -> str:
        """How a tool is treated; one we did not review is a change (or guarded, see ``others``)."""
        if tool in self.guarded_tools:
            return RULE_GUARDED
        if tool in self.read_tools:
            return RULE_READ
        return RULE_GUARDED if self.others_guarded else RULE_WRITE

    def withheld(self, tools: Iterable[str], access: str | None) -> set[str]:
        """The tools never offered: blocked ones, and under read-only access every one that is not a read."""
        return {
            tool for tool in tools
            if tool in self.blocked_tools or (access == "read" and self.rule(tool) != RULE_READ)
        }


def profile_of(entry: McpCatalogueEntryTable | None) -> ConnectorProfile | None:
    """An entry's profile, or None when it has none."""
    raw = entry.connector if entry is not None else None
    if not isinstance(raw, dict):
        return None
    scopes = raw.get("scopes") if isinstance(raw.get("scopes"), dict) else {}
    tools = raw.get("tools") if isinstance(raw.get("tools"), dict) else {}
    authorize = raw.get("authorize") if isinstance(raw.get("authorize"), dict) else {}

    server = raw.get("auth_server")
    named = isinstance(server, dict) and all(isinstance(server.get(key), str) and server[key] for key in _AUTH_SERVER)

    def text(key: str) -> str | None:
        return raw[key] if isinstance(raw.get(key), str) and raw[key] else None

    return ConnectorProfile(
        client=text("client"),
        scopes={level: _names(scopes.get(level)) for level in ACCESS_LEVELS},
        read_tools=frozenset(_names(tools.get("read"))),
        guarded_tools=frozenset(_names(tools.get("guarded"))),
        blocked_tools=frozenset(_names(tools.get("blocked"))),
        others_guarded=tools.get("others") == RULE_GUARDED,
        authorize={str(k): v for k, v in authorize.items() if isinstance(v, str)},
        auth_method=text("auth_method"),
        revoke_url=text("revoke_url"),
        revoke_method=text("revoke_method"),
        account=text("account"),
        account_url=text("account_url"),
        repositories_url=text("repositories_url"),
        auth_server={key: server[key] for key in _AUTH_SERVER} if named else None,
    )


def client_key(entry: McpCatalogueEntryTable) -> str:
    """The key of the entry's app in ``MCP_OAUTH_CLIENTS``: the profile's shared one, else its own id."""
    profile = profile_of(entry)
    return (profile.client if profile else None) or entry.id


def is_available(entry: McpCatalogueEntryTable) -> bool:
    """Whether the entry can be connected here: false only while it needs an app that is not configured."""
    profile = profile_of(entry)
    if profile is None or profile.client is None:
        return True
    return bool((settings.mcp.oauth_clients.get(profile.client) or {}).get("client_id"))


def repositories_url(entry: McpCatalogueEntryTable) -> str | None:
    """The provider's page where the user picks the repositories our app may reach, or None.

    It carries the app's public name there (``app`` beside its client id), so it
    is known only on an installation that configured one.
    """
    profile = profile_of(entry)
    if profile is None or profile.repositories_url is None:
        return None
    app = (settings.mcp.oauth_clients.get(client_key(entry)) or {}).get("app") or ""
    return profile.repositories_url.format(app=quote(app, safe="")) if app else None


def ends_at_provider(entry: McpCatalogueEntryTable) -> bool:
    """Whether disconnecting also cancels the access at the provider: not where it gives apps no way to (Microsoft)."""
    profile = profile_of(entry)
    return profile is None or profile.auth_server is None or profile.revoke_url is not None


def levels_of(entry: McpCatalogueEntryTable) -> list[Access]:
    """The access levels a connector offers: every one that signs in with an account has both."""
    if entry.auth_type != registry.AUTH_OAUTH:
        return []
    profile = profile_of(entry)
    return (profile.levels if profile is not None else []) or list(ACCESS_LEVELS)


def access_needs_sign_in(entry: McpCatalogueEntryTable | None) -> bool:
    """Whether changing the access is a new sign-in: the provider grants it (scopes), not only we."""
    profile = profile_of(entry)
    return profile is not None and bool(profile.levels)


def access_of(row: UserMcpServerTable, entry: McpCatalogueEntryTable | None) -> Access | None:
    """What a connected account may be used for; None for a connector with no levels to choose.

    With levels of the provider's own, a row that names none (malformed) reads
    as ``read``, the lesser one. Without them the sign-in gave everything, and
    ``read`` is a choice made here: no choice means ``write``.
    """
    if not registry.has_access_levels(row):
        return None
    stored = row.oauth.get("access") if isinstance(row.oauth, dict) else None
    if access_needs_sign_in(entry):
        return "write" if stored == "write" else "read"
    return "read" if stored == "read" else "write"


def account_of(row: UserMcpServerTable) -> str | None:
    """Who signed in, as the provider named them (an address, a workspace), or None."""
    account = row.oauth.get("account") if isinstance(row.oauth, dict) else None
    return account if isinstance(account, str) and account else None


def withheld_tools(
    row: UserMcpServerTable, entry: McpCatalogueEntryTable | None, tools: Iterable[Mapping[str, Any]]
) -> set[str]:
    """The approved ``tools`` this account may not be offered.

    A reviewed connector's by our own rules (:meth:`ConnectorProfile.withheld`).
    Any other's, under read-only access, by the server's word: only a tool it
    marks as reading stays, and one it says nothing about counts as a change.
    That word is enough to take tools away, never to let one run unasked.
    """
    profile, access = profile_of(entry), access_of(row, entry)
    if profile is not None:
        return profile.withheld([str(tool["name"]) for tool in tools], access)
    return {str(tool["name"]) for tool in tools if tool.get("read_only") is not True} if access == "read" else set()


__all__ = [
    "ACCESS_LEVELS",
    "Access",
    "ConnectorProfile",
    "RULE_GUARDED",
    "RULE_READ",
    "RULE_WRITE",
    "access_needs_sign_in",
    "access_of",
    "account_of",
    "client_key",
    "ends_at_provider",
    "is_available",
    "levels_of",
    "profile_of",
    "repositories_url",
    "withheld_tools",
]
