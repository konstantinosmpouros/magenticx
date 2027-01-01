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


#: What stands between the envelope's opening and the inner arguments, when they are an object.
_ARGUMENTS_FOLLOW = re.compile(r'\s*,\s*"arguments"\s*:\s*(?=\{)')


class StreamedEnvelope:
    """Reads a ``use_tool`` call while the model writes it: the inner tool's name, and its
    arguments as their own JSON text, fragment by fragment.

    Only the order every model writes, the name first and the arguments as an
    object. Anything else yields nothing, and the call is shown whole once it settles.
    """

    def __init__(self) -> None:
        self.name: str | None = None
        self._head = ""  # the envelope's text until the arguments begin
        self._inside = False  # the arguments have begun
        self._done = False  # and ended: what is left closes the envelope
        self._depth = 0
        self._in_string = False
        self._escaped = False

    def feed(self, fragment: str) -> str:
        """The part of ``fragment`` that belongs to the inner arguments."""
        if not self._inside:
            self._head += fragment
            self.name = self.name or streamed_name(self._head)
            opening = _STREAMED_NAME.match(self._head)
            start = _ARGUMENTS_FOLLOW.match(self._head, opening.end()) if opening else None
            if start is None:
                return ""
            self._inside, fragment, self._head = True, self._head[start.end():], ""
        return "" if self._done else fragment[:self._end(fragment)]

    def _end(self, text: str) -> int:
        """How much of ``text`` is before the brace that closes the arguments, that brace included."""
        for at, char in enumerate(text):
            if self._escaped:
                self._escaped = False
            elif self._in_string:
                self._escaped = char == "\\"
                self._in_string = char != '"'
            elif char == '"':
                self._in_string = True
            elif char in "{[":
                self._depth += 1
            elif char in "}]":
                self._depth -= 1
                if self._depth == 0:
                    self._done = True
                    return at + 1
        return len(text)


__all__ = ["DISCOVER_TOOLS_NAME", "LOAD_TOOLS_NAME", "USE_TOOL_NAME", "StreamedEnvelope", "real_call"]
