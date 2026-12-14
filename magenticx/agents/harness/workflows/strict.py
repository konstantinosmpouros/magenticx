"""Strict validation — the extra rules a workflow must meet to be **published**.

``validate_spec`` decides whether a spec can be stored and compiled. A draft
may fail it (a draft is work in progress), and a draft that passes it may still
be unfinished: an empty required field, a ``TODO`` left in a URL, a template
that reads a step which never runs before it. Publish (plan 50 §3.4) — and the
builder agent later (§3.8.4) — hold the draft to these rules too, so what goes
live is fully parametrised.

Each rule reports node-addressed :class:`ValidationIssue` rows like the base
validator, so the builder pins them to the same nodes. Most are errors (they
block Publish); a side-effecting step with no Approval before it, and a
turned-off step, are ``warning`` rows — the owner is told, the publish goes
through.

The rules run only on a spec that already passed ``validate_spec`` (the node
instances exist and the graph is well formed); see :func:`strict_issues`.
"""
from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Iterator
from typing import Any

from pydantic import BaseModel

from harness.workflows.catalog import tool_catalog
from harness.workflows.errors import TemplateError
from harness.workflows.nodes import NODE_KINDS, WorkflowNode
from harness.workflows.nodes.agent_step import AgentNode
from harness.workflows.nodes.approval import ApprovalNode
from harness.workflows.nodes.fetch import FetchNode
from harness.workflows.nodes.llm import LlmNode
from harness.workflows.nodes.tool import ToolNode
from harness.workflows.spec import WorkflowSpec, type_matches
from harness.workflows.templating import PLACEHOLDER
from harness.workflows.validator import ValidationIssue, validate_spec

#: Text that marks an unfinished value. Kept narrow on purpose: a rule that
#: fires on real content (an HTML tag in a prompt, ``<`` in a comparison) would
#: block Publish for nothing.
_PLACEHOLDER_PATTERNS = (
    re.compile(r"\b(?:TODO|FIXME|TBD)\b"),
    re.compile(r"\bYOUR_[A-Z0-9_]+\b"),
    re.compile(r"<\s*your\b[^<>]*>", re.IGNORECASE),
    re.compile(r"^\s*<[^<>{}]{1,60}>\s*$"),
    re.compile(r"(?:^|[/.@])example\.(?:com|org|net)\b", re.IGNORECASE),
)

#: JSON Schema scalar types the native tool schemas use, mapped to ``type_matches``.
_SCHEMA_TYPES = {
    "string": "string", "number": "number", "integer": "number",
    "boolean": "boolean", "object": "object", "array": "array",
}


def strict_issues(spec: WorkflowSpec) -> list[ValidationIssue]:
    """Every strict problem of a spec that already passed ``validate_spec``.

    Errors and warnings together; a caller decides by ``severity``.
    """
    instances = _instances(spec)
    index_of = {node.id: index for index, node in enumerate(spec.nodes)}
    ancestors = _ancestors(spec)
    issues: list[ValidationIssue] = []
    for node_id, instance in instances.items():
        base = f"nodes[{index_of[node_id]}].config"
        name = instance.node.label or instance.label
        issues += _required_issues(node_id, base, name, instance.config)
        issues += _placeholder_issues(node_id, base, name, instance)
        issues += _upstream_issues(node_id, base, instance, ancestors.get(node_id, set()))
        issues += _branch_issues(spec, node_id, index_of[node_id], instance)
        if isinstance(instance, LlmNode):
            issues += _llm_issues(node_id, base, name, instance)
        if isinstance(instance, ToolNode):
            issues += _tool_issues(node_id, base, name, instance)
        issues += _side_effect_issues(node_id, index_of[node_id], name, instance, ancestors.get(node_id, set()), instances)
        issues += _disabled_issues(node_id, index_of[node_id], name, instance)
    return issues


def validate_strict(raw: Any) -> tuple[WorkflowSpec | None, list[ValidationIssue]]:
    """``validate_spec`` plus the strict rules: what Publish requires.

    ``(spec, warnings)`` when nothing blocks — the warnings still come back so
    the owner sees them — else ``(None, issues)``. The strict rules run only
    once the base checks pass: they need a well-formed graph to reason about.
    """
    spec, issues = validate_spec(raw)
    if spec is None:
        return None, issues
    issues = strict_issues(spec)
    return (None, issues) if has_errors(issues) else (spec, issues)


def has_errors(issues: list[ValidationIssue]) -> bool:
    """Whether any issue blocks (a warning never does)."""
    return any(issue.severity == "error" for issue in issues)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _instances(spec: WorkflowSpec) -> dict[str, WorkflowNode]:
    """One instance per node of a valid spec (configs already parsed once)."""
    return {node.id: NODE_KINDS[node.kind](node, spec) for node in spec.nodes}


def _ancestors(spec: WorkflowSpec) -> dict[str, set[str]]:
    """For each node, every node with a path to it (a loop's body reaches itself)."""
    incoming: dict[str, list[str]] = defaultdict(list)
    for edge in spec.edges:
        incoming[edge.target].append(edge.source)
    found: dict[str, set[str]] = {}
    for node in spec.nodes:
        seen: set[str] = set()
        stack = list(incoming[node.id])
        while stack:
            current = stack.pop()
            if current in seen:
                continue
            seen.add(current)
            stack.extend(incoming[current])
        found[node.id] = seen
    return found


def _strings(value: Any, path: str) -> Iterator[tuple[str, str]]:
    """Every string inside a JSON value, with its dotted path."""
    if isinstance(value, str):
        yield path, value
    elif isinstance(value, dict):
        for key, item in value.items():
            yield from _strings(item, f"{path}.{key}")
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from _strings(item, f"{path}[{index}]")


# ---------------------------------------------------------------------------
# Rules
# ---------------------------------------------------------------------------
def _required_issues(node_id: str, base: str, name: str, model: BaseModel, path: str = "") -> list[ValidationIssue]:
    """A required text field holding only spaces is not filled in.

    Walks nested models (a tool reference, a router case) the same way; a
    field the schema leaves optional may be empty.
    """
    issues: list[ValidationIssue] = []
    for field_name, field in type(model).model_fields.items():
        value = getattr(model, field_name)
        key = field.alias or field_name
        where = f"{path}.{key}" if path else key
        if field.is_required() and isinstance(value, str) and not value.strip():
            issues.append(ValidationIssue(node_id, f"{base}.{where}", f"{name}: `{key}` is required."))
        elif isinstance(value, BaseModel):
            issues += _required_issues(node_id, base, name, value, where)
        elif isinstance(value, list):
            for index, item in enumerate(value):
                if isinstance(item, BaseModel):
                    issues += _required_issues(node_id, base, name, item, f"{where}[{index}]")
    return issues


def _placeholder_issues(node_id: str, base: str, name: str, instance: WorkflowNode) -> list[ValidationIssue]:
    """Text left as a placeholder (``TODO``, ``<your channel>``, ``YOUR_KEY``, example.com).

    A kind's literal fields (``code``'s script) are skipped: a ``TODO`` comment
    in code is the author's business, not an unfilled value.
    """
    issues: list[ValidationIssue] = []
    for path, text in _strings(instance.config_template(), ""):
        bare = PLACEHOLDER.sub("", text)
        if any(pattern.search(bare) for pattern in _PLACEHOLDER_PATTERNS):
            field = path.lstrip(".")
            issues.append(ValidationIssue(node_id, f"{base}.{field}", f"{name}: `{field}` looks like a placeholder."))
    return issues


def _upstream_issues(
    node_id: str, base: str, instance: WorkflowNode, upstream: set[str]
) -> list[ValidationIssue]:
    """Every ``nodes.<id>`` a step reads must be a step that can run before it."""
    try:
        refs = instance.references()
    except TemplateError:
        return []  # already reported by the base validator
    issues: list[ValidationIssue] = []
    reported: set[str] = set()
    for ref in refs:
        target = ref.node_id
        if ref.root != "nodes" or target is None or target in upstream or target in reported:
            continue
        reported.add(target)
        issues.append(ValidationIssue(
            node_id, base, f"'{ref.text}' reads '{target}', which does not run before this step.",
        ))
    return issues


def _branch_issues(spec: WorkflowSpec, node_id: str, index: int, instance: WorkflowNode) -> list[ValidationIssue]:
    """Every branch a step can take leads somewhere."""
    wired = {edge.branch for edge in spec.edges if edge.source == node_id}
    return [
        ValidationIssue(node_id, f"nodes[{index}]", f"The '{branch}' branch is not connected to a step.")
        for branch in instance.branch_names()
        if branch not in wired
    ]


def _llm_issues(node_id: str, base: str, name: str, instance: WorkflowNode) -> list[ValidationIssue]:
    """Structured output needs at least one field to fill."""
    cfg = instance.config
    if cfg.output != "json":
        return []
    properties = (cfg.json_schema or {}).get("properties")
    if isinstance(properties, dict) and properties:
        return []
    return [ValidationIssue(node_id, f"{base}.json_schema", f"{name}: the JSON output needs at least one field.")]


def _tool_issues(node_id: str, base: str, name: str, instance: WorkflowNode) -> list[ValidationIssue]:
    """A native tool's required arguments are present and of the right type.

    MCP tools are resolved when the step runs (their schemas are not known
    here), so only native ones are checked. A templated value is typed at run
    time and is accepted.
    """
    cfg = instance.config
    if cfg.tool.source != "native":
        return []
    schema = next(
        (tool["inputSchema"] for tool in tool_catalog()["tools"] if tool["name"] == cfg.tool.name), None
    )
    if not isinstance(schema, dict):
        return []
    properties = schema.get("properties") if isinstance(schema.get("properties"), dict) else {}
    issues: list[ValidationIssue] = []
    for arg in schema.get("required") or []:
        value = cfg.args.get(arg)
        if value is None or (isinstance(value, str) and not value.strip()):
            issues.append(ValidationIssue(node_id, f"{base}.args.{arg}", f"{name}: the argument `{arg}` is required."))
    for arg, value in cfg.args.items():
        declared = _SCHEMA_TYPES.get((properties.get(arg) or {}).get("type"))
        if declared is None or value is None or (isinstance(value, str) and PLACEHOLDER.search(value)):
            continue
        if not type_matches(declared, value) or (declared == "number" and properties[arg]["type"] == "integer"
                                                  and isinstance(value, float) and not value.is_integer()):
            issues.append(ValidationIssue(
                node_id, f"{base}.args.{arg}", f"{name}: the argument `{arg}` must be of type {properties[arg]['type']}.",
            ))
    return issues


def _side_effect_issues(
    node_id: str,
    index: int,
    name: str,
    instance: WorkflowNode,
    upstream: set[str],
    instances: dict[str, WorkflowNode],
) -> list[ValidationIssue]:
    """A step that may change something outside the workflow — a POST fetch,
    an MCP tool, an agent whose approval mode lets its tools act unasked
    (``ask_selected`` / ``autopilot``) — with no Approval step before it is a
    warning, not an error: workflows run headless, so nobody is asked unless an
    Approval step (or the agent's own mode) asks."""
    agent = isinstance(instance, AgentNode)
    side_effect = (
        (isinstance(instance, FetchNode) and instance.config.method != "GET")
        or (isinstance(instance, ToolNode) and instance.config.tool.source == "mcp")
        or (agent and not instance.side_effects_covered())
    )
    if not side_effect or any(isinstance(instances.get(n), ApprovalNode) for n in upstream):
        return []
    message = (
        f"{name} runs an agent whose approval mode lets it change things without asking, "
        "and no Approval step comes before it."
        if agent else f"{name} can change things outside the workflow and no Approval step comes before it."
    )
    return [ValidationIssue(node_id, f"nodes[{index}]", message, severity="warning")]


def _disabled_issues(node_id: str, index: int, name: str, instance: WorkflowNode) -> list[ValidationIssue]:
    """A turned-off step goes live turned off: a warning, so it is a choice."""
    if not instance.settings.disabled:
        return []
    return [ValidationIssue(
        node_id, f"nodes[{index}].settings.disabled",
        f"{name} is turned off: it will not run, and passes its input on.",
        severity="warning",
    )]


__all__ = ["has_errors", "strict_issues", "validate_strict"]
