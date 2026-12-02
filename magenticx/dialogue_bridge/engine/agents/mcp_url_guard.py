"""The URL rules for an MCP server or an OAuth endpoint a user named (plan 46 §8, layer 1).

Every address that comes from a user — a custom server's URL at save, at
Apply of the JSON view and at every test, and every URL an OAuth discovery
document hands back — passes these rules in the bridge before anything is
sent. They fail fast with a reason the user can act on; the second layer is
``mcp_gateway`` itself, which resolves and connects in one step and refuses
any non-public address, so DNS rebinding cannot swap the target after this
check.

The rules:

* ``https`` only, port 443 (decision 10), no userinfo, no query string or
  fragment, at most 2,048 characters.
* The host is a **fully-qualified public name**: never an IP literal in any
  spelling (dotted, decimal, octal, hex, IPv6, IPv4-mapped), never a bare
  service name (``chat_postgres``, ``redis``, ``metadata``), never a
  special-use or internal suffix (``.internal``, ``.local``, ``.localhost``,
  ``.home.arpa`` …), its last label alphabetic. Without the full Public Suffix
  List (no dependency for it) this is the reviewed approximation; the proxy is
  what enforces "public" for real.
* IDNA-normalised (UTS 46). A label that mixes scripts (``pаypal`` with a
  Cyrillic ``а``) is refused as a homograph.
* Every A/AAAA record of the host is a global unicast address (no private,
  loopback, link-local incl. ``169.254.169.254``, CGNAT ``100.64.0.0/10``,
  ULA, multicast or reserved address). A host that does not resolve is
  refused too.

Messages are fixed sentences that never echo the URL (a user may paste a key
into it), and refusals are logged as ``mcp_ssrf_refused`` with the host hashed.
"""
from __future__ import annotations

import asyncio
import ipaddress
import re
import socket
import unicodedata
from dataclasses import dataclass
from urllib.parse import urlsplit, urlunsplit

import idna

from core.logging import get_logger, hash_identifier

logger = get_logger(__name__)

MAX_URL_LENGTH = 2048
_MAX_HOST_LENGTH = 253
_LABEL = re.compile(r"^(?!-)[a-z0-9-]{1,63}(?<!-)$")
#: Suffixes that never name a public host (RFC 6761 / 6762 / 8375, and the
#: internal names clouds and container platforms use).
_BLOCKED_SUFFIXES = frozenset({
    "localhost", "local", "localdomain", "internal", "intranet", "lan", "home", "corp", "private",
    "test", "invalid", "example", "onion", "arpa", "home.arpa", "alt",
})
_RESOLVE_TIMEOUT_SECONDS = 3.0


class McpUrlError(ValueError):
    """A URL the rules refuse. ``code`` is ``invalid_url`` (a malformed or
    unsupported URL) or ``address_not_allowed`` (a non-public destination);
    ``message`` is a fixed sentence safe to show and log."""

    def __init__(self, code: str, message: str, *, reason: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.reason = reason


@dataclass(frozen=True)
class CheckedUrl:
    """A URL that passed the static rules: the normalised form and its ASCII host."""

    url: str
    host: str


def _refuse(code: str, message: str, reason: str, host: str | None = None) -> McpUrlError:
    logger.info("mcp_ssrf_refused", "Refused an MCP or OAuth URL", reason=reason,
                host_ref=hash_identifier(host) if host else None)
    return McpUrlError(code, message, reason=reason)


def _looks_numeric(host: str) -> bool:
    """Any IPv4 spelling a resolver might accept: dotted, decimal, octal, hex."""
    parts = host.split(".")
    return all(re.fullmatch(r"(0x[0-9a-f]*|[0-9]+)", part) for part in parts if part)


def _script(ch: str) -> str | None:
    """The script of a letter (``LATIN``, ``CYRILLIC``, …), None for digits and '-'."""
    if not ch.isalpha():
        return None
    try:
        return unicodedata.name(ch).split(" ", 1)[0]
    except ValueError:
        return "UNKNOWN"


def _ascii_host(raw_host: str) -> str:
    """The host in IDNA ASCII form, lower case; refuses homographs and bad labels."""
    host = raw_host.rstrip(".").lower()
    if not host:
        raise _refuse("invalid_url", "The URL has no host.", "no_host")
    if not host.isascii():
        for label in host.split("."):
            scripts = {s for s in (_script(ch) for ch in label) if s is not None}
            if len(scripts) > 1:
                raise _refuse("invalid_url", "The host mixes alphabets, which is not allowed.", "homograph", host)
        try:
            host = idna.encode(host, uts46=True).decode("ascii")
        except idna.IDNAError as exc:
            raise _refuse("invalid_url", "The host is not a valid domain name.", "idna", host) from exc
    if len(host) > _MAX_HOST_LENGTH:
        raise _refuse("invalid_url", "The host name is too long.", "host_length", host)
    return host


def check_url_static(url: str) -> CheckedUrl:
    """The rules that need no network. Returns the normalised URL or raises :class:`McpUrlError`."""
    if not isinstance(url, str) or not url.strip():
        raise _refuse("invalid_url", "Enter the server's URL.", "empty")
    url = url.strip()
    if len(url) > MAX_URL_LENGTH:
        raise _refuse("invalid_url", "The URL is too long.", "length")
    if any(ch.isspace() or ord(ch) < 0x20 for ch in url):
        raise _refuse("invalid_url", "The URL contains spaces or control characters.", "whitespace")
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError as exc:
        raise _refuse("invalid_url", "That is not a valid URL.", "unparsable") from exc
    if parts.scheme.lower() != "https":
        raise _refuse("invalid_url", "Use an https:// address.", "scheme")
    if parts.username is not None or parts.password is not None or "@" in parts.netloc:
        raise _refuse("invalid_url", "The URL must not contain a user name or password.", "userinfo")
    if parts.query or url.rstrip().endswith("?"):
        raise _refuse("invalid_url", "The URL must not have a query string (keys go in a header).", "query")
    if parts.fragment or "#" in url:
        raise _refuse("invalid_url", "The URL must not have a fragment.", "fragment")
    if port is not None and port != 443:
        raise _refuse("address_not_allowed", "Only port 443 is allowed.", "port", parts.hostname)
    raw_host = parts.hostname or ""
    if parts.netloc.startswith("[") or ":" in raw_host:
        raise _refuse("address_not_allowed", "Use a domain name, not an IP address.", "ip_literal", raw_host)
    host = _ascii_host(raw_host)
    if _looks_numeric(host):
        raise _refuse("address_not_allowed", "Use a domain name, not an IP address.", "ip_literal", host)
    labels = host.split(".")
    if len(labels) < 2:
        raise _refuse("address_not_allowed", "Use a full public domain name, not a local name.", "bare_name", host)
    tld = labels[-1]
    if tld in _BLOCKED_SUFFIXES or ".".join(labels[-2:]) in _BLOCKED_SUFFIXES:
        raise _refuse("address_not_allowed", "That address is internal, not public.", "special_suffix", host)
    if not (tld.isalpha() or tld.startswith("xn--")) or len(tld) < 2:
        raise _refuse("address_not_allowed", "Use a full public domain name.", "tld", host)
    if any(not _LABEL.match(label) for label in labels):
        raise _refuse("invalid_url", "The host is not a valid domain name.", "label", host)
    netloc = host if port is None else f"{host}:{port}"
    normalised = urlunsplit(("https", netloc, parts.path or "", "", ""))
    return CheckedUrl(url=normalised, host=host)


def address_is_public(address: str) -> bool:
    """Whether an IP address is a global unicast one (IPv4-mapped IPv6 unwrapped)."""
    try:
        ip = ipaddress.ip_address(address.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    if isinstance(ip, ipaddress.IPv6Address) and ip.sixtofour is not None:
        ip = ip.sixtofour
    return bool(ip.is_global) and not ip.is_multicast and not ip.is_reserved


async def resolve_host(host: str) -> list[str]:
    """Every address ``host`` resolves to (A and AAAA). Raises ``OSError`` when it does not."""
    loop = asyncio.get_running_loop()
    async with asyncio.timeout(_RESOLVE_TIMEOUT_SECONDS):
        infos = await loop.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    return sorted({str(info[4][0]) for info in infos})


async def check_url(url: str) -> CheckedUrl:
    """The static rules, then every A/AAAA record public. Raises :class:`McpUrlError`."""
    checked = check_url_static(url)
    try:
        addresses = await resolve_host(checked.host)
    except (OSError, TimeoutError) as exc:
        raise _refuse("address_not_allowed", "That host could not be found.", "unresolvable", checked.host) from exc
    if not addresses or not all(address_is_public(address) for address in addresses):
        raise _refuse("address_not_allowed", "That address is private or internal, not public.", "private_address",
                      checked.host)
    return checked


__all__ = [
    "MAX_URL_LENGTH",
    "CheckedUrl",
    "McpUrlError",
    "address_is_public",
    "check_url",
    "check_url_static",
    "resolve_host",
]
