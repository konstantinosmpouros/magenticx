"""Test-run planning: where a test run that enters at a step gets its state from.

A test run (plan 50 §3.4) runs a draft snapshot. Entered at the trigger it
starts like any run. Entered at a step (``start_at``) it needs the state that
step would have seen; there are two sources, both defined here:

**Run from here** — ``fork_from_thread_id``: a finished run is *forked* at the
checkpoint before the step's first execution. That checkpoint's state is copied
into the new run's fresh thread as its first checkpoint (copy-on-fork, as
:mod:`harness.checkpointer.fork` seeds a chat branch: the source thread is never
touched), and the run continues on the **draft** from that step. It is allowed
only when everything upstream of the step is unchanged between the run's spec
and the draft (:func:`changed_upstream`): the forked state must be what the
draft would have produced. The step itself may differ — fixing a step and
running from it is the point.

**Execute step / start without a fork** — the upstream data is assembled
(:func:`upstream_state`): for every step upstream of ``start_at``, its **pin**
if it has one, else its record from the **newest** of the given finished runs
(test or live, newest first) in which it ran without failing. The steps the
step *names* — its templates, rule paths and context list — must all be found;
the first one that is not is reported (:class:`MissingUpstream`), so the owner
knows which step to run first. Inputs and variables come from the newest of
those runs (inputs overlaid by the request's), else as a fresh run starts.

Nothing here reads or logs a value beyond building the state; errors name steps
only.
"""
from __future__ import annotations

import hashlib
from collections import defaultdict, deque
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any

from harness.workflows.compiler import CompiledWorkflow
from harness.workflows.nodes import WorkflowNode
from harness.workflows.nodes.join import JoinNode
from harness.workflows.spec import WorkflowSpec, canonical_json
from harness.workflows.state import FIXED_KEYS

#: Most finished runs a test run may draw upstream data from.
MAX_UPSTREAM_THREADS = 20


class TestRunRefused(Exception):
    """A test run that cannot start as asked. ``code`` is the client's key;
    ``node_ids`` the steps the message is about."""

    __test__ = False  # not a pytest class

    def __init__(self, code: str, message: str, node_ids: Iterable[str] = ()) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.node_ids = list(node_ids)


class MissingUpstream(TestRunRefused):
    """A step the entered step reads has no pin and no data in any recent run."""

    def __init__(self, node_id: str, label: str) -> None:
        super().__init__(
            "missing_upstream",
            f"'{label}' has no output to use yet. Run it first (or pin its output), then try again.",
            [node_id],
        )


# ---------------------------------------------------------------------------
# Graph helpers
# ---------------------------------------------------------------------------
def _incoming(spec: WorkflowSpec) -> dict[str, list[tuple[str, str | None]]]:
    incoming: dict[str, list[tuple[str, str | None]]] = defaultdict(list)
    for edge in spec.edges:
        incoming[edge.target].append((edge.source, edge.branch))
    return incoming


def upstream_depths(spec: WorkflowSpec, step: str) -> dict[str, int]:
    """Every step ``step`` can be reached from, with its distance (1 = a direct
    predecessor). Loops make a step upstream of itself; it is left out."""
    incoming = _incoming(spec)
    depths: dict[str, int] = {}
    queue: deque[tuple[str, int]] = deque([(step, 0)])
    while queue:
        node, depth = queue.popleft()
        for source, _branch in incoming.get(node, []):
            if source != step and source not in depths:
                depths[source] = depth + 1
                queue.append((source, depth + 1))
    return depths


def parallel_path_steps(spec: WorkflowSpec, instances: Mapping[str, WorkflowNode]) -> set[str]:
    """The steps on parallel paths (between a fork and its ``join``, both excluded).

    The validator guarantees each path is a straight chain ending at a join, so
    a walk along the single plain edge finds them.
    """
    plain_out: dict[str, list[str]] = defaultdict(list)
    for edge in spec.edges:
        if edge.branch is None:
            plain_out[edge.source].append(edge.target)
    steps: set[str] = set()
    for source, targets in plain_out.items():
        instance = instances.get(source)
        if len(targets) < 2 or instance is None or instance.branch_names():
            continue
        for target in targets:
            node, seen = target, set()
            while node not in seen and not isinstance(instances.get(node), JoinNode):
                seen.add(node)
                steps.add(node)
                following = plain_out.get(node) or []
                if len(following) != 1:
                    break
                node = following[0]
    return steps


def node_fingerprints(spec: WorkflowSpec) -> dict[str, str]:
    """A hash per step of everything that decides its output: kind, config,
    run settings and the edges into it (label and position are cosmetic). The
    trigger's also covers the declared inputs, which it outputs."""
    incoming = _incoming(spec)
    out: dict[str, str] = {}
    for node in spec.nodes:
        material: dict[str, Any] = {
            "kind": node.kind,
            "config": node.config,
            "settings": node.settings.model_dump(mode="json"),
            "in": sorted([source, branch or ""] for source, branch in incoming.get(node.id, [])),
        }
        if node.kind.startswith("trigger."):
            material["inputs"] = [item.model_dump(mode="json") for item in spec.inputs]
        out[node.id] = hashlib.sha256(canonical_json(material).encode("utf-8")).hexdigest()
    return out


def spec_hash(spec_json: Mapping[str, Any]) -> str:
    """The hash of a whole (normalized) spec — a snapshot's ``spec_hash``."""
    return hashlib.sha256(canonical_json(spec_json).encode("utf-8")).hexdigest()


def changed_upstream(source: WorkflowSpec, draft: WorkflowSpec, step: str) -> list[str]:
    """The steps upstream of ``step`` in the draft that are new or different
    from the run's spec, nearest first (empty: safe to fork)."""
    before = node_fingerprints(source)
    after = node_fingerprints(draft)
    depths = upstream_depths(draft, step)
    changed = [node for node in depths if before.get(node) != after.get(node)]
    return sorted(changed, key=lambda node: (depths[node], node))


def label_of(spec: WorkflowSpec, node_id: str) -> str:
    node = spec.node(node_id)
    return (node.label or node.id) if node is not None else node_id


def _named_steps(instance: WorkflowNode) -> list[str]:
    """The steps a step names in its templates, rule paths and context list
    (``nodes.<id>…`` reads), in first-read order."""
    named: list[str] = []
    for path in instance.reads():
        parts = path.split(".")
        if len(parts) >= 2 and parts[0] == "nodes" and parts[1] not in named:
            named.append(parts[1])
    return named


# ---------------------------------------------------------------------------
# Run from here: the fork point
# ---------------------------------------------------------------------------
async def fork_point_values(source: CompiledWorkflow, thread_id: str, step: str) -> dict[str, Any]:
    """The state of a finished run's thread at the checkpoint before ``step``'s
    first execution. Raises :class:`TestRunRefused` (``step_not_reached``) when
    the run never got there.

    Read through the source run's own compiled graph (the spec it ran), whose
    ``next`` is what tells "about to run ``step``" apart; the history comes
    newest first, so the last match is the earliest.
    """
    config = {"configurable": {"thread_id": thread_id}}
    found: dict[str, Any] | None = None
    async for snapshot in source.graph.aget_state_history(config):
        if step in tuple(snapshot.next or ()) and snapshot.values:
            found = dict(snapshot.values)
    if found is None:
        raise TestRunRefused(
            "step_not_reached",
            "That run never reached this step, so there is nothing to continue from. Use Execute step instead.",
            [step],
        )
    return {key: found[key] for key in FIXED_KEYS if key in found}


# ---------------------------------------------------------------------------
# Execute step: upstream data from pins and recent runs
# ---------------------------------------------------------------------------
async def thread_values(checkpointer: Any, thread_ids: Iterable[str]) -> list[dict[str, Any]]:
    """The latest state of each thread that has one, in the order given (newest run first).

    Read straight from the checkpointer: only the plain channel values are
    needed, not the graph that wrote them.
    """
    out: list[dict[str, Any]] = []
    for thread_id in list(thread_ids)[:MAX_UPSTREAM_THREADS]:
        saved = await checkpointer.aget_tuple({"configurable": {"thread_id": thread_id, "checkpoint_ns": ""}})
        values = ((saved.checkpoint or {}).get("channel_values") if saved is not None else None) or {}
        if isinstance(values, Mapping) and values:
            out.append(dict(values))
    return out


def _usable(record: Any) -> bool:
    return isinstance(record, Mapping) and record.get("error") is None and "output" in record


def upstream_state(
    spec: WorkflowSpec,
    instances: Mapping[str, WorkflowNode],
    step: str,
    *,
    pins: Mapping[str, Any],
    runs: list[dict[str, Any]],
    persisted: Mapping[str, Any],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """``(state, raw_inputs)`` for a test run entered at ``step`` without a fork.

    ``state`` is a full initial state (``input`` left to the caller, who
    coerces ``raw_inputs`` overlaid by the request's): a record for every
    upstream step found (pin first, else the newest run's), ordered farthest
    first in ``history`` so the nearest predecessor is the newest. Raises
    :class:`MissingUpstream` for the first step ``step`` names that has neither.
    """
    depths = upstream_depths(spec, step)
    order = {node.id: index for index, node in enumerate(spec.nodes)}
    records: dict[str, dict[str, Any]] = {}
    for node_id in depths:
        instance = instances.get(node_id)
        if node_id in pins and instance is not None and instance.pinnable():
            pin = pins[node_id]
            records[node_id] = {
                "output": pin, "outputs": [pin], "branch": None, "executionId": f"{node_id}#1",
                "error": None, "skipped": False, "pinned": True,
            }
            continue
        for values in runs:
            record = (values.get("nodes") or {}).get(node_id)
            if _usable(record):
                records[node_id] = dict(record)
                break
    for named in _named_steps(instances[step]):
        if named != step and named not in records:
            raise MissingUpstream(named, label_of(spec, named))

    ordered = sorted(records, key=lambda node: (-depths[node], order.get(node, 0)))
    newest = runs[0] if runs else {}
    variables = {name: persisted[name] for name in spec.kept_variables() if name in persisted}
    current = newest.get("vars") or {}
    variables.update({name: current[name] for name in spec.variables() if name in current})
    history = [{"node": node, "executionId": records[node].get("executionId") or f"{node}#1"} for node in ordered]
    state = {
        "vars": variables,
        "nodes": records,
        "iterations": {},
        "trace": {"loops": [], "last": history[-1]["executionId"] if history else None},
        "history": history,
        "conversations": {},
    }
    declared = {item.name for item in spec.inputs}
    raw_inputs = {k: v for k, v in (newest.get("input") or {}).items() if k in declared}
    return state, raw_inputs


@dataclass(frozen=True)
class TestPlan:
    """What a test run asked for, checked against its snapshot."""

    __test__ = False  # not a pytest class

    start_at: str | None
    stop_at: str | None


def check_steps(
    spec: WorkflowSpec, instances: Mapping[str, WorkflowNode], start_at: str | None, stop_at: str | None
) -> TestPlan:
    """Refuse an entry / exit step that is not in the snapshot, and a run that
    would enter inside parallel paths and go on (its join would wait forever
    for the paths it skipped). Entering at the trigger is a plain start."""
    for name, step in (("start_at", start_at), ("stop_at", stop_at)):
        if step is not None and step not in instances:
            raise TestRunRefused("unknown_step", f"'{step}' is not a step of this workflow ({name}).", [step])
    if start_at is not None and instances[start_at].is_trigger:
        start_at = None
    if start_at is not None and start_at != stop_at and start_at in parallel_path_steps(spec, instances):
        raise TestRunRefused(
            "start_in_parallel_path",
            "A test run can't start inside parallel paths. Start it at the step before they split, "
            "or use Execute step.",
            [start_at],
        )
    return TestPlan(start_at=start_at, stop_at=stop_at)


__all__ = [
    "MAX_UPSTREAM_THREADS",
    "MissingUpstream",
    "TestPlan",
    "TestRunRefused",
    "changed_upstream",
    "check_steps",
    "fork_point_values",
    "label_of",
    "node_fingerprints",
    "parallel_path_steps",
    "spec_hash",
    "thread_values",
    "upstream_depths",
    "upstream_state",
]
