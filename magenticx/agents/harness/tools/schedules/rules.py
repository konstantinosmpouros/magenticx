"""Which of the two ways to make something run by itself: said here once.

The list of the group Automations brings it, when the agent is choosing, and
``build_workflow``'s result, its last chance to turn back. No imports of ours.
"""
from __future__ import annotations

SCHEDULE_OR_WORKFLOW = (
    "Schedule or workflow? One instruction an agent can carry out by itself, like finding the news and writing a "
    "brief of it, is a schedule, once or every day: create_schedule. A fixed chain of several steps, conditions, "
    "approvals between steps, a start that is not a time, or the user calling it a workflow: build_workflow. "
    "In doubt, a schedule."
)

__all__ = ["SCHEDULE_OR_WORKFLOW"]
