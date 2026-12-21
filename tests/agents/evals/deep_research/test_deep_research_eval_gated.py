"""The Deep Research eval as pytest tests: GATED (``RUN_DEEP_RESEARCH_EVAL=1``), never in CI.

Both run ``run_eval.py`` in a subprocess, so the suite's own fixtures cannot
leak into the run:

* ``test_dry_run_drives_the_harness_end_to_end`` — the scripted model and
  canned pages on two cases: the real agent and tools, both pauses and their
  answers, the card events, the report, the grader. Free, offline;
* ``test_the_full_eval`` — the real eval on the owner's key and web search
  server; needs ``RESEARCH_EVAL_MODEL``, ``RESEARCH_EVAL_PROVIDER_CREDENTIALS``
  and ``RESEARCH_EVAL_MCP_URL``. Fails when a target is missed.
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
    result = _run(["--dry-run", "--cases", "eu-ai-act-obligations,vector-db-choice", "--out", str(tmp_path)],
                  timeout=540)
    assert result.returncode == 0, result.stderr[-2000:]
    data = json.loads((tmp_path / "results.json").read_text(encoding="utf-8"))
    for transcript, grade in zip(data["transcripts"], data["grades"], strict=True):
        assert transcript["status"] == "done" and transcript["plan_confirmed"]
        assert grade["citations_valid"] and grade["template_ok"] and grade["asked_first"]
        assert grade["depth_template_applied"] and grade["within_budget"] and grade["coverage"] == 1.0
    assert data["summary"]["targets"]["citations_valid_rate"]


@pytest.mark.timeout(36000)
def test_the_full_eval(tmp_path):
    missing = [name for name in ("RESEARCH_EVAL_MODEL", "RESEARCH_EVAL_PROVIDER_CREDENTIALS",
                                 "RESEARCH_EVAL_MCP_URL") if not os.environ.get(name)]
    if missing:
        pytest.skip(f"not set: {', '.join(missing)}")
    out = Path(os.environ.get("RESEARCH_EVAL_OUT") or tmp_path)
    result = _run(["--out", str(out), "--fail-on-targets"], timeout=35000)
    assert (out / "summary.md").exists(), result.stderr[-2000:]
    assert result.returncode == 0, (out / "summary.md").read_text(encoding="utf-8")
