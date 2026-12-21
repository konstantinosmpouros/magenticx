"""Hostnames, domain matching and trust tiers for Deep Research (plan 06 §3.7).

Pure functions, table-tested (``tests/agents/test_deep_research_trust.py``):

* :func:`normalise_host` turns whatever a policy list or a tool argument
  holds — a bare host, a URL, ``WWW.Example.COM.``, ``user:pw@host:8443``,
  ``bücher.de`` — into one canonical form: lowercase IDNA (punycode) labels,
  no trailing dot, no ``www.``, no credentials, no port. ``None`` for
  anything that is not a hostname (an IP literal included: a policy names
  domains, and an address is never "primary").
* :func:`host_matches` — a host is covered by a domain when it *is* that
  domain or one of its subdomains (``docs.eur-lex.europa.eu`` ⊂
  ``europa.eu``), never by a suffix that only looks alike
  (``evil-europa.eu``).
* :func:`tier_of` — ``primary`` (the user's allow list, government and
  intergovernmental bodies, universities, DOIs and standards bodies),
  ``reputable`` (a curated list of established publishers, journals and
  reference works) or ``other``. A tier is a *hint* for the model and a
  grouping for the user — the enforced part of the policy is the deny/allow
  lists (:mod:`harness.middlewares.research_policy`).
"""
from __future__ import annotations

import ipaddress
import re
from collections.abc import Iterable
from typing import Literal
from urllib.parse import urlsplit

Tier = Literal["primary", "reputable", "other"]

#: Longest hostname (RFC 1035) and label.
MAX_HOST_CHARS = 253
_MAX_LABEL = 63
_LABEL = re.compile(r"^(?!-)[a-z0-9-]{1,63}(?<!-)$")

#: Suffixes whose hosts are public bodies, universities or registries. A suffix
#: starting with a dot matches any host under it; ``gov.uk`` style entries are
#: matched as domains (the host or its subdomains).
_PRIMARY_SUFFIXES: tuple[str, ...] = (
    ".gov", ".mil", ".edu", ".int",
    ".gov.uk", ".ac.uk", ".nhs.uk", ".gov.au", ".edu.au", ".gc.ca", ".gov.in", ".ac.in", ".go.jp", ".ac.jp",
    ".gov.gr", ".gov.cy", ".gouv.fr", ".bund.de", ".gob.es", ".gov.it", ".gov.pt", ".gov.br", ".gob.mx",
    ".govt.nz", ".ac.nz", ".gov.sg", ".edu.sg", ".gov.ie", ".admin.ch",
)
#: Single domains that publish primary material: EU and UN bodies, standards
#: bodies, registries of record, preprint and identifier services.
_PRIMARY_DOMAINS: frozenset[str] = frozenset({
    "europa.eu", "un.org", "who.int", "oecd.org", "worldbank.org", "imf.org", "wto.org", "ilo.org",
    "unesco.org", "unicef.org", "bis.org", "ecb.europa.eu", "doi.org", "arxiv.org", "biorxiv.org",
    "medrxiv.org", "ssrn.com", "iso.org", "ietf.org", "rfc-editor.org", "w3.org", "ieee.org", "iec.ch",
    "itu.int", "nist.gov", "cen.eu", "etsi.org", "legislation.gov.uk", "congress.gov", "federalregister.gov",
    "ecfr.gov", "sec.gov", "courtlistener.com", "curia.europa.eu", "echr.coe.int", "coe.int",
    "clinicaltrials.gov", "pubmed.ncbi.nlm.nih.gov", "ncbi.nlm.nih.gov", "cochranelibrary.com",
    "github.com", "python.org", "kernel.org", "mozilla.org",
})
#: Established publishers, journals, wire services and reference works.
_REPUTABLE_DOMAINS: frozenset[str] = frozenset({
    "reuters.com", "apnews.com", "bbc.com", "bbc.co.uk", "ft.com", "economist.com", "nytimes.com",
    "wsj.com", "washingtonpost.com", "theguardian.com", "bloomberg.com", "lemonde.fr", "spiegel.de",
    "elpais.com", "kathimerini.gr", "nature.com", "science.org", "sciencedirect.com", "springer.com",
    "link.springer.com", "wiley.com", "onlinelibrary.wiley.com", "tandfonline.com", "jstor.org",
    "acm.org", "dl.acm.org", "plos.org", "thelancet.com", "nejm.org", "bmj.com", "cell.com",
    "pnas.org", "britannica.com", "wikipedia.org", "pewresearch.org", "brookings.edu", "rand.org",
    "chathamhouse.org", "statista.com", "ourworldindata.org", "mckinsey.com", "gartner.com",
    "hbr.org", "mit.edu", "techcrunch.com", "arstechnica.com", "wired.com", "theverge.com",
    "stackoverflow.com", "developer.mozilla.org", "learn.microsoft.com", "docs.python.org",
})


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


def tier_of(url_or_host: object, *, allow_domains: Iterable[str] = ()) -> Tier:
    """The trust tier of a page or host (see the module docstring)."""
    host = normalise_host(url_or_host)
    if host is None:
        return "other"
    if matches_any(host, allow_domains):
        return "primary"
    if any(host == suffix[1:] or host.endswith(suffix) for suffix in _PRIMARY_SUFFIXES) or matches_any(host, _PRIMARY_DOMAINS):
        return "primary"
    if matches_any(host, _REPUTABLE_DOMAINS):
        return "reputable"
    return "other"


__all__ = [
    "MAX_HOST_CHARS",
    "Tier",
    "host_matches",
    "matches_any",
    "normalise_domains",
    "normalise_host",
    "tier_of",
]
