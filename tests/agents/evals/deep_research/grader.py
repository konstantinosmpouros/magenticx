"""Grades one Deep Research transcript and sums a run up (pure functions: no model, no network).

What a report is judged on (plan 06 P4):

* **written**: the run ended ``done`` or ``partial`` with a report file;
* **citations valid**: every link in the report points at a page the run's
  ledger holds (the agent cites only what it read), no raw ``[src:…]`` marker
  is left, and there are enough of them (1 for Quick, 3 otherwise);
* **open questions**: the report has its ``## Open questions`` section;
* **template**: the chosen format's ``##`` headings are there;
* **coverage**: the share of ``must_cover`` groups the report mentions;
* **asked first / plan confirmed**: the first pause carried the depth and
  format questions, and a plan was confirmed before the research ended;
* **depth and format applied**: the card reports the case's depth and format;
* **within budget**: the counters never passed the hard stop;
* **primary**: when expected, at least one cited page is a primary source.
"""
from __future__ import annotations

import re
import statistics
from typing import Any

from pydantic import BaseModel, Field

from evals.deep_research.cases import TEMPLATE_HEADINGS, EvalCase

#: The hard stop lets this many calls past the soft budget (``presets.research_budget``).
HARD_EXTRA_CALLS = 8
#: … and this factor on the working time.
HARD_TIME_FACTOR = 1.25

_LINK = re.compile(r"\]\((https?://[^)\s]+)\)")
_RAW_MARKER = re.compile(r"\[src:[0-9a-f,\s]+\]")


class Transcript(BaseModel):
    """What the driver keeps of one run: outcomes and counts, never the model's prompts."""

    case_id: str
    status: str = "running"
    error: str | None = None
    stages: list[str] = Field(default_factory=list)
    ask_rounds: list[list[str]] = Field(default_factory=list)
    asked_depth_and_format_first: bool = False
    plan_confirmed: bool = False
    depth: str | None = None
    template: str | None = None
    report_path: str | None = None
    report: str | None = None
    sources: list[dict[str, Any]] = Field(default_factory=list)
    cited_count: int = 0
    source_count: int = 0
    open_questions: list[str] = Field(default_factory=list)
    exhausted_by: str | None = None
    counters: dict[str, float] = Field(default_factory=dict)
    limits: dict[str, float] = Field(default_factory=dict)
    blocked: int = 0
    tool_calls: dict[str, int] = Field(default_factory=dict)
    tool_call_total: int = 0
    wall_seconds: float = 0.0


class CaseGrade(BaseModel):
    """One case's grade."""

    case_id: str
    depth: str
    template: str
    status: str
    written: bool
    citations: int
    unknown_links: int
    raw_markers: int
    citations_valid: bool
    open_questions_section: bool
    template_ok: bool
    missing_headings: list[str]
    coverage: float
    asked_first: bool
    plan_confirmed: bool
    depth_template_applied: bool
    within_budget: bool
    primary_expected: bool
    primary_ok: bool
    wall_seconds: float
    tool_calls: int


class Summary(BaseModel):
    """The run's totals against plan 06's targets."""

    cases: int
    written_rate: float
    citations_valid_rate: float
    open_questions_rate: float
    template_rate: float
    mean_coverage: float
    asked_first_rate: float
    applied_rate: float
    within_budget_rate: float
    primary_rate: float
    p95_seconds: float
    median_tool_calls: float
    targets: dict[str, bool]

    @property
    def all_targets_met(self) -> bool:
        """Whether every target in :data:`TARGETS` was met."""
        return all(self.targets.values())


#: Target per summary metric (minimum share, or for coverage the minimum mean).
TARGETS: dict[str, float] = {
    "written_rate": 0.95,
    "citations_valid_rate": 1.0,
    "open_questions_rate": 1.0,
    "template_rate": 0.9,
    "mean_coverage": 0.8,
    "asked_first_rate": 1.0,
    "applied_rate": 1.0,
    "within_budget_rate": 1.0,
    "primary_rate": 0.8,
}


def _headings(report: str) -> set[str]:
    return {line[3:].strip().lower() for line in report.splitlines() if line.startswith("## ")}


def grade_case(case: EvalCase, transcript: Transcript) -> CaseGrade:
    """Grade one transcript against its case (see the module docstring)."""
    report = transcript.report or ""
    written = transcript.status in ("done", "partial") and bool(report.strip())
    ledger = {str(source.get("url")) for source in transcript.sources}
    links = _LINK.findall(report)
    unknown = [link for link in links if link not in ledger]
    raw = len(_RAW_MARKER.findall(report))
    needed = 1 if case.depth == "quick" else 3
    headings = _headings(report)
    missing = [h for h in TEMPLATE_HEADINGS[case.template] if h.lower() not in headings]
    lowered = report.lower()
    covered = sum(1 for group in case.must_cover if any(word.lower() in lowered for word in group))
    coverage = covered / len(case.must_cover) if case.must_cover else 1.0
    limits, counters = transcript.limits, transcript.counters
    within = bool(limits) and (
        counters.get("toolCalls", 0) <= limits.get("toolCalls", 0) + HARD_EXTRA_CALLS
        and counters.get("sources", 0) <= limits.get("sources", 0)
        and counters.get("elapsedS", 0) <= limits.get("seconds", 0) * HARD_TIME_FACTOR + 1
    )
    cited_urls = set(links)
    primary = any(s.get("tier") == "primary" and s.get("url") in cited_urls for s in transcript.sources)
    return CaseGrade(
        case_id=case.id, depth=case.depth, template=case.template, status=transcript.status,
        written=written, citations=len(links), unknown_links=len(unknown), raw_markers=raw,
        citations_valid=written and not unknown and raw == 0 and len(links) >= needed,
        open_questions_section="open questions" in headings,
        template_ok=written and not missing, missing_headings=missing,
        coverage=round(coverage, 3),
        asked_first=transcript.asked_depth_and_format_first, plan_confirmed=transcript.plan_confirmed,
        depth_template_applied=transcript.depth == case.depth and transcript.template == case.template,
        within_budget=within, primary_expected=case.primary_expected, primary_ok=primary,
        wall_seconds=transcript.wall_seconds, tool_calls=transcript.tool_call_total,
    )


def _rate(values: list[bool]) -> float:
    return round(sum(values) / len(values), 3) if values else 1.0


def _p95(values: list[float]) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, round(0.95 * (len(ordered) - 1)))]


def aggregate(grades: list[CaseGrade]) -> Summary:
    """Sum the grades up and check them against :data:`TARGETS`."""
    written = [g for g in grades if g.written]
    expecting = [g for g in written if g.primary_expected]
    metrics = {
        "written_rate": _rate([g.written for g in grades]),
        "citations_valid_rate": _rate([g.citations_valid for g in written]),
        "open_questions_rate": _rate([g.open_questions_section for g in written]),
        "template_rate": _rate([g.template_ok for g in written]),
        "mean_coverage": round(statistics.fmean([g.coverage for g in written]), 3) if written else 0.0,
        "asked_first_rate": _rate([g.asked_first and g.plan_confirmed for g in grades]),
        "applied_rate": _rate([g.depth_template_applied for g in grades]),
        "within_budget_rate": _rate([g.within_budget for g in grades]),
        "primary_rate": _rate([g.primary_ok for g in expecting]),
    }
    return Summary(
        cases=len(grades), **metrics,
        p95_seconds=_p95([g.wall_seconds for g in grades]),
        median_tool_calls=statistics.median([g.tool_calls for g in grades]) if grades else 0,
        targets={name: metrics[name] >= target for name, target in TARGETS.items()},
    )


def render_markdown(summary: Summary, grades: list[CaseGrade], *, title: str = "Deep Research eval") -> str:
    """``summary.md``: the targets table, then one row per case."""
    lines = [f"# {title}", "", f"{summary.cases} cases. p95 {summary.p95_seconds:.0f} s, "
             f"median {summary.median_tool_calls:g} tool calls.", "",
             "| Metric | Value | Target | Met |", "| --- | --- | --- | --- |"]
    for name, target in TARGETS.items():
        lines.append(f"| {name} | {getattr(summary, name):.3f} | ≥ {target:g} | {'yes' if summary.targets[name] else 'NO'} |")
    lines += ["", "| Case | Depth | Format | Status | Cited | Unknown links | Template | Coverage | Asked | Budget | Primary | s |",
              "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
    for g in grades:
        primary = ("yes" if g.primary_ok else "no") if g.primary_expected else "–"
        lines.append(
            f"| {g.case_id} | {g.depth} | {g.template} | {g.status} | {g.citations} | {g.unknown_links} | "
            f"{'ok' if g.template_ok else 'missing ' + ', '.join(g.missing_headings)} | {g.coverage:.2f} | "
            f"{'yes' if g.asked_first and g.plan_confirmed else 'no'} | {'ok' if g.within_budget else 'OVER'} | "
            f"{primary} | {g.wall_seconds:.0f} |"
        )
    return "\n".join(lines) + "\n"


__all__ = ["TARGETS", "CaseGrade", "Summary", "Transcript", "aggregate", "grade_case", "render_markdown"]
