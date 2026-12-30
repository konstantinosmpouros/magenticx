"""The names of the three tools, and how a ``use_tool`` call reads as the call it stands for.

``use_tool`` is only the envelope a model writes a call in. Nobody else may see
it: the stream, the approval card and the records show the tool inside it. This
module has no imports of ours, so every layer can read a call through it.
"""
from __future__ import annotations

import json
import re
from collections.abc import Mapping
from typing import Any

DISCOVER_TOOLS_NAME = "discover_tools"
LOAD_TOOLS_NAME = "load_tools"
USE_TOOL_NAME = "use_tool"

#: The envelope's opening as it streams, once the tool's name is whole.
_STREAMED_NAME = re.compile(r'\A\s*\{\s*"name"\s*:\s*"([A-Za-z0-9_-]{1,64})"')


def _arguments(value: Any) -> dict[str, Any] | None:
    """The inner call's arguments; some models write the object as a JSON string."""
    if value is None:
        return {}
    if isinstance(value, str):
        if not value.strip():
            return {}
        try:
            value = json.loads(value)
        except ValueError:
            return None
    return dict(value) if isinstance(value, Mapping) else None


def real_call(name: Any, args: Any) -> tuple[Any, Any]:
    """``(name, args)`` of the call that is meant: the inner one of a ``use_tool`` call, else as given."""
    if name != USE_TOOL_NAME or not isinstance(args, Mapping):
        return name, args
    inner = args.get("name")
    arguments = _arguments(args.get("arguments"))
    if not isinstance(inner, str) or not inner or arguments is None:
        return name, args
    return inner, arguments


def streamed_name(text: str) -> str | None:
    """The tool a streaming ``use_tool`` call is for, from its first characters; None until it is known."""
    found = _STREAMED_NAME.match(text)
    return found.group(1) if found else None


__all__ = ["DISCOVER_TOOLS_NAME", "LOAD_TOOLS_NAME", "USE_TOOL_NAME", "real_call", "streamed_name"]
