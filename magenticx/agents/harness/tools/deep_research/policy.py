"""A research run's source policy, read from the run context (plan 06 §3.7).

The bridge puts the user's research preferences (Settings → Research,
``user_preferences.research``) into a Deep Research run's context as
``research_policy``. The agents service never trusts that shape: it is
re-validated here, **fail-closed on the deny list** —

* a well-formed policy is used as is (each list cleaned: hostnames only,
  normalised, de-duplicated, at most :data:`MAX_DOMAINS`);
* a malformed policy (not an object, a wrong type) falls back to neutral
  defaults, **except** that any deny list that can still be read is kept: a
  user who blocked a site never gets it back because another field was bad.

``allow`` non-empty means *only* those domains (and their subdomains) are
searched and read; ``deny`` always wins over ``allow``. ``prefer_primary`` is
a prompt hint only.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from harness.tools.deep_research.presets import (
    DEFAULT_DEPTH,
    DEFAULT_TEMPLATE,
    normalise_depth,
    normalise_template,
)
from harness.tools.deep_research.trust import matches_any, normalise_domains, normalise_host

#: The context key the bridge sets on a Deep Research run.
POLICY_CONTEXT_KEY = "research_policy"
#: Longest deny or allow list (the bridge's schema holds the same bound).
MAX_DOMAINS = 200


@dataclass(frozen=True)
class ResearchPolicy:
    """The user's source rules and defaults for one research run."""

    deny: tuple[str, ...] = ()
    allow: tuple[str, ...] = ()
    prefer_primary: bool = False
    default_depth: str = DEFAULT_DEPTH
    default_template: str = DEFAULT_TEMPLATE

    @property
    def neutral(self) -> bool:
        """Whether the policy restricts nothing (no deny or allow list)."""
        return not self.deny and not self.allow

    def blocks_host(self, host: str | None) -> bool:
        """Whether a page on ``host`` (normalised; ``None`` = not a hostname) is out of bounds."""
        if host is None:
            # Not a hostname (an IP, garbage): only an allow list excludes it.
            return bool(self.allow)
        if matches_any(host, self.deny):
            return True
        return bool(self.allow) and not matches_any(host, self.allow)

    def blocks_url(self, url: object) -> bool:
        """Whether a page at ``url`` (or a bare host) is out of bounds."""
        return self.blocks_host(normalise_host(url))


def _domain_list(value: Any) -> tuple[str, ...] | None:
    """A clean domain list, or ``None`` when ``value`` is not a list of strings."""
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        return None
    return tuple(normalise_domains(value, limit=MAX_DOMAINS))


def parse_policy(context: Mapping[str, Any] | None) -> ResearchPolicy:
    """The run's :class:`ResearchPolicy` (see the module docstring for the fallbacks)."""
    raw = (context or {}).get(POLICY_CONTEXT_KEY)
    if raw is None:
        return ResearchPolicy()
    if not isinstance(raw, Mapping):
        return ResearchPolicy()
    deny_raw, allow_raw = raw.get("denyDomains", []), raw.get("allowDomains", [])
    deny = _domain_list(deny_raw if deny_raw is not None else [])
    allow = _domain_list(allow_raw if allow_raw is not None else [])
    prefer = raw.get("preferPrimary", False)
    depth, template = raw.get("defaultDepth"), raw.get("defaultTemplate")
    well_formed = (
        deny is not None and allow is not None and isinstance(prefer, bool)
        and (depth is None or normalise_depth(depth) == depth)
        and (template is None or normalise_template(template) == template)
    )
    if not well_formed:
        # Neutral defaults, but a readable deny list is never dropped.
        return ResearchPolicy(deny=deny or ())
    return ResearchPolicy(
        deny=deny or (),
        allow=allow or (),
        prefer_primary=prefer,
        default_depth=normalise_depth(depth),
        default_template=normalise_template(template),
    )


__all__ = ["MAX_DOMAINS", "POLICY_CONTEXT_KEY", "ResearchPolicy", "parse_policy"]
