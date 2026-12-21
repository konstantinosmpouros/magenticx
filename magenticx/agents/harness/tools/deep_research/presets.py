"""Deep Research's two modes and their budgets (plan 06 §3.5).

A research runs in one of two **modes**, chosen by the entry point the user
took — the ``/research`` or ``/deep-research`` command (the composer's
"Research" and "Deep research" rows) — and set on the run by the bridge,
never by the model. Each mode's budget is clamped to the platform maxima
(``settings.research``, ``RESEARCH_MAX_*``), so an operator can lower every
ceiling without a code change.

==========  =======  ==========  ==========  =============
mode        sources  tool calls  wall clock  output tokens
==========  =======  ==========  ==========  =============
research    25       60          8 min       60 k
deep        50       120         15 min      120 k
==========  =======  ==========  ==========  =============

How much of that budget a run uses is the model's judgement of what the user
asked (a brief answer uses far less); no code reads the user's text for it.
The model may finish under its mode's budget, never above it — nothing it
sends can change one.

``tool calls`` counts the gathering calls (web search and page reads) only:
the card tools and the report's file tools are the research's own
bookkeeping, bounded separately (:data:`MAX_TOTAL_CALLS_FACTOR`).
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, get_args

from core.settings import settings
from harness.middlewares.build_budget import BuildLimits

Mode = Literal["research", "deep"]

MODES: tuple[str, ...] = get_args(Mode)
DEFAULT_MODE: Mode = "research"

#: The command a run came from → its mode (the agent's own two commands).
MODE_BY_COMMAND: dict[str, Mode] = {"research": "research", "deep-research": "deep"}

#: Pauses on the user a research run may make: clarify 1 (optional) + plan 1 +
#: 2 plan revisions, plus one of head-room for a refused extra call (it still counts).
MAX_ASK_ROUNDS = 5
#: Every tool call of the run (card tools and file tools included) is capped at
#: this multiple of the gathering budget, plus :data:`TOTAL_CALLS_HEADROOM`:
#: a model looping on notes is stopped like one looping on searches.
MAX_TOTAL_CALLS_FACTOR = 2
TOTAL_CALLS_HEADROOM = 20


@dataclass(frozen=True)
class ModePreset:
    """One mode's budget before the platform clamp."""

    sources: int
    tool_calls: int
    seconds: float
    output_tokens: int


PRESETS: dict[str, ModePreset] = {
    "research": ModePreset(sources=25, tool_calls=60, seconds=480.0, output_tokens=60_000),
    "deep": ModePreset(sources=50, tool_calls=120, seconds=900.0, output_tokens=120_000),
}


@dataclass(frozen=True)
class ResearchBudget:
    """A run's budget: the shared :class:`BuildLimits` plus the source ceiling."""

    limits: BuildLimits
    max_sources: int


def mode_of_command(command: object) -> Mode:
    """The mode a run's command sets (``/deep-research`` → ``deep``); ``research`` for anything else."""
    return MODE_BY_COMMAND.get(command, DEFAULT_MODE) if isinstance(command, str) else DEFAULT_MODE


def research_budget(mode: str) -> ResearchBudget:
    """The budget of ``mode`` (unknown = research), clamped to the platform maxima.

    The hard stop comes 8 gathering calls or a quarter of the time after the
    soft limit, so the writer can always finish the report.
    """
    preset = PRESETS.get(mode, PRESETS[DEFAULT_MODE])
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
    "DEFAULT_MODE",
    "MAX_ASK_ROUNDS",
    "MAX_TOTAL_CALLS_FACTOR",
    "MODES",
    "MODE_BY_COMMAND",
    "PRESETS",
    "TOTAL_CALLS_HEADROOM",
    "Mode",
    "ModePreset",
    "ResearchBudget",
    "mode_of_command",
    "research_budget",
]
