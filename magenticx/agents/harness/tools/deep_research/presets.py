"""Deep Research's depth presets and report templates (plan 06 §3.5).

The **session** sets a run's budget from the depth the user picked in the
clarifying round — never the model. Each preset is clamped to the platform
maxima (``settings.research``, ``RESEARCH_MAX_*``), so an operator can lower
every ceiling without a code change.

================  =======  ==========  ==========  =============
preset            sources  tool calls  wall clock  output tokens
================  =======  ==========  ==========  =============
quick             10       25          3 min       30 k
standard          25       60          8 min       60 k
deep              50       120         15 min      120 k
================  =======  ==========  ==========  =============

``tool calls`` counts the gathering calls (web search and page reads) only:
the card tools and the report's file tools are the research's own
bookkeeping, bounded separately (:data:`MAX_TOTAL_CALLS_FACTOR`).
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, get_args

from core.settings import settings
from harness.middlewares.build_budget import BuildLimits

Depth = Literal["quick", "standard", "deep"]
Template = Literal["executive_summary", "annotated_bibliography", "comparison_matrix", "decision_memo"]

DEPTHS: tuple[str, ...] = get_args(Depth)
TEMPLATES: tuple[str, ...] = get_args(Template)

DEFAULT_DEPTH: Depth = "standard"
DEFAULT_TEMPLATE: Template = "executive_summary"

#: Pauses on the user a research run may make: clarify 1 + plan 1 + 2 plan
#: revisions, plus one of head-room for a refused extra call (it still counts).
MAX_ASK_ROUNDS = 5
#: Every tool call of the run (card tools and file tools included) is capped at
#: this multiple of the gathering budget, plus :data:`TOTAL_CALLS_HEADROOM`:
#: a model looping on notes is stopped like one looping on searches.
MAX_TOTAL_CALLS_FACTOR = 2
TOTAL_CALLS_HEADROOM = 20


@dataclass(frozen=True)
class DepthPreset:
    """One depth's budget before the platform clamp."""

    sources: int
    tool_calls: int
    seconds: float
    output_tokens: int


PRESETS: dict[str, DepthPreset] = {
    "quick": DepthPreset(sources=10, tool_calls=25, seconds=180.0, output_tokens=30_000),
    "standard": DepthPreset(sources=25, tool_calls=60, seconds=480.0, output_tokens=60_000),
    "deep": DepthPreset(sources=50, tool_calls=120, seconds=900.0, output_tokens=120_000),
}


@dataclass(frozen=True)
class ResearchBudget:
    """A run's budget: the shared :class:`BuildLimits` plus the source ceiling."""

    limits: BuildLimits
    max_sources: int


def normalise_depth(value: object, fallback: str = DEFAULT_DEPTH) -> str:
    """``value`` when it is a known depth, else ``fallback`` (itself checked)."""
    if isinstance(value, str) and value in PRESETS:
        return value
    return fallback if fallback in PRESETS else DEFAULT_DEPTH


def normalise_template(value: object, fallback: str = DEFAULT_TEMPLATE) -> str:
    """``value`` when it is a known template, else ``fallback`` (itself checked)."""
    if isinstance(value, str) and value in TEMPLATES:
        return value
    return fallback if fallback in TEMPLATES else DEFAULT_TEMPLATE


def research_budget(depth: str) -> ResearchBudget:
    """The budget of ``depth`` (unknown = standard), clamped to the platform maxima.

    The hard stop comes 8 gathering calls or a quarter of the time after the
    soft limit, so the writer can always finish the report.
    """
    preset = PRESETS[normalise_depth(depth)]
    ceiling = settings.research
    return ResearchBudget(
        limits=BuildLimits(
            max_tool_calls=max(1, min(preset.tool_calls, ceiling.max_tool_calls)),
            max_ask_rounds=MAX_ASK_ROUNDS,
            max_seconds=max(30.0, min(preset.seconds, float(ceiling.max_seconds))),
            max_output_tokens=max(1_000, min(preset.output_tokens, ceiling.max_output_tokens)),
            hard_extra_calls=8,
            hard_time_factor=1.25,
        ),
        max_sources=max(1, min(preset.sources, ceiling.max_sources)),
    )


__all__ = [
    "DEFAULT_DEPTH",
    "DEFAULT_TEMPLATE",
    "DEPTHS",
    "MAX_ASK_ROUNDS",
    "MAX_TOTAL_CALLS_FACTOR",
    "PRESETS",
    "TEMPLATES",
    "TOTAL_CALLS_HEADROOM",
    "Depth",
    "DepthPreset",
    "ResearchBudget",
    "Template",
    "normalise_depth",
    "normalise_template",
    "research_budget",
]
