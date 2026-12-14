"""Server-side auto-layout of a workflow draft (plan 50 R10).

The Workflow builder agent never places a step: after each of its patches the
server lays the draft out here, so the canvas opens readable. It is a small
port of the builder's own layered layout (``agentic_ui/.../lib/layout.ts``),
kept deliberately simpler — the user's "auto-layout" button refines it:

1. **Back-edges** (the edges that close a loop, found by a depth-first walk
   from the triggers) are left out, so the rest is a DAG.
2. **Ranks**: longest path from the roots; every forward edge moves at least
   one column (``LR``) or row (``TB``) on.
3. **Order** within a rank: by the mean position of the step's inputs, branch
   order breaking ties (a condition's ``true`` above its ``false``).
4. **Coordinates**: the card sizes the canvas uses (``nodeCard.ts``), snapped to
   its 16 px grid. Positions are the cards' top-left corners.

Pure: takes and returns plain spec dicts; an edge to an unknown step is ignored.
"""
from __future__ import annotations

from collections import defaultdict, deque
from typing import Any

from harness.workflows.nodes import NODE_KINDS

#: The canvas card (``NODE_CARD`` in ``nodeCard.ts``).
CARD_WIDTH = 240
CARD_HEADER = 64
BRANCH_ROW = 24
BRANCH_PADDING = 6
#: Gaps between ranks and between cards in one rank (``LAYOUT_GAP`` / ``LAYOUT_GAP_TB``).
GAP_LR = (160, 64)
GAP_TB = (16, 64)
GRID = 16


def _snap(value: float) -> float:
    return float(round(value / GRID) * GRID)


def _branches(node: dict[str, Any]) -> list[str]:
    """The step's branch handles, in the order its card lists them."""
    cls = NODE_KINDS.get(str(node.get("kind")))
    if cls is None:
        return []
    names = list(cls.branches)
    if cls.dynamic_branches:
        cases = (node.get("config") or {}).get("cases")
        named = [str(case.get("name")) for case in cases if isinstance(case, dict) and case.get("name")] \
            if isinstance(cases, list) else []
        names = [*named, *names]
    return names


def _height(node: dict[str, Any]) -> int:
    """The card's height: its header, plus its branch rows when it has any."""
    count = len(_branches(node))
    return CARD_HEADER + (count * BRANCH_ROW + 2 * BRANCH_PADDING if count else 0)


def _is_trigger(node: dict[str, Any]) -> bool:
    cls = NODE_KINDS.get(str(node.get("kind")))
    return bool(cls is not None and cls.is_trigger)


def _back_edges(ids: list[str], edges: list[dict[str, Any]], triggers: set[str]) -> set[int]:
    """Indexes of the edges that close a cycle (iterative DFS from the triggers first)."""
    out: dict[str, list[int]] = defaultdict(list)
    indegree = {node_id: 0 for node_id in ids}
    for index, edge in enumerate(edges):
        out[edge["source"]].append(index)
        indegree[edge["target"]] += 1
    roots = [i for i in ids if i in triggers] + [i for i in ids if i not in triggers and indegree[i] == 0] + ids
    state: dict[str, str] = {}
    back: set[int] = set()
    for root in roots:
        if root in state:
            continue
        state[root] = "open"
        stack: list[list[Any]] = [[root, 0]]
        while stack:
            top = stack[-1]
            children = out.get(top[0], [])
            if top[1] >= len(children):
                state[top[0]] = "done"
                stack.pop()
                continue
            index = children[top[1]]
            top[1] += 1
            target = edges[index]["target"]
            seen = state.get(target)
            if seen == "open":
                back.add(index)
            elif seen is None:
                state[target] = "open"
                stack.append([target, 0])
    return back


def layout_draft(draft: dict[str, Any]) -> dict[str, Any]:
    """The draft with every step's ``position`` set (direction from ``layout.direction``).

    Returns a new dict; the input is not changed. Notes keep their positions.
    """
    nodes = [dict(node) for node in draft.get("nodes") or [] if isinstance(node, dict) and node.get("id")]
    ids = [str(node["id"]) for node in nodes]
    known = set(ids)
    by_id = {str(node["id"]): node for node in nodes}
    edges = [
        edge for edge in draft.get("edges") or []
        if isinstance(edge, dict) and edge.get("source") in known and edge.get("target") in known
    ]
    triggers = {node_id for node_id, node in by_id.items() if _is_trigger(node)}
    back = _back_edges(ids, edges, triggers)
    forward = [e for i, e in enumerate(edges) if i not in back and e["source"] != e["target"]]

    incoming: dict[str, list[dict[str, Any]]] = {node_id: [] for node_id in ids}
    outgoing: dict[str, list[dict[str, Any]]] = {node_id: [] for node_id in ids}
    for edge in forward:
        incoming[edge["target"]].append(edge)
        outgoing[edge["source"]].append(edge)
    pending = {node_id: len(incoming[node_id]) for node_id in ids}
    rank = {node_id: 0 for node_id in ids}
    queue = deque(node_id for node_id in ids if pending[node_id] == 0)
    while queue:
        node_id = queue.popleft()
        for edge in outgoing[node_id]:
            rank[edge["target"]] = max(rank[edge["target"]], rank[node_id] + 1)
            pending[edge["target"]] -= 1
            if pending[edge["target"]] == 0:
                queue.append(edge["target"])

    ranks: dict[int, list[str]] = defaultdict(list)
    for node_id in ids:  # spec order first, so a re-layout is stable
        ranks[rank[node_id]].append(node_id)
    order: dict[str, float] = {}
    for level in sorted(ranks):
        def key(node_id: str) -> tuple[float, int]:
            sources = incoming[node_id]
            if not sources:
                return (float(ids.index(node_id)), 0)
            weights = []
            for edge in sources:
                branches = _branches(by_id[edge["source"]])
                slot = branches.index(edge["branch"]) if edge.get("branch") in branches else 0
                weights.append(order.get(edge["source"], 0.0) + slot / (len(branches) + 1))
            return (sum(weights) / len(weights), ids.index(node_id))
        ranks[level].sort(key=key)
        for index, node_id in enumerate(ranks[level]):
            order[node_id] = float(index)

    top_down = (draft.get("layout") or {}).get("direction") == "TB"
    gap = GAP_TB if top_down else GAP_LR
    positions: dict[str, dict[str, float]] = {}
    if top_down:
        y = 0.0
        for level in sorted(ranks):
            for index, node_id in enumerate(ranks[level]):
                positions[node_id] = {"x": _snap(index * (CARD_WIDTH + gap[0])), "y": _snap(y)}
            y += max(_height(by_id[node_id]) for node_id in ranks[level]) + gap[1]
    else:
        for level in sorted(ranks):
            y = 0.0
            for node_id in ranks[level]:
                positions[node_id] = {"x": _snap(level * (CARD_WIDTH + gap[0])), "y": _snap(y)}
                y += _height(by_id[node_id]) + gap[1]

    laid = []
    for node in draft.get("nodes") or []:
        if isinstance(node, dict) and node.get("id") in positions:
            laid.append({**node, "position": positions[str(node["id"])]})
        else:
            laid.append(node)
    return {**draft, "nodes": laid}


__all__ = ["layout_draft"]
