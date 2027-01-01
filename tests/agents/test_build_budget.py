"""The hard limits of an agent command's work (``harness.middlewares.build_budget``, plan 50 §3.8).

Pinned: past the call budget only the finish runs; a hard limit stops the run
before its next model call; output tokens count once per message; questions are
limited, and the wait for their answer is not work; a build the agent leaves
open is settled, and a tool that raised is counted.
"""
from __future__ import annotations

import importlib
from types import SimpleNamespace

import pytest
from langchain_core.messages import AIMessage, ToolMessage
from langgraph.errors import GraphInterrupt

budget = importlib.import_module("harness.middlewares.build_budget")


class _Build:
    """A ``BudgetedBuild`` that records how it was closed."""

    @staticmethod
    def make(**limits):
        class Build(budget.BudgetedBuild):
            async def on_ask(self):
                self.asked = getattr(self, "asked", 0) + 1

            async def force_stop(self, reason):
                self.stopped = reason
                return "stopped"

            async def settle(self):
                self.settled = True

        return Build(limits=budget.BuildLimits(**limits), terminal_tools=frozenset({"finish"}))


def _request(name, call_id):
    return SimpleNamespace(tool_call={"name": name, "id": call_id, "args": {}}, runtime=SimpleNamespace(stream_writer=None))


async def _ok(request):
    return ToolMessage(content="ok", tool_call_id=request.tool_call["id"])


async def test_past_the_call_budget_only_the_finish_runs():
    build = _Build.make(max_tool_calls=2)
    middleware = budget.BuildBudgetMiddleware(build)
    assert (await middleware.awrap_tool_call(_request("look", "1"), _ok)).content == "ok"
    assert (await middleware.awrap_tool_call(_request("look", "2"), _ok)).content == "ok"
    refused = await middleware.awrap_tool_call(_request("look", "3"), _ok)
    assert refused.status == "error" and "budget is spent" in refused.content
    assert (await middleware.awrap_tool_call(_request("finish", "4"), _ok)).content == "ok"


async def test_a_hard_limit_stops_before_the_next_model_call():
    build = _Build.make(max_tool_calls=1, hard_extra_calls=1)
    middleware = budget.BuildBudgetMiddleware(build)
    runtime = SimpleNamespace(stream_writer=None)
    assert await middleware.abefore_model({"messages": []}, runtime) is None
    build.call_ids.update({"a", "b"})
    stop = await middleware.abefore_model({"messages": []}, runtime)
    assert stop["jump_to"] == "end" and isinstance(stop["messages"][0], AIMessage)
    assert build.stopped == "calls" and build.finished is True
    assert (await middleware.awrap_tool_call(_request("finish", "c"), _ok)).status == "error"


async def test_output_tokens_count_once_per_message_and_end_the_build():
    build = _Build.make(max_output_tokens=100)
    middleware = budget.BuildBudgetMiddleware(build)
    reply = AIMessage(content="x", id="m1", usage_metadata={"input_tokens": 1, "output_tokens": 60, "total_tokens": 61})
    await middleware.aafter_model({"messages": [reply]}, None)
    await middleware.aafter_model({"messages": [reply]}, None)
    assert build.output_tokens == 60 and build.soft_spent() is None
    await middleware.aafter_model({"messages": [AIMessage(content="y", id="m2", usage_metadata={
        "input_tokens": 1, "output_tokens": 45, "total_tokens": 46})]}, None)
    assert build.hard_spent() == "tokens"


async def test_asking_is_limited_and_the_wait_is_not_work(monkeypatch):
    clock = {"now": 1000.0}
    monkeypatch.setattr(budget.time, "monotonic", lambda: clock["now"])
    build = _Build.make(max_ask_rounds=1, max_seconds=100)
    middleware = budget.BuildBudgetMiddleware(build)
    await middleware.abefore_agent({}, SimpleNamespace(stream_writer=None))

    async def pause(request):
        raise GraphInterrupt(())

    clock["now"] += 10
    with pytest.raises(GraphInterrupt):
        await middleware.awrap_tool_call(_request("ask_user", "q1"), pause)
    assert build.paused and round(build.elapsed()) == 10
    clock["now"] += 5000  # the user takes their time
    assert round(build.elapsed()) == 10
    assert (await middleware.awrap_tool_call(_request("ask_user", "q1"), _ok)).content == "ok"  # the resume
    assert build.ask_rounds == 1 and build.tool_calls == 1 and not build.paused
    again = await middleware.awrap_tool_call(_request("ask_user", "q2"), _ok)
    assert again.status == "error" and "No more questions" in again.content
    clock["now"] += 95
    assert build.soft_spent() == "time"


async def test_the_build_settles_when_the_agent_ends_on_its_own():
    build = _Build.make()
    middleware = budget.BuildBudgetMiddleware(build)
    await middleware.aafter_agent({}, SimpleNamespace(stream_writer=None))
    assert build.settled and build.finished


async def test_a_tool_that_raises_counts_as_an_error_of_the_build():
    build = _Build.make()
    middleware = budget.BuildBudgetMiddleware(build)

    async def boom(request):
        raise RuntimeError("db down")

    with pytest.raises(RuntimeError):
        await middleware.awrap_tool_call(_request("look", "1"), boom)
    assert build.errors == 1
