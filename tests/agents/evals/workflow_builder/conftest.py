"""Gate: nothing in this folder runs unless ``RUN_WORKFLOW_BUILDER_EVAL=1``.

The eval calls a model on the owner's key and needs a Postgres database, so
the normal ``pytest tests/agents`` run collects its runner test and skips it.
The pure parts (case loading, the grader, the judge's prompt and parser) are
tested from ``tests/agents/test_workflow_builder_eval_grader.py``, which runs
in the normal suite.
"""
from __future__ import annotations

import os
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
OPT_IN = "RUN_WORKFLOW_BUILDER_EVAL"


def eval_enabled() -> bool:
    """Whether the owner opted in to running the eval."""
    return os.environ.get(OPT_IN) == "1"


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    """Skip every test collected from this folder unless the eval is opted in."""
    if eval_enabled():
        return
    skip = pytest.mark.skip(reason=f"Workflow builder eval: set {OPT_IN}=1 to run it (costs model calls).")
    for item in items:
        if HERE in Path(str(item.path)).resolve().parents:
            item.add_marker(skip)
