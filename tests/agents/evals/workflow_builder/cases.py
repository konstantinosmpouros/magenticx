"""The eval's cases and the owner they run as: models and loaders (no service imports).

A case is one ``/workflow`` request with what a good build looks like:

* ``request`` (may be empty: "From this chat", the request is in
  ``chat_context``) and the earlier turns of the chat;
* ``answers``: scripted replies to the agent's ``ask_user`` questions. A
  question takes the first unused answer whose ``match`` keywords it contains;
  failing that, the first unused answer without keywords (question order); else
  ``default_answer``; with none of those it is left unanswered;
* ``must_ask`` (the request is missing something only the user knows) and
  ``may_ask`` (asking is reasonable, never counted as needless);
* ``expect_questions``: keyword groups, each matched by any one of its words in
  any asked question (reported, not a target);
* ``kinds``: ``required`` (each entry a kind, or a list of kinds of which one
  must appear) and ``forbidden``;
* ``calls``: the tools it must call as steps, with the fixed arguments that matter
  (who a mail goes to); what is missing counts as a wrong shape;
* ``shape``: step count bounds (every node, trigger and end included), the
  trigger kind(s), and the branching kinds whose branch edges must be wired.

The owner (``fixtures/owner.yaml``) is the same for every case: the agents an
``agent`` step may run and the MCP tools a ``tool`` step may call (a fixed, fake
catalogue: nothing is ever opened or called).
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

EVAL_DIR = Path(__file__).resolve().parent
CASES_DIR = EVAL_DIR / "cases"
OWNER_FIXTURE = EVAL_DIR / "fixtures" / "owner.yaml"

#: Every category the set must cover (plan 50 §3.8.7).
CATEGORIES: tuple[str, ...] = (
    "schedule",
    "fetch_llm_tool",
    "router",
    "loop",
    "approval",
    "agent_step",
    "mcp_tool",
    "must_ask",
)
#: The size of the set.
EXPECTED_CASE_COUNT = 41

Category = Literal[
    "schedule", "fetch_llm_tool", "router", "loop", "approval", "agent_step", "mcp_tool", "must_ask",
]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class ChatTurn(_Strict):
    """One earlier turn of the conversation the request was made in."""

    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=4000)


class ScriptedAnswer(_Strict):
    """The user's reply to a question that mentions one of ``match`` (or, without keywords, by order)."""

    match: list[str] = Field(default_factory=list)
    answer: str = Field(min_length=1, max_length=1000)


class KindExpectation(_Strict):
    """Kinds the draft must contain (an entry may be a list of alternatives) and must not."""

    required: list[str | list[str]] = Field(default_factory=list)
    forbidden: list[str] = Field(default_factory=list)

    def required_kinds(self) -> set[str]:
        """Every kind named in ``required`` (alternatives included)."""
        names: set[str] = set()
        for entry in self.required:
            names.update([entry] if isinstance(entry, str) else entry)
        return names


class ShapeExpectation(_Strict):
    """Step count bounds, trigger kind(s) and the branching kinds that must be wired."""

    min_steps: int = Field(ge=1, le=50)
    max_steps: int = Field(ge=1, le=50)
    trigger: list[str] = Field(default_factory=list)
    branches: list[str] = Field(default_factory=list)

    @field_validator("trigger", mode="before")
    @classmethod
    def _one_or_many(cls, value: Any) -> Any:
        return [value] if isinstance(value, str) else value

    @model_validator(mode="after")
    def _ordered(self) -> ShapeExpectation:
        if self.min_steps > self.max_steps:
            raise ValueError("min_steps is larger than max_steps")
        return self


class CallExpectation(_Strict):
    """A ``tool`` step the draft must have: the tool, and a fixed text that each named argument contains."""

    tool: str
    args: dict[str, str] = Field(default_factory=dict)


class EvalCase(_Strict):
    """One request and what a good build of it looks like (see the module docstring)."""

    id: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{2,63}$")
    category: Category
    request: str = Field(default="", max_length=4000)
    chat_context: list[ChatTurn] = Field(default_factory=list)
    answers: list[ScriptedAnswer] = Field(default_factory=list)
    default_answer: str | None = None
    must_ask: bool = False
    may_ask: bool = False
    expect_questions: list[list[str]] = Field(default_factory=list)
    kinds: KindExpectation
    shape: ShapeExpectation
    calls: list[CallExpectation] = Field(default_factory=list)
    notes: str = ""

    @model_validator(mode="after")
    def _consistent(self) -> EvalCase:
        if not self.request.strip() and not self.chat_context:
            raise ValueError(f"{self.id}: an empty request needs a chat_context")
        if self.must_ask and not (self.answers or self.default_answer):
            raise ValueError(f"{self.id}: a must_ask case needs scripted answers")
        if self.must_ask and not self.expect_questions:
            raise ValueError(f"{self.id}: a must_ask case needs expect_questions")
        overlap = self.kinds.required_kinds() & set(self.kinds.forbidden)
        if overlap:
            raise ValueError(f"{self.id}: kinds both required and forbidden: {sorted(overlap)}")
        return self


class OwnerAgentFixture(_Strict):
    """An agent the eval owner has (``workflow_options``)."""

    id: str
    name: str
    description: str = ""
    kind: str = "custom"
    current: bool = False
    connectors: list[str] = Field(default_factory=list)


class McpToolFixture(_Strict):
    """A fake MCP tool of the eval owner (listed by ``workflow_options``, never called)."""

    name: str = Field(pattern=r"^[a-z][a-z0-9_]{2,63}$")
    server: str
    description: str
    #: A tool that asks in every mode in a chat (a reviewed connector's send or delete).
    always_asks: bool = False
    input_schema: dict[str, Any] = Field(default_factory=lambda: {"type": "object", "properties": {}})

    @property
    def full_name(self) -> str:
        """What a workflow keeps: the connector, two underscores and the server's own name."""
        return f"{re.sub(r'[^A-Za-z0-9_]', '_', self.server)}__{self.name}"


class OwnerFixture(_Strict):
    """Who the eval builds as: their agents, extra models and MCP tools."""

    agents: list[OwnerAgentFixture]
    models: list[str] = Field(default_factory=list)
    mcp_tools: list[McpToolFixture]

    def tool_required_args(self) -> dict[tuple[str, str], list[str]]:
        """``(source, name)`` → the tool's required arguments, for the completeness check."""
        return {
            ("mcp", tool.full_name): [str(arg) for arg in tool.input_schema.get("required") or []]
            for tool in self.mcp_tools
        }


def load_cases(directory: Path = CASES_DIR) -> list[EvalCase]:
    """Every case of every ``*.yaml`` in ``directory`` (a file holds ``cases: [...]``), in file order."""
    cases: list[EvalCase] = []
    for path in sorted(directory.glob("*.yaml")):
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        for raw in data.get("cases") or []:
            cases.append(EvalCase.model_validate(raw))
    return cases


def load_owner(path: Path = OWNER_FIXTURE) -> OwnerFixture:
    """The eval owner's fixture."""
    return OwnerFixture.model_validate(yaml.safe_load(path.read_text(encoding="utf-8")))


def select_cases(cases: list[EvalCase], ids: list[str] | None = None,
                 categories: list[str] | None = None) -> list[EvalCase]:
    """The cases named by id and/or category (all when neither is given). Unknown ids raise."""
    known = {case.id for case in cases}
    missing = sorted(set(ids or []) - known)
    if missing:
        raise ValueError(f"Unknown case id(s): {', '.join(missing)}")
    return [
        case for case in cases
        if (not ids or case.id in ids) and (not categories or case.category in categories)
    ]


def answer_for(question: str, case: EvalCase, used: set[int]) -> str | None:
    """The scripted reply to one question (see the module docstring); marks the answer used."""
    text = question.lower()
    for index, scripted in enumerate(case.answers):
        if index not in used and scripted.match and any(word.lower() in text for word in scripted.match):
            used.add(index)
            return scripted.answer
    for index, scripted in enumerate(case.answers):
        if index not in used and not scripted.match:
            used.add(index)
            return scripted.answer
    return case.default_answer


__all__ = [
    "CASES_DIR",
    "CATEGORIES",
    "EXPECTED_CASE_COUNT",
    "EvalCase",
    "OwnerFixture",
    "answer_for",
    "load_cases",
    "load_owner",
    "select_cases",
]
