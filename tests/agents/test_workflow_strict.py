"""Strict validation — what Publish requires beyond ``validate_spec`` (plan 50 §3.8.4).

Pinned, rule by rule (each on an otherwise valid spec):

* a required text field holding only spaces is not filled in;
* placeholder text (``TODO``, ``YOUR_…``, ``<your …>``, example.com) is
  refused, but not inside a template and not in ``code``'s script;
* a ``nodes.<id>`` reference must name a step that can run before the reader
  (a loop's body may read itself);
* every branch of a branching step is connected;
* JSON output needs at least one field; a native tool's required arguments
  are present and typed;
* a side-effecting step (POST fetch, MCP tool) with no Approval before it is a
  **warning**: ``validate_strict`` still returns the spec;
* the base validator's issues come first and stop there; every issue carries
  ``severity``.
"""
from __future__ import annotations

import copy
import importlib
import itertools
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

EXAMPLE = Path(__file__).resolve().parent / "fixtures" / "workflows" / "fetch_loop_approval.json"


@pytest.fixture
def wf(agents_service):
    return SimpleNamespace(
        strict=importlib.import_module("harness.workflows.strict"),
        validator=importlib.import_module("harness.workflows.validator"),
    )


def _example() -> dict:
    return json.loads(EXAMPLE.read_text(encoding="utf-8"))


def _chain(*steps: dict, edges: list[dict] | None = None) -> dict:
    """Manual trigger → steps in order → end (plain edges unless given)."""
    nodes = [{"id": "start", "kind": "trigger.manual", "config": {}}, *steps, {"id": "done", "kind": "end", "config": {}}]
    if edges is None:
        ids = [n["id"] for n in nodes]
        edges = [{"id": f"e{i}", "source": a, "target": b} for i, (a, b) in enumerate(itertools.pairwise(ids))]
    return {"version": 1, "name": "Flow", "inputs": [], "nodes": nodes, "edges": edges}


def _fetch(node_id: str = "get", **config) -> dict:
    return {"id": node_id, "kind": "fetch", "config": {"url": "https://api.acme.test/items", **config}}


def _messages(issues) -> list[str]:
    return [issue.message for issue in issues]


def test_the_example_is_strict_valid(wf):
    spec, issues = wf.strict.validate_strict(_example())
    assert spec is not None and issues == []


def test_base_issues_come_first_and_carry_severity(wf):
    raw = _example()
    raw["nodes"][1]["config"]["url"] = "{{input.nope}}"
    spec, issues = wf.strict.validate_strict(raw)
    assert spec is None and issues
    assert issues[0].as_dict()["severity"] == "error"
    assert set(issues[0].as_dict()) == {"nodeId", "path", "message", "severity"}


def test_a_blank_required_field_is_not_filled_in(wf):
    raw = _chain({"id": "ask", "kind": "approval", "label": "Ask", "config": {"message": "   "}},
                 edges=[{"id": "e1", "source": "start", "target": "ask"},
                        {"id": "e2", "source": "ask", "target": "done", "branch": "approved"},
                        {"id": "e3", "source": "ask", "target": "done2", "branch": "rejected"}])
    raw["nodes"].append({"id": "done2", "kind": "end", "config": {}})
    spec, issues = wf.strict.validate_strict(raw)
    assert spec is None
    [issue] = issues
    assert issue.node_id == "ask" and issue.path == "nodes[1].config.message"
    assert issue.message == "Ask: `message` is required."


@pytest.mark.parametrize("url", [
    "https://api.example.com/v1",
    "https://YOUR_HOST/items",
    "https://acme.test/<your channel>",
    "https://acme.test/TODO",
])
def test_placeholder_text_is_refused(wf, url):
    spec, issues = wf.strict.validate_strict(_chain(_fetch(url=url)))
    assert spec is None
    assert _messages(issues) == ["HTTP request: `url` looks like a placeholder."]
    assert issues[0].path == "nodes[1].config.url"


def test_a_placeholder_inside_a_template_or_a_script_is_fine(wf):
    raw = _chain(_fetch(url="https://acme.test/{{input.YOUR_HOST}}"))
    raw["inputs"] = [{"name": "YOUR_HOST", "type": "string", "default": "x"}]
    spec, issues = wf.strict.validate_strict(raw)
    assert spec is not None and issues == []


def test_a_reference_must_read_a_step_that_runs_before(wf):
    raw = _chain(_fetch("first"), {"id": "note", "kind": "set", "config": {"values": {"v": "{{nodes.later.output}}"}}},
                 _fetch("later"))
    spec, issues = wf.strict.validate_strict(raw)
    assert spec is None
    [issue] = issues
    assert issue.node_id == "note"
    assert issue.message == "'nodes.later.output' reads 'later', which does not run before this step."


def test_a_loop_body_may_read_itself(wf):
    spec, issues = wf.strict.validate_strict(_example())  # poll ↔ retry ↔ track read each other
    assert spec is not None and issues == []


def test_every_branch_is_connected(wf):
    raw = _example()
    raw["edges"] = [e for e in raw["edges"] if e.get("branch") != "rejected"]
    spec, issues = wf.strict.validate_strict(raw)
    assert spec is None
    assert _messages(issues) == ["The 'rejected' branch is not connected to a step."]
    assert issues[0].node_id == "approve"


def test_json_output_needs_a_field(wf):
    llm = {"id": "ask", "kind": "llm", "label": "Classify",
           "config": {"model": "openai:gpt-4o-mini", "prompt": "Classify it", "output": "json",
                      "json_schema": {"type": "object", "properties": {}}}}
    spec, issues = wf.strict.validate_strict(_chain(llm))
    assert spec is None
    assert _messages(issues) == ["Classify: the JSON output needs at least one field."]


def test_a_native_tool_needs_its_required_arguments(wf):
    tool = {"id": "find", "kind": "tool", "label": "Search",
            "config": {"tool": {"source": "native", "name": "search_past_conversations"}, "args": {}}}
    spec, issues = wf.strict.validate_strict(_chain(tool))
    assert spec is None
    assert _messages(issues) == ["Search: the argument `query` is required."]

    typed = copy.deepcopy(tool)
    typed["config"]["args"] = {"query": 42}
    spec, issues = wf.strict.validate_strict(_chain(typed))
    assert spec is None and _messages(issues) == ["Search: the argument `query` must be of type string."]

    templated = copy.deepcopy(tool)
    templated["config"]["args"] = {"query": "{{nodes.start.output}}"}
    spec, issues = wf.strict.validate_strict(_chain(templated))
    assert spec is not None and issues == []


def test_a_side_effect_without_approval_is_only_a_warning(wf):
    raw = _chain(_fetch(method="POST", body={"a": 1}))
    spec, issues = wf.strict.validate_strict(raw)
    assert spec is not None
    [issue] = issues
    assert issue.severity == "warning" and issue.node_id == "get"
    assert not wf.strict.has_errors(issues)


def test_a_build_in_the_chat_is_not_warned_of_it(wf):
    raw = _chain({"id": "post", "kind": "tool", "config": {"tool": {"source": "mcp", "name": "slack__post"}, "args": {}}})
    assert [issue.node_id for issue in wf.strict.validate_strict(raw)[1]] == ["post"]
    assert wf.strict.validate_strict(raw, warn_unasked=False)[1] == []


def test_an_approval_before_the_side_effect_silences_the_warning(wf):
    raw = _chain(
        {"id": "ask", "kind": "approval", "config": {"message": "Send it?"}},
        _fetch(method="POST", body={"a": 1}),
        edges=[{"id": "e1", "source": "start", "target": "ask"},
               {"id": "e2", "source": "ask", "target": "get", "branch": "approved"},
               {"id": "e3", "source": "ask", "target": "done", "branch": "rejected"},
               {"id": "e4", "source": "get", "target": "done"}],
    )
    spec, issues = wf.strict.validate_strict(raw)
    assert spec is not None and issues == []


def test_the_base_validator_still_reports_no_warnings(wf):
    spec, issues = wf.validator.validate_spec(_chain(_fetch(method="POST", body={"a": 1})))
    assert spec is not None and issues == []


@pytest.mark.parametrize(("cron", "blocked"), [("*/5 * * * *", False), ("*/2 * * * *", True), ("0 8 * * 1", False)])
def test_a_cron_rule_runs_every_five_minutes_at_most(wf, cron, blocked):
    spec = _chain(_fetch())
    spec["nodes"][0] = {"id": "start", "kind": "trigger.schedule",
                        "config": {"schedule_kind": "cron", "schedule_spec": {"cron_expr": cron}, "timezone": "UTC"}}
    stored, _ = wf.validator.validate_spec(copy.deepcopy(spec))
    assert stored is not None  # one that is already live keeps running
    _, issues = wf.strict.validate_strict(spec)
    assert any("every 5 minutes at most" in message for message in _messages(issues)) is blocked
