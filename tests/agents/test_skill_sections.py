"""The Skills tab's sections: one deterministic rule, in Python and in SQL."""
from __future__ import annotations

import pytest

from harness.skill_registry import sections


@pytest.mark.parametrize(
    ("source_id", "category", "expected"),
    [
        ("nvidia", "security", "ai"),                 # the source rule wins over the category
        ("anthropic", "development", "documents"),
        ("vercel", "", "developer"),
        ("ecc", "marketing", "developer"),
        ("agentskills", None, "developer"),
        ("sickn33", "frontend", "developer"),
        ("sickn33", "AI-ML", "ai"),                   # categories are matched case-insensitively
        ("sickn33", "seo", "business"),
        ("sickn33", "writing", "documents"),
        ("sickn33", "security", "security"),
        ("sickn33", "research", "productivity"),
        ("sickn33", "", "productivity"),
        ("sickn33", "data", "productivity"),          # anything unlisted falls through
    ],
)
def test_every_skill_lands_in_exactly_one_section(source_id, category, expected):
    assert sections.section_of(source_id, category) == expected


def test_the_featured_shelf_is_never_a_skills_own_section():
    assert all(sections.section_of(source, "") != sections.FEATURED for source in sections.FEATURED_SOURCES)
    assert [section for section, _ in sections.SECTIONS][0] == sections.FEATURED


def test_the_sql_filter_binds_every_value_and_refuses_an_unknown_section():
    for section in sections.SECTION_IDS:
        params: dict = {}
        sql = sections.section_filter(section, params)
        for value in [*sections.SOURCE_SECTIONS, *sections.CATEGORY_SECTIONS]:
            assert f"'{value}'" not in sql
        assert params and all(isinstance(v, list) for v in params.values())
    with pytest.raises(ValueError):
        sections.section_filter("nope", {})
