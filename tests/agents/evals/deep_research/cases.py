"""The Deep Research eval's cases (``cases.yaml``) and how the driver answers the agent's questions.

A case is one ``/research`` turn: the question, the depth and report format the
driver picks on the session's fixed questions, scripted answers to the agent's
own clarifying questions, and what the report must contain (``must_cover``:
groups of words, at least one word of each group) and whether a primary source
is expected among the citations. Loading is strict (unknown keys, a duplicate
id, an unknown depth or format are errors), so a typo never silently weakens
the eval.
"""
from __future__ import annotations

from pathlib import Path
from typing import Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field

HERE = Path(__file__).resolve().parent
CASES_FILE = HERE / "cases.yaml"
#: The eval is 20 questions; a test pins it so a case is never dropped by accident.
EXPECTED_CASE_COUNT = 20

Depth = Literal["quick", "standard", "deep"]
Template = Literal["executive_summary", "annotated_bibliography", "comparison_matrix", "decision_memo"]

#: The ``##`` headings each report format asks for (``deep_agents/deep_research/templates``).
TEMPLATE_HEADINGS: dict[str, tuple[str, ...]] = {
    "executive_summary": ("Key findings", "Open questions"),
    "annotated_bibliography": ("Sources", "Gaps and disagreements", "Open questions"),
    "comparison_matrix": ("Comparison", "Notes per option", "Open questions"),
    "decision_memo": ("Context", "Options", "Risks", "Open questions"),
}


class ScriptedAnswer(BaseModel):
    """One reply to the agent's own clarifying questions: used once, for the first question it matches."""

    model_config = ConfigDict(extra="forbid")

    match: list[str] = Field(default_factory=list)
    answer: str = Field(min_length=1, max_length=500)


class EvalCase(BaseModel):
    """One research question and what a good report on it contains."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^[a-z0-9-]{3,60}$")
    question: str = Field(min_length=5, max_length=500)
    depth: Depth
    template: Template
    answers: list[ScriptedAnswer] = Field(default_factory=list)
    default_answer: str = "Use your best judgement."
    must_cover: list[list[str]] = Field(default_factory=list)
    primary_expected: bool = False


def load_cases(path: Path = CASES_FILE) -> list[EvalCase]:
    """Every case in ``cases.yaml``, validated; ``ValueError`` on a duplicate id."""
    raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    cases = [EvalCase.model_validate(item) for item in raw.get("cases") or []]
    ids = [case.id for case in cases]
    if len(ids) != len(set(ids)):
        raise ValueError("cases.yaml has a duplicate case id")
    return cases


def select_cases(cases: list[EvalCase], ids: list[str] | None, depths: list[str] | None) -> list[EvalCase]:
    """The cases named by id and/or depth (``None`` = no filter); ``ValueError`` on an unknown id."""
    if ids:
        unknown = sorted(set(ids) - {case.id for case in cases})
        if unknown:
            raise ValueError(f"unknown case id(s): {', '.join(unknown)}")
        cases = [case for case in cases if case.id in ids]
    if depths:
        cases = [case for case in cases if case.depth in depths]
    return cases


def answer_for(question: str, case: EvalCase, used: set[int]) -> str:
    """The scripted reply to one of the agent's own questions; marks the answer used."""
    text = question.lower()
    for index, scripted in enumerate(case.answers):
        if index not in used and any(word.lower() in text for word in scripted.match):
            used.add(index)
            return scripted.answer
    return case.default_answer


__all__ = [
    "CASES_FILE",
    "EXPECTED_CASE_COUNT",
    "TEMPLATE_HEADINGS",
    "EvalCase",
    "ScriptedAnswer",
    "answer_for",
    "load_cases",
    "select_cases",
]
