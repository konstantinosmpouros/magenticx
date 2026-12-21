"""Research preferences (plan 06, Settings → Research): the user's source rules for Deep Research.

``GET/PUT /v1/preferences/{user_id}/research``. Kept out of the full-replace
preferences document, so an older cached UI that omits the field can never
wipe a deny list. Stored on ``user_preferences.research``; the bridge puts the
document into a Deep Research run's context as ``research_policy``, and the
agents service re-validates it (fail-closed on the deny list).

Hostnames only: a value is trimmed, lowercased, its trailing dot and a leading
``www.`` dropped and IDNA-encoded; a URL, a path, a port, credentials, an IP
address or a single label is a 422 (the user typed something we cannot match
safely). Lists are de-duplicated in order, at most :data:`MAX_RESEARCH_DOMAINS`.
"""
from __future__ import annotations

import ipaddress
import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator

#: Longest deny or allow list (the agents service's policy holds the same bound).
MAX_RESEARCH_DOMAINS = 200
#: Longest hostname (RFC 1035).
MAX_HOSTNAME_CHARS = 253

ResearchDepth = Literal["quick", "standard", "deep"]
ResearchTemplate = Literal["executive_summary", "annotated_bibliography", "comparison_matrix", "decision_memo"]

# One DNS label after IDNA: letters, digits, hyphens; never starting or ending
# with a hyphen; 1–63 characters.
_LABEL = re.compile(r"^(?!-)[a-z0-9-]{1,63}(?<!-)$")


def normalize_research_domain(value: Any) -> str:
    """One hostname as stored, or ``ValueError`` when it is not a plain hostname.

    The same normalisation as the agents service's ``normalise_host`` (case,
    trailing dot, ``www.``, IDNA), so what the user sees saved is what is matched.
    """
    if not isinstance(value, str):
        raise ValueError("a domain must be text")
    host = value.strip().lower().rstrip(".")
    if not host or any(ch in host for ch in "/:@?#\\ \t\r\n"):
        raise ValueError("enter a domain such as example.com, without https:// or a path")
    if host.startswith("www."):
        host = host[4:]
    try:
        ipaddress.ip_address(host)
    except ValueError:
        pass
    else:
        raise ValueError("enter a domain name, not an IP address")
    try:
        host = host.encode("idna").decode("ascii")
    except UnicodeError as exc:
        raise ValueError("not a valid domain name") from exc
    labels = host.split(".")
    if len(host) > MAX_HOSTNAME_CHARS or len(labels) < 2 or not all(_LABEL.match(label) for label in labels):
        raise ValueError("not a valid domain name")
    return host


class ResearchPreferences(BaseModel):
    """The user's research source rules and defaults; also the ``PUT`` body (a full replace).

    ``denyDomains`` and ``allowDomains`` are enforced by the agents service (a
    denied page is never read or cited; a non-empty allow list keeps the
    research to those domains); ``preferPrimary`` is a hint to the agent.
    """

    model_config = ConfigDict(extra="forbid")

    denyDomains: list[str] = Field(default_factory=list, max_length=MAX_RESEARCH_DOMAINS)
    allowDomains: list[str] = Field(default_factory=list, max_length=MAX_RESEARCH_DOMAINS)
    preferPrimary: StrictBool = False
    defaultDepth: ResearchDepth = "standard"
    defaultTemplate: ResearchTemplate = "executive_summary"

    @field_validator("denyDomains", "allowDomains", mode="after")
    @classmethod
    def _normalize_domains(cls, value: list[str]) -> list[str]:
        """Each entry normalised (a bad one is a 422 naming the rule), duplicates dropped in order."""
        seen: dict[str, None] = {}
        for entry in value:
            if isinstance(entry, str) and len(entry) > MAX_HOSTNAME_CHARS + 8:
                raise ValueError("a domain is at most 253 characters")
            seen.setdefault(normalize_research_domain(entry), None)
        return list(seen)


def stored_research_preferences(value: Any) -> ResearchPreferences:
    """A stored ``user_preferences.research`` document read back, never an error.

    The column is written only through :class:`ResearchPreferences`, but a row
    from before a rule changed must still load: entries that no longer validate
    are dropped one by one, an unknown default falls back. Fail-closed only in
    the sense that matters — valid deny entries are always kept.
    """
    doc = value if isinstance(value, dict) else {}

    def domains(key: str) -> list[str]:
        raw = doc.get(key)
        kept: dict[str, None] = {}
        for entry in raw if isinstance(raw, list) else []:
            try:
                kept.setdefault(normalize_research_domain(entry), None)
            except ValueError:
                continue
        return list(kept)[:MAX_RESEARCH_DOMAINS]

    defaults = ResearchPreferences()
    depth = doc.get("defaultDepth")
    template = doc.get("defaultTemplate")
    return ResearchPreferences.model_construct(
        denyDomains=domains("denyDomains"),
        allowDomains=domains("allowDomains"),
        preferPrimary=doc.get("preferPrimary") is True,
        defaultDepth=depth if depth in ("quick", "standard", "deep") else defaults.defaultDepth,
        defaultTemplate=(
            template
            if template in ("executive_summary", "annotated_bibliography", "comparison_matrix", "decision_memo")
            else defaults.defaultTemplate
        ),
    )
