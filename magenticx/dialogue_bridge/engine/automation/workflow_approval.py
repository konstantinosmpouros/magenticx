"""The one approval that ends a workflow built in a chat.

Before it, :func:`check_workflow` says what the agent has to fix first and what
only the user can give (a secret value, a service to sign in to). After it,
:func:`publish_approved` makes the workflow live exactly as the page's Publish
does; one that still waits for the user is saved and not live.

Apart from :mod:`engine.automation.workflow_builds`, which every run's start
imports, because the scheduler this one needs imports the runs.
"""
from __future__ import annotations

from collections.abc import Iterator
from datetime import datetime
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.logging import get_logger
from engine.account import user_secrets
from engine.account.setup_overview import connector_state
from engine.agents import connector_profiles, mcp_registry, model_availability
from engine.agents.mcp_servers import server_view
from engine.automation import workflow_header_secrets as header_secrets
from engine.automation.scheduled_tasks import compute_next_run_at
from engine.automation.workflow_builds import require_builder
from engine.automation.workflow_publish import draft_at, publish_draft, reference_issues
from engine.automation.workflow_triggers import publish_invalid
from engine.automation.workflows import keep_workflow
from schema import (
    SetupConnectorState,
    WorkflowCheckIn,
    WorkflowCheckOut,
    WorkflowPublishIn,
    WorkflowPublishOut,
    WorkflowScheduleOut,
)

logger = get_logger(__name__)

_NEXT_RUNS = 3
#: What the user does about a connector that does not work. One that could not be
#: reached a moment ago may be back when the workflow runs: nothing to do.
_CONNECTOR_NEEDS: dict[SetupConnectorState, str] = {
    "off": "Turn on {name}.",
    "sign_in_needed": "Sign in to {name}.",
    "key_needed": "Enter the key of {name}.",
    "tools_changed": "Review the changed tools of {name}.",
}


def _steps(spec: dict[str, Any] | None, kind: str) -> Iterator[tuple[int, str, str, dict[str, Any]]]:
    """``(index, id, name, config)`` of the spec's steps of one kind that are turned on."""
    nodes = spec.get("nodes") if isinstance(spec, dict) else None
    for index, node in enumerate(nodes if isinstance(nodes, list) else []):
        if not isinstance(node, dict) or node.get("kind") != kind or not isinstance(node.get("config"), dict):
            continue
        options = node.get("settings")
        if not (isinstance(options, dict) and options.get("disabled")):
            node_id = str(node.get("id") or "")
            yield index, node_id, str(node.get("label") or node_id), node["config"]


async def _model_issues(db: AsyncSession, user_id: str, spec: dict[str, Any] | None) -> list[dict[str, Any]]:
    """An error per step whose model the user's providers do not offer."""
    wanted = [(index, node_id, config["model"]) for index, node_id, _, config in _steps(spec, "llm")
              if isinstance(config.get("model"), str) and config["model"]]
    if not wanted:
        return []
    offered = await model_availability.offered_specs(db, user_id)
    return [
        {"nodeId": node_id or None, "path": f"nodes[{index}].config.model",
         "message": "This model isn't available. Pick one from the user's active providers.", "severity": "error"}
        for index, node_id, model in wanted if model not in offered
    ]


async def _tool_problems(
    db: AsyncSession, user_id: str, spec: dict[str, Any] | None
) -> tuple[list[dict[str, Any]], list[str]]:
    """The connectors of the spec's tool steps: ``(issues, needs)``.

    A step's tool is named ``<connector>__<tool>``; one saved before that may have the
    tool's own name, which a run takes too when it means one tool. A connector the user
    has and cannot use yet, or could still add, is theirs to put right; a name that
    belongs to none is a mistake of the agent's.
    """
    calls = [
        (index, node_id, config["tool"]["name"]) for index, node_id, _, config in _steps(spec, "tool")
        if isinstance(config.get("tool"), dict) and config["tool"].get("source") == "mcp"
        and isinstance(config["tool"].get("name"), str)
    ]
    if not calls:
        return [], []
    entries = await mcp_registry.catalogue(db)
    secrets = await user_secrets.list_meta(db, user_id=user_id, purpose_prefix=f"{mcp_registry.SCOPE}:")
    metas = {meta.purpose: meta for meta in secrets}
    needs: dict[str, str | None] = {
        mcp_registry.tool_prefix(entry.id): f"Connect {entry.display_name}."
        for entry in entries.values() if connector_profiles.is_available(entry)
    }
    having: dict[str, list[str]] = {}
    for row in await mcp_registry.user_rows(db, user_id):
        server = server_view(row, entries.get(row.catalogue_id or ""), metas, window=False)
        sentence = _CONNECTOR_NEEDS.get(connector_state(server))
        prefix = mcp_registry.tool_prefix(row.server_id)
        needs[prefix] = sentence and sentence.format(name=server.name)
        for tool in mcp_registry.approved_tools(row):
            having.setdefault(str(tool.get("name")), []).append(prefix)
    issues, found = [], []
    for index, node_id, name in calls:
        prefixes = _connectors_of(name, needs, having)
        if len(prefixes) != 1:
            issues.append({"nodeId": node_id or None, "path": f"nodes[{index}].config.tool.name",
                           "message": _wrong_name(name, prefixes, having), "severity": "error"})
        elif sentence := needs[prefixes[0]]:
            found.append(sentence)
    return issues, found


def _connectors_of(name: str, needs: dict[str, str | None], having: dict[str, list[str]]) -> list[str]:
    """The prefixes of the connectors a step's tool name can mean: one is the answer."""
    full = [prefix for prefix in needs if name.startswith(f"{prefix}__")]
    if full:
        return [max(full, key=len)]
    short = having.get(name, [])
    # A run opens only the connectors that work, so the others do not make a short name unclear.
    return [prefix for prefix in short if needs[prefix] is None] or short


def _wrong_name(name: str, prefixes: list[str], having: dict[str, list[str]]) -> str:
    """Why a tool's name is not one, with what a right one looks like."""
    if prefixes:
        return (f"More than one of the user's connectors has a tool '{name}'. Use the full name: "
                f"{', '.join(f'{prefix}__{name}' for prefix in prefixes)}.")
    example = next((f"{owners[0]}__{tool}" for tool, owners in having.items()), "gmail__send_message")
    return (f"'{name}' is not a tool of one of the user's connectors. A full name is the connector, two underscores and "
            f"the tool, such as {example}.")


async def _header_needs(
    db: AsyncSession, user_id: str, workflow_id: str, spec: dict[str, Any] | None
) -> list[str]:
    """The secret header values only the user may type: left empty by the agent, or named and not stored."""
    missing = await header_secrets.missing_issues(db, user_id=user_id, workflow_id=workflow_id, spec=spec)
    paths = {issue["path"] for issue in missing}
    return [
        f"Enter the value of '{header}' in the step '{label}'."
        for index, _, label, config in _steps(spec, "fetch")
        for header, value in (config["headers"].items() if isinstance(config.get("headers"), dict) else ())
        if header_secrets.is_secret_name(header)
        and (f"nodes[{index}].config.headers.{header}" in paths or not str(value or "").strip())
    ]


async def _check(
    db: AsyncSession, user_id: str, workflow_id: str, spec: dict[str, Any] | None
) -> tuple[list[dict[str, Any]], list[str]]:
    """``(issues, needs)`` of a workflow as it would go live. Its shape is the agents service's to check."""
    issues = await _model_issues(db, user_id, spec) + await reference_issues(db, user_id, workflow_id, spec)
    tool_issues, tool_needs = await _tool_problems(db, user_id, spec)
    needs = tool_needs + await _header_needs(db, user_id, workflow_id, spec)
    return issues + tool_issues, list(dict.fromkeys(needs))


async def check_workflow(db: AsyncSession, conversation_id: str, body: WorkflowCheckIn) -> WorkflowCheckOut:
    """What stands in the way of a workflow the agent is about to ask its user to approve."""
    await require_builder(db, conversation_id, body)
    issues, needs = await _check(db, body.user_id, body.workflow_id, body.spec)
    return WorkflowCheckOut(issues=issues, needs=needs)


def _next_runs(schedule: WorkflowScheduleOut | None) -> Iterator[datetime]:
    """The next few moments of a workflow's schedule, as the scheduler will come to them."""
    moment = schedule.nextRunAt if schedule is not None and schedule.status == "active" else None
    for _ in range(_NEXT_RUNS):
        if moment is None:
            return
        yield moment
        moment = compute_next_run_at(schedule.kind, schedule.spec or {}, schedule.timezone, after=moment)


async def publish_approved(db: AsyncSession, conversation_id: str, body: WorkflowPublishIn) -> WorkflowPublishOut:
    """Save the workflow its user approved and make it live, at the revision they approved.

    Checked again, since an approval may wait for days: 409 ``stale_draft`` when
    the draft moved, 422 ``publish_invalid`` when it can no longer go live. One
    that waits for something only the user can give is saved, and what was live
    before stays. A draft another conversation's agent is building is a 404.
    """
    await require_builder(db, conversation_id, body)
    current = await draft_at(db, body.user_id, body.workflow_id, body.draft_rev)
    if current.origin == "agent" and current.status == "draft" and current.sourceConversationId != conversation_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workflow not found.")
    issues, needs = await _check(db, body.user_id, current.id, current.draft)
    if issues:
        raise publish_invalid(issues)
    if needs:
        kept = await keep_workflow(body.user_id, current.id)
        logger.info("workflow_saved_from_chat", "An approved workflow was saved and waits for its user",
                    workflow_id=current.id, needs=len(needs))
        return WorkflowPublishOut(live=False, liveVersionNo=kept.liveVersionNo, nextRuns=[], needs=needs)
    live = await publish_draft(db, body.user_id, current)
    return WorkflowPublishOut(live=True, liveVersionNo=live.liveVersionNo, nextRuns=list(_next_runs(live.schedule)),
                              needs=[])
