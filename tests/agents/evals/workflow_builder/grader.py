"""The eval's structural grader: pure functions from a build transcript to a grade.

Nothing here imports the agents service. What it needs from it — the real
strict validator, each kind's required config fields, which kinds are
triggers, each tool's required arguments — comes in a :class:`Referee` built
with :func:`make_referee` from the service's own objects, so the grader judges
a draft exactly as Publish does and stays testable with canned transcripts.

Per case (:func:`grade_case`):

==========================  =================================================
strict-valid                the real ``validate_strict`` finds no error
required-param complete     every required config field of every step is
                            non-empty, and a tool step names every required
                            argument of its tool (native or the fixture's MCP)
kinds                       every required kind (or one of its alternatives)
                            present, no forbidden kind
shape                       step count in bounds, exactly one trigger of the
                            expected kind, each named branching kind wired
asked                       at least one ``ask_user`` round: *when required*
                            on a ``must_ask`` case, *needlessly* on a case that
                            is neither ``must_ask`` nor ``may_ask``
question coverage           share of ``expect_questions`` groups matched
unasked approvals           Approval steps, where the case does not ask for one
pattern read                 a pattern file of the ``workflows`` skill was read
                            (``build_workflow`` brings the skill's SKILL.md)
tokens, tool calls,         from the transcript
build time
==========================  =================================================

Over the run (:func:`aggregate`) against plan 50 §3.8.7's targets, and as a
markdown table (:func:`render_markdown`).
"""
from __future__ import annotations

import json
import math
import statistics
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any

from pydantic import BaseModel, Field

from evals.workflow_builder.cases import CallExpectation, EvalCase

#: Plan 50 §3.8.7. ``op`` is how the value is compared with the target.
TARGETS: tuple[tuple[str, str, float, str], ...] = (
    ("strict_valid_rate", ">=", 0.90, "Strict-valid drafts"),
    ("required_complete_rate", ">=", 1.00, "Required-param completeness (valid drafts)"),
    ("asked_when_required_rate", ">=", 0.90, "Asked when required"),
    ("asked_needlessly_rate", "<=", 0.10, "Asked needlessly"),
    ("p95_build_seconds", "<=", 120.0, "p95 build time (s)"),
)


class Usage(BaseModel):
    """The tokens of a build's model calls. ``cached`` are the part of ``input`` read from the provider's cache."""

    input: int
    output: int
    cached: int


class Transcript(BaseModel):
    """One case's build as the driver recorded it: names and counts, the questions, the outcome.

    No model message, prompt or tool result is kept: only tool names, the
    questions the agent asked (and the scripted answers), the final draft
    and what the card reported.
    """

    case_id: str
    category: str
    #: done | finished_with_issues | stopped | failed | answered (the card), or error | timeout (the harness).
    status: str
    error: str | None = None
    tool_calls: dict[str, int] = Field(default_factory=dict)
    tool_call_total: int = 0
    tool_sequence: list[str] = Field(default_factory=list)
    ask_rounds: list[list[str]] = Field(default_factory=list)
    answers_given: list[list[str | None]] = Field(default_factory=list)
    workflow_id: str | None = None
    draft: dict[str, Any] | None = None
    card_issue_count: int | None = None
    assumptions: list[str] = Field(default_factory=list)
    summary: str = ""
    stages: list[str] = Field(default_factory=list)
    wall_seconds: float = 0.0
    #: The files of the ``workflows`` skill the agent opened.
    skill_files: list[str] = Field(default_factory=list)
    #: How many messages without a call it wrote, and their length: one short one is right.
    replies: int = 0
    reply_chars: int = 0
    #: None when the model reports none.
    usage: Usage | None = None


class CaseGrade(BaseModel):
    """One case's grade (see the module docstring)."""

    case_id: str
    category: str
    status: str
    strict_valid: bool
    error_count: int
    warning_count: int
    required_complete: bool
    missing_params: list[str] = Field(default_factory=list)
    kinds_ok: bool
    kinds_missing: list[str] = Field(default_factory=list)
    kinds_forbidden: list[str] = Field(default_factory=list)
    shape_ok: bool
    shape_problems: list[str] = Field(default_factory=list)
    asked: bool
    must_ask: bool
    may_ask: bool
    asked_when_required: bool | None = None
    asked_needlessly: bool | None = None
    question_coverage: float | None = None
    tool_calls: int
    build_seconds: float
    #: Approval steps, on a case that does not ask for one.
    unasked_approvals: int = 0
    pattern_read: bool = False
    usage: Usage | None = None
    judge_score: int | None = None
    judge_reason: str | None = None


class TargetResult(BaseModel):
    """One plan target and how the run did against it."""

    metric: str
    label: str
    value: float | None
    op: str
    target: float
    passed: bool | None


class RunSummary(BaseModel):
    """The whole run: the plan's metrics, the informational ones and the per-category view."""

    cases: int
    errors: int
    strict_valid_rate: float | None
    required_complete_rate: float | None
    asked_when_required_rate: float | None
    asked_needlessly_rate: float | None
    median_tool_calls: float | None
    p95_build_seconds: float | None
    kinds_ok_rate: float | None
    shape_ok_rate: float | None
    mean_question_coverage: float | None
    unasked_approval_rate: float | None = None
    pattern_read_rate: float | None = None
    #: Over the cases whose model reported them.
    usage: Usage | None = None
    judge_mean: float | None = None
    judge_ge4_rate: float | None = None
    by_category: dict[str, dict[str, float | int | None]] = Field(default_factory=dict)
    targets: list[TargetResult] = Field(default_factory=list)
    all_targets_met: bool = False


@dataclass(frozen=True)
class Referee:
    """What the grader needs from the agents service (see :func:`make_referee`)."""

    validate_strict: Callable[[Any], tuple[Any, list[Any]]]
    config_required: Mapping[str, list[str]]
    trigger_kinds: frozenset[str]
    tool_required: Mapping[tuple[str, str], list[str]] = field(default_factory=dict)

    @property
    def known_kinds(self) -> frozenset[str]:
        """Every step kind of the catalogue."""
        return frozenset(self.config_required)


def make_referee(
    node_kinds: Mapping[str, Any],
    validate_strict: Callable[[Any], tuple[Any, list[Any]]],
    tools: Iterable[Mapping[str, Any]] = (),
    extra_tool_required: Mapping[tuple[str, str], list[str]] | None = None,
) -> Referee:
    """A referee from the service's ``NODE_KINDS``, ``validate_strict`` and a tool listing.

    ``tools`` are ``{source, name, inputSchema}`` rows (the native allowlist);
    ``extra_tool_required`` adds tools known only by their required arguments
    (the fixture's fake MCP tools).
    """
    required: dict[str, list[str]] = {}
    triggers: set[str] = set()
    for kind, cls in node_kinds.items():
        entry = cls.catalog_entry()
        required[kind] = [str(name) for name in (entry.get("configSchema") or {}).get("required") or []]
        if entry.get("isTrigger"):
            triggers.add(kind)
    tool_required: dict[tuple[str, str], list[str]] = {}
    for tool in tools:
        schema = tool.get("inputSchema") if isinstance(tool.get("inputSchema"), Mapping) else {}
        tool_required[(str(tool.get("source")), str(tool.get("name")))] = [str(a) for a in schema.get("required") or []]
    tool_required.update(extra_tool_required or {})
    return Referee(validate_strict, required, frozenset(triggers), tool_required)


# ---------------------------------------------------------------------------
# Checks
# ---------------------------------------------------------------------------
def is_empty(value: Any) -> bool:
    """Whether a config value counts as not filled in: missing, blank text, or an empty list/object."""
    if value is None:
        return True
    if isinstance(value, str):
        return not value.strip()
    if isinstance(value, (list, dict)):
        return not value
    return False


def _nodes(draft: Mapping[str, Any] | None) -> list[dict[str, Any]]:
    return [n for n in (draft or {}).get("nodes") or [] if isinstance(n, dict)]


def _edges(draft: Mapping[str, Any] | None) -> list[dict[str, Any]]:
    return [e for e in (draft or {}).get("edges") or [] if isinstance(e, dict)]


def strict_result(draft: Mapping[str, Any] | None, referee: Referee) -> tuple[bool, int, int]:
    """``(valid, errors, warnings)`` by the real strict validator; no draft is invalid."""
    if not draft:
        return False, 0, 0
    _spec, issues = referee.validate_strict(dict(draft))
    errors = sum(1 for issue in issues if getattr(issue, "severity", "error") == "error")
    return errors == 0, errors, len(issues) - errors


def missing_params(draft: Mapping[str, Any] | None, referee: Referee) -> list[str]:
    """``<step>.config.<field>`` / ``<step>.args.<arg>`` for every required value left empty."""
    missing: list[str] = []
    for node in _nodes(draft):
        node_id, kind = str(node.get("id")), str(node.get("kind"))
        config = node.get("config") if isinstance(node.get("config"), dict) else {}
        for name in referee.config_required.get(kind, []):
            if is_empty(config.get(name)):
                missing.append(f"{node_id}.config.{name}")
        if kind != "tool" or not isinstance(config.get("tool"), dict):
            continue
        ref = config["tool"]
        if is_empty(ref.get("name")):
            missing.append(f"{node_id}.config.tool.name")
            continue
        args = config.get("args") if isinstance(config.get("args"), dict) else {}
        for arg in referee.tool_required.get((str(ref.get("source")), str(ref.get("name"))), []):
            if is_empty(args.get(arg)):
                missing.append(f"{node_id}.args.{arg}")
    return missing


def kind_problems(draft: Mapping[str, Any] | None, case: EvalCase) -> tuple[list[str], list[str]]:
    """``(missing, forbidden present)``: a missing alternative group reads ``a|b``."""
    present = {str(node.get("kind")) for node in _nodes(draft)}
    missing = []
    for entry in case.kinds.required:
        options = [entry] if isinstance(entry, str) else list(entry)
        if not present & set(options):
            missing.append("|".join(options))
    forbidden = sorted(present & set(case.kinds.forbidden))
    return missing, forbidden


def shape_problems(draft: Mapping[str, Any] | None, case: EvalCase, referee: Referee) -> list[str]:
    """What is wrong with the draft's shape, as short readable lines (empty = fine)."""
    nodes, edges = _nodes(draft), _edges(draft)
    problems: list[str] = []
    shape = case.shape
    if not shape.min_steps <= len(nodes) <= shape.max_steps:
        problems.append(f"{len(nodes)} steps, expected {shape.min_steps}-{shape.max_steps}")
    triggers = [str(node.get("kind")) for node in nodes if node.get("kind") in referee.trigger_kinds]
    if len(triggers) != 1:
        problems.append(f"{len(triggers)} triggers, expected 1")
    elif shape.trigger and triggers[0] not in shape.trigger:
        problems.append(f"trigger {triggers[0]}, expected {'|'.join(shape.trigger)}")
    branched = {str(edge.get("source")) for edge in edges if edge.get("branch")}
    for kind in shape.branches:
        if not any(node.get("kind") == kind and str(node.get("id")) in branched for node in nodes):
            problems.append(f"no wired {kind} branch")
    return [*problems, *_missing_calls(nodes, case)]


def _missing_calls(nodes: list[dict[str, Any]], case: EvalCase) -> list[str]:
    """The tool steps of ``case.calls`` that no step is."""
    configs = [config for node in nodes if node.get("kind") == "tool" and isinstance(config := node.get("config"), dict)]

    def made(call: CallExpectation) -> bool:
        return any(
            (config.get("tool") or {}).get("name") == call.tool
            and all(text in json.dumps((config.get("args") or {}).get(name), ensure_ascii=False) for name, text in call.args.items())
            for config in configs)

    return [f"no {call.tool} step with {call.args}" for call in case.calls if not made(call)]


def unasked_approvals(draft: Mapping[str, Any] | None, case: EvalCase) -> int:
    """Approval steps the user did not ask for: each stops every run until they answer."""
    asked_for = "approval" in case.kinds.required_kinds()
    return 0 if asked_for else sum(1 for node in _nodes(draft) if node.get("kind") == "approval")


def question_coverage(questions: Iterable[str], case: EvalCase) -> float | None:
    """Share of ``expect_questions`` groups that some asked question matches (``None``: none expected)."""
    if not case.expect_questions:
        return None
    text = " \n ".join(questions).lower()
    hit = sum(1 for group in case.expect_questions if any(word.lower() in text for word in group))
    return round(hit / len(case.expect_questions), 3)


def grade_case(case: EvalCase, transcript: Transcript, referee: Referee) -> CaseGrade:
    """Grade one transcript against its case."""
    draft = transcript.draft
    valid, errors, warnings = strict_result(draft, referee)
    missing = missing_params(draft, referee) if draft else ["(no draft)"]
    kinds_missing, kinds_forbidden = kind_problems(draft, case)
    shape = shape_problems(draft, case, referee) if draft else ["no draft"]
    asked = bool(transcript.ask_rounds)
    questions = [q for round_ in transcript.ask_rounds for q in round_]
    return CaseGrade(
        case_id=case.id,
        category=case.category,
        status=transcript.status,
        strict_valid=valid,
        error_count=errors,
        warning_count=warnings,
        required_complete=not missing,
        missing_params=missing,
        kinds_ok=bool(draft) and not kinds_missing and not kinds_forbidden,
        kinds_missing=kinds_missing,
        kinds_forbidden=kinds_forbidden,
        shape_ok=not shape,
        shape_problems=shape,
        asked=asked,
        must_ask=case.must_ask,
        may_ask=case.may_ask,
        asked_when_required=asked if case.must_ask else None,
        asked_needlessly=asked if not (case.must_ask or case.may_ask) else None,
        question_coverage=question_coverage(questions, case) if asked else (0.0 if case.expect_questions else None),
        tool_calls=transcript.tool_call_total,
        build_seconds=round(transcript.wall_seconds, 2),
        unasked_approvals=unasked_approvals(draft, case),
        pattern_read=any(name.startswith("patterns/") for name in transcript.skill_files),
        usage=transcript.usage,
    )


# ---------------------------------------------------------------------------
# The run
# ---------------------------------------------------------------------------
def _rate(flags: Iterable[bool | None]) -> float | None:
    values = [flag for flag in flags if flag is not None]
    return round(sum(1 for flag in values if flag) / len(values), 3) if values else None


def percentile(values: Iterable[float], share: float) -> float | None:
    """Nearest-rank percentile (``share`` in 0..1); ``None`` for no values."""
    ordered = sorted(values)
    if not ordered:
        return None
    rank = max(1, math.ceil(share * len(ordered)))
    return round(ordered[rank - 1], 2)


def _check(value: float | None, op: str, target: float) -> bool | None:
    if value is None:
        return None
    return value >= target if op == ">=" else value <= target


def aggregate(grades: list[CaseGrade]) -> RunSummary:
    """The run's metrics and how they compare with the plan's targets."""
    valid = [g for g in grades if g.strict_valid]
    judged = [g.judge_score for g in grades if g.judge_score is not None]
    used = [g.usage for g in grades if g.usage is not None]
    coverage = [g.question_coverage for g in grades if g.question_coverage is not None]
    summary = RunSummary(
        cases=len(grades),
        errors=sum(1 for g in grades if g.status in ("error", "timeout")),
        strict_valid_rate=_rate(g.strict_valid for g in grades),
        required_complete_rate=_rate(g.required_complete for g in valid),
        asked_when_required_rate=_rate(g.asked_when_required for g in grades),
        asked_needlessly_rate=_rate(g.asked_needlessly for g in grades),
        median_tool_calls=statistics.median([g.tool_calls for g in grades]) if grades else None,
        p95_build_seconds=percentile([g.build_seconds for g in grades], 0.95),
        kinds_ok_rate=_rate(g.kinds_ok for g in grades),
        shape_ok_rate=_rate(g.shape_ok for g in grades),
        mean_question_coverage=round(statistics.mean(coverage), 3) if coverage else None,
        unasked_approval_rate=_rate(g.unasked_approvals > 0 for g in grades),
        pattern_read_rate=_rate(g.pattern_read for g in grades),
        usage=Usage(input=sum(u.input for u in used), output=sum(u.output for u in used),
                    cached=sum(u.cached for u in used)) if used else None,
        judge_mean=round(statistics.mean(judged), 2) if judged else None,
        judge_ge4_rate=_rate(score >= 4 for score in judged),
    )
    for category in sorted({g.category for g in grades}):
        rows = [g for g in grades if g.category == category]
        summary.by_category[category] = {
            "cases": len(rows),
            "strict_valid_rate": _rate(g.strict_valid for g in rows),
            "kinds_ok_rate": _rate(g.kinds_ok for g in rows),
            "shape_ok_rate": _rate(g.shape_ok for g in rows),
            "median_tool_calls": statistics.median([g.tool_calls for g in rows]),
        }
    for metric, op, target, label in TARGETS:
        value = getattr(summary, metric)
        summary.targets.append(TargetResult(metric=metric, label=label, value=value, op=op, target=target,
                                            passed=_check(value, op, target)))
    summary.all_targets_met = all(t.passed is not False for t in summary.targets) and summary.cases > 0
    return summary


def _pct(value: float | None) -> str:
    return "n/a" if value is None else f"{value * 100:.0f} %"


def _fmt(metric: str, value: float | None) -> str:
    if value is None:
        return "n/a"
    return f"{value:.1f}" if metric.endswith("seconds") else _pct(value)


def _target_text(metric: str, op: str, target: float) -> str:
    sign = "≥" if op == ">=" else "≤"
    shown = f"{target:.0f} s" if metric.endswith("seconds") else f"{target * 100:.0f} %"
    return f"{sign} {shown}"


def _tokens(usage: Usage | None) -> str:
    """Input (of which cached) and output."""
    return "-" if usage is None else f"{usage.input:,} ({usage.cached:,}) / {usage.output:,}"


def _yes(flag: bool | None) -> str:
    return "-" if flag is None else ("yes" if flag else "**no**")


def render_markdown(summary: RunSummary, grades: list[CaseGrade], *, title: str = "Workflow builder eval") -> str:
    """The run as markdown: targets first, then informational metrics, then one row per case."""
    lines = [f"# {title}", "", "## Targets (plan 50 §3.8.7)", "",
             "| Metric | Value | Target | Met |", "| --- | --- | --- | --- |"]
    for t in summary.targets:
        lines.append(f"| {t.label} | {_fmt(t.metric, t.value)} | {_target_text(t.metric, t.op, t.target)} | {_yes(t.passed)} |")
    lines += [
        "",
        f"All targets met: **{'yes' if summary.all_targets_met else 'no'}** · cases {summary.cases} · "
        f"harness errors {summary.errors}",
        "",
        "## Other metrics",
        "",
        "| Metric | Value |",
        "| --- | --- |",
        f"| Median tool calls | {summary.median_tool_calls if summary.median_tool_calls is not None else 'n/a'} |",
        f"| Expected kinds present, none forbidden | {_pct(summary.kinds_ok_rate)} |",
        f"| Expected shape | {_pct(summary.shape_ok_rate)} |",
        f"| Expected questions covered (mean) | {_pct(summary.mean_question_coverage)} |",
        f"| Builds with an Approval step nobody asked for | {_pct(summary.unasked_approval_rate)} |",
        f"| Builds that read a pattern file of the `workflows` skill | {_pct(summary.pattern_read_rate)} |",
        f"| Tokens in all: input (cached) / output | {_tokens(summary.usage)} |",
        f"| LLM judge mean (1-5) | {summary.judge_mean if summary.judge_mean is not None else 'not run'} |",
        f"| LLM judge ≥ 4 | {_pct(summary.judge_ge4_rate)} |",
        "",
        "## By category",
        "",
        "| Category | Cases | Strict-valid | Kinds | Shape | Median calls |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for category, row in summary.by_category.items():
        lines.append(f"| {category} | {row['cases']} | {_pct(row['strict_valid_rate'])} | {_pct(row['kinds_ok_rate'])} "
                     f"| {_pct(row['shape_ok_rate'])} | {row['median_tool_calls']} |")
    lines += [
        "",
        "## Cases",
        "",
        "| Case | Category | Status | Valid | Complete | Kinds | Shape | Asked (must) | Calls | Seconds | Pattern | Tokens: input (cached) / output | Judge | Notes |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for g in grades:
        unasked = [f"{g.unasked_approvals} approval step(s) nobody asked for"] if g.unasked_approvals else []
        notes = "; ".join([*unasked, *g.missing_params[:3], *[f"missing {k}" for k in g.kinds_missing],
                           *[f"forbidden {k}" for k in g.kinds_forbidden], *g.shape_problems])[:200]
        asked = f"{'yes' if g.asked else 'no'} ({'must' if g.must_ask else 'may' if g.may_ask else 'no'})"
        lines.append(
            f"| {g.case_id} | {g.category} | {g.status} | {_yes(g.strict_valid)} | {_yes(g.required_complete)} "
            f"| {_yes(g.kinds_ok)} | {_yes(g.shape_ok)} | {asked} | {g.tool_calls} | {g.build_seconds:.1f} "
            f"| {'yes' if g.pattern_read else 'no'} | {_tokens(g.usage)} "
            f"| {g.judge_score if g.judge_score is not None else '-'} | {notes.replace('|', '/')} |"
        )
    return "\n".join(lines) + "\n"


__all__ = [
    "TARGETS",
    "CaseGrade",
    "Referee",
    "RunSummary",
    "Transcript",
    "Usage",
    "aggregate",
    "grade_case",
    "is_empty",
    "kind_problems",
    "make_referee",
    "missing_params",
    "percentile",
    "question_coverage",
    "render_markdown",
    "shape_problems",
    "strict_result",
    "unasked_approvals",
]
