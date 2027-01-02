"""``draft_patch``'s typed operations, applied atomically to a draft (plan 50 R10).

The agent never writes a whole spec: it sends small, typed
operations — add a step, change its config, connect two steps … — and the
server applies them **all or nothing** to a copy of the draft. Any refused
operation refuses the patch (the draft is unchanged, the error names the
operation). The model never sets a position: the server lays the draft out
after every patch (``harness.workflows.layout``).

What is checked here is what makes a patch *applicable*: known step kinds,
ids that exist (or are free), connections between existing steps, the spec's
caps, and — for owner scoping — that an ``agent`` step names one of the
owner's agents, an ``llm`` step one of the owner's models, a ``tool`` step one
of the tools the owner may call, and a workflow trigger another of the owner's
workflows. Whether the draft is *publishable* (required fields, references,
branches) is strict validation's job, reported after the patch.
"""
from __future__ import annotations

import copy
import re
from typing import Annotated, Any, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError

from harness.workflows.field_errors import message_of
from harness.workflows.nodes import NODE_KINDS
from harness.workflows.spec import (
    BRANCH_PATTERN,
    MAX_EDGES,
    MAX_INPUTS,
    MAX_NODES,
    MAX_NOTE_CHARS,
    MAX_NOTES,
    NODE_ID_PATTERN,
    RESERVED_NAMES,
    InputSpec,
    NodeSettings,
)

#: Most operations in one patch.
MAX_OPS = 40
_NODE_ID = re.compile(NODE_ID_PATTERN)
_EDGE_ID_UNSAFE = re.compile(r"[^A-Za-z0-9_.:-]")


class PatchRefused(ValueError):
    """An operation cannot be applied; ``index`` is its position in the patch."""

    def __init__(self, index: int, message: str) -> None:
        super().__init__(message)
        self.index = index
        self.message = message


class _Op(BaseModel):
    model_config = ConfigDict(extra="forbid")


class AddNode(_Op):
    """Add a step; optionally connect it after another one (by ``branch``)."""

    op: Literal["add_node"]
    kind: str = Field(description="A step kind build_workflow listed, e.g. 'llm' or 'trigger.schedule'.")
    id: str | None = Field(default=None, description="Optional id (letters, digits, _ or -); one is made from the kind otherwise.")
    label: str | None = Field(default=None, max_length=120, description="Short name shown on the card, e.g. 'Summarize news'.")
    config: dict[str, Any] = Field(default_factory=dict, description="The step's config (see workflow_node_schema).")
    after: str | None = Field(default=None, description="Id of an existing step to connect from.")
    branch: str | None = Field(default=None, description="The branch of 'after' to connect from (condition: true/false …).")


class UpdateNode(_Op):
    """Change a step: merge keys into its config (null deletes a key), its label or its settings."""

    op: Literal["update_node"]
    id: str
    label: str | None = Field(default=None, max_length=120)
    config_patch: dict[str, Any] = Field(default_factory=dict, description="Top-level config keys to set; null removes a key.")
    settings_patch: dict[str, Any] = Field(default_factory=dict, description="Run settings to set: retry, on_error, timeout_seconds, disabled.")


class RemoveNode(_Op):
    """Remove a step and every connection to or from it."""

    op: Literal["remove_node"]
    id: str


class Connect(_Op):
    """Connect two existing steps (``branch`` for a step with branches)."""

    op: Literal["connect"]
    source: str
    target: str
    branch: str | None = None


class Disconnect(_Op):
    """Remove the connection(s) from ``source`` to ``target`` (only that branch's when given)."""

    op: Literal["disconnect"]
    source: str
    target: str
    branch: str | None = None


class SetInputs(_Op):
    """Replace the workflow's run inputs (what a manual run asks for)."""

    op: Literal["set_inputs"]
    inputs: list[dict[str, Any]] = Field(max_length=MAX_INPUTS)


class SetMeta(_Op):
    """Set the workflow's name, description or layout direction."""

    op: Literal["set_meta"]
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    direction: Literal["LR", "TB"] | None = None


class AddNote(_Op):
    """Add a sticky note to the canvas (an explanation for the user)."""

    op: Literal["add_note"]
    text: str = Field(min_length=1, max_length=MAX_NOTE_CHARS)


PatchOp = Annotated[
    Union[AddNode, UpdateNode, RemoveNode, Connect, Disconnect, SetInputs, SetMeta, AddNote],
    Field(discriminator="op"),
]
PATCH_OPS = TypeAdapter(list[PatchOp])
_OPS: dict[str, type[_Op]] = {
    "add_node": AddNode, "update_node": UpdateNode, "remove_node": RemoveNode, "connect": Connect,
    "disconnect": Disconnect, "set_inputs": SetInputs, "set_meta": SetMeta, "add_note": AddNote,
}
#: A step's run settings are their own operation, after the step is there.
_ELSEWHERE = dict.fromkeys(("settings", *NodeSettings.model_fields), "in an update_node of the step, inside settings_patch")


def wrong_operation(exc: ValidationError) -> str:
    """What is wrong with the first operation that is not one, and how it is written."""
    error = exc.errors()[0]
    loc = tuple(error.get("loc") or ())
    number = f"Operation {loc[0] + 1}" if loc and isinstance(loc[0], int) else "The operations"
    model = _OPS.get(str(loc[1])) if len(loc) > 1 else None
    if model is None:
        return f"{number}: {error['msg']}"
    path = ".".join(str(part) for part in loc[2:])
    return f"{number} ({loc[1]}{f', {path}' if path else ''}): {message_of({**error, 'loc': loc[2:]}, model, _ELSEWHERE)}"


def _node_index(draft: dict[str, Any], node_id: str) -> int | None:
    return next((i for i, n in enumerate(draft["nodes"]) if isinstance(n, dict) and n.get("id") == node_id), None)


def _free_id(draft: dict[str, Any], kind: str) -> str:
    """A free id made from the kind: ``llm``, ``llm_2`` … (``trigger.schedule`` → ``schedule``)."""
    base = re.sub(r"[^A-Za-z0-9_]", "_", kind.rsplit(".", 1)[-1]) or "step"
    if not base[0].isalpha():
        base = f"s_{base}"
    if base in RESERVED_NAMES:
        base = f"{base}_step"
    taken = {n.get("id") for n in draft["nodes"] if isinstance(n, dict)}
    if base not in taken:
        return base
    n = 2
    while f"{base}_{n}" in taken:
        n += 1
    return f"{base}_{n}"


def _edge_id(draft: dict[str, Any], source: str, target: str, branch: str | None) -> str:
    raw = _EDGE_ID_UNSAFE.sub("_", f"e-{source}-{target}" + (f"-{branch}" if branch else ""))[:120]
    taken = {e.get("id") for e in draft["edges"] if isinstance(e, dict)}
    if raw not in taken:
        return raw
    n = 2
    while f"{raw}-{n}" in taken:
        n += 1
    return f"{raw}-{n}"


def _check_branch(index: int, branch: str | None) -> None:
    if branch is not None and not re.match(BRANCH_PATTERN, branch):
        raise PatchRefused(index, f"Branch '{branch}' is not a valid branch name.")


def _connect(draft: dict[str, Any], index: int, source: str, target: str, branch: str | None) -> None:
    _check_branch(index, branch)
    for end in (source, target):
        if _node_index(draft, end) is None:
            raise PatchRefused(index, f"There is no step '{end}'.")
    if any(
        isinstance(e, dict) and e.get("source") == source and e.get("target") == target and e.get("branch") == branch
        for e in draft["edges"]
    ):
        raise PatchRefused(index, f"'{source}' is already connected to '{target}' that way.")
    if len(draft["edges"]) >= MAX_EDGES:
        raise PatchRefused(index, f"A workflow has at most {MAX_EDGES} connections.")
    edge: dict[str, Any] = {"id": _edge_id(draft, source, target, branch), "source": source, "target": target}
    if branch:
        edge["branch"] = branch
    draft["edges"].append(edge)


def _add_node(draft: dict[str, Any], index: int, op: AddNode, available: set[str]) -> str:
    cls = NODE_KINDS.get(op.kind)
    if cls is None:
        raise PatchRefused(index, f"Unknown step kind '{op.kind}'. Use one that build_workflow listed.")
    if op.kind not in available:
        raise PatchRefused(index, f"The '{op.kind}' step is not available on this deployment.")
    if len(draft["nodes"]) >= MAX_NODES:
        raise PatchRefused(index, f"A workflow has at most {MAX_NODES} steps.")
    node_id = op.id or _free_id(draft, op.kind)
    if not _NODE_ID.match(node_id) or node_id in RESERVED_NAMES:
        raise PatchRefused(index, f"'{node_id}' cannot be a step id (letters, digits, _ or -, starting with a letter).")
    if _node_index(draft, node_id) is not None:
        raise PatchRefused(index, f"There is already a step '{node_id}'.")
    node: dict[str, Any] = {"id": node_id, "kind": op.kind, "config": copy.deepcopy(op.config)}
    if op.label:
        node["label"] = op.label
    draft["nodes"].append(node)
    if op.after is not None:
        _connect(draft, index, op.after, node_id, op.branch)
    return node_id


def _update_node(draft: dict[str, Any], index: int, op: UpdateNode) -> str:
    at = _node_index(draft, op.id)
    if at is None:
        raise PatchRefused(index, f"There is no step '{op.id}'.")
    node = draft["nodes"][at]
    config = dict(node.get("config") or {})
    for key, value in op.config_patch.items():
        if value is None:
            config.pop(key, None)
        else:
            config[key] = copy.deepcopy(value)
    node["config"] = config
    if op.label is not None:
        node["label"] = op.label
    if op.settings_patch:
        merged = {**(node.get("settings") or {}), **op.settings_patch}
        try:
            node["settings"] = NodeSettings.model_validate(merged).model_dump(mode="json")
        except ValidationError as exc:
            raise PatchRefused(index, f"Invalid settings for '{op.id}': {message_of(exc.errors()[0], NodeSettings)}") from exc
    return op.id


def _remove_node(draft: dict[str, Any], index: int, op: RemoveNode) -> None:
    at = _node_index(draft, op.id)
    if at is None:
        raise PatchRefused(index, f"There is no step '{op.id}'.")
    del draft["nodes"][at]
    draft["edges"] = [e for e in draft["edges"] if not (isinstance(e, dict) and op.id in (e.get("source"), e.get("target")))]


def _set_inputs(draft: dict[str, Any], index: int, op: SetInputs) -> None:
    inputs = []
    for position, raw in enumerate(op.inputs):
        try:
            inputs.append(InputSpec.model_validate(raw).model_dump(mode="json"))
        except ValidationError as exc:
            raise PatchRefused(index, f"Input {position + 1} is invalid: {message_of(exc.errors()[0], InputSpec)}") from exc
    names = [i["name"] for i in inputs]
    if len(set(names)) != len(names):
        raise PatchRefused(index, "Two inputs have the same name.")
    draft["inputs"] = inputs


def apply_ops(draft: dict[str, Any], ops: list[Any], *, available: set[str]) -> tuple[dict[str, Any], set[str], list[str]]:
    """Apply ``ops`` to a copy of ``draft``.

    Returns ``(new draft, ids of the steps added or changed, one log line per
    op)``; raises :class:`PatchRefused` on the first operation that cannot be
    applied, leaving ``draft`` untouched. ``available`` are the step kinds this
    deployment can run.
    """
    if len(ops) > MAX_OPS:
        raise PatchRefused(MAX_OPS, f"At most {MAX_OPS} operations per patch.")
    work = copy.deepcopy(draft)
    work.setdefault("nodes", [])
    work.setdefault("edges", [])
    work.setdefault("notes", [])
    touched: set[str] = set()
    log: list[str] = []
    for index, op in enumerate(ops):
        if isinstance(op, AddNode):
            node_id = _add_node(work, index, op, available)
            touched.add(node_id)
            log.append(f"Added {op.label or node_id}")
        elif isinstance(op, UpdateNode):
            touched.add(_update_node(work, index, op))
            log.append(f"Updated {op.label or op.id}")
        elif isinstance(op, RemoveNode):
            _remove_node(work, index, op)
            touched.discard(op.id)
            log.append(f"Removed {op.id}")
        elif isinstance(op, Connect):
            _connect(work, index, op.source, op.target, op.branch)
            log.append(f"Connected {op.source} to {op.target}")
        elif isinstance(op, Disconnect):
            _check_branch(index, op.branch)
            before = len(work["edges"])
            work["edges"] = [
                e for e in work["edges"]
                if not (isinstance(e, dict) and e.get("source") == op.source and e.get("target") == op.target
                        and (op.branch is None or e.get("branch") == op.branch))
            ]
            if len(work["edges"]) == before:
                raise PatchRefused(index, f"'{op.source}' is not connected to '{op.target}'.")
            log.append(f"Disconnected {op.source} from {op.target}")
        elif isinstance(op, SetInputs):
            _set_inputs(work, index, op)
            log.append("Set the run inputs")
        elif isinstance(op, SetMeta):
            if op.name is not None:
                work["name"] = op.name.strip() or work.get("name")
            if op.description is not None:
                work["description"] = op.description
            if op.direction is not None:
                work["layout"] = {**(work.get("layout") or {}), "direction": op.direction}
            log.append("Named the workflow" if op.name else "Updated the workflow's details")
        elif isinstance(op, AddNote):
            if len(work["notes"]) >= MAX_NOTES:
                raise PatchRefused(index, f"A workflow has at most {MAX_NOTES} notes.")
            taken = {n.get("id") for n in work["notes"] if isinstance(n, dict)}
            note_id = next(f"note-{n}" for n in range(1, MAX_NOTES + 2) if f"note-{n}" not in taken)
            work["notes"].append({"id": note_id, "text": op.text})
            log.append("Added a note")
    return work, touched, log


__all__ = ["MAX_OPS", "PATCH_OPS", "PatchOp", "PatchRefused", "apply_ops", "wrong_operation"]
