"""``trigger.workflow`` — the entry of a workflow that runs after another one finishes.

"Starts: After a workflow" (plan 50 R9, D8). The config names a **source**
workflow of the same owner and when to fire: when one of its live runs
``succeeded``, ``failed`` or finished ``either`` way. Like ``trigger.schedule``,
the node is the source of truth and runs no listener: on Publish the bridge
reads it back from the live spec into one ``workflow_triggers`` row, and the
bridge fires the workflow when a run of the source ends. The bridge also
enforces what the engine cannot see from one spec: the source is the owner's,
the chain has no cycle (A → B → A, any length) and a source has at most five
dependents. Test runs never fire it.

A fire sends no inputs (each input takes its default, so — while enabled —
every required input needs one, as for a schedule); the source run is passed
along and is the node's output: ``{trigger: "workflow", firedAt, inputs,
source: {workflowId, runId, status, output}}`` (``output`` is the source run's
result when it is small enough, else ``null``). Run by hand, the workflow
starts like any other: ``trigger: "manual"`` and ``source: null``. The config
is data, not templated.
"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import Field

from harness.workflows.nodes.base import NodeConfig, NodeContext, NodeResult, WorkflowNode

KIND = "trigger.workflow"
#: When a source run fires the dependent.
FIRE_ON = ("succeeded", "failed", "either")
WORKFLOW_ID_PATTERN = r"^[A-Za-z0-9_-]{1,128}$"


class WorkflowTriggerConfig(NodeConfig):
    """Which workflow, and on which outcome."""

    workflow_id: str = Field(
        min_length=1,
        max_length=128,
        pattern=WORKFLOW_ID_PATTERN,
        description="The workflow whose runs start this one (one of yours).",
        json_schema_extra={"x-widget": "workflow"},
    )
    on: Literal["succeeded", "failed", "either"] = Field(
        default="succeeded",
        description="Start when a run of that workflow succeeds, fails, or either.",
    )
    enabled: bool = Field(default=True, description="Off: the workflow keeps the trigger but never starts on it.")


class WorkflowTriggerNode(WorkflowNode):
    """Entry node of a workflow started by another one's run; does no work of its own."""

    kind = KIND
    label = "After a workflow"
    group = "trigger"
    description = "Starts the workflow when a run of another of your workflows finishes. Such runs use each input's default."
    is_trigger = True
    templated = False
    Config = WorkflowTriggerConfig

    def validate_semantics(self) -> list[tuple[str, str]]:
        """A fired run sends no inputs, so every required one needs a default (while enabled)."""
        config: WorkflowTriggerConfig = self.config
        if not config.enabled:
            return []
        return [
            (
                "enabled",
                f"A run started by another workflow can't fill the required input '{item.name}': "
                "give it a default in Settings › Inputs, or turn the trigger off.",
            )
            for item in self.spec.inputs
            if item.required and item.default is None
        ]

    async def run(self, state: Mapping[str, Any], ctx: NodeContext) -> NodeResult:
        fired = ctx.run.trigger_kind == "workflow"
        source = ctx.run.trigger_source if fired else None
        fired_at = ctx.run.fired_at or datetime.now(UTC).isoformat().replace("+00:00", "Z")
        return NodeResult(
            output={
                "trigger": "workflow" if fired else "manual",
                "firedAt": fired_at,
                "inputs": dict(state.get("input") or {}),
                "source": dict(source) if isinstance(source, Mapping) else None,
            }
        )


__all__ = ["FIRE_ON", "KIND", "WorkflowTriggerConfig", "WorkflowTriggerNode"]
