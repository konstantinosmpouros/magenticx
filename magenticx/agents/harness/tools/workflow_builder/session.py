"""One Workflow-builder build: its owner, its draft, its budget and its card (plan 50 R10).

A build is one answer of the Workflow builder agent (``build_id`` = the run
id). Everything the build's tools need is here, bound from the **run
context** — never from the model: the owner (``user_id``), the conversation
the draft belongs to, the draft a follow-up patches (``command_target``, set by
the bridge from the answer the user replied to, or — on a bare ``/workflow`` —
from the newest builder answer of the conversation), and the owner's agents and
models (``owner_catalog``, sent by the bridge, which owns them).

Which row a build may change — its **target**, adopted once on first use, and
checked again before every write (:meth:`WorkflowBuildSession.may_change`):

==============================  ==============================================
a workflow this builder made    the owner's agent draft made in this
in this conversation            conversation, **saved or not**, by a reply or a
                                bare ``/workflow``: it is the builder's own work
a workflow the user allowed     any other workflow of the owner's the builder
in this conversation            may see (:func:`visible_to_builder`), once the
                                user approved ``workflow_open`` for **that
                                workflow, in this conversation**
                                (:mod:`harness.tools.workflow_builder.grants`:
                                in memory, never stored)
==============================  ==============================================

Anything else is refused and the build starts a new draft; a refused target
the builder may see is remembered (:attr:`WorkflowBuildSession.refused_target`)
so ``draft_get`` can point at ``workflow_open`` instead of silently starting
over.

The session also *is* the card: every stage change and log line is written as
a ``WORKFLOW_BUILD`` event, and the outcome as ``WORKFLOW_DRAFT``
(:mod:`harness.agui.cards`). The run's legs (a pause on ``ask_user`` or on ``workflow_open``'s
approval, and its ``/resume``) share one session, kept in a bounded in-process map by run id.

The draft row is created on the first patch: ``origin='agent'``,
``status='draft'``, ``source_conversation_id`` = this conversation — hidden
from the list until the user saves it, swept after 30 days if they never do.

How a build without a draft ends, on the card:

==========================  ===============================================
the builder answered in      ``done`` with no ``WORKFLOW_DRAFT``: "answered in
chat (after asking)          chat", never a failure
a tool raised, or the        ``failed``: "No workflow was built."
store was down
a hard limit                 ``failed``: "reached its limit"
==========================  ===============================================

A **follow-up** (a target draft) that changes nothing — it only read the
draft, chatted or asked — writes no card events at all: its answer is text
only and the earlier card stays as it was. Its card events start with its
first successful write (``changed``).

A first answer with nothing built and nothing asked is not allowed to end
the build: the budget middleware turns it into :meth:`opening_questions`
(see ``harness.middlewares.build_budget``).
"""
from __future__ import annotations

import asyncio
import json
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import Any, Mapping

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from core.logging import get_logger
from harness.agui.cards import write_card_event
from harness.agui.events import (
    MAX_CARD_ASSUMPTION_CHARS,
    MAX_CARD_ASSUMPTIONS,
    MAX_CARD_ISSUES,
    WORKFLOW_BUILD_EVENT_TYPE,
    WORKFLOW_DRAFT_EVENT_TYPE,
)
from harness.middlewares.build_budget import BudgetedBuild, BuildLimits
from harness.tools.workflow_builder.grants import GRANTS
from harness.workflows.nodes import NODE_KINDS
from harness.workflows.spec import normalize_spec
from harness.workflows.store import UNTITLED, WorkflowStore
from harness.workflows.strict import has_errors, validate_strict
from harness.workflows.validator import ValidationIssue

logger = get_logger(__name__)

#: The build's budget (plan 50 R10): 60 tool calls, 2 ask rounds, 4 minutes, 40k output tokens.
WORKFLOW_BUILD_LIMITS = BuildLimits(max_tool_calls=60, max_ask_rounds=2, max_seconds=240.0, max_output_tokens=40_000)
#: Strict validations that found errors before ``draft_finish`` may give up on them.
MAX_FIX_ROUNDS = 6
#: Builds kept in memory (a run's legs share one; a restart loses only the counters).
MAX_SESSIONS = 256

FINISH_TOOL_NAME = "draft_finish"
#: The one gated builder tool: make a saved workflow the build's target (the user approves it,
#: once per workflow in a conversation: ``grants.py``).
OPEN_TOOL_NAME = "workflow_open"

#: A new draft: valid JSON, nothing in it yet.
EMPTY_DRAFT: dict[str, Any] = {
    "version": 1, "name": UNTITLED, "description": "", "inputs": [], "nodes": [], "edges": [],
    "notes": [], "layout": {"direction": "LR"},
}

#: How each trigger kind reads as an answer to "How should it start?" (only available kinds are offered).
_TRIGGER_ANSWERS = {
    "trigger.manual": "When I start it by hand",
    "trigger.schedule": "On a schedule",
    "trigger.workflow": "After another workflow finishes",
    "trigger.webhook": "When a webhook is called",
}

#: The questions a build asks when the request does not say what to build (≤ ask_user's 3).
OPENING_QUESTIONS: tuple[dict[str, Any], ...] = (
    {"question": "What should the workflow do, and with what data or sources?", "options": []},
    {"question": "How should it start?", "options": []},  # filled from the available triggers
    {"question": "Where should the result go?", "options": [
        "Keep it as the run's result", "Send or post it with one of my tools", "Hand it to one of my agents",
    ]},
)

#: The card's line for a build that ended in a chat answer, with no draft.
ANSWERED_TEXT = "No workflow built yet · answered in chat."

_PROGRESS = {"asking": 0.1, "planning": 0.15, "building": 0.3, "checking": 0.8, "done": 1.0, "failed": 1.0}


class OwnerAgent(BaseModel):
    """One agent a workflow step may run (the bridge's id; non-hidden platform agents + the owner's own)."""

    model_config = ConfigDict(extra="ignore")

    id: str = Field(min_length=1, max_length=128)
    name: str = Field(default="", max_length=200)
    description: str = Field(default="", max_length=2000)
    kind: str = Field(default="", max_length=32)


class OwnerModel(BaseModel):
    """One model an ``llm`` step may name (the owner's picker), and whether it is their default."""

    model_config = ConfigDict(extra="ignore")

    spec: str = Field(min_length=1, max_length=128)
    name: str = Field(default="", max_length=200)
    provider: str = Field(default="", max_length=64)
    default: bool = False


class OwnerCatalog(BaseModel):
    """What the bridge knows about the owner and the builder may offer (context ``owner_catalog``)."""

    model_config = ConfigDict(extra="ignore")

    agents: list[OwnerAgent] = Field(default_factory=list, max_length=100)
    models: list[OwnerModel] = Field(default_factory=list, max_length=100)

    @property
    def default_model(self) -> str | None:
        """The owner's default model, which an ``llm`` step with none of its own is given."""
        return next((model.spec for model in self.models if model.default), None)

    @classmethod
    def from_context(cls, raw: Any) -> "OwnerCatalog":
        """Parse the context value; anything malformed is an empty catalogue (fail closed)."""
        if not isinstance(raw, Mapping):
            return cls()
        try:
            return cls.model_validate(raw)
        except ValidationError:
            logger.warning("workflow_build_catalog_refused", "The owner catalogue in the run context was malformed")
            return cls()


def issue_dicts(issues: list[ValidationIssue], limit: int = MAX_CARD_ISSUES) -> list[dict[str, Any]]:
    """Issues as the builder's issues pill reads them, errors first, bounded."""
    ordered = sorted(issues, key=lambda issue: issue.severity != "error")
    return [
        {**issue.as_dict(), "message": issue.message[:500], "path": issue.path[:300]}
        for issue in ordered[:limit]
    ]


def visible_to_builder(row: Mapping[str, Any], conversation_id: str) -> bool:
    """Whether the builder of ``conversation_id`` may list, read or open ``row`` (already the owner's).

    Every workflow of the owner's but another conversation's unsaved agent
    draft, which stays that conversation's build until the user saves it.
    """
    return not (
        row.get("origin") == "agent" and row.get("status") == "draft"
        and row.get("source_conversation_id") != conversation_id
    )


def graph_of(draft: Mapping[str, Any]) -> dict[str, Any]:
    """The card's mini graph: step ids, kinds and labels, and the connections — never configs."""
    nodes = [
        {"id": str(node.get("id"))[:64], "kind": str(node.get("kind"))[:64], "label": str(node.get("label") or "")[:120]}
        for node in draft.get("nodes") or [] if isinstance(node, dict)
    ][:50]
    edges = [
        {"source": str(edge.get("source"))[:64], "target": str(edge.get("target"))[:64],
         **({"branch": str(edge["branch"])[:32]} if edge.get("branch") else {})}
        for edge in draft.get("edges") or [] if isinstance(edge, dict)
    ][:200]
    return {"nodes": nodes, "edges": edges}


@dataclass
class WorkflowBuildSession(BudgetedBuild):
    """One build of one draft (see the module docstring)."""

    run_id: str = ""
    owner_user_id: str = ""
    conversation_id: str = ""
    #: The draft a follow-up patches (from the bridge), checked before use.
    target_workflow_id: str | None = None
    #: A target that was refused but the builder may see (id, name, status): ``draft_get`` names it.
    refused_target: dict[str, Any] | None = None
    #: The build's row is one the user saved (``status='active'``): the card says it is
    #: their workflow, changed but not published.
    existing: bool = False
    catalog: OwnerCatalog = field(default_factory=OwnerCatalog)
    store: WorkflowStore | None = None
    workflow_id: str | None = None
    stage: str = "planning"
    fix_rounds: int = 0
    assumptions: list[str] = field(default_factory=list)
    outcome: str | None = None
    #: Whether this run has ``ask_user`` (an interactive run): only then must a build ask first.
    can_ask: bool = False
    #: The owner's MCP tools as listed for ``workflow_tools`` (captured, never bound).
    mcp_tools: list[dict[str, Any]] = field(default_factory=list)
    #: The build's tools, built once per session (``workflow_builder_tool``).
    bound_tools: dict[str, Any] = field(default_factory=dict)
    #: This build wrote the draft (a successful ``draft_patch``): a follow-up shows a card only then.
    changed: bool = False
    #: Workflows the user allowed this build to change (it opened them after approval).
    approved: set[str] = field(default_factory=set)
    #: The build looked at the user's workflows (``workflow_list`` / ``workflow_read``): the request
    #: is about what they have, not a vague "build something", so its answer is not replaced by
    #: the opening questions.
    browsed: bool = False
    _last_graph: str | None = None
    _target_checked: bool = False
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    terminal_tools: frozenset[str] = frozenset({FINISH_TOOL_NAME})
    approval_tools: frozenset[str] = frozenset({OPEN_TOOL_NAME})

    @property
    def build_id(self) -> str:
        return self.run_id

    # -- the draft -----------------------------------------------------------
    async def current(self) -> dict[str, Any] | None:
        """The build's row, or ``None`` before it has one.

        A follow-up's target is adopted once, on first use, by the rules in the
        module docstring; otherwise the build starts a new draft.
        """
        if self.store is None:
            return None
        if self.workflow_id is None and self.target_workflow_id and not self._target_checked:
            self._target_checked = True
            row = await self.store.get(self.owner_user_id, self.target_workflow_id)
            if row is not None and self._adoptable(row):
                self.workflow_id = row["id"]
                self.existing = row["status"] == "active"
                return row
            if row is not None and visible_to_builder(row, self.conversation_id):
                self.refused_target = {"workflowId": row["id"], "name": row["name"], "status": row["status"]}
            logger.info("workflow_build_target_refused", "A follow-up's target is not one it may change by itself",
                        build_id=self.build_id, visible=self.refused_target is not None)
            return None
        if self.workflow_id is None:
            return None
        row = await self.store.get(self.owner_user_id, self.workflow_id)
        if row is not None:
            self.existing = row["status"] == "active"
        return row

    def made_here(self, row: Mapping[str, Any]) -> bool:
        """Whether this builder made ``row`` in this conversation (saved since or not): its own work."""
        return row.get("origin") == "agent" and row.get("source_conversation_id") == self.conversation_id

    def is_granted(self, workflow_id: object) -> bool:
        """Whether the user allowed the builder to change this workflow in this conversation
        (this build's own approval, or an earlier one of the conversation)."""
        if not isinstance(workflow_id, str) or not workflow_id:
            return False
        return workflow_id in self.approved or GRANTS.granted(self.owner_user_id, self.conversation_id, workflow_id)

    def may_change(self, row: Mapping[str, Any]) -> bool:
        """Whether the build may write ``row``: the builder's own work here, or a workflow the
        user allowed in this conversation. Checked on every write, whatever set the target."""
        return self.made_here(row) or self.is_granted(str(row.get("id")))

    def _adoptable(self, row: Mapping[str, Any]) -> bool:
        """A target the build may change without asking now: its own work in this conversation,
        or a workflow the user already allowed in it."""
        return self.may_change(row)

    def open_existing(self, row: Mapping[str, Any]) -> None:
        """Make ``row`` the build's target and remember the user's yes for it, in this
        conversation only. Called only by ``workflow_open``, which is reached after the user
        approved that call (its gate), or after an earlier approval of this very workflow in
        this conversation, and checked the row is the owner's."""
        workflow_id = str(row["id"])
        self.approved.add(workflow_id)
        GRANTS.grant(self.owner_user_id, self.conversation_id, workflow_id)
        self.workflow_id = workflow_id
        self._target_checked = True
        self.refused_target = None
        self.existing = row["status"] == "active"

    def start_new(self) -> None:
        """Leave the conversation's earlier draft alone: the next patch creates a new one."""
        self.workflow_id = None
        self._target_checked = True
        self.refused_target = None
        self.existing = False

    @staticmethod
    def draft_of(row: Mapping[str, Any] | None) -> dict[str, Any]:
        """A row's draft in today's shape (a fresh copy of the empty draft without a row)."""
        if row is None:
            return json.loads(json.dumps(EMPTY_DRAFT))
        draft = normalize_spec(row["draft"])
        return draft if isinstance(draft, dict) else json.loads(json.dumps(EMPTY_DRAFT))

    # -- the card ------------------------------------------------------------
    def progress(self) -> float:
        base = _PROGRESS.get(self.stage, 0.0)
        if self.stage == "building":
            share = min(1.0, self.tool_calls / max(1, self.limits.max_tool_calls // 2))
            base = 0.3 + 0.45 * share
        return round(min(1.0, base), 3)

    @property
    def quiet(self) -> bool:
        """A follow-up that has not changed the draft (yet): no card events."""
        return self.target_workflow_id is not None and not self.changed

    def emit_build(self, stage: str, text: str | None = None, *, draft: Mapping[str, Any] | None = None) -> None:
        """A ``WORKFLOW_BUILD`` event: the stage, one log line, and the graph when it changed."""
        self.stage = stage
        if self.quiet:
            return
        value: dict[str, Any] = {
            "buildId": self.build_id, "workflowId": self.workflow_id, "stage": stage, "progress": self.progress(),
        }
        if self.existing:
            value["existing"] = True
        if text:
            value["log"] = {"ts": int(time.time() * 1000), "text": " ".join(text.split())[:300]}
        if draft is not None:
            graph = graph_of(draft)
            key = json.dumps(graph, sort_keys=True)
            if key != self._last_graph:
                self._last_graph = key
                value["graph"] = graph
        write_card_event(self.writer, WORKFLOW_BUILD_EVENT_TYPE, value)

    def emit_draft(self, row_draft: Mapping[str, Any], issues: list[ValidationIssue], status: str, summary: str) -> None:
        """The ``WORKFLOW_DRAFT`` event: the outcome the card's tile opens."""
        if self.workflow_id is None or self.quiet:
            return
        name = row_draft.get("name") if isinstance(row_draft.get("name"), str) else UNTITLED
        write_card_event(self.writer, WORKFLOW_DRAFT_EVENT_TYPE, {
            "buildId": self.build_id,
            "workflowId": self.workflow_id,
            "name": (name or UNTITLED)[:120],
            "steps": len([n for n in row_draft.get("nodes") or [] if isinstance(n, dict)]),
            "issues": issue_dicts(issues),
            "assumptions": [a[:MAX_CARD_ASSUMPTION_CHARS] for a in self.assumptions[:MAX_CARD_ASSUMPTIONS]],
            "summary": summary[:2000],
            "status": status,
            **({"existing": True} if self.existing else {}),
        })

    def add_assumptions(self, items: list[str]) -> None:
        """Keep the build's stated assumptions (bounded, blanks dropped)."""
        for item in items:
            text = " ".join(str(item).split())[:MAX_CARD_ASSUMPTION_CHARS]
            if text and text not in self.assumptions and len(self.assumptions) < MAX_CARD_ASSUMPTIONS:
                self.assumptions.append(text)

    async def close(self, status: str, summary: str) -> tuple[str, list[ValidationIssue]]:
        """Finish the build with ``status`` (``done`` is downgraded when errors remain)."""
        row = await self.current()
        draft = self.draft_of(row)
        _, issues = validate_strict(draft)
        if status == "done" and has_errors(issues):
            status = "finished_with_issues"
        self.outcome = status
        self.finished = True
        if row is None:
            self.emit_build("failed", "No workflow was built.")
            return "failed", issues
        self.emit_draft(draft, issues, status, summary)
        self.emit_build("done", "Draft ready." if status == "done" else "Draft saved with open issues.", draft=draft)
        logger.info("workflow_build_finished", "Workflow build finished", build_id=self.build_id,
                    workflow_id=self.workflow_id, status=status, tool_calls=self.tool_calls,
                    fix_rounds=self.fix_rounds, issue_count=len(issues), seconds=round(self.elapsed(), 1))
        return status, issues

    # -- BudgetedBuild ---------------------------------------------------------
    async def on_ask(self) -> None:
        self.emit_build("asking", "Asking you a few questions.")

    async def on_answered(self) -> None:
        self.emit_build("planning", "Got your answers.")

    def must_ask_first(self) -> bool:
        """A new build (no draft, no follow-up target, nothing looked up about the user's
        workflows) that can ask must ask before ending."""
        return self.can_ask and self.workflow_id is None and self.target_workflow_id is None and not self.browsed

    def opening_questions(self) -> list[dict[str, Any]]:
        """What it should do, how it starts (the triggers this deployment runs), where results go."""
        triggers = [
            answer for kind, answer in _TRIGGER_ANSWERS.items()
            if kind in NODE_KINDS and NODE_KINDS[kind].availability()[0]
        ]
        questions = [dict(q) for q in OPENING_QUESTIONS]
        questions[1]["options"] = triggers
        return questions

    async def force_stop(self, reason: str) -> str:
        row = await self.current()
        self.outcome = "stopped"
        self.finished = True
        if row is None:
            self.emit_build("failed", "The build reached its limit before a draft was made.")
            return "I stopped: the build reached its limit before I could make a draft. Try a simpler description."
        draft = self.draft_of(row)
        _, issues = validate_strict(draft)
        self.emit_draft(draft, issues, "stopped", "")
        self.emit_build("done", "Stopped at the build's limit; the draft is saved.", draft=draft)
        logger.info("workflow_build_stopped", "Workflow build stopped at a limit", build_id=self.build_id,
                    workflow_id=self.workflow_id, reason=reason)
        return "I stopped at the build's limit. The draft is saved: open it to review and finish it."

    async def settle(self) -> None:
        if self.outcome is not None:
            return
        row = await self.current()
        if row is None:
            if self.errors or self.store is None:
                self.outcome = "failed"
                self.emit_build("failed", "Something went wrong, so no workflow was built.")
            else:
                # It replied (after asking, or to a follow-up) without building: not a failure.
                self.outcome = "answered"
                self.emit_build("done", ANSWERED_TEXT)
            logger.info("workflow_build_ended_empty", "Workflow build ended without a draft",
                        build_id=self.build_id, outcome=self.outcome, ask_rounds=self.ask_rounds,
                        errors=self.errors)
            return
        await self.close("done", "")


_SESSIONS: "OrderedDict[str, WorkflowBuildSession]" = OrderedDict()


def build_session_for(context: Mapping[str, Any], store: WorkflowStore | None) -> WorkflowBuildSession | None:
    """The run's build session (one per run id, shared by its legs), or ``None``
    without a user, a conversation and a run id."""
    user_id, conversation_id, run_id = context.get("user_id"), context.get("conversation_id"), context.get("run_id")
    if not (user_id and conversation_id and run_id):
        return None
    session = _SESSIONS.get(str(run_id))
    if session is not None and session.owner_user_id == str(user_id):
        _SESSIONS.move_to_end(str(run_id))
        session.store = store or session.store
        return session
    target = context.get("command_target")
    target_id = target.get("result_id") if isinstance(target, Mapping) else None
    session = WorkflowBuildSession(
        limits=WORKFLOW_BUILD_LIMITS,
        run_id=str(run_id),
        owner_user_id=str(user_id),
        conversation_id=str(conversation_id),
        target_workflow_id=str(target_id)[:128] if isinstance(target_id, str) and target_id else None,
        catalog=OwnerCatalog.from_context(context.get("owner_catalog")),
        store=store,
    )
    _SESSIONS[str(run_id)] = session
    while len(_SESSIONS) > MAX_SESSIONS:
        _SESSIONS.popitem(last=False)
    return session


def forget_build_session(run_id: str) -> None:
    """Drop a build's session (tests; a finished run's session ages out on its own)."""
    _SESSIONS.pop(run_id, None)


__all__ = [
    "ANSWERED_TEXT",
    "EMPTY_DRAFT",
    "FINISH_TOOL_NAME",
    "MAX_FIX_ROUNDS",
    "OPENING_QUESTIONS",
    "OPEN_TOOL_NAME",
    "OwnerCatalog",
    "WORKFLOW_BUILD_LIMITS",
    "WorkflowBuildSession",
    "build_session_for",
    "forget_build_session",
    "graph_of",
    "issue_dicts",
    "visible_to_builder",
]
