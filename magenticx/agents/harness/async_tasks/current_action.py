"""What a background task is doing right now, for its card in the chat.

A task's full event stream is opened only by a screen that looks into the task.
Its card needs one line of it: the latest tool call, or that it is writing.
Sending just that over the conversation's own channel (``tasks:status`` → the
bridge → the page) keeps every card live without a connection per sub-agent; a
browser allows six to one host over HTTP/1.1.
"""
from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

#: The arguments only name the action ("Search the web for …"), so long values
#: (a file's content) are cut and long lists shortened.
_MAX_TEXT = 200
_MAX_ITEMS = 5

_WRITING_EVENTS = frozenset({"TEXT_MESSAGE_CHUNK", "TEXT_MESSAGE_CONTENT"})


def _short(value: Any) -> Any:
    """``value`` cut to what a title can use, at every depth."""
    if isinstance(value, str):
        return value[:_MAX_TEXT]
    if isinstance(value, Mapping):
        return {str(key): _short(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_short(item) for item in value[:_MAX_ITEMS]]
    return value


def _arguments(text: str) -> dict[str, Any]:
    """A call's arguments, or ``{}`` when they are not a JSON object."""
    try:
        value = json.loads(text) if text else {}
    except json.JSONDecodeError:
        return {}
    return _short(value) if isinstance(value, Mapping) else {}


class CurrentAction:
    """Follows one run's AG-UI events and says when its current action changes."""

    def __init__(self) -> None:
        # Calls whose arguments still stream: id → (name, the pieces so far).
        self._calls: dict[str, tuple[str, list[str]]] = {}
        self._writing = False

    def observe(self, event: Mapping[str, Any]) -> dict[str, Any] | None:
        """The new action (``{"kind": "tool", "name", "args"}`` or ``{"kind": "writing"}``), if ``event`` starts one."""
        kind = event.get("type")
        if kind in _WRITING_EVENTS:
            if self._writing or not str(event.get("delta") or "").strip():
                return None
            self._writing = True
            return {"kind": "writing"}
        call_id = str(event.get("toolCallId") or "")
        if kind == "TOOL_CALL_START":
            self._calls[call_id] = (str(event.get("toolCallName") or ""), [])
            return None
        if call_id not in self._calls:
            return None
        if kind == "TOOL_CALL_ARGS":
            self._calls[call_id][1].append(str(event.get("delta") or ""))
            return None
        if kind != "TOOL_CALL_END":
            return None
        name, pieces = self._calls.pop(call_id)
        self._writing = False
        return {"kind": "tool", "name": name, "args": _arguments("".join(pieces))}


__all__ = ["CurrentAction"]
