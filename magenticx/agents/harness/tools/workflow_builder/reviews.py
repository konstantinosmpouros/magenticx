"""What is checked, and shown, before a workflow's build asks the user for something."""
from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping, Sequence
from typing import Any

from harness.tools.approval_policy import Reviewer
from harness.tools.workflow_builder import approval, step_tests
from harness.tools.workflow_builder.names import FINISH_TOOL_NAME, TEST_TOOL_NAME
from harness.tools.workflow_builder.session import STATE_KEY, WorkflowBuilds

_Check = Callable[[WorkflowBuilds, Mapping[str, Any], Sequence[Mapping[str, Any]]], Awaitable[dict[str, Any] | None]]


def workflow_reviewers(builds: WorkflowBuilds) -> dict[str, Reviewer]:
    """This run's, by tool name; the labels are a contract with the approval card."""

    def reviewer(label: str, check: _Check) -> Reviewer:
        async def reviewed(call: Mapping[str, Any], calls: Sequence[Mapping[str, Any]], request: Any) -> dict[str, Any] | None:
            builds.adopt(request.state.get(STATE_KEY))
            builds.writer = request.runtime.stream_writer
            return await check(builds, call, calls)

        return Reviewer(label, reviewed)

    return {FINISH_TOOL_NAME: reviewer("Workflow", approval.review),
            TEST_TOOL_NAME: reviewer("Workflow test", step_tests.review)}


__all__ = ["workflow_reviewers"]
