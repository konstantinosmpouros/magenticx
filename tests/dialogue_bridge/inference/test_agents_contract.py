"""The bridge's run bodies hold to the agents service's contract (plan 52, Phase 2).

``FakeAgentsService`` checks every body against ``contracts/agents.openapi.json``
already; these tests pin that the check bites (a renamed or missing field fails)
and that the resume body ``_do_resume`` builds, single and batched, passes.
"""
from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

import engine.inference.runs.manager as run_manager
import engine.inference.runs.runtime as run_runtime
from agents_contract import contract_violation
from engine.inference.runs.manager import inference_run_manager

STREAM = "/agents/omni/stream"
RESUME = "/agents/omni/resume"


def test_a_valid_stream_body_holds():
    assert contract_violation("POST", STREAM, {"messages": [{"role": "user", "content": "hi"}], "config": {}}) is None


def test_a_field_the_agents_service_does_not_know_breaks_it():
    violation = contract_violation("POST", STREAM, {"messages": [], "config": {}, "mesages": []})
    assert violation and "mesages" in violation


def test_a_missing_required_field_breaks_it():
    violation = contract_violation("POST", STREAM, {"messages": []})
    assert violation and "config" in violation


def test_a_wrong_decision_breaks_the_resume():
    violation = contract_violation("POST", RESUME, {"config": {}, "thread_id": "t-1", "decision": "maybe"})
    assert violation and "decision" in violation


def test_a_call_without_a_json_body_is_not_checked():
    assert contract_violation("GET", "/catalog", None) is None


@pytest.fixture
def resume_bodies(monkeypatch):
    bodies: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(200, text="", headers={"content-type": "text/event-stream"})

    real = httpx.AsyncClient
    monkeypatch.setattr(
        run_manager.httpx, "AsyncClient",
        lambda *args, **kwargs: real(transport=httpx.MockTransport(handler), timeout=kwargs.get("timeout")),
    )
    return bodies


@pytest.mark.parametrize("count", [1, 2])
async def test_the_resume_body_holds_single_and_batched(resume_bodies, count):
    payloads = [
        {"interrupt_id": f"int-{n}", "decision": "approve" if n % 2 else "reject", "reason": "ok"}
        for n in range(1, count + 1)
    ]
    config = {"run_config": {"configurable": {"thread_id": "thread-1"}}, "context": {"run_id": "r"}}
    result = await inference_run_manager._do_resume(
        "r", {}, run_runtime.InferenceRunRuntime(), f"http://agents.test{RESUME}", config, payloads,
    )
    assert result == "completed"
    [body] = resume_bodies
    assert contract_violation("POST", RESUME, body) is None
