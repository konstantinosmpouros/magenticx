"""The card's mini graph of a workflow being built: its steps, what each works with, its connections.

The graph is in the answer's saved events and so also in a shared conversation. A
step therefore says only what stands for it (:func:`uses_of`): when it starts,
the tool, the model, the host. Never its arguments, a prompt, the rest of an
address, or who something is sent to.
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any
from urllib.parse import urlsplit

#: The longest value of ``uses`` (the event refuses a longer one as a whole).
_MAX_CHARS = 128


def _fixed(value: Any) -> str | None:
    """A short text that is known before the workflow runs; a template is not."""
    text = value.strip() if isinstance(value, str) else ""
    return text if text and len(text) <= _MAX_CHARS and "{{" not in text else None


def _starts(config: Mapping[str, Any]) -> dict[str, Any]:
    """When a schedule trigger starts the workflow, in the words of its own settings."""
    spec = config.get("schedule_spec")
    if not isinstance(spec, Mapping):
        return {}
    seconds = spec.get("interval_seconds")
    return {
        "cron": _fixed(spec.get("cron_expr")),
        "everySeconds": seconds if isinstance(seconds, int) and not isinstance(seconds, bool) and seconds > 0 else None,
        "runAt": _fixed(spec.get("run_at")),
    }


def _host(url: Any) -> str | None:
    """The address's host alone: a path or a user in it may be a secret."""
    if not isinstance(url, str):
        return None
    try:
        return _fixed(urlsplit(url.strip()).hostname)
    except ValueError:
        return None


def uses_of(node: Mapping[str, Any]) -> dict[str, Any]:
    """What the step works with, by its kind; empty when nothing is set yet, or nothing can be said."""
    config = node.get("config")
    if not isinstance(config, Mapping):
        return {}
    kind = node.get("kind")
    found: dict[str, Any] = {}
    if kind == "trigger.schedule":
        found = _starts(config)
    elif kind == "tool":
        tool = config.get("tool")
        found = {"tool": _fixed(tool.get("name")) if isinstance(tool, Mapping) else None}
    elif kind == "llm":
        found = {"model": _fixed(config.get("model"))}
    elif kind == "fetch":
        found = {"host": _host(config.get("url"))}
    return {key: value for key, value in found.items() if value is not None}


def graph_of(draft: Mapping[str, Any]) -> dict[str, Any]:
    """The steps (id, kind, label, what each ``uses``) and the connections, never a step's settings."""
    nodes = [
        {"id": str(node.get("id"))[:64], "kind": str(node.get("kind"))[:64], "label": str(node.get("label") or "")[:120],
         **({"uses": uses} if (uses := uses_of(node)) else {})}
        for node in draft.get("nodes") or [] if isinstance(node, dict)
    ][:50]
    edges = [
        {"source": str(edge.get("source"))[:64], "target": str(edge.get("target"))[:64],
         **({"branch": str(edge["branch"])[:32]} if edge.get("branch") else {})}
        for edge in draft.get("edges") or [] if isinstance(edge, dict)
    ][:200]
    return {"nodes": nodes, "edges": edges}


__all__ = ["graph_of", "uses_of"]
