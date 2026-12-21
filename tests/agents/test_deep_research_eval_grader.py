"""The Deep Research eval's offline parts (plan 06 P4): the cases and the grader.

Runs in the normal suite — no model, no network. The eval itself lives in
``tests/agents/evals/deep_research/`` and is gated (``RUN_DEEP_RESEARCH_EVAL=1``).

Pinned here:

* the 20 cases load and are well formed: unique ids, every depth and every
  report format used, the headings each format asks for match its template
  module, every ``must_cover`` group non-empty;
* scripted answers match the agent's own questions by keyword, each used once;
* the grader on canned transcripts: a link to a page the run never read, a raw
  ``[src:…]`` marker or too few citations make the citations invalid; missing
  format headings, coverage, the budget's hard stop, the primary-source check;
  and the aggregate against the targets, as markdown.
"""
from __future__ import annotations

import importlib

import pytest
from evals.deep_research.cases import (
    EXPECTED_CASE_COUNT,
    TEMPLATE_HEADINGS,
    answer_for,
    load_cases,
    select_cases,
)
from evals.deep_research.grader import Transcript, aggregate, grade_case, render_markdown


@pytest.fixture(scope="module")
def cases():
    return {case.id: case for case in load_cases()}


def test_the_cases_cover_every_depth_and_format(cases):
    assert len(cases) == EXPECTED_CASE_COUNT
    assert {c.depth for c in cases.values()} == {"quick", "standard", "deep"}
    assert {c.template for c in cases.values()} == set(TEMPLATE_HEADINGS)
    assert all(group for c in cases.values() for group in c.must_cover)
    with pytest.raises(ValueError):
        select_cases(list(cases.values()), ["nope"], None)
    assert {c.depth for c in select_cases(list(cases.values()), None, ["deep"])} == {"deep"}


def test_the_headings_are_the_templates_own(agents_service):
    sections = importlib.import_module("deep_agents.deep_research.system_prompts").TEMPLATE_SECTIONS
    for template, headings in TEMPLATE_HEADINGS.items():
        for heading in headings:
            assert f"## {heading}" in sections[template]


def test_scripted_answers_match_once(cases):
    case = cases["vector-db-choice"]
    used: set[int] = set()
    assert answer_for("What latency do you need?", case, used).startswith("About 50")
    assert answer_for("And the query load?", case, used) == case.default_answer
    assert answer_for("Managed cloud or self-hosted?", case, used).startswith("Self-hosted")


PAGE = "https://eur-lex.europa.eu/act"
OTHER = "https://example.org/a"


def _transcript(report: str, **extra):
    return Transcript(
        case_id="eu-ai-act-obligations", status="done", report=report,
        asked_depth_and_format_first=True, plan_confirmed=True, depth="standard", template="executive_summary",
        sources=[{"id": "a", "url": PAGE, "tier": "primary"}, {"id": "b", "url": OTHER, "tier": "other"}],
        counters={"sources": 2, "toolCalls": 10, "elapsedS": 100},
        limits={"sources": 25, "toolCalls": 60, "seconds": 480}, **extra,
    )


GOOD = (f"# Act\n\n## Key findings\n\nRisk management [x]({PAGE}), conformity [y]({OTHER}), "
        f"from 2026 [x]({PAGE}).\n\n## Open questions\n\n- Fines\n")


def test_a_good_report_passes(cases):
    grade = grade_case(cases["eu-ai-act-obligations"], _transcript(GOOD))
    assert grade.written and grade.citations_valid and grade.template_ok and grade.coverage == 1.0
    assert grade.within_budget and grade.primary_ok and grade.asked_first and grade.depth_template_applied


@pytest.mark.parametrize("report, check", [
    (GOOD.replace(OTHER, "https://made-up.example/x"), "unknown link"),
    (GOOD + "\nAlso [src:abc123].\n", "raw marker"),
    (f"# Act\n\n## Key findings\n\nOne [x]({PAGE}).\n\n## Open questions\n", "too few"),
])
def test_citations_must_be_real_clean_and_enough(cases, report, check):
    assert not grade_case(cases["eu-ai-act-obligations"], _transcript(report)).citations_valid, check


def test_headings_coverage_budget_and_primary(cases):
    case = cases["eu-ai-act-obligations"]
    bare = grade_case(case, _transcript(GOOD.replace("## Open questions", "## Later").replace("Risk management", "")))
    assert not bare.template_ok and bare.missing_headings == ["Open questions"] and not bare.open_questions_section
    assert bare.coverage == pytest.approx(2 / 3, abs=0.01)
    over = _transcript(GOOD)
    over.counters["toolCalls"] = 69
    assert not grade_case(case, over).within_budget
    no_primary = grade_case(case, _transcript(GOOD.replace(f"]({PAGE})", f"]({OTHER})")))
    assert not no_primary.primary_ok


def test_the_aggregate_checks_the_targets(cases):
    case = cases["eu-ai-act-obligations"]
    good = grade_case(case, _transcript(GOOD))
    failed = grade_case(case, Transcript(case_id=case.id, status="error"))
    summary = aggregate([good, failed])
    assert summary.written_rate == 0.5 and not summary.targets["written_rate"]
    assert summary.citations_valid_rate == 1.0 and not summary.all_targets_met
    text = render_markdown(summary, [good, failed])
    assert text.startswith("# Deep Research eval") and "| written_rate | 0.500 |" in text
