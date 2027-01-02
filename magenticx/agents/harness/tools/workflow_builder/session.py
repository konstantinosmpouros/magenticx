"""One answer's workflow builds: the draft, its owner, the limits and the card (plan 50 R10).

An answer builds one workflow at a time and at most :data:`MAX_BUILDS`. Who it
builds for is bound from the **run context**, never from the model: the owner
(``user_id``), the conversation the draft belongs to, and the draft a follow-up
changes (``workflow_target``: the newest one with a card on this branch, set by
the bridge).

Which rows a build may change: the owner's that this conversation may see
(:func:`visible_here`), and **nothing of the user's changes before they approve**:

* A new workflow is a row of its own from the first patch: ``origin='agent'``,
  ``status='draft'``, ``source_conversation_id`` = this conversation. No list
  shows it, a later answer can go on with it, and it is swept after 30 days if
  the user never approves it.
* A workflow the user saved is not written at all: the changes wait in
  :attr:`Build.copy` until they approve (``approval.publish``). So there is
  nothing to put back after a no, a stop or a crash.

The builds also *are* their cards: every stage and log line is a
``WORKFLOW_BUILD`` event, and each step of the approval a ``WORKFLOW_DRAFT``
(:mod:`harness.agui.cards`). A card is keyed by ``buildId``: the run id, and
``<run id>:2`` for the answer's second build. A build that continues the
conversation's workflow (:attr:`Build.follows`) writes nothing until it changes
it or asks about it, so an answer that only looked leaves the earlier card as it was.

An approval or a question ends the process's part of a run and another one goes
on with new objects, so :class:`harness.middlewares.workflow_builds.WorkflowBuildsMiddleware`
keeps a :meth:`~WorkflowBuilds.snapshot` in the graph's state, like the live
pages' (``harness.conversation_files.page_cards``).
"""
from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import asdict, dataclass, field, fields
from typing import Any, Literal

import psycopg

from core.logging import get_logger
from harness.agui.cards import write_card_event
from harness.agui.events import (
    MAX_CARD_ASSUMPTION_CHARS,
    MAX_CARD_ASSUMPTIONS,
    MAX_CARD_ISSUES,
    MAX_CARD_NEEDS,
    WORKFLOW_BUILD_EVENT_TYPE,
    WORKFLOW_DRAFT_EVENT_TYPE,
)
from harness.memory import get_memory_pool, has_memory_pool
from harness.tools.conversations.client import ConversationCaller
from harness.tools.workflow_builder.names import FINISH_TOOL_NAME, PATCH_TOOL_NAME
from harness.tools.workflow_builder.options import StepOptions
from harness.workflows.spec import WorkflowSpec, normalize_spec
from harness.workflows.store import UNTITLED, WorkflowStore
from harness.workflows.strict import has_errors, validate_strict
from harness.workflows.validator import ValidationIssue

logger = get_logger(__name__)

#: Workflow tool calls one build may make: past it the build ends as it is.
MAX_CALLS = 60
#: Times ``workflow_finish`` may be refused for errors before it ends the build with them.
MAX_REFUSED_FINISHES = 6
#: Workflows one answer may build.
MAX_BUILDS = 3

#: A new draft: valid JSON, nothing in it yet.
EMPTY_DRAFT: dict[str, Any] = {
    "version": 1, "name": UNTITLED, "description": "", "inputs": [], "nodes": [], "edges": [],
    "notes": [], "layout": {"direction": "LR"},
}

#: The private state key of an answer's builds (:meth:`WorkflowBuilds.snapshot`).
STATE_KEY = "workflow_builds"

#: The card's line for a build that ended in a chat answer, with no draft.
ANSWERED_TEXT = "No workflow built yet · answered in chat."

_PROGRESS = {"asking": 0.1, "planning": 0.15, "building": 0.3, "checking": 0.8, "approving": 0.9, "done": 1.0, "failed": 1.0}


#: Where the user's approval of a build stands (``WorkflowDraftEvent``).
Approval = Literal["waiting", "approved", "declined", "not_asked"]


def list_from_text(value: Any) -> Any:
    """A list a small model wrote as JSON text, read as the list it is; anything else as given."""
    if not isinstance(value, str):
        return value
    try:
        return json.loads(value)
    except ValueError:
        return value


class EditedMeanwhile(Exception):
    """The user changed their workflow in the editor while the agent was changing its copy."""

    def __init__(self) -> None:
        super().__init__("The user changed this workflow in the editor meanwhile, so your changes to it are gone. "
                         "Call build_workflow to see it as it is now, then make your changes again.")


def issue_dicts(issues: Sequence[ValidationIssue], limit: int = MAX_CARD_ISSUES) -> list[dict[str, Any]]:
    """Issues as the builder's issues pill reads them, errors first, bounded."""
    ordered = sorted(issues, key=lambda issue: issue.severity != "error")
    return [
        {**issue.as_dict(), "message": issue.message[:500], "path": issue.path[:300]}
        for issue in ordered[:limit]
    ]


def visible_here(row: Mapping[str, Any], conversation_id: str) -> bool:
    """Whether the agent of ``conversation_id`` may list, read or open ``row`` (already the owner's).

    Every workflow of the owner's but another conversation's unsaved agent
    draft, which stays that conversation's build until the user approves it.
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
class Build:
    """One workflow being built: plain values, all another process needs to go on with it."""

    #: Which of the answer's builds this is; 0 before the first.
    number: int = 0
    workflow_id: str | None = None
    #: The row is one the user saved: it stays as it is until they approve.
    existing: bool = False
    #: That workflow with the agent's changes, and the revision they were made to.
    copy: dict[str, Any] | None = None
    base_rev: int | None = None
    stage: str = "planning"
    #: How it ended, or None while it is open.
    outcome: str | None = None
    #: The user said what it does, and where its result goes.
    has_purpose: bool = False
    has_destination: bool = False
    #: It continues the conversation's workflow: no card until it changes it or asks about it.
    follows: bool = False
    #: The conversation's draft still has to be looked at.
    target_pending: bool = False
    #: A patch was applied.
    changed: bool = False
    #: The user's last word on it as it is now; None once it changes again.
    approval: Approval | None = None
    #: The last call that asked the user and that they allowed or declined, already dealt with.
    answered: str | None = None
    calls: int = 0
    refused_finishes: int = 0
    #: What the last refused ``workflow_finish`` was answered, to see one that did not get further.
    refusal: str = ""
    #: Steps tested, and the runs that did it (``{"run", "thread"}``), newest first:
    #: what an earlier step brought back is what a later one's test reads.
    tests: int = 0
    test_runs: list[dict[str, str]] = field(default_factory=list)
    #: Calls that raised, or found a service down: a build that ends empty then failed.
    errors: int = 0
    #: The agent was sent back once to fix or finish what it left.
    told: bool = False
    assumptions: list[str] = field(default_factory=list)


@dataclass
class WorkflowBuilds:
    """One answer's builds, one at a time (see the module docstring)."""

    run_id: str
    owner_user_id: str
    conversation_id: str
    options: StepOptions
    store: WorkflowStore | None = None
    #: The draft a follow-up changes (from the bridge), checked before use.
    target_workflow_id: str | None = None
    build: Build = field(default_factory=Build)
    #: This answer was given the rules (``build_workflow``'s first result).
    taught: bool = False
    #: The user answered questions in this answer (read from its messages): a build waits for nothing more.
    asked: bool = False
    #: The stream writer of the run's current part (card events go there).
    writer: Callable[[Any], None] | None = None
    #: The tools, built once (``tool.workflow_tool``).
    bound_tools: dict[str, Any] = field(default_factory=dict)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    _step: int = 0
    _last_graph: str | None = None

    @property
    def open(self) -> bool:
        """Whether a build has begun and not ended."""
        return self.build.number > 0 and self.build.outcome is None

    @property
    def build_id(self) -> str:
        """The card's key: the run id, then ``<run id>:2``."""
        return self.run_id if self.build.number <= 1 else f"{self.run_id}:{self.build.number}"

    def begin(self, *, separate: bool = False) -> None:
        """Start the answer's next build. The first continues the conversation's draft,
        unless the user wants a ``separate`` workflow; a later one is always another."""
        follows = self.build.number == 0 and not separate and self.target_workflow_id is not None
        self.build = Build(number=self.build.number + 1, follows=follows, target_pending=follows)
        self._last_graph = None

    def leave_target(self) -> None:
        """Leave the conversation's workflow alone: the next patch creates a new one."""
        build = self.build
        build.workflow_id = build.copy = build.base_rev = build.approval = None
        build.existing = build.follows = build.target_pending = build.changed = False
        build.test_runs = []

    # -- kept between the parts of a run ---------------------------------------
    def snapshot(self) -> dict[str, Any]:
        """What another process needs to go on with this answer (plain JSON)."""
        self._step += 1
        return {"run": self.run_id, "step": self._step, "taught": self.taught, "build": asdict(self.build)}

    def adopt(self, saved: Mapping[str, Any] | None) -> None:
        """Take over a snapshot of this same run when it is newer than what is known here."""
        if not saved or saved.get("run") != self.run_id or saved["step"] <= self._step:
            return
        known = {f.name for f in fields(Build)}
        self._step, self.taught = saved["step"], saved["taught"]
        self.build = Build(**{name: value for name, value in saved["build"].items() if name in known})

    # -- the draft ---------------------------------------------------------------
    async def current(self) -> dict[str, Any] | None:
        """The build's row with the draft as the agent left it, or ``None`` before it has one.

        ``stored`` is the draft in the store: for a workflow the user saved, still
        theirs. Raises :class:`EditedMeanwhile` when they changed it since, and
        goes on from their version at the next call.
        """
        build = self.build
        if self.store is None:
            return None
        if build.target_pending:
            # The conversation's own workflow is taken up once, when the build first looks.
            build.target_pending = False
            row = await self.store.get(self.owner_user_id, str(self.target_workflow_id))
            if row is None or not visible_here(row, self.conversation_id):
                build.follows = False
                return None
            build.workflow_id = str(row["id"])
        elif build.workflow_id is None:
            return None
        else:
            row = await self.store.get(self.owner_user_id, build.workflow_id)
        if row is None:
            return None
        build.existing = row["status"] == "active"
        if not build.existing:
            return {**row, "stored": row["draft"]}
        edited = build.copy is not None and build.base_rev != row["draft_rev"]
        build.base_rev = row["draft_rev"]
        if edited:
            build.copy, build.changed, build.approval = None, False, None
            raise EditedMeanwhile
        return {**row, "stored": row["draft"], "draft": build.copy or row["draft"]}

    async def save(self, row: Mapping[str, Any] | None, draft: dict[str, Any]) -> bool:
        """Keep a patched draft: in the run for a workflow the user saved, else in its own
        row, made here by the first one. ``False`` when that row is gone. Raises ``StaleDraft``."""
        if self.store is None:
            raise RuntimeError("No workflow store.")
        build = self.build
        if row is None:
            build.workflow_id = await self.store.create(
                self.owner_user_id, draft, origin="agent", status="draft", source_conversation_id=self.conversation_id,
            )
            logger.info("workflow_build_draft_created", "An agent began a new workflow",
                        build_id=self.build_id, workflow_id=build.workflow_id)
        elif build.existing:
            build.copy = draft
        elif await self.store.save_draft(self.owner_user_id, row["id"], draft, expected_rev=row["draft_rev"]) is None:
            return False
        build.changed, build.approval = True, None
        return True

    def open_existing(self, row: Mapping[str, Any]) -> None:
        """Make ``row`` the one this build changes."""
        self.leave_target()
        self.build.workflow_id, self.build.existing = str(row["id"]), row["status"] == "active"

    def check(self, draft: Mapping[str, Any]) -> tuple[WorkflowSpec | None, list[ValidationIssue]]:
        """The strict rules. What the workflow does outside unasked is the approval's to say, not theirs."""
        return validate_strict(draft, warn_unasked=False)

    @staticmethod
    def draft_of(row: Mapping[str, Any] | None) -> dict[str, Any]:
        """A row's draft in today's shape (a fresh copy of the empty draft without a row)."""
        if row is None:
            return json.loads(json.dumps(EMPTY_DRAFT))
        draft = normalize_spec(row["draft"])
        return draft if isinstance(draft, dict) else json.loads(json.dumps(EMPTY_DRAFT))

    # -- the card ------------------------------------------------------------
    def _progress(self) -> float:
        base = _PROGRESS.get(self.build.stage, 0.0)
        if self.build.stage == "building":
            base = 0.3 + 0.45 * min(1.0, self.build.calls / (MAX_CALLS // 2))
        return round(min(1.0, base), 3)

    @property
    def _quiet(self) -> bool:
        return self.build.follows and not self.build.changed and self.build.approval is None

    def emit_build(
        self, stage: str, text: str | None = None, *, draft: Mapping[str, Any] | None = None,
        test: tuple[str, str] | None = None,
    ) -> None:
        """A ``WORKFLOW_BUILD`` event: the stage, one log line, the graph when it changed, and
        a step's ``test`` (its id, and where it stands)."""
        self.build.stage = stage
        if self._quiet:
            return
        value: dict[str, Any] = {
            "buildId": self.build_id, "workflowId": self.build.workflow_id, "stage": stage, "progress": self._progress(),
        }
        if self.build.existing:
            value["existing"] = True
        if test is not None:
            value["test"] = {"stepId": test[0], "status": test[1]}
        if text:
            value["log"] = {"ts": int(time.time() * 1000), "text": " ".join(text.split())[:300]}
        if draft is not None:
            graph = graph_of(draft)
            key = json.dumps(graph, sort_keys=True)
            if key != self._last_graph:
                self._last_graph = key
                value["graph"] = graph
        write_card_event(self.writer, WORKFLOW_BUILD_EVENT_TYPE, value)

    def emit_draft(
        self, draft: Mapping[str, Any], issues: list[ValidationIssue], approval: Approval, *, status: str = "done",
        summary: str = "", live: bool | None = None, next_run: str | None = None, needs: Sequence[str] = (),
    ) -> None:
        """A ``WORKFLOW_DRAFT`` event: the workflow, and where the user's approval of it stands."""
        self.build.approval = approval
        name = draft.get("name") if isinstance(draft.get("name"), str) else UNTITLED
        write_card_event(self.writer, WORKFLOW_DRAFT_EVENT_TYPE, {
            "buildId": self.build_id,
            "workflowId": self.build.workflow_id,
            "name": (name or UNTITLED)[:120],
            "steps": len([n for n in draft.get("nodes") or [] if isinstance(n, dict)]),
            "issues": issue_dicts(issues),
            "assumptions": self.build.assumptions,
            "summary": summary[:2000],
            "status": status,
            "approval": approval,
            "live": live,
            "nextRun": next_run,
            "needs": [*needs][:MAX_CARD_NEEDS],
            **({"existing": True} if self.build.existing else {}),
        })

    def set_assumptions(self, items: Sequence[str]) -> None:
        """The assumptions as last stated (bounded, blanks dropped)."""
        texts = (" ".join(str(item).split())[:MAX_CARD_ASSUMPTION_CHARS] for item in items)
        self.build.assumptions = list(dict.fromkeys(filter(None, texts)))[:MAX_CARD_ASSUMPTIONS]

    # -- how a build ends ----------------------------------------------------------
    async def unsaved(self, approval: Approval, text: str) -> None:
        """The user said no (``declined``), or what they approved could not be saved
        (``not_asked``). The build goes on: the agent may change it and ask again."""
        row = await self.current()
        draft = self.draft_of(row)
        self.emit_draft(draft, self.check(draft)[1], approval)
        self.emit_build("planning", text)

    async def close(self, status: str, summary: str = "") -> None:
        """End the build before the user could be asked: nothing of theirs changed."""
        self.build.outcome = status
        try:
            row = await self.current()
        except EditedMeanwhile:
            row = None
        if row is None:  # it is gone, or the user changed it themselves
            self.emit_build("failed", "It could not be finished. Nothing was saved.")
            return
        draft = self.draft_of(row)
        _, issues = self.check(draft)
        self.emit_draft(draft, issues, "not_asked", status=status, summary=summary)
        self.emit_build("done", "Not finished. Nothing was saved.", draft=draft)
        logger.info("workflow_build_finished", "A workflow build ended without an approval", build_id=self.build_id,
                    workflow_id=self.build.workflow_id, status=status, calls=self.build.calls,
                    refused_finishes=self.build.refused_finishes, issue_count=len(issues))

    async def stop(self) -> str:
        """The build used up its calls: end it as it is. Returns what the agent is told."""
        if self.build.changed:
            await self.close("stopped")
            return ("This build reached its limit before it was finished, so nothing was saved and nothing runs. Tell "
                    "the user that in one or two sentences: they can ask you to go on.")
        self.build.outcome = "stopped"
        self.emit_build("failed", "The build reached its limit before there was a workflow.")
        logger.info("workflow_build_stopped", "A workflow build reached its limit with nothing built", build_id=self.build_id)
        return "This build reached its limit before there was a workflow. Tell the user, and ask for a simpler description."

    async def end(self) -> str | None:
        """The agent's last words are written: close the build it left open.

        Returns what to send it back with instead, once, when the workflow still has
        errors or the user was never asked about it.
        """
        if not self.open:
            return None
        try:
            return await self._end()
        except (psycopg.Error, EditedMeanwhile) as exc:  # the answer is already given: the card says it, the run does not fail
            logger.warning("workflow_build_end_failed", "Could not close a workflow build", build_id=self.build_id,
                           error_type=type(exc).__name__)
            self.build.outcome = "failed"
            self.emit_build("failed", "It could not be finished. Nothing was saved.")
            return None

    async def _end(self) -> str | None:
        build = self.build
        if build.approval == "declined":
            build.outcome = "declined"
            self.emit_build("done", "Nothing was saved.")
            return None
        if not build.changed:
            failed = bool(build.errors) or self.store is None
            build.outcome = "failed" if failed else "answered"
            if failed:
                self.emit_build("failed", "Something went wrong, so no workflow was built.")
            else:
                self.emit_build("done", ANSWERED_TEXT if build.workflow_id is None else "Nothing was changed.")
            logger.info("workflow_build_ended_empty", "A workflow build ended with nothing built",
                        build_id=self.build_id, outcome=build.outcome, errors=build.errors)
            return None
        row = await self.current()
        _, issues = self.check(self.draft_of(row))
        failed = has_errors(issues)
        if row is not None and not build.told and build.calls < MAX_CALLS:
            build.told = True
            errors = [issue for issue in issues if issue.severity == "error"]
            left = (f"The workflow still has errors:\n{json.dumps(issue_dicts(errors), ensure_ascii=False)}\nFix them with "
                    f"{PATCH_TOOL_NAME}, then call {FINISH_TOOL_NAME}." if failed
                    else f"The workflow is not saved yet. If a part of what they asked for has no step, add it with {PATCH_TOOL_NAME} "
                         f"now, tested or not. Then call {FINISH_TOOL_NAME}: the user is asked, and then it runs.")
            return (f"(From the app, not the user.) {left} Write nothing to the user meanwhile: they have read your last message. "
                    "After it, one short message, without what you already said. Only if you cannot go on without an answer "
                    f"from the user, ask them. Only if it truly cannot be built, say so once, in two sentences: the "
                    "reason, and the one best other way.")
        await self.close("finished_with_issues" if failed else "stopped")
        return None


def workflow_builds_for(
    context: Mapping[str, Any], *, interactive: bool, async_task_id: str | None,
    live_tools: Callable[[], Sequence[Any]],
) -> WorkflowBuilds | None:
    """The run's builds, or ``None`` for a run that may not build.

    The bridge says which may (``build_workflows``). Whatever it says, a build
    needs a user, a conversation and a run someone is watching: its end always asks.
    """
    user_id, conversation_id, run_id = (context.get(key) for key in ("user_id", "conversation_id", "run_id"))
    if context.get("build_workflows") is not True or not interactive or async_task_id:
        return None
    if not (user_id and conversation_id and run_id):
        return None
    target = context.get("workflow_target")
    target_id = target.get("result_id") if isinstance(target, Mapping) else None
    caller = ConversationCaller(user_id=str(user_id), conversation_id=str(conversation_id), run_id=str(run_id))
    return WorkflowBuilds(
        run_id=str(run_id),
        owner_user_id=str(user_id),
        conversation_id=str(conversation_id),
        options=StepOptions(caller, live_tools),
        store=WorkflowStore(get_memory_pool()) if has_memory_pool() else None,
        target_workflow_id=target_id if isinstance(target_id, str) and target_id else None,
    )


__all__ = [
    "ANSWERED_TEXT",
    "EMPTY_DRAFT",
    "MAX_BUILDS",
    "MAX_CALLS",
    "MAX_REFUSED_FINISHES",
    "STATE_KEY",
    "Build",
    "EditedMeanwhile",
    "WorkflowBuilds",
    "graph_of",
    "issue_dicts",
    "visible_here",
    "workflow_builds_for",
]
