"""``condition`` — branch ``true`` / ``false`` on structured rules.

``rules`` are ``{path, op, value}`` triples (``harness/workflows/rules.py``)
combined with ``mode`` ``all`` or ``any``. Output: ``{"result": bool}``.
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any, ClassVar

from pydantic import Field

from harness.workflows.nodes.base import BRANCHING_ON_ERROR, NodeConfig, NodeContext, NodeResult, WorkflowNode
from harness.workflows.output_shape import JsonSchema
from harness.workflows.rules import MAX_RULES, MatchMode, Rule, evaluate_rules


class ConditionConfig(NodeConfig):
    """The rules and how they combine."""

    mode: MatchMode = Field(default="all", description="all = every rule must hold; any = at least one")
    rules: list[Rule] = Field(min_length=1, max_length=MAX_RULES)


class ConditionNode(WorkflowNode):
    """Two-way branch."""

    kind = "condition"
    label = "Condition"
    group = "flow"
    description = "Takes the 'true' or 'false' branch depending on rules over the run's data."
    Config = ConditionConfig
    on_error_modes = BRANCHING_ON_ERROR
    branches = ("true", "false")
    output_fields: ClassVar[dict[str, JsonSchema]] = {"result": {"type": "boolean", "description": "Whether the rules held."}}

    def rules(self) -> list[Rule]:
        return list(self.config.rules)

    async def run(self, state: Mapping[str, Any], ctx: NodeContext) -> NodeResult:
        result = evaluate_rules(ctx.config.rules, ctx.config.mode, ctx.scope)
        return NodeResult(output={"result": result}, branch="true" if result else "false")
