"""The Skills tab's catalogue sections: one table, one rule, no guessing.

Every admitted catalogue skill belongs to exactly one section, decided only by
its ``source_id`` and its ``category`` (both already in ``skill_catalogue``):
the first match wins — the source rules (:data:`SOURCE_SECTIONS`), then the
category rules (:data:`CATEGORY_SECTIONS`), else :data:`FALLBACK_SECTION`.
**New & noteworthy** (:data:`FEATURED`) is a shelf on top: its skills (by
source) also stay in their own section.

:func:`section_of` is the rule in Python (each search row's ``section``);
:func:`section_filter` is the same rule as a SQL condition with bound
parameters, so a section pages server-side. Both read the tables below, so
they cannot disagree.
"""
from __future__ import annotations

from typing import Any

FEATURED = "new"
FALLBACK_SECTION = "productivity"

#: The sections in the tab's order: (id, title).
SECTIONS: tuple[tuple[str, str], ...] = (
    (FEATURED, "New & noteworthy"),
    ("developer", "Developer tools"),
    ("ai", "AI & GPU"),
    ("business", "Business & marketing"),
    (FALLBACK_SECTION, "Productivity & research"),
    ("documents", "Documents & content"),
    ("security", "Security"),
)
SECTION_IDS: frozenset[str] = frozenset(section for section, _ in SECTIONS)

#: The featured shelf's sources.
FEATURED_SOURCES: tuple[str, ...] = ("anthropic", "vercel", "supabase", "cloudflare")

#: Source rules, checked first.
SOURCE_SECTIONS: dict[str, str] = {
    "nvidia": "ai",
    "anthropic": "documents",
    "vercel": "developer",
    "supabase": "developer",
    "cloudflare": "developer",
    "ecc": "developer",
    "agentskills": "developer",
}

#: Category rules (lower case), checked after the source rules.
CATEGORY_SECTIONS: dict[str, str] = {
    **dict.fromkeys((
        "development", "frontend", "backend", "code-quality", "testing", "debugging", "architecture",
        "web-development", "api-integration", "devops", "cloud", "mcp",
    ), "developer"),
    **dict.fromkeys(("ai-ml", "ai-agents", "agent-orchestration", "reasoning", "meta", "skill-authoring"), "ai"),
    **dict.fromkeys((
        "marketing", "seo", "business", "product", "product-management", "finance", "ecommerce",
        "project-management",
    ), "business"),
    **dict.fromkeys(("content", "writing", "design", "media", "creative"), "documents"),
    "security": "security",
}


def section_of(source_id: str, category: str | None) -> str:
    """The one section a skill belongs to (never :data:`FEATURED`, a shelf)."""
    by_source = SOURCE_SECTIONS.get(source_id)
    if by_source is not None:
        return by_source
    return CATEGORY_SECTIONS.get((category or "").strip().lower(), FALLBACK_SECTION)


def _sources_of(section: str) -> list[str]:
    return sorted(source for source, target in SOURCE_SECTIONS.items() if target == section)


def _categories_of(section: str) -> list[str]:
    return sorted(category for category, target in CATEGORY_SECTIONS.items() if target == section)


def section_filter(section: str, params: dict[str, Any]) -> str:
    """A SQL condition on ``skill_catalogue c`` for ``section``; its values go into ``params``.

    The SQL text holds only parameter names; every source and category is bound.
    """
    if section not in SECTION_IDS:
        raise ValueError(f"unknown section {section!r}")
    category = "lower(btrim(c.category))"
    if section == FEATURED:
        params["sec_featured"] = list(FEATURED_SOURCES)
        return "c.source_id = ANY(%(sec_featured)s)"
    params["sec_ruled"] = sorted(SOURCE_SECTIONS)
    if section == FALLBACK_SECTION:
        params["sec_any_category"] = sorted(CATEGORY_SECTIONS)
        return f"(NOT c.source_id = ANY(%(sec_ruled)s) AND NOT {category} = ANY(%(sec_any_category)s))"
    params["sec_sources"] = _sources_of(section)
    params["sec_categories"] = _categories_of(section)
    return (
        "(c.source_id = ANY(%(sec_sources)s) "
        f"OR (NOT c.source_id = ANY(%(sec_ruled)s) AND {category} = ANY(%(sec_categories)s)))"
    )


__all__ = [
    "CATEGORY_SECTIONS",
    "FALLBACK_SECTION",
    "FEATURED",
    "FEATURED_SOURCES",
    "SECTIONS",
    "SECTION_IDS",
    "SOURCE_SECTIONS",
    "section_filter",
    "section_of",
]
