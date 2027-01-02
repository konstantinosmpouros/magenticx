"""The one approval of a workflow an agent built: checked, asked, then saved and live.

**Checked before anyone is asked** (:func:`review`, called when the model has
written the call): the strict rules, then the bridge, which knows the user's
agents, models, connectors and other workflows. Only a workflow that would go
through is asked about. What only the user can add (a secret value, a sign-in)
does not stop it: the approval says so, and the workflow is saved but not live.

**What the user is shown comes from the workflow itself** (:func:`_card`), never
from the model's words, and travels as one line of the approval's text.

**What they approved is what is saved.** The card carries a fingerprint of the
whole workflow. It is pinned in the run's state for that very call, and
:data:`APPROVED` hands it to the tool when the call runs, which it does only after
a yes. :func:`publish` compares it with the workflow as it is then; anything else,
or no card at all, saves nothing.
"""
from __future__ import annotations

import hashlib
from collections.abc import Mapping, Sequence
from contextvars import ContextVar
from typing import Any
from urllib.parse import urlsplit

import psycopg
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from core.logging import get_logger
from harness.agui.events import MAX_CARD_ISSUES, MAX_CARD_NEEDS
from harness.tools.conversations.client import ConversationCallError
from harness.tools.workflow_builder.names import (
    BUILD_TOOL_NAME,
    FINISH_TOOL_NAME,
    OPEN_TOOL_NAME,
    PATCH_TOOL_NAME,
    READ_TOOL_NAME,
    TEST_TOOL_NAME,
)
from harness.tools.workflow_builder.session import EditedMeanwhile, WorkflowBuilds, issue_dicts, list_from_text
from harness.workflows.nodes import NODE_KINDS, WorkflowNode
from harness.workflows.nodes.agent_step import AgentNode
from harness.workflows.nodes.fetch import FetchNode
from harness.workflows.nodes.tool import ToolNode
from harness.workflows.spec import WorkflowSpec, canonical_json, normalize_spec
from harness.workflows.store import StaleDraft
from harness.workflows.strict import acts_outside

logger = get_logger(__name__)

#: What the user approved for the tool call that is running: its card, or None.
APPROVED: ContextVar[dict[str, Any] | None] = ContextVar("approved_workflow_call", default=None)

#: Calls that change which workflow is meant or what is in it, or that ask for themselves:
#: with one of them beside it in a reply, a question could be about something else by then.
_BESIDE = frozenset({BUILD_TOOL_NAME, OPEN_TOOL_NAME, PATCH_TOOL_NAME, TEST_TOOL_NAME, FINISH_TOOL_NAME})


#: Arguments that say who something goes to, without their case and ``_``.
_RECIPIENT_KEYS = frozenset({
    "to", "cc", "bcc", "recipient", "recipients", "torecipients", "ccrecipients", "bccrecipients", "torecipient",
    "attendees", "attendeeemails", "addedattendees", "email", "emails", "emailaddress", "useremail",
    "channel", "channels", "channelid", "channelname", "chatid", "phone", "phonenumber",
})
#: What else stands beside an address in such an argument.
_NOT_AN_ADDRESS = frozenset({"name", "displayname", "type", "role", "responsestatus", "status"})


class NotReady(Exception):
    """The call cannot be asked about, or done; the message says what to do, for the agent."""

    def __init__(self, message: str, issues: Sequence[Mapping[str, Any]] = ()) -> None:
        super().__init__(message)
        self.issues = [*issues]


class _Checked(BaseModel):
    """The bridge's answer to ``workflow-check``."""

    model_config = ConfigDict(extra="ignore")

    issues: list[dict[str, Any]] = Field(default_factory=list)
    needs: list[str] = Field(default_factory=list)


class _Published(BaseModel):
    """The bridge's answer to ``workflow-publish``."""

    model_config = ConfigDict(extra="ignore", populate_by_name=True)

    live: bool
    next_runs: list[str] = Field(default_factory=list, alias="nextRuns")
    needs: list[str] = Field(default_factory=list)


def plain(spec: WorkflowSpec) -> dict[str, Any]:
    """The workflow as JSON, the way it is stored."""
    return spec.model_dump(mode="json")


def fingerprint(value: Any) -> str:
    """The same for the same JSON, down to every step's settings."""
    return hashlib.sha256(canonical_json(value).encode("utf-8")).hexdigest()


def begin_if_needed(builds: WorkflowBuilds) -> bool:
    """Whether a build is open, beginning one for the workflow this conversation already has:
    the user may say yes to it in a later message."""
    if not builds.open and builds.build.number == 0 and builds.target_workflow_id is not None:
        builds.begin()
    return builds.open


def alone(call: Mapping[str, Any], calls: Sequence[Mapping[str, Any]]) -> bool:
    """Whether nothing beside ``call`` in the reply could change what it asks about."""
    return not any(other is not call and other["name"] in _BESIDE for other in calls)


async def _whole(builds: WorkflowBuilds) -> tuple[dict[str, Any], WorkflowSpec]:
    """The build's row and its workflow, without errors. Raises :class:`NotReady`."""
    row = await builds.current()
    if row is None:
        raise NotReady(f"There is no workflow yet. Build it with {PATCH_TOOL_NAME} first.")
    spec, issues = builds.check(builds.draft_of(row))
    if spec is None:
        raise NotReady(f"The workflow still has errors. Fix them with {PATCH_TOOL_NAME}, then call {FINISH_TOOL_NAME} again.",
                       issue_dicts(issues))
    return row, spec


async def ask_about(builds: WorkflowBuilds, name: str) -> dict[str, Any]:
    """What the user is shown when asked about the workflow as it is now. Raises :class:`NotReady`."""
    row, spec = await _whole(builds)
    if " ".join(name.split()).casefold() != " ".join(spec.name.split()).casefold():
        raise NotReady(f"The workflow is called '{spec.name}'. Call {FINISH_TOOL_NAME} with that name, or change it with "
                       f"{PATCH_TOOL_NAME} (set_meta) first.")
    live = normalize_spec(row["spec"]) if row.get("spec") is not None else None
    if live is not None and canonical_json(live) == canonical_json(plain(spec)):
        raise NotReady("Nothing was changed: this is how the workflow already runs. Reply to the user.")
    try:
        found = _Checked.model_validate(
            await builds.options.caller.post("workflow-check", {"workflow_id": row["id"], "spec": plain(spec)}))
    except (ConversationCallError, ValidationError) as exc:
        logger.warning("workflow_check_failed", "Could not check a workflow before its approval",
                       build_id=builds.build_id, error_type=type(exc).__name__)
        raise NotReady("The workflow could not be checked right now. Try once more; if it fails again, tell the user.") from exc
    errors = [issue for issue in found.issues if issue.get("severity", "error") == "error"]
    if errors:
        raise NotReady(f"The workflow cannot run like this. Fix it with {PATCH_TOOL_NAME}, then call {FINISH_TOOL_NAME} again.",
                       errors[:MAX_CARD_ISSUES])
    return await _card(builds, row, spec, live, found.needs)


async def _card(
    builds: WorkflowBuilds, row: Mapping[str, Any], spec: WorkflowSpec, live: Any, needs: Sequence[str],
) -> dict[str, Any]:
    """What the workflow does, read from it: the UI says it in the user's language.

    Its keys are a contract with the approval card (``docs/flows/workflows.md``).
    """
    down = spec.layout.direction == "TB"
    nodes = sorted(spec.nodes, key=lambda node: (node.position.y, node.position.x) if down else (node.position.x, node.position.y))
    steps = [NODE_KINDS[node.kind](node, spec) for node in nodes if not node.settings.disabled]
    read_only = builds.options.read_only()
    trigger = next((step for step in steps if step.is_trigger), None)
    config = trigger.config if trigger is not None else None
    schedule = after = None
    if trigger is not None and trigger.kind == "trigger.schedule" and config.enabled:
        schedule = {"kind": "once" if config.schedule_kind == "one_off" else config.schedule_kind,
                    "spec": config.schedule_spec.model_dump(mode="json", exclude_none=True), "timezone": config.timezone}
    elif trigger is not None and trigger.kind == "trigger.workflow" and builds.store is not None:
        source = await builds.store.get(builds.owner_user_id, config.workflow_id)
        after = source["name"] if source is not None else None
    return {
        "name": spec.name,
        "existing": builds.build.existing,
        # Changes the user made in the editor and never published: they go live too.
        "ownChanges": live is not None and canonical_json(normalize_spec(row["stored"])) != canonical_json(live),
        "schedule": schedule,
        "after": after,
        "steps": [label_of(step) for step in steps if not step.is_trigger and step.kind != "end"],
        "changes": [
            {"step": label_of(step), **used_by(step, builds),
             **(goes_to(step.node.config.get("args")) if isinstance(step, ToolNode) else {})}
            for step in steps if acts_outside(step, read_only)
        ],
        "needs": [*needs][:MAX_CARD_NEEDS],
        "fingerprint": fingerprint(plain(spec)),
    }


def label_of(step: WorkflowNode) -> str:
    """The step's name as the user sees it."""
    return step.node.label or step.label


def used_by(step: WorkflowNode, builds: WorkflowBuilds) -> dict[str, Any]:
    """What a step that changes something outside does it with: a tool and its server,
    ``fetch`` and the address's host, or ``agent``."""
    if isinstance(step, AgentNode):
        return {"tool": "agent", "server": None}
    if isinstance(step, FetchNode):
        host = urlsplit(str(step.node.config.get("url") or "")).netloc.rpartition("@")[2]
        return {"tool": "fetch", "server": host if host and "{{" not in host else None}
    name = step.config.tool.name
    return {"tool": name, "server": next((e.get("server") for e in builds.options.tools() if name in (e["name"], e.get("shortName"))), None)}


def goes_to(args: Any) -> dict[str, Any]:
    """Who a tool's arguments send something to: ``to`` are the fixed ones, all of them, and
    ``toFromData`` says that some are known only when it runs. Nothing asks again later, so
    the user must see it now. Empty when the arguments name nobody."""
    fixed: dict[str, None] = {}
    from_data = False

    def walk(value: Any, named: bool) -> None:
        nonlocal from_data
        if isinstance(value, Mapping):
            for key, item in value.items():
                plain_key = str(key).replace("_", "").replace("-", "").lower()
                if not (named and plain_key in _NOT_AN_ADDRESS):
                    walk(item, named or plain_key in _RECIPIENT_KEYS)
        elif isinstance(value, (list, tuple)):
            for item in value:
                walk(item, named)
        elif named and isinstance(value, str) and value.strip():
            if "{{" in value:
                from_data = True
            else:
                fixed[value.strip()] = None

    walk(args, False)
    return {**({"to": [*fixed]} if fixed else {}), **({"toFromData": True} if from_data else {})}


async def review(builds: WorkflowBuilds, call: Mapping[str, Any], calls: Sequence[Mapping[str, Any]]) -> dict[str, Any] | None:
    """The card to ask with, or None when the tool has something to say first."""
    args = call["args"]
    if not alone(call, calls) or not begin_if_needed(builds):
        return None
    try:
        card = await ask_about(builds, str(args.get("name") or ""))
        draft = builds.draft_of(await builds.current())
    except (NotReady, EditedMeanwhile, psycopg.Error):
        return None  # the call runs without a question, finds the same and says it
    assumptions = list_from_text(args.get("assumptions"))
    builds.set_assumptions(assumptions if isinstance(assumptions, list) else [])
    builds.emit_draft(draft, builds.check(draft)[1], "waiting", summary=str(args.get("summary") or ""), needs=card["needs"])
    builds.emit_build("approving", "Waiting for your approval.", draft=draft)
    logger.info("workflow_approval_asked", "A workflow is ready and its user is asked", build_id=builds.build_id,
                workflow_id=builds.build.workflow_id, existing=card["existing"], need_count=len(card["needs"]))
    return card


async def publish(builds: WorkflowBuilds, approved: Mapping[str, Any], summary: str, assumptions: Sequence[str]) -> dict[str, Any]:
    """Save and publish what the user approved. Raises :class:`NotReady` when it is no longer that.

    A workflow the user saved is written only here, and put back when the bridge
    does not publish it.
    """
    store, build = builds.store, builds.build
    row, spec = await _whole(builds)
    workflow = plain(spec)
    changed = (f"The workflow changed since the user approved it, so nothing was saved. Call {FINISH_TOOL_NAME} again: "
               "they are asked again.")
    if store is None or fingerprint(workflow) != approved.get("fingerprint"):
        raise NotReady(changed)
    rev = row["draft_rev"]
    try:
        if build.existing:
            saved = await store.save_draft(builds.owner_user_id, row["id"], workflow, expected_rev=rev)
            if saved is None:
                raise NotReady("The workflow is gone: the user deleted it. Tell them.")
            rev = saved["draft_rev"]
        outcome = _Published.model_validate(await builds.options.caller.post(
            "workflow-publish", {"workflow_id": row["id"], "draft_rev": rev}, check_with=READ_TOOL_NAME))
    except StaleDraft as exc:
        raise NotReady(changed) from exc
    except (ConversationCallError, ValidationError) as exc:
        outcome = await _without_an_answer(builds, row, workflow, rev, exc)
    build.copy, build.base_rev, build.outcome = None, None, "done"
    builds.set_assumptions(assumptions)
    next_run = outcome.next_runs[0] if outcome.live and outcome.next_runs else None
    builds.emit_draft(workflow, builds.check(workflow)[1], "approved", summary=summary, live=outcome.live,
                      next_run=next_run, needs=outcome.needs)
    builds.emit_build("done", "Saved and live." if outcome.live else "Saved. Something is missing before it can run.", draft=workflow)
    logger.info("workflow_build_finished", "The user approved a workflow an agent built", build_id=builds.build_id,
                workflow_id=row["id"], live=outcome.live, existing=build.existing, calls=build.calls, need_count=len(outcome.needs))
    return {"finished": True, "workflowId": row["id"], "live": outcome.live, "nextRun": next_run, "needs": outcome.needs}


async def _without_an_answer(
    builds: WorkflowBuilds, row: Mapping[str, Any], workflow: dict[str, Any], rev: int, exc: Exception,
) -> _Published:
    """The bridge refused, or did not answer. It may have been done all the same: the store
    says. If not, a workflow the user saved gets its own draft back, and the agent is told."""
    store, status = builds.store, getattr(exc, "status", None)
    now = await store.get(builds.owner_user_id, row["id"]) if store is not None and status is None else None
    if now is not None and now["spec"] is not None and canonical_json(normalize_spec(now["spec"])) == canonical_json(workflow):
        return _Published(live=True)
    if now is not None and now["status"] == "active" and not builds.build.existing:
        return _Published(live=False)
    if store is not None and builds.build.existing:
        try:
            put_back = await store.save_draft(builds.owner_user_id, row["id"], row["stored"], expected_rev=rev)
        except StaleDraft:
            put_back = None  # the user is changing it by hand: theirs stays
        builds.build.base_rev = put_back["draft_rev"] if put_back is not None else None
    logger.warning("workflow_publish_failed", "An approved workflow was not published", build_id=builds.build_id,
                   workflow_id=row["id"], status=status, error_type=type(exc).__name__)
    detail = getattr(exc, "detail", None)
    errors = detail.get("errors") if isinstance(detail, Mapping) else None
    reason = str(exc) if status is not None else "No answer came back."
    raise NotReady(f"The user approved it, but it was not saved: {reason} Fix it if you can and call {FINISH_TOOL_NAME} again, "
                   "else tell the user.", errors if isinstance(errors, list) else ()) from exc


__all__ = [
    "APPROVED",
    "NotReady",
    "alone",
    "ask_about",
    "begin_if_needed",
    "fingerprint",
    "goes_to",
    "label_of",
    "plain",
    "publish",
    "review",
    "used_by",
]
