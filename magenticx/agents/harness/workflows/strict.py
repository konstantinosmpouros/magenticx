"""Strict validation — the extra rules a workflow must meet to be **published**.

``validate_spec`` decides whether a spec can be stored and compiled. A draft
may fail it (a draft is work in progress), and a draft that passes it may still
be unfinished: an empty required field, a ``TODO`` left in a URL, a template
that reads a step which never runs before it, or a field that step's output
never has. Publish (plan 50 §3.4) — and the builder agent later (§3.8.4) — hold
the draft to these rules too, so what goes live is fully parametrised.

Each rule reports node-addressed :class:`ValidationIssue` rows like the base
validator, so the builder pins them to the same nodes. Most are errors (they
block Publish). A side-effecting step with no Approval before it, a turned-off
step, and an output path that is suspect but not sure to fail are ``warning``
rows — the owner is told, the publish goes through.

The rules run only on a spec that already passed ``validate_spec`` (the node
instances exist and the graph is well formed); see :func:`strict_issues`.
"""
from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Collection, Iterator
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
from harness.workflows.nodes.trigger_schedule import MIN_INTERVAL_SECONDS, ScheduleTriggerNode
from harness.workflows.output_shape import find_miss
from harness.workflows.rules import MISSING_OK_OPS
from harness.workflows.spec import WorkflowSpec, type_matches
from harness.workflows.templating import BASE_ROOTS, PLACEHOLDER, Reference, parse_path
from harness.workflows.validator import ValidationIssue, validate_spec
from utils.cron import cron_gap_minutes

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


def strict_issues(spec: WorkflowSpec, *, warn_unasked: bool = True) -> list[ValidationIssue]:
    """Every strict problem of a spec that already passed ``validate_spec``.

    Errors and warnings together; a caller decides by ``severity``.
    ``warn_unasked`` is off where the user approves the workflow on a card that says
    what it changes outside (a build in the chat): the warning would say it again,
    to an agent that would then add steps nobody asked for.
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
        issues += _output_path_issues(node_id, base, instance, instances)
        issues += _branch_issues(spec, node_id, index_of[node_id], instance)
        if isinstance(instance, LlmNode):
            issues += _llm_issues(node_id, base, name, instance)
        if isinstance(instance, ToolNode):
            issues += _tool_issues(node_id, base, name, instance)
        if isinstance(instance, ScheduleTriggerNode):
            issues += _schedule_issues(node_id, base, instance)
        if warn_unasked:
            issues += _side_effect_issues(node_id, index_of[node_id], name, instance, ancestors.get(node_id, set()), instances)
        issues += _disabled_issues(node_id, index_of[node_id], name, instance)
    return issues


def validate_strict(raw: Any, *, warn_unasked: bool = True) -> tuple[WorkflowSpec | None, list[ValidationIssue]]:
    """``validate_spec`` plus the strict rules: what Publish requires.

    ``(spec, warnings)`` when nothing blocks — the warnings still come back so
    the owner sees them — else ``(None, issues)``. The strict rules run only
    once the base checks pass: they need a well-formed graph to reason about.
    """
    spec, issues = validate_spec(raw)
    if spec is None:
        return None, issues
    issues = strict_issues(spec, warn_unasked=warn_unasked)
    return (None, issues) if has_errors(issues) else (spec, issues)


def has_errors(issues: list[ValidationIssue]) -> bool:
    """Whether any issue blocks (a warning never does)."""
    return any(issue.severity == "error" for issue in issues)


def acts_outside(instance: WorkflowNode, read_only: Collection[str] = ()) -> bool:
    """Whether a step may change something outside the workflow: a fetch that is not
    a GET, an MCP tool, an agent whose approval mode lets its tools act unasked
    (``ask_selected`` / ``autopilot``).

    An MCP tool in ``read_only`` does not. Only a caller with the owner's servers
    open can tell which those are (a server marks them); without them every one counts.
    """
    if isinstance(instance, FetchNode):
        return instance.config.method != "GET"
    if isinstance(instance, ToolNode):
        return instance.config.tool.source == "mcp" and instance.config.tool.name not in read_only
    return isinstance(instance, AgentNode) and not instance.side_effects_covered()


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


def _schedule_issues(node_id: str, base: str, instance: ScheduleTriggerNode) -> list[ValidationIssue]:
    """A cron rule keeps the least time between two runs that an interval does.

    Here and not on the config: the stored spec is read again at every run
    start, and a version that is already live must keep running.
    """
    expr = instance.config.schedule_spec.cron_expr
    if expr is None or cron_gap_minutes(expr) * 60 >= MIN_INTERVAL_SECONDS:
        return []
    return [ValidationIssue(node_id, f"{base}.schedule_spec.cron_expr",
                            f"A workflow can run every {MIN_INTERVAL_SECONDS // 60} minutes at most.")]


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


def _output_path_issues(
    node_id: str, base: str, instance: WorkflowNode, instances: dict[str, WorkflowNode]
) -> list[ValidationIssue]:
    """Every path into a step's output must be one that output can have.

    An error when the step is sure to fail on it. A warning when it is not: a
    rule whose operator answers for a missing path (it can only ever say "not
    there"), or a field an ``llm`` step's schema does not name but allows. Only
    the strict rules say so, so a version that is already live keeps running: the
    bad path may sit on a branch it rarely takes. A turned-off step reads nothing.
    """
    if instance.settings.disabled:
        return []
    reads = [(ref, False) for ref in instance.template_references()]
    reads += [(parse_path(rule.path, roots=BASE_ROOTS), rule.op in MISSING_OK_OPS) for rule in instance.rules()]
    issues: dict[tuple[str, bool], ValidationIssue] = {}
    for ref, missing_ok in reads:
        source = instances.get(ref.node_id) if ref.node_id is not None else None
        problem = _output_path_problem(ref, source) if source is not None else None
        if problem is None:
            continue
        message, certain = problem
        if missing_ok and not certain:
            continue
        severity = "error" if certain and not missing_ok else "warning"
        issues.setdefault((ref.text, missing_ok), ValidationIssue(node_id, base, message, severity=severity))
    return list(issues.values())


def _output_path_problem(ref: Reference, source: WorkflowNode) -> tuple[str, bool] | None:
    """What is wrong with a ``nodes.<id>.output(s)…`` path, and whether that is
    certain; ``None`` when the path may resolve."""
    _, key, *path = ref.segments
    at = f"nodes.{source.id}.{key}"
    if key == "error" or not path:
        return None
    # A turned-off step passes on whatever it received.
    off = source.settings.disabled
    schema = {} if off else source.output_schema()
    if key == "outputs":
        index, *path = path
        if not index.isdigit():
            return f"'{ref.text}' does not exist: '{at}' is the list of every run's output. Read one as {at}.0, {at}.1 …", True
        at = f"{at}.{index}"
        schema = {} if off else source.history_schema()
    miss = find_miss(schema, path)
    if miss is None:
        return None
    parent = ".".join((at, *path[:miss.depth]))
    if miss.reason == "index":
        return f"'{ref.text}' does not exist: '{parent}' is a list. Read one item as {parent}.0, {parent}.1 …", True
    if miss.reason == "value":
        return f"'{ref.text}' does not exist: '{parent}' is a single value with no fields.", True
    fields = f"Its fields are: {', '.join(miss.fields)}." if miss.fields else "It has no fields."
    field = path[miss.depth]
    if not miss.certain:
        return f"'{ref.text}' may be missing: the schema of '{parent}' does not name '{field}'. {fields}", False
    message = f"'{ref.text}' does not exist: '{parent}' ({source.label}) has no field '{field}'. {fields}"
    # The path skipped the field that carries the result (a fetch's ``body``):
    # say where it most likely belongs, when it can be there.
    result = source.output_payload
    if miss.depth == 0 and result in miss.fields and find_miss(schema, [result, *path]) is None:
        message += f" Did you mean '{'.'.join((at, result, *path))}'?"
    return message, True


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
    """A step that may change something outside the workflow (:func:`acts_outside`)
    with no Approval step before it is a warning, not an error: workflows run
    headless, so nobody is asked unless an Approval step (or the agent's own
    mode) asks."""
    agent = isinstance(instance, AgentNode)
    if not acts_outside(instance) or any(isinstance(instances.get(n), ApprovalNode) for n in upstream):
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


__all__ = ["acts_outside", "has_errors", "strict_issues", "validate_strict"]
