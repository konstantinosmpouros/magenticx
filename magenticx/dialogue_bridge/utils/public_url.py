"""The shape check for a public https base URL a user typed (plan 47 §3.12).

A user's custom model server is reached only through the stack's egress proxy
(Smokescreen), which refuses private, loopback, link-local and internal
destinations when it connects: that is the real guard, since only it sees the
address a name resolves to. This module is the check *before* saving, so an
address that can never work — or that names the inside of the stack — is
refused with a reason the user can act on, and never stored:

* ``https`` only, on port 443 (the egress client sends nowhere else);
* no userinfo (``user:pass@``), no query and no fragment — a base URL is a
  host and an optional path;
* a host that is either a **public** IP literal (not private, loopback,
  link-local, CGNAT, multicast, reserved or unspecified) or a dotted DNS name
  that is not ``localhost`` / ``*.localhost``, not single-label (``vllm``,
  ``agents``: Docker service names) and not under a local-only suffix
  (``.internal``, ``.local``, ``.lan``, …), and whose last label is not numeric
  (``0x7f.1``, ``127.1``: IPv4 in disguise).

It is generic (no knowledge of providers or tables), hence ``utils/``.
"""
from __future__ import annotations

import ipaddress
import re
from urllib.parse import urlsplit, urlunsplit

#: A stored base URL is at most this long (``user_model_servers.base_url``).
MAX_URL_LENGTH = 300

#: Suffixes that only ever name hosts on a local or internal network.
_LOCAL_SUFFIXES = (
    ".localhost", ".local", ".internal", ".lan", ".home", ".corp", ".intranet",
    ".localdomain", ".home.arpa", ".test", ".invalid", ".example",
)
_LABEL = re.compile(r"^(?!-)[a-z0-9-]{1,63}(?<!-)$")
_NUMERIC_TLD = re.compile(r"^(?:0x[0-9a-f]*|[0-9]+)$")


class PublicUrlRefused(ValueError):
    """The URL cannot be used; the message says why, in words a user can act on (it never quotes the URL)."""


def _check_ip(host: str) -> bool:
    """True when ``host`` is an IP literal (and a public one); raises for a non-public one."""
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    if not address.is_global or address.is_multicast:
        raise PublicUrlRefused("Private and local addresses can't be used. Use the server's public https address.")
    return True


def _check_name(host: str) -> None:
    if host == "localhost" or host.endswith(_LOCAL_SUFFIXES):
        raise PublicUrlRefused("Local and internal names can't be used. Use the server's public https address.")
    labels = host.split(".")
    if len(labels) < 2:
        raise PublicUrlRefused("Use the server's full public name (like llm.example.com), not a local one.")
    if not all(_LABEL.match(label) for label in labels):
        raise PublicUrlRefused("The address has an invalid host name.")
    if _NUMERIC_TLD.match(labels[-1]):
        raise PublicUrlRefused("Private and local addresses can't be used. Use the server's public https address.")


def normalize_public_https_url(raw: str) -> str:
    """``raw`` as a canonical public https base URL, or :class:`PublicUrlRefused`.

    Canonical: lowercase scheme and host, the default port dropped, no
    trailing slash. IDN host names are stored in their ASCII (punycode) form.
    """
    text = (raw or "").strip()
    if not text:
        raise PublicUrlRefused("Enter the server's base URL.")
    if len(text) > MAX_URL_LENGTH:
        raise PublicUrlRefused(f"The address is longer than {MAX_URL_LENGTH} characters.")
    if any(ch.isspace() or ord(ch) < 32 for ch in text) or "\\" in text:
        raise PublicUrlRefused("The address contains characters a URL cannot have.")
    try:
        parts = urlsplit(text)
        port = parts.port
    except ValueError as exc:
        raise PublicUrlRefused("That is not a valid address.") from exc
    if parts.scheme.lower() != "https":
        raise PublicUrlRefused("Use an https:// address.")
    if parts.username is not None or parts.password is not None or "@" in parts.netloc:
        raise PublicUrlRefused("Put a key in the API key field, never in the address.")
    if parts.query or parts.fragment or text.endswith(("?", "#")):
        raise PublicUrlRefused("A base URL has no ?query or #fragment.")
    if port not in (None, 443):
        raise PublicUrlRefused("Custom servers are reached on the standard https port (443) only.")
    host = (parts.hostname or "").rstrip(".")
    if not host:
        raise PublicUrlRefused("The address has no host.")
    if not _check_ip(host):
        try:
            host = host.encode("idna").decode("ascii").lower()
        except UnicodeError as exc:
            raise PublicUrlRefused("The address has an invalid host name.") from exc
        _check_name(host)
    netloc = f"[{host}]" if ":" in host else host
    path = parts.path.rstrip("/")
    normalized = urlunsplit(("https", netloc, path, "", ""))
    if len(normalized) > MAX_URL_LENGTH:
        raise PublicUrlRefused(f"The address is longer than {MAX_URL_LENGTH} characters.")
    return normalized


def url_host(url: str) -> str | None:
    """The host of a stored URL, for display (``llm.example.com``); ``None`` when it has none."""
    try:
        return urlsplit(url).hostname
    except ValueError:
        return None


__all__ = ["MAX_URL_LENGTH", "PublicUrlRefused", "normalize_public_https_url", "url_host"]
