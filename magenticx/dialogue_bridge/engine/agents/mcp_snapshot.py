"""A server's tool list as the registry keeps it: hygiene, the snapshot, the rug-pull diff (plan 46 §8).

A tool's name, description and input schema reach a model's context, so a
hostile server can use them for prompt injection ("tool poisoning") or to
blow up every request. The bridge stores only what passed these rules, and
shows only that in the Plugins page and on an agent's Tools tab:

* **Names** match ``^[A-Za-z0-9_-]{1,64}$`` or the tool is dropped.
* **Descriptions** lose control, zero-width and bidi characters and any
  HTML/XML-style markup, and are cut to 1,024 characters.
* **Input schemas** above 32 KB or nested deeper than 8 (16 on one of the
  platform's own servers) drop their tool.
* **Counts**: more than ``MCP_MAX_TOOLS_PER_SERVER`` (100) fails the server.

:func:`tools_hash` is the fingerprint of the list **as served** (contract §2:
the same function, verbatim, in the agents service). The snapshot keeps it as
``tools_hash``; a later list with another hash is a change the user must
review before the server's tools run again (OWASP MCP03, the rug pull).

Pure: no I/O, so the rules can be driven directly.
"""
from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

TOOL_NAME = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
MAX_DESCRIPTION_CHARS = 1024
MAX_SCHEMA_BYTES = 32 * 1024
MAX_SCHEMA_DEPTH = 8
#: For the platform's own servers, whose definitions we reviewed: an email inside Outlook's tools goes 13 deep.
OWN_SCHEMA_DEPTH = 16

#: Characters that change how text renders without being visible: zero-width,
#: joiners, word joiner and invisible operators, the BOM, and every bidi
#: embedding / override / isolate mark.
_INVISIBLE = frozenset(
    "​‌‍‎‏⁠⁡⁢⁣⁤﻿؜"
    "‪‫‬‭‮⁦⁧⁨⁩᠎"
)
_MARKUP = re.compile(r"<!--.*?-->|<\s*/?\s*[A-Za-z!?][^<>]{0,256}>", re.DOTALL)
_SPACES = re.compile(r"[ \t]{2,}")
_BLANK_LINES = re.compile(r"\n{3,}")


def tools_hash(tools: list[dict]) -> str:
    """sha256 over the server's tool list as served (name, description, inputSchema), order-independent."""
    items = sorted(({"name": t.get("name"), "description": t.get("description") or "",
                     "inputSchema": t.get("inputSchema") or {}} for t in tools), key=lambda i: i["name"] or "")
    return hashlib.sha256(json.dumps(items, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


def valid_tool_name(name: Any) -> bool:
    """Whether ``name`` is a tool name every model provider accepts."""
    return isinstance(name, str) and bool(TOOL_NAME.match(name))


def clean_description(text: Any) -> str:
    """A description fit for a model and a page: no control, zero-width or bidi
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
        if unicodedata.category(ch).startswith("C"):
            continue
        kept.append(ch)
    cleaned = _BLANK_LINES.sub("\n\n", _SPACES.sub(" ", "".join(kept))).strip()
    return cleaned[:MAX_DESCRIPTION_CHARS].rstrip()


def _depth(node: Any, limit: int) -> int:
    """Nesting depth of a JSON value; stops counting once past ``limit``."""
    if isinstance(node, Mapping):
        children = list(node.values())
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
    return size <= MAX_SCHEMA_BYTES and _depth(schema, max_depth) <= max_depth


def _schema_hash(schema: Any) -> str:
    return hashlib.sha256(
        json.dumps(schema or {}, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    ).hexdigest()[:16]


@dataclass(frozen=True)
class ServedTool:
    """One tool exactly as the server served it (the SDK's ``Tool`` fields we read)."""

    name: Any
    description: Any
    input_schema: Any
    read_only_hint: bool | None
    destructive_hint: bool | None

    def raw(self) -> dict[str, Any]:
        """The shape :func:`tools_hash` reads."""
        return {"name": self.name, "description": self.description, "inputSchema": self.input_schema}


@dataclass(frozen=True)
class Snapshot:
    """What survived the hygiene rules, and the fingerprint of the list as served."""

    tools: list[dict[str, Any]]
    tools_hash: str
    dropped_bad_name: int
    dropped_bad_schema: int


def build_snapshot(served: Sequence[ServedTool], *, own: bool = False) -> Snapshot:
    """The stored form of a server's tools: sanitised entries plus the served-list hash.

    Each entry: ``name``, ``description`` (cleaned), ``read_only`` and
    ``destructive`` (the server's own hints; MCP's defaults when absent —
    ``destructiveHint`` is true unless the tool is read-only) and
    ``schema_hash`` (to tell a changed tool from an unchanged one). ``own``:
    one of the platform's own servers, whose schemas may nest deeper.
    """
    tools: list[dict[str, Any]] = []
    bad_name = bad_schema = 0
    seen: set[str] = set()
    for tool in served:
        if not valid_tool_name(tool.name) or tool.name in seen:
            bad_name += 1
            continue
        if not schema_acceptable(tool.input_schema, max_depth=OWN_SCHEMA_DEPTH if own else MAX_SCHEMA_DEPTH):
            bad_schema += 1
            continue
        seen.add(tool.name)
        read_only = tool.read_only_hint is True
        destructive = False if read_only else (tool.destructive_hint is not False)
        tools.append({
            "name": tool.name,
            "description": clean_description(tool.description),
            "read_only": read_only,
            "destructive": destructive,
            "schema_hash": _schema_hash(tool.input_schema),
            "description_hash": _schema_hash(tool.description or ""),
        })
    tools.sort(key=lambda entry: entry["name"])
    return Snapshot(
        tools=tools,
        tools_hash=tools_hash([tool.raw() for tool in served]),
        dropped_bad_name=bad_name,
        dropped_bad_schema=bad_schema,
    )


def diff_tools(before: Sequence[Mapping[str, Any]], after: Sequence[Mapping[str, Any]]) -> dict[str, list[str]]:
    """What changed between two snapshots, by tool name: ``added``, ``removed``, ``changed``."""
    old = {str(t.get("name")): t for t in before}
    new = {str(t.get("name")): t for t in after}
    changed = [
        name for name in sorted(old.keys() & new.keys())
        if (old[name].get("schema_hash"), old[name].get("description_hash"),
            old[name].get("read_only"), old[name].get("destructive"))
        != (new[name].get("schema_hash"), new[name].get("description_hash"),
            new[name].get("read_only"), new[name].get("destructive"))
    ]
    return {
        "added": sorted(new.keys() - old.keys()),
        "removed": sorted(old.keys() - new.keys()),
        "changed": changed,
    }


__all__ = [
    "MAX_DESCRIPTION_CHARS",
    "ServedTool",
    "Snapshot",
    "build_snapshot",
    "clean_description",
    "diff_tools",
    "schema_acceptable",
    "tools_hash",
    "valid_tool_name",
]
