"""Agent lookup for code that ``utils.agents`` itself loads (a seam that breaks an import cycle).

``utils.agents`` builds the registry by importing the agent packages, and an
agent may need the workflow engine (the Workflow builder does, plan 50 R10),
whose ``agent`` step and the async task runner in turn look agents up. They
look them up here instead of importing ``utils.agents``: it installs its two
lookups when it loads (:func:`install`), and calling one before that fails
closed with a ``LookupError`` rather than running without the registry.
"""
from __future__ import annotations

from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

Resolve = Callable[[str, "str | None"], Awaitable[Any]]
Candidates = Callable[[str, "str | None"], AsyncIterator[Any]]

_lookups: dict[str, Any] = {}


def install(resolve: Resolve, candidates: Candidates) -> None:
    """Set the lookups (``utils.agents`` calls this once, when it has loaded)."""
    _lookups["resolve"] = resolve
    _lookups["candidates"] = candidates


def _lookup(name: str) -> Any:
    found = _lookups.get(name)
    if found is None:
        raise LookupError("The agent registry is not loaded.")
    return found


async def resolve_agent_definition(slug: str, owner_user_id: str | None = None) -> Any:
    """``utils.agents.resolve_agent_definition``: a platform agent, or the owner's own."""
    return await _lookup("resolve")(slug, owner_user_id)


def definition_candidates(slug: str, owner_user_id: str | None = None) -> AsyncIterator[Any]:
    """``utils.agents.definition_candidates``: the definitions a pinned task tree may run on."""
    return _lookup("candidates")(slug, owner_user_id)


__all__ = ["definition_candidates", "install", "resolve_agent_definition"]
