"""The plain-data shapes of a task's run: its SSE frames, messages and ``TaskOut``.

Pure conversions with no state: the AG-UI events in a stream chunk, a
LangChain message as JSON data and back into graph input, a task's result as a
message list, and a task row in the ``TaskOut`` wire shape (§14.1).
"""
from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from harness.async_tasks.notification import to_human_message
from harness.async_tasks.specs import decode_path, display_path


def parse_sse_frames(frame: bytes | str) -> list[dict[str, Any]]:
    """The AG-UI events in one SSE chunk from ``BaseAgent.astream`` (``data: {...}``)."""
    text = frame.decode("utf-8", errors="replace") if isinstance(frame, bytes) else frame
    events: list[dict[str, Any]] = []
    for block in text.split("\n\n"):
        data = "\n".join(line[5:].lstrip() for line in block.splitlines() if line.startswith("data:"))
        if not data:
            continue
        try:
            parsed = json.loads(data)
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, dict):
            events.append(parsed)
    return events


def jsonable(value: Any) -> Any:
    """``value`` as plain JSON data (interrupt values may be models)."""
    return json.loads(json.dumps(value, default=lambda o: o.model_dump() if hasattr(o, "model_dump") else str(o)))


def task_out_from_row(task: Mapping[str, Any], usage: Mapping[str, int]) -> dict[str, Any]:
    """A task row as ``TaskOut`` (§14.1) data."""
    path = decode_path(task["subagent_path"])
    return {
        "task_id": task["task_id"],
        "conversation_id": task["conversation_id"],
        "user_id": task["user_id"],
        "parent_task_id": task.get("parent_task_id"),
        "root_run_id": task["root_run_id"],
        "branch_thread_id": task["branch_thread_id"],
        "spawned_by_message_id": task["root_run_id"],
        "depth": int(task["depth"]),
        "name": task.get("name") or (path[-1] if path else ""),
        "subagent_path": display_path(path),
        "description": task.get("description"),
        "model": task.get("model"),
        "status": task["status"],
        "result_preview": task.get("result_preview"),
        "error": task.get("error"),
        "usage": {key: int(value) for key, value in usage.items()},
        # The work that counts is the latest: a finished task that a message made
        # go on is timed from there, never over the time it stood idle.
        "started_at": task.get("reopened_at") or task["created_at"],
        "settled_at": task.get("settled_at"),
    }


def message_dict(message: Any) -> dict[str, Any]:
    """A LangChain message as plain data (``convert_to_messages`` reads it back)."""
    if hasattr(message, "model_dump"):
        return jsonable(message.model_dump())
    return jsonable(dict(message)) if isinstance(message, Mapping) else {"type": "ai", "content": str(message)}


def result_messages(task: Mapping[str, Any]) -> list[dict[str, Any]]:
    """A task's result as a message list: its final message, or nothing yet."""
    result = task.get("result")
    return [result] if isinstance(result, dict) else []


def message_text(message: Mapping[str, Any]) -> str:
    content = message.get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(str(b.get("text") or "") for b in content if isinstance(b, Mapping))
    return ""


def input_message(message: Mapping[str, Any]) -> Any:
    """A queued input as graph input: a notification keeps its metadata."""
    if message.get("additional_kwargs"):
        return to_human_message(message)
    return {"role": "user", "content": message.get("content")}
