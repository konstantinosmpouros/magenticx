"""The name a workflow keeps for a connector's tool, and the tool a name means.

In a chat a catalogue connector's tool has the server's own name
(``send_message``) until a second connector brings the same one; then both get
their connector's prefix. A stored workflow cannot depend on what else the user
has connected, so its steps keep the **full name**, always
``<connector>__<tool>``, which never changes.

One rule for everybody who reads such a name (the builder's tools, a step's
test, a run): the full name first; then the connector's key (``gmail/send_message``)
or the short name, when it means one tool only. Two are never chosen between.
"""
from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

from utils.mcp_sessions import META_FULL_NAME, META_KEY, META_SERVER


def _about(tool: Any, key: str) -> str:
    metadata = getattr(tool, "metadata", None)
    value = metadata.get(key) if isinstance(metadata, Mapping) else None
    return value if isinstance(value, str) else ""


def full_name(tool: Any) -> str:
    """``<connector>__<tool>``, whatever the tool is called in this run."""
    return _about(tool, META_FULL_NAME) or str(tool.name)


def tools_named(tools: Iterable[Any], name: str, server: str = "") -> list[Any]:
    """The tools ``name`` can mean, of the connector ``server`` when it is one's: one is
    the answer, none is an unknown name, and more need the full name."""
    tools = list(tools)
    exact = [tool for tool in tools if full_name(tool) == name]
    if exact:
        return exact
    found = [tool for tool in tools if name in (_about(tool, META_KEY), _about(tool, META_KEY).partition("/")[2], tool.name)]
    return [tool for tool in found if server and _about(tool, META_SERVER) == server] or found


__all__ = ["full_name", "tools_named"]
