"""The names of the schedule tools. No imports of ours, so every layer can read them."""
from __future__ import annotations

LIST_TOOL_NAME = "list_schedules"
CREATE_TOOL_NAME = "create_schedule"
UPDATE_TOOL_NAME = "update_schedule"
DELETE_TOOL_NAME = "delete_schedule"

SCHEDULE_TOOL_NAMES: tuple[str, ...] = (LIST_TOOL_NAME, CREATE_TOOL_NAME, UPDATE_TOOL_NAME, DELETE_TOOL_NAME)

__all__ = ["CREATE_TOOL_NAME", "DELETE_TOOL_NAME", "LIST_TOOL_NAME", "SCHEDULE_TOOL_NAMES", "UPDATE_TOOL_NAME"]
