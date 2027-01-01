"""The Workflow builder eval as pytest tests: GATED (``RUN_WORKFLOW_BUILDER_EVAL=1``), never in CI.

Both run ``run_eval.py`` in a subprocess, so the suite's own fixtures (test
keys, a stub memory pool, the test model catalogue) cannot leak into the run:

* ``test_dry_run_drives_the_harness_end_to_end`` — the scripted model, the
  real workflow tools, ``ask_user`` pause and resume, the real store; needs
  ``WORKFLOW_EVAL_DATABASE_URL``, no provider;
* ``test_the_full_eval`` — the real eval on the owner's key; also needs
  ``WORKFLOW_EVAL_PROVIDER_CREDENTIALS`` and ``WORKFLOW_EVAL_MODEL``. It fails
  when a plan target is missed (``--fail-on-targets``).
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

RUNNER = Path(__file__).resolve().parent / "run_eval.py"


def _run(args: list[str], timeout: float) -> subprocess.CompletedProcess[str]:
    return subprocess.run([sys.executable, str(RUNNER), *args], capture_output=True, text=True,
                          timeout=timeout, check=False, env=dict(os.environ))


@pytest.mark.timeout(600)
def test_dry_run_drives_the_harness_end_to_end(tmp_path):
    if not os.environ.get("WORKFLOW_EVAL_DATABASE_URL"):
        pytest.skip("WORKFLOW_EVAL_DATABASE_URL is not set")
    result = _run(["--dry-run", "--out", str(tmp_path)], timeout=540)
    assert result.returncode == 0, result.stderr[-2000:]
    data = json.loads((tmp_path / "results.json").read_text(encoding="utf-8"))
    (transcript,) = data["transcripts"]
    (grade,) = data["grades"]
    assert transcript["status"] == "done" and transcript["ask_rounds"] and transcript["workflow_id"]
    assert transcript["tool_calls"]["draft_patch"] == 1 and transcript["draft"]["nodes"]
    assert grade["strict_valid"] and grade["required_complete"] and grade["kinds_ok"] and grade["shape_ok"]
    assert (tmp_path / "summary.md").read_text(encoding="utf-8").startswith("# Workflow builder eval")


@pytest.mark.timeout(7200)
def test_the_full_eval(tmp_path):
    missing = [name for name in ("WORKFLOW_EVAL_DATABASE_URL", "WORKFLOW_EVAL_PROVIDER_CREDENTIALS",
                                 "WORKFLOW_EVAL_MODEL") if not os.environ.get(name)]
    if missing:
        pytest.skip(f"not set: {', '.join(missing)}")
    out = Path(os.environ.get("WORKFLOW_EVAL_OUT") or tmp_path)
    result = _run(["--out", str(out), "--fail-on-targets"], timeout=7000)
    assert (out / "summary.md").exists(), result.stderr[-2000:]
    assert result.returncode == 0, (out / "summary.md").read_text(encoding="utf-8")
