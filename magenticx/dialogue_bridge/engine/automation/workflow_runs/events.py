"""Shaping an engine event into the row it is stored as and the frame it is sent as.

Ids lifted into indexed columns are bounded, and an event past
``WORKFLOW_RUN_MAX_EVENT_BYTES`` is stored as a marker with a preview.
"""
from __future__ import annotations

import json
from typing import Any

from core.settings import settings
from engine.automation.workflow_runs.state import _MAX_ID_CHARS, HITL_INTERRUPT, _now
from schema import (
    WorkflowRunEventOut,
)


def _short_id(value: Any) -> str | None:
    if isinstance(value, (str, int)) and not isinstance(value, bool):
        text = str(value)
        return text[:_MAX_ID_CHARS] if text else None
    return None


def _bounded_payload(event: dict[str, Any]) -> dict[str, Any]:
    """The event as stored: itself, or — past ``WORKFLOW_RUN_MAX_EVENT_BYTES`` —
    a marker that keeps what the timeline needs (type, name, workflow block)
    plus a preview of the serialised original."""
    limit = settings.workflows.max_event_bytes
    encoded = json.dumps(event, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(encoded) <= limit:
        return event
    marker: dict[str, Any] = {
        "type": event.get("type"),
        "truncated": True,
        "originalBytes": len(encoded),
        "preview": encoded[: limit // 2].decode("utf-8", errors="ignore"),
    }
    if isinstance(event.get("name"), str):
        marker["name"] = event["name"][:_MAX_ID_CHARS]
    workflow = event.get("workflow")
    if isinstance(workflow, dict):
        marker["workflow"] = {k: _short_id(v) for k, v in workflow.items() if isinstance(k, str)}
    return marker


def _event_row(run_id: str, seq: int, event: dict[str, Any]) -> dict[str, Any]:
    workflow = event.get("workflow") if isinstance(event.get("workflow"), dict) else {}
    return {
        "run_id": run_id,
        "seq": seq,
        "type": str(event.get("type"))[:64],
        "node_id": _short_id(workflow.get("nodeId")),
        "execution_id": _short_id(workflow.get("executionId")),
        "parent_execution_id": _short_id(workflow.get("parentExecutionId")),
        "payload": _bounded_payload(event),
        "created_at": _now(),
    }


def _wire_event(row: dict[str, Any]) -> dict[str, Any]:
    """A persisted row as the event stream sends it (the run detail's shape)."""
    return WorkflowRunEventOut.model_validate(row).model_dump(mode="json")


def _is_interrupt(event: dict[str, Any]) -> bool:
    return event.get("type") == "CUSTOM" and event.get("name") == HITL_INTERRUPT

