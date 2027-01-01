"""The names of the workflow tools. No imports of ours, so every layer can read them."""
from __future__ import annotations

BUILD_TOOL_NAME = "build_workflow"
NODE_SCHEMA_TOOL_NAME = "workflow_node_schema"
OPTIONS_TOOL_NAME = "workflow_options"
READ_TOOL_NAME = "workflow_read"
#: Makes a saved workflow the one a build changes.
OPEN_TOOL_NAME = "workflow_open"
PATCH_TOOL_NAME = "draft_patch"
#: Runs one step: the user approves it first, in every mode, when it changes something outside.
TEST_TOOL_NAME = "workflow_test_step"
#: Saves the workflow and puts it live: the user approves it first, in every mode.
FINISH_TOOL_NAME = "workflow_finish"

WORKFLOW_TOOL_NAMES: tuple[str, ...] = (
    BUILD_TOOL_NAME, NODE_SCHEMA_TOOL_NAME, OPTIONS_TOOL_NAME, READ_TOOL_NAME,
    OPEN_TOOL_NAME, PATCH_TOOL_NAME, TEST_TOOL_NAME, FINISH_TOOL_NAME,
)
#: Those that may ask, each only when its check has something to ask (``reviews``).
ASKING_TOOL_NAMES: frozenset[str] = frozenset({TEST_TOOL_NAME, FINISH_TOOL_NAME})

__all__ = [
    "ASKING_TOOL_NAMES",
    "BUILD_TOOL_NAME",
    "FINISH_TOOL_NAME",
    "NODE_SCHEMA_TOOL_NAME",
    "OPEN_TOOL_NAME",
    "OPTIONS_TOOL_NAME",
    "PATCH_TOOL_NAME",
    "READ_TOOL_NAME",
    "TEST_TOOL_NAME",
    "WORKFLOW_TOOL_NAMES",
]
