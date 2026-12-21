"""Hostnames and domain matching for Deep Research's source rules (plan 06 §3.7).

Pure functions, table-tested (``tests/agents/test_deep_research.py``):

* :func:`normalise_host` turns whatever a policy list or a tool argument
  holds — a bare host, a URL, ``WWW.Example.COM.``, ``user:pw@host:8443``,
  ``bücher.de`` — into one canonical form: lowercase IDNA (punycode) labels,
  no trailing dot, no ``www.``, no credentials, no port. ``None`` for
  anything that is not a hostname (an IP literal included: a policy names
  domains, and an address is not one).
* :func:`host_matches` — a host is covered by a domain when it *is* that
  domain or one of its subdomains (``docs.eur-lex.europa.eu`` ⊂
  ``europa.eu``), never by a suffix that only looks alike
  (``evil-europa.eu``).

The user's deny and allow lists over these are enforced by
:mod:`harness.middlewares.research`.
"""
from __future__ import annotations

import ipaddress
import re
from collections.abc import Iterable
from urllib.parse import urlsplit

#: Longest hostname (RFC 1035); a label is at most 63 (``_LABEL``).
MAX_HOST_CHARS = 253
_LABEL = re.compile(r"^(?!-)[a-z0-9-]{1,63}(?<!-)$")


def normalise_host(value: object) -> str | None:
    """The canonical hostname in ``value`` (a host or an ``http(s)`` URL), or ``None``.

    Lowercase, IDNA-encoded (``bücher.de`` → ``xn--bcher-kva.de``), no
    trailing dot, no leading ``www.``, no credentials and no port. An IP
    literal, an empty value or one that is not a valid hostname is ``None``.
    """
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text or len(text) > 2048 or any(ch.isspace() for ch in text):
        return None
    if "://" in text:
        try:
            parts = urlsplit(text)
        except ValueError:
            return None
        if parts.scheme.lower() not in ("http", "https"):
            return None
        raw = parts.hostname or ""
    else:
        # A bare host may still carry credentials, a port or a path: cut them off.
        raw = text.split("/", 1)[0].rsplit("@", 1)[-1]
        if raw.startswith("["):
            return None  # an IPv6 literal
        raw = raw.split(":", 1)[0]
    raw = raw.rstrip(".").lower()
    if not raw:
        return None
    try:
        ipaddress.ip_address(raw)
        return None  # an address names no domain
    except ValueError:
        pass
    try:
        host = raw.encode("idna").decode("ascii")
    except UnicodeError:
        return None
    if host.startswith("www."):
        host = host[len("www."):]
    labels = host.split(".")
    if len(host) > MAX_HOST_CHARS or len(labels) < 2 or not all(_LABEL.match(label) for label in labels):
        return None
    return host


def host_matches(host: str, domain: str) -> bool:
    """Whether ``host`` is ``domain`` or one of its subdomains (both already normalised)."""
    return host == domain or host.endswith(f".{domain}")


def matches_any(host: str | None, domains: Iterable[str]) -> bool:
    """Whether ``host`` is covered by any of ``domains`` (``None`` never is)."""
    return host is not None and any(host_matches(host, domain) for domain in domains)


def normalise_domains(values: Iterable[object], *, limit: int = 200) -> list[str]:
    """A clean, de-duplicated domain list (invalid entries dropped), at most ``limit`` long."""
    seen: list[str] = []
    for value in values:
        host = normalise_host(value)
        if host and host not in seen:
            seen.append(host)
        if len(seen) >= limit:
            break
    return seen


__all__ = [
    "MAX_HOST_CHARS",
    "host_matches",
    "matches_any",
    "normalise_domains",
    "normalise_host",
]
