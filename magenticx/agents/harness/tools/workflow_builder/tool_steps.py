"""A ``tool`` step for a small model: taken as models write it, shown by example, its arguments listed short.

Models write a call in many shapes (``arguments`` inside ``tool``, a ``server`` beside
it), because every provider has its own. :func:`settle` puts the parts where they
belong, so a right idea is not refused for its shape. :func:`example` shows the one
shape there is with a real tool, and :func:`short_schema` keeps the names of the
arguments of a tool whose schema is too long to list: without them the model
believes that there are none.
"""
from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from typing import Any

from harness.tools.builtins import ToolCategory
from harness.tools.workflow_builder.options import StepOptions
from harness.workflows.nodes.tool import WORKFLOW_NATIVE_TOOLS

#: A listed tool's schema, as the model reads it.
MAX_LISTED_SCHEMA_BYTES = 4096
#: Where models write the arguments of a tool instead of ``args``.
_ARGUMENTS = ("args", "arguments", "parameters", "params", "input", "inputs")
#: How long the descriptions of a shortened schema may be, tried in turn.
_DESCRIPTION_CHARS = (160, 60, 0)
#: Arguments an earlier step's text usually fills.
_TEXTS = ("body", "text", "content", "message", "description", "query")
#: Arguments the example fills.
_EXAMPLE_ARGUMENTS = 4


def settle(draft: dict[str, Any], options: StepOptions) -> None:
    """Put the parts of each ``tool`` step where the step has them: ``tool`` with ``source`` and
    the tool's full ``name``, and ``args`` beside it. Also of the steps that were there before:
    one may still hold a short name. What does not fit stays, for the check to name."""
    for node in draft.get("nodes") or []:
        config = node.get("config") if isinstance(node, dict) else None
        if not isinstance(config, dict) or node.get("kind") != "tool":
            continue
        ref = config.get("tool")
        ref = {"name": ref} if isinstance(ref, str) else dict(ref) if isinstance(ref, dict) else None
        if ref is None:
            continue
        config = dict(config)
        for place, names in ((config, _ARGUMENTS[1:]), (ref, _ARGUMENTS)):
            for name in names:
                if isinstance(place.get(name), dict):
                    # A stored step has only ``args``, so this one was written now: it is the newer.
                    config["args"] = place.pop(name) or config.get("args") or {}
        server = [str(place.pop("server", None) or "") for place in (ref, config)]
        name = str(ref.get("name") or "")
        if name in WORKFLOW_NATIVE_TOOLS:
            ref.setdefault("source", "native")
        elif len(full := options.mcp_names(name, server[0] or server[1])) == 1:
            ref.update(name=full[0], source="mcp")
        node["config"] = {**config, "tool": ref}


def _size(value: Any) -> int:
    return len(json.dumps(value, ensure_ascii=False, default=str).encode("utf-8"))


def _brief(field: Any, description_chars: int) -> dict[str, Any]:
    """One argument's type, choices and the start of its description."""
    if not isinstance(field, dict):
        return {}
    brief = {key: field[key] for key in ("type", "enum") if key in field}
    if isinstance(field.get("items"), dict) and "type" in field["items"]:
        brief["items"] = {"type": field["items"]["type"]}
    text = " ".join(str(field.get("description") or "").split())
    return {**brief, "description": text[:description_chars]} if text and description_chars else brief


def short_schema(schema: Any) -> Any:
    """The schema, or the names, types and short descriptions of its arguments when it is long."""
    if _size(schema) <= MAX_LISTED_SCHEMA_BYTES:
        return schema
    fields = schema.get("properties") if isinstance(schema, dict) else None
    for chars in _DESCRIPTION_CHARS if isinstance(fields, dict) else ():
        short = {"type": "object", "properties": {name: _brief(field, chars) for name, field in fields.items()},
                 "required": schema.get("required") or [], "note": "Shortened: every argument is here."}
        if _size(short) <= MAX_LISTED_SCHEMA_BYTES:
            return short
    return {"type": "object", "note": "Too long to list. Use the arguments that the description names."}


def _value(name: str, field: Any, *, text: bool) -> Any:
    if text:
        return "{{nodes.write.output.text}}"
    kind = field.get("type") if isinstance(field, dict) else None
    filled = {"integer": 10, "number": 10, "boolean": True, "object": {}}.get(kind) if isinstance(kind, str) else None
    if filled is not None:
        return filled
    return [f"<{name}>"] if kind == "array" else f"<{name}>"


def example(found: Sequence[Mapping[str, Any]]) -> dict[str, Any] | None:
    """A whole ``add_node`` for one of the tools found, one that changes something when there is one."""
    tool = next((entry for entry in found if entry.get("category") != ToolCategory.READ.value), next(iter(found), None))
    schema = tool.get("inputSchema") if tool is not None else None
    fields = schema.get("properties") if isinstance(schema, dict) else None
    if tool is None or not isinstance(fields, dict) or not fields:
        return None
    text = next((name for name in _TEXTS if name in fields), None)
    wanted = [*(schema.get("required") or []), *([text] if text else []), *fields]
    names = [name for name in dict.fromkeys(wanted) if name in fields][:_EXAMPLE_ARGUMENTS]
    return {
        "op": "add_node", "id": "act", "kind": "tool", "label": "What it does", "after": "write",
        "config": {"tool": {"source": tool["source"], "name": tool["name"]},
                   "args": {name: _value(name, fields[name], text=name == text) for name in names}},
    }


__all__ = ["example", "settle", "short_schema"]
