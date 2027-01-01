"""One filled-in config per step kind, for ``workflow_node_schema`` (plan 50 R10).

A schema says what is allowed; an example shows what a good step looks like.
Each one is a valid config of its kind (``tests/agents/test_workflow_builder.py``
checks that), so the model can copy the shape and change the values. A value
named ``REPLACE_…`` must be replaced with one the lookup tools list (the patch
is refused otherwise). A ``nodes.<id>`` a placeholder reads is a step of the kind
:data:`EXAMPLE_STEPS` gives it, and the path is one that kind's output has (tested
too), since the model copies the path with the rest.
"""
from __future__ import annotations

from typing import Any

NODE_EXAMPLES: dict[str, dict[str, Any]] = {
    "trigger.manual": {},
    "trigger.schedule": {
        "schedule_kind": "cron",
        "schedule_spec": {"cron_expr": "0 9 * * 1-5"},
        "timezone": "Europe/Athens",
        "missed": "once",
    },
    "trigger.workflow": {"workflow_id": "REPLACE_with_another_workflow_id", "on": "succeeded"},
    "llm": {
        "prompt": "Summarize these results in five bullet points:\n{{nodes.search.output.result}}",
        "system": "You write short, factual summaries.",
        "context": {"mode": "none"},
        "output": "text",
    },
    "agent": {
        "agent_id": "REPLACE_with_an_id_from_workflow_options",
        "prompt": "Research {{input.topic}} and list the three most important recent developments.",
        "context": {"mode": "none"},
        "approval_mode": "ask_changes",
    },
    "tool": {
        "tool": {"source": "native", "name": "REPLACE_with_a_name_from_workflow_options"},
        "args": {"query": "{{input.topic}}"},
    },
    "code": {
        "code": (
            "import json\n"
            "data = json.load(open('/conversation/input/input.json'))\n"
            "print(json.dumps({'count': len(data['items'])}))"
        ),
        "inputs": {"items": "{{nodes.fetch.output.body.items}}"},
        "context": {"mode": "none"},
    },
    "fetch": {
        "method": "GET",
        "url": "https://api.example.com/items",
        "query": {"q": "{{input.topic}}"},
        "response_type": "json",
    },
    "set": {"values": {"attempts": 0, "topic": "{{input.topic}}"}},
    "condition": {
        "mode": "all",
        "rules": [{"path": "nodes.fetch.output.status", "op": "eq", "value": 200}],
    },
    "router": {
        "cases": [
            {"name": "urgent", "mode": "all", "rules": [{"path": "nodes.classify.output.text", "op": "contains", "value": "urgent"}]},
            {"name": "normal", "mode": "all", "rules": [{"path": "nodes.classify.output.text", "op": "contains", "value": "normal"}]},
        ],
    },
    "loop": {"max_iterations": 5, "mode": "all", "while": [{"path": "state.done", "op": "ne", "value": True}]},
    "wait": {"seconds": 60},
    "join": {},
    "approval": {"message": "Send this summary to the team?", "payload": {"summary": "{{nodes.summarize.output.text}}"}},
    "end": {"outputs": {"summary": "{{nodes.summarize.output.text}}"}},
}

#: The kind of each earlier step the examples read from.
EXAMPLE_STEPS: dict[str, str] = {"search": "tool", "fetch": "fetch", "classify": "llm", "summarize": "llm"}

#: How each kind connects, in one line (branch names the edges must use).
NODE_WIRING: dict[str, str] = {
    "condition": "Two branches: connect with branch 'true' and branch 'false'.",
    "router": "One branch per case name, plus 'default'. Connect each with its branch name.",
    "loop": "Branch 'continue' goes into the loop body; the body's last step connects back to the loop; branch 'done' leaves it.",
    "approval": "Two branches: 'approved' and 'rejected'.",
    "join": "Waits for every incoming connection before it continues.",
    "end": "No outgoing connections. Its outputs are the workflow's result.",
}


__all__ = ["EXAMPLE_STEPS", "NODE_EXAMPLES", "NODE_WIRING"]
