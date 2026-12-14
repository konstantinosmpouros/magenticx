"""Compile a validated ``WorkflowSpec`` into a LangGraph ``StateGraph``.

One graph node per spec node — the node instance's wrapper
(``WorkflowNode.__call__``) is what runs. ``START`` leads to the trigger. A
branching node gets a conditional edge that reads the branch it recorded in
``state["nodes"][id]["branch"]``; a branch with no edge, or a node with no
outgoing edge, ends the run. A step with an error path (``on_error:
error_path``) records the ``error`` branch when it fails; a kind that does not
otherwise branch gets a conditional edge too — ``error`` to its error target,
anything else to its plain (success) targets. A node with several plain edges starts every
target at once (parallel paths, one LangGraph superstep); the edges into a
``join`` become one barrier edge, so it runs once, after every path arrived. The graph is compiled against a checkpointer — in
the service the process-wide durable ``AsyncPostgresSaver``, so an ``approval``
pause survives a restart exactly like an agent's HITL pause.

A **test run** (plan 50 §3.4) may enter and leave the graph at a step:
``start_at`` replaces the trigger as ``START``'s target (Execute step, Run from
here), and ``stop_at`` ends the run after that step — its outgoing edges are
replaced by one edge to ``END`` (and it no longer counts towards a join's
barrier). Everything else is wired exactly as for a full run.

Compiled graphs are cached by ``(workflow_id, ref, start_at, stop_at)``: ``ref``
is a version number (live) or ``"t:<snapshot id>"`` (a test snapshot), both
immutable, so their graphs are too — and the two namespaces never collide. The
cache is bounded (LRU) and keyed on the checkpointer it was compiled with, so a
different saver recompiles.
"""
from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass
from typing import Any

from langchain_core.runnables import RunnableConfig
from langgraph.graph import END, START, StateGraph

from harness.workflows.errors import WorkflowSpecInvalid
from harness.workflows.nodes import WorkflowNode
from harness.workflows.nodes.join import JoinNode
from harness.workflows.nodes.loop import LoopNode
from harness.workflows.spec import ERROR_BRANCH, WorkflowSpec
from harness.workflows.state import WorkflowState
from harness.workflows.validator import build_node_instances, validate_spec

#: Headroom over the computed step bound (LangGraph counts supersteps).
RECURSION_HEADROOM = 10
MAX_RECURSION_LIMIT = 2000
COMPILE_CACHE_SIZE = 64


@dataclass(frozen=True)
class CompiledWorkflow:
    """A runnable workflow: the compiled graph plus what the runner needs."""

    graph: Any
    spec: WorkflowSpec
    nodes: dict[str, WorkflowNode]
    recursion_limit: int


def recursion_limit_for(spec: WorkflowSpec, nodes: dict[str, WorkflowNode]) -> int:
    """An upper bound on supersteps: every node once, plus every node again per
    loop iteration any loop may grant. Cycles only exist through loops, so a
    correct run can never exceed it — hitting it means a bug, and stops the run."""
    loop_budget = sum(n.config.max_iterations for n in nodes.values() if isinstance(n, LoopNode))
    bound = len(spec.nodes) * (1 + loop_budget) + RECURSION_HEADROOM
    return min(bound, MAX_RECURSION_LIMIT)


def _node_callable(instance: WorkflowNode):
    """A plain coroutine function for LangGraph (it inspects the signature)."""

    async def run_node(state: dict, config: RunnableConfig) -> dict:
        return await instance(state, config)

    run_node.__name__ = f"workflow_node_{instance.id}"
    return run_node


def _router(node_id: str, targets: dict[str, str]):
    """The conditional edge of a branching node: its recorded branch → target."""

    def route(state: dict) -> str:
        branch = ((state.get("nodes") or {}).get(node_id) or {}).get("branch")
        return targets.get(branch, END)

    return route


def _error_router(node_id: str, error_target: str, plain: list[str]):
    """The conditional edge of a step that does not branch but has an error
    path: its ``error`` branch → the error target; otherwise (success, no
    branch recorded) every plain target, in parallel as plain edges would be —
    or the end when it has none."""

    def route(state: dict) -> str | list[str]:
        branch = ((state.get("nodes") or {}).get(node_id) or {}).get("branch")
        if branch == ERROR_BRANCH:
            return error_target
        return list(plain) if plain else END

    return route


def compile_workflow(
    spec: WorkflowSpec,
    *,
    checkpointer: Any,
    start_at: str | None = None,
    stop_at: str | None = None,
) -> CompiledWorkflow:
    """Build and compile the graph. The spec is re-validated: compiling an
    invalid spec is a bug upstream, and must not produce a half-wired graph.

    ``start_at`` / ``stop_at`` (test runs only) enter the graph at that step
    instead of the trigger, and end the run after that step.
    """
    _, issues = validate_spec(spec.model_dump(mode="json"))
    if issues:
        raise WorkflowSpecInvalid("; ".join(issue.message for issue in issues))
    nodes = build_node_instances(spec)
    for step in (start_at, stop_at):
        if step is not None and step not in nodes:
            raise WorkflowSpecInvalid(f"'{step}' is not a step of this workflow.")
    graph = StateGraph(WorkflowState)
    for node_id, instance in nodes.items():
        graph.add_node(node_id, _node_callable(instance))

    trigger = next(node_id for node_id, instance in nodes.items() if instance.is_trigger)
    graph.add_edge(START, start_at or trigger)

    branch_targets: dict[str, dict[str, str]] = {node_id: {} for node_id in nodes}
    plain_targets: dict[str, list[str]] = {node_id: [] for node_id in nodes}
    join_sources: dict[str, list[str]] = {node_id: [] for node_id, n in nodes.items() if isinstance(n, JoinNode)}
    for edge in spec.edges:
        if edge.source == stop_at:
            continue  # the run ends after the stop step (wired below)
        if edge.branch is not None:
            branch_targets[edge.source][edge.branch] = edge.target
        elif edge.target in join_sources:
            join_sources[edge.target].append(edge.source)
        else:
            plain_targets[edge.source].append(edge.target)
    for node_id, instance in nodes.items():
        if node_id == stop_at:
            graph.add_edge(node_id, END)
            continue
        error_target = branch_targets[node_id].get(ERROR_BRANCH) if instance.error_branch() else None
        if error_target is not None and not instance.branch_names():
            # A step that does not branch, with an error path: its plain edges
            # stay its success path. The validator keeps such a step off
            # parallel paths, so none of its plain targets is a join.
            plain = plain_targets[node_id]
            destinations = sorted({error_target, *plain, END})
            graph.add_conditional_edges(node_id, _error_router(node_id, error_target, plain), destinations)
            continue
        if instance.branch_names():
            targets = branch_targets[node_id]
            destinations = [*sorted(set(targets.values())), END]
            graph.add_conditional_edges(node_id, _router(node_id, targets), destinations)
            continue
        # Several plain edges: every target starts in the next superstep, in
        # parallel. Edges into a join are wired below, as its barrier.
        for target in plain_targets[node_id]:
            graph.add_edge(node_id, target)
        leads_to_join = any(node_id in sources for sources in join_sources.values())
        if not plain_targets[node_id] and not leads_to_join:
            graph.add_edge(node_id, END)
    # "Wait for all": one barrier edge from every path's last step, so the join
    # runs once, after the last of them (and again on a loop's next pass).
    for join_id, sources in join_sources.items():
        if sources:  # all of them may be cut by ``stop_at``
            graph.add_edge(sources, join_id)

    return CompiledWorkflow(
        graph=graph.compile(checkpointer=checkpointer),
        spec=spec,
        nodes=nodes,
        recursion_limit=recursion_limit_for(spec, nodes),
    )


CacheKey = tuple[str, int | str, str | None, str | None]
_CACHE: OrderedDict[CacheKey, tuple[int, CompiledWorkflow]] = OrderedDict()


def snapshot_ref(snapshot_id: str) -> str:
    """The cache ref of a test snapshot — never equal to a version number."""
    return f"t:{snapshot_id}"


def get_compiled(
    workflow_id: str,
    ref: int | str,
    spec: WorkflowSpec,
    *,
    checkpointer: Any,
    start_at: str | None = None,
    stop_at: str | None = None,
) -> CompiledWorkflow:
    """The compiled graph of one workflow version (``ref`` = its number) or test
    snapshot (``ref`` = :func:`snapshot_ref`), entered / left at ``start_at`` /
    ``stop_at``, from the LRU cache or fresh."""
    key: CacheKey = (workflow_id, ref, start_at, stop_at)
    cached = _CACHE.get(key)
    if cached is not None and cached[0] == id(checkpointer):
        _CACHE.move_to_end(key)
        return cached[1]
    compiled = compile_workflow(spec, checkpointer=checkpointer, start_at=start_at, stop_at=stop_at)
    _CACHE[key] = (id(checkpointer), compiled)
    _CACHE.move_to_end(key)
    while len(_CACHE) > COMPILE_CACHE_SIZE:
        _CACHE.popitem(last=False)
    return compiled


def forget_compiled(workflow_id: str) -> None:
    """Drop every cached version and snapshot of a workflow (it was deleted)."""
    for key in [k for k in _CACHE if k[0] == workflow_id]:
        _CACHE.pop(key, None)


__all__ = [
    "CompiledWorkflow",
    "compile_workflow",
    "forget_compiled",
    "get_compiled",
    "recursion_limit_for",
    "snapshot_ref",
]
