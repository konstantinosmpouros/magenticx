"""What a remote MCP server's tool list must look like before a model sees it (plan 46 §8).

A tool's name, description and input schema all reach the model's context, so
a hostile server can use them for prompt injection ("tool poisoning") or to
blow up every request's size. Everything a server serves passes through here
first; this module is pure (no I/O) so the rules can be driven directly:

* **Names** match ``^[A-Za-z0-9_-]{1,64}$`` (the providers' own limit) or the
  tool is dropped.
* **Descriptions** lose control, zero-width and bidi characters and any
  HTML/XML-style markup (``<IMPORTANT>…``), and are cut to 1,024 characters.
* **Input schemas** above 32 KB (as JSON) or nested deeper than 8 (16 on one
  of the platform's own servers) are dropped with their tool.
* **Counts**: at most 100 tools per server (more drops the whole server) and
  300 per run.
* :func:`tools_hash` is the rug-pull check's fingerprint, the same function
  the bridge uses (copied verbatim, contract §2).
"""
from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections.abc import Mapping
from typing import Any

from mcp import types

#: A tool name a provider accepts.
TOOL_NAME = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
MAX_TOOL_NAME_CHARS = 64
MAX_DESCRIPTION_CHARS = 1024
MAX_SCHEMA_BYTES = 32 * 1024
MAX_SCHEMA_DEPTH = 8
#: For the platform's own servers, whose definitions we reviewed: an email inside Outlook's tools goes 13 deep.
OWN_SCHEMA_DEPTH = 16
MAX_TOOLS_PER_SERVER = 100
MAX_TOOLS_PER_RUN = 300

#: Characters that change how text renders without being visible: zero-width,
#: joiners, word joiner and invisible operators, the BOM, and every bidi
#: embedding / override / isolate mark.
_INVISIBLE = frozenset(
    "​‌‍‎‏⁠⁡⁢⁣⁤﻿؜"
    "‪‫‬‭‮⁦⁧⁨⁩᠎"
)
#: An HTML/XML-ish tag (``<IMPORTANT>``, ``</system>``, ``<!-- … -->``).
_MARKUP = re.compile(r"<!--.*?-->|<\s*/?\s*[A-Za-z!?][^<>]{0,256}>", re.DOTALL)
_SPACES = re.compile(r"[ \t]{2,}")
_BLANK_LINES = re.compile(r"\n{3,}")


def tools_hash(tools: list[dict]) -> str:
    """sha256 over the server's tool list as served (name, description, inputSchema), order-independent."""
    items = sorted(({"name": t.get("name"), "description": t.get("description") or "",
                     "inputSchema": t.get("inputSchema") or {}} for t in tools), key=lambda i: i["name"] or "")
    return hashlib.sha256(json.dumps(items, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


def served_tools_hash(tools: list[types.Tool]) -> str:
    """:func:`tools_hash` of the SDK's tool objects, exactly as the server served them."""
    return tools_hash([
        {"name": tool.name, "description": tool.description, "inputSchema": tool.inputSchema}
        for tool in tools
    ])


def valid_tool_name(name: Any) -> bool:
    """Whether ``name`` is a tool name every provider accepts."""
    return isinstance(name, str) and bool(TOOL_NAME.match(name))


def clean_description(text: Any) -> str:
    """A description fit for the model: no control, zero-width or bidi
    characters, no markup, whitespace tidied, at most 1,024 characters."""
    if not isinstance(text, str):
        return ""
    text = _MARKUP.sub(" ", text)
    kept = []
    for ch in text:
        if ch in _INVISIBLE:
            continue
        if ch in "\n\t":
            kept.append(ch)
            continue
        category = unicodedata.category(ch)
        # Cc control, Cf format (what _INVISIBLE missed), Co private use,
        # Cs surrogates, Cn unassigned.
        if category.startswith("C"):
            continue
        kept.append(ch)
    cleaned = _BLANK_LINES.sub("\n\n", _SPACES.sub(" ", "".join(kept))).strip()
    return cleaned[:MAX_DESCRIPTION_CHARS].rstrip()


def _depth(node: Any, limit: int) -> int:
    """Nesting depth of a JSON value, counting stops once past ``limit``."""
    if isinstance(node, Mapping):
        children = node.values()
    elif isinstance(node, list):
        children = node
    else:
        return 0
    deepest = 0
    for child in children:
        deepest = max(deepest, _depth(child, limit))
        if deepest > limit:
            break
    return 1 + deepest


def schema_acceptable(schema: Any, *, max_depth: int = MAX_SCHEMA_DEPTH) -> bool:
    """Whether an input schema is a JSON object within the size and depth caps."""
    if not isinstance(schema, Mapping):
        return False
    try:
        size = len(json.dumps(schema, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    except (TypeError, ValueError):
        return False
    if size > MAX_SCHEMA_BYTES:
        return False
    return _depth(schema, max_depth) <= max_depth


def drop_reason(tool: types.Tool, *, own: bool = False) -> str | None:
    """Why ``tool`` cannot be offered to a model, or ``None`` when it can (``own``: from a server of ours)."""
    if not valid_tool_name(tool.name):
        return "bad_name"
    if not schema_acceptable(tool.inputSchema, max_depth=OWN_SCHEMA_DEPTH if own else MAX_SCHEMA_DEPTH):
        return "bad_schema"
    return None


def sanitized(tool: types.Tool, *, name: str | None = None) -> types.Tool:
    """A copy of ``tool`` with its description cleaned (and renamed, if ``name``)."""
    update: dict[str, Any] = {"description": clean_description(tool.description)}
    if name is not None:
        update["name"] = name
    return tool.model_copy(update=update)


def prefixed_name(prefix: str, raw_name: str) -> str:
    """``<prefix>__<raw_name>``, cut to 64 characters with an 8-hex-character
    sha256 suffix when it would be longer (so two long names stay distinct)."""
    full = f"{prefix}__{raw_name}"
    if len(full) <= MAX_TOOL_NAME_CHARS:
        return full
    digest = hashlib.sha256(full.encode("utf-8")).hexdigest()[:8]
    return f"{full[:MAX_TOOL_NAME_CHARS - 9]}_{digest}"


__all__ = [
    "MAX_DESCRIPTION_CHARS",
    "MAX_SCHEMA_BYTES",
    "MAX_SCHEMA_DEPTH",
    "MAX_TOOLS_PER_RUN",
    "MAX_TOOLS_PER_SERVER",
    "clean_description",
    "drop_reason",
    "prefixed_name",
    "sanitized",
    "schema_acceptable",
    "served_tools_hash",
    "tools_hash",
    "valid_tool_name",
]
