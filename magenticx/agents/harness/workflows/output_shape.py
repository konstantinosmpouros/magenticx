"""What a step's output looks like, as JSON Schema, and whether a path can exist in it.

Each node class declares the fields its output always has (``output_fields``,
``WorkflowNode.output_schema``) next to the ``run`` that produces them. The
catalogue shows that declaration to whoever writes a workflow, and the strict
validator walks it (:func:`find_miss`) to report a reference such as
``nodes.weather.output.current`` before a run fails on it.

The walk only reports what is certain. ``{}`` is "nobody can say" (a fetched
body, a tool's result, a script's result), and anything below it passes. So
does a schema whose meaning depends on more than ``type``, ``properties``,
``additionalProperties`` and ``items`` (``$ref``, ``anyOf``, …): an ``llm``
step's schema is written by hand and may use all of JSON Schema.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

JsonSchema = dict[str, Any]

#: Keywords that can add fields or change what a value is; a schema using one is not judged.
_UNJUDGED = frozenset({
    "$ref", "$dynamicRef", "allOf", "anyOf", "oneOf", "not", "if", "dependentSchemas", "patternProperties", "prefixItems",
})


@dataclass(frozen=True)
class Miss:
    """The first segment of a path that is not there.

    ``depth`` is its index in the path, so ``path[:depth]`` did resolve.
    ``reason``: ``field`` (an object without that field; ``fields`` are the ones
    it has), ``index`` (a list read by something that is not a number) or
    ``value`` (plain text, a number or a yes/no: nothing is below it).
    ``certain`` is false when the object may hold fields its schema does not
    name (a hand-written schema that leaves extra fields allowed).
    """

    depth: int
    reason: Literal["field", "index", "value"]
    fields: tuple[str, ...] = ()
    certain: bool = True


def closed_object(fields: Mapping[str, JsonSchema]) -> JsonSchema:
    """An object with exactly these fields."""
    return {"type": "object", "properties": dict(fields), "additionalProperties": False}


def _types(schema: Mapping[str, Any]) -> set[str]:
    declared = schema.get("type")
    if isinstance(declared, str):
        return {declared}
    return {item for item in declared if isinstance(item, str)} if isinstance(declared, list) else set()


def find_miss(schema: Any, path: Sequence[str]) -> Miss | None:
    """Where ``path`` leaves ``schema``, or ``None`` when it may resolve.

    Mirrors ``templating.lookup``: objects are read by field, lists by a decimal
    index, and nothing else can be read into.
    """
    current = schema
    for depth, segment in enumerate(path):
        if not isinstance(current, Mapping) or _UNJUDGED & current.keys():
            return None
        types = _types(current)
        if not types or {"object", "array"} <= types:
            return None
        if "object" in types:
            properties = current.get("properties") or {}
            extra = current.get("additionalProperties", True)
            if segment in properties:
                current = properties[segment]
            elif extra is False:
                return Miss(depth, "field", tuple(properties))
            elif isinstance(extra, Mapping):
                current = extra
            else:
                return Miss(depth, "field", tuple(properties), certain=False) if properties else None
        elif "array" in types:
            if not segment.isdigit():
                return Miss(depth, "index")
            current = current.get("items")
        else:
            return Miss(depth, "value")
    return None


__all__ = ["JsonSchema", "Miss", "closed_object", "find_miss"]
