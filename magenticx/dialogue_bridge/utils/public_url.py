"""The shape check for a custom model server's base URL a user typed (plan 47 §3.12).

A user's custom model server is reached only through the stack's egress proxy
(Smokescreen), which refuses private, loopback, link-local and internal
destinations when it connects: that is the real guard, since only it sees the
address a name resolves to. This module is the check *before* saving, so an
address that can never work — or that names the inside of the stack — is
refused with a reason the user can act on, and never stored:

* ``http`` or ``https``, on any port (self-hosted servers — vLLM, Ollama,
  LM Studio — mostly speak plain http on their own port; over http the key
  travels unencrypted, which the Settings form tells the user);
* no userinfo (``user:pass@``), no query and no fragment — a base URL is a
  host and an optional path;
* a host that is either a **public** IP literal (not private, loopback,
  link-local, CGNAT, multicast, reserved or unspecified) or a dotted DNS name
  that is not ``localhost`` / ``*.localhost``, not single-label (``vllm``,
  ``agents``: Docker service names) and not under a local-only suffix
  (``.internal``, ``.local``, ``.lan``, …), and whose last label is not numeric
  (``0x7f.1``, ``127.1``: IPv4 in disguise).

``allow_private`` (setting ``custom_servers_allow_private``, on by default)
lifts the "public" rule for a laptop's own or LAN servers
(``host.docker.internal``, ``192.168.x.x``, a Docker service name). The egress
proxy still decides: the local stack's config allows private ranges, Dennis'
refuses them. Link-local (the cloud metadata address),
multicast and unspecified addresses stay refused even then.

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


_PRIVATE_REFUSED = "Private and local addresses can't be used. Use the server's public address."
_DEFAULT_PORTS = {"http": 80, "https": 443}


def _check_ip(host: str, *, allow_private: bool) -> bool:
    """True when ``host`` is an IP literal this deployment may reach; raises for one it may not."""
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    # Never, even locally: the metadata service and addresses that name no one host.
    if address.is_link_local or address.is_multicast or address.is_unspecified:
        raise PublicUrlRefused(_PRIVATE_REFUSED)
    if not address.is_global and not allow_private:
        raise PublicUrlRefused(_PRIVATE_REFUSED)
    return True


def _check_name(host: str, *, allow_private: bool) -> None:
    labels = host.split(".")
    if not all(_LABEL.match(label) for label in labels):
        raise PublicUrlRefused("The address has an invalid host name.")
    if allow_private:
        return
    if host == "localhost" or host.endswith(_LOCAL_SUFFIXES):
        raise PublicUrlRefused("Local and internal names can't be used. Use the server's public address.")
    if len(labels) < 2:
        raise PublicUrlRefused("Use the server's full public name (like llm.example.com), not a local one.")
    if _NUMERIC_TLD.match(labels[-1]):
        raise PublicUrlRefused(_PRIVATE_REFUSED)


def normalize_server_url(raw: str, *, allow_private: bool = False) -> str:
    """``raw`` as a canonical http(s) base URL, or :class:`PublicUrlRefused`.

    Canonical: lowercase scheme and host, the scheme's default port dropped,
    no trailing slash. IDN host names are stored in their ASCII (punycode)
    form. ``allow_private`` admits private and local hosts (local stack only).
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
    scheme = parts.scheme.lower()
    if scheme not in _DEFAULT_PORTS:
        raise PublicUrlRefused("Use an http:// or https:// address.")
    if parts.username is not None or parts.password is not None or "@" in parts.netloc:
        raise PublicUrlRefused("Put a key in the API key field, never in the address.")
    if parts.query or parts.fragment or text.endswith(("?", "#")):
        raise PublicUrlRefused("A base URL has no ?query or #fragment.")
    if port == 0:
        raise PublicUrlRefused("The address has an invalid port.")
    host = (parts.hostname or "").rstrip(".")
    if not host:
        raise PublicUrlRefused("The address has no host.")
    if not _check_ip(host, allow_private=allow_private):
        try:
            host = host.encode("idna").decode("ascii").lower()
        except UnicodeError as exc:
            raise PublicUrlRefused("The address has an invalid host name.") from exc
        _check_name(host, allow_private=allow_private)
    netloc = f"[{host}]" if ":" in host else host
    if port is not None and port != _DEFAULT_PORTS[scheme]:
        netloc = f"{netloc}:{port}"
    path = parts.path.rstrip("/")
    normalized = urlunsplit((scheme, netloc, path, "", ""))
    if len(normalized) > MAX_URL_LENGTH:
        raise PublicUrlRefused(f"The address is longer than {MAX_URL_LENGTH} characters.")
    return normalized


def url_host(url: str) -> str | None:
    """The host of a stored URL, for display (``llm.example.com``); ``None`` when it has none."""
    try:
        return urlsplit(url).hostname
    except ValueError:
        return None


__all__ = ["MAX_URL_LENGTH", "PublicUrlRefused", "normalize_server_url", "url_host"]
