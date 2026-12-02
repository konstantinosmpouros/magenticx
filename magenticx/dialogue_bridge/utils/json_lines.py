"""Parse JSON and remember the line every object key starts on.

The standard ``json`` module reports where a *syntax* error is, but not where
a valid document's keys are, and a review of an edited config file needs
both: "line 12: Local servers can't run in the cloud" is only useful with the
line. :func:`parse_with_lines` runs ``json.loads`` first (so the grammar, the
error messages and every edge case are the standard library's), then a small
scanner over the same text records the 1-based line of each key by its path
(a tuple of keys and list indexes) and the paths of keys that appear twice in
one object.

Generic: knows nothing of any feature.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from json.decoder import scanstring
from typing import Any

_WHITESPACE = re.compile(r"[ \t\n\r]*")
_NUMBER = re.compile(r"-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?")
_LITERALS = ("true", "false", "null")

Path = tuple[str | int, ...]


@dataclass
class ParsedJson:
    """The value, the line of every key by path, and the paths of duplicated keys."""

    value: Any
    lines: dict[Path, int] = field(default_factory=dict)
    duplicates: list[Path] = field(default_factory=list)

    def line(self, path: Path) -> int | None:
        """The line of ``path``'s key, or of its nearest ancestor that has one."""
        while path:
            if path in self.lines:
                return self.lines[path]
            path = path[:-1]
        return None


class JsonSyntaxError(ValueError):
    """Not JSON. ``line`` is where the standard parser stopped."""

    def __init__(self, message: str, line: int) -> None:
        super().__init__(message)
        self.message = message
        self.line = line


class _Scanner:
    """Walks valid JSON text once, recording key lines; trusts ``json.loads`` for validity."""

    def __init__(self, text: str, parsed: ParsedJson) -> None:
        self.text = text
        self.parsed = parsed
        self.pos = 0
        self._line_starts = [0] + [m.end() for m in re.finditer(r"\n", text)]

    def _line_at(self, pos: int) -> int:
        low, high = 0, len(self._line_starts) - 1
        while low < high:
            mid = (low + high + 1) // 2
            if self._line_starts[mid] <= pos:
                low = mid
            else:
                high = mid - 1
        return low + 1

    def _skip(self) -> None:
        self.pos = _WHITESPACE.match(self.text, self.pos).end()

    def value(self, path: Path) -> None:
        self._skip()
        ch = self.text[self.pos]
        if ch == "{":
            self._object(path)
        elif ch == "[":
            self._array(path)
        elif ch == '"':
            _, self.pos = scanstring(self.text, self.pos + 1)
        elif ch in "-0123456789":
            self.pos = _NUMBER.match(self.text, self.pos).end()
        else:
            for literal in _LITERALS:
                if self.text.startswith(literal, self.pos):
                    self.pos += len(literal)
                    break

    def _object(self, path: Path) -> None:
        self.pos += 1
        seen: set[str] = set()
        self._skip()
        if self.text[self.pos] == "}":
            self.pos += 1
            return
        while True:
            self._skip()
            start = self.pos
            key, self.pos = scanstring(self.text, self.pos + 1)
            child = (*path, key)
            if key in seen:
                self.parsed.duplicates.append(child)
            seen.add(key)
            self.parsed.lines[child] = self._line_at(start)
            self._skip()
            self.pos += 1  # ':'
            self.value(child)
            self._skip()
            if self.text[self.pos] == ",":
                self.pos += 1
                continue
            self.pos += 1  # '}'
            return

    def _array(self, path: Path) -> None:
        self.pos += 1
        self._skip()
        if self.text[self.pos] == "]":
            self.pos += 1
            return
        index = 0
        while True:
            self._skip()
            child = (*path, index)
            self.parsed.lines[child] = self._line_at(self.pos)
            self.value(child)
            self._skip()
            if self.text[self.pos] == ",":
                self.pos += 1
                index += 1
                continue
            self.pos += 1  # ']'
            return


def parse_with_lines(text: str) -> ParsedJson:
    """Parse ``text``; raise :class:`JsonSyntaxError` (with its line) when it is not JSON."""
    try:
        value = json.loads(text)
    except json.JSONDecodeError as exc:
        raise JsonSyntaxError(exc.msg, exc.lineno) from None
    except RecursionError:
        raise JsonSyntaxError("The JSON is nested too deeply", 1) from None
    parsed = ParsedJson(value=value)
    try:
        _Scanner(text, parsed).value(())
    except RecursionError:
        # Valid but absurdly deep: the value stands, its lines are unknown.
        parsed.lines.clear()
    return parsed


__all__ = ["JsonSyntaxError", "ParsedJson", "parse_with_lines"]
