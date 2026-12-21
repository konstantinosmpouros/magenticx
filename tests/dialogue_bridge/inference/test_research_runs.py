"""Deep Research runs on the bridge (plan 06).

Pinned:

* a research card event that names the report (``RESEARCH_PROGRESS`` /
  ``RESEARCH_REPORT`` ``documentPath``) registers it like a presented file, so
  the run captures it at finalize — a stopped run's draft too; a path outside
  ``/conversation/output/``, not ``.md`` or with ``..`` is ignored;
* the pause watchdog: a run of a hidden agent whose command sets
  ``pause-minutes`` and that waits on the user past it is cancelled, with
  ``BRIDGE_RUN_EXPIRED {reason: "pause_timeout"}`` in its answer; a run with no
  limit keeps waiting; the limit comes from the catalog, only for a hidden
  agent, and a catalog outage applies none (fail-open).
"""
from __future__ import annotations

import asyncio
from typing import Any

import pytest
import pytest_asyncio
from fastapi import HTTPException

import engine.agents.command_agents as command_agents
import engine.inference.runs.finish as run_finish
import engine.inference.runs.legs as run_legs
import engine.inference.runs.manager as run_manager
import engine.inference.runs.records as run_records
import engine.inference.runs.state as run_state
import engine.inference.runs.stream as run_stream
from core.database import ConversationTable, MessageTable
from engine.inference.runs.manager import inference_run_manager
from engine.inference.runs.runtime import InferenceRunRuntime, is_report_document_path
from schema import CommandOut


def _card(name: str, **value: Any) -> dict[str, Any]:
    return {"type": "CUSTOM", "name": name, "value": value}


# ---------------------------------------------------------------------------
# The report as a presented document
# ---------------------------------------------------------------------------
@pytest.mark.parametrize("path, ok", [
    ("/conversation/output/report.md", True),
    ("/conversation/output/sub/report.md", True),
    ("/conversation/output/report.txt", False),
    ("/conversation/input/report.md", False),
    ("/conversation/output/../input/x.md", False),
    ("/conversation/output/a\\b.md", False),
    ("/conversation/output/" + "a" * 1100 + ".md", False),
])
def test_only_a_canvas_document_path_is_a_report(path, ok):
    assert is_report_document_path(path) is ok


def test_a_research_card_registers_its_report_once():
    runtime = InferenceRunRuntime()
    runtime.apply_event(_card("RESEARCH_PROGRESS", researchId="r1", stage="searching"))
    assert runtime.presented_artifacts == []
    runtime.apply_event(_card("RESEARCH_PROGRESS", researchId="r1", stage="writing",
                              documentPath="/conversation/output/ai-act.md", title="EU AI Act"))
    runtime.apply_event(_card("RESEARCH_REPORT", researchId="r1", documentPath="/conversation/output/ai-act.md",
                              title="EU AI Act", status="done"))
    assert runtime.presented_artifacts == [{"artifact_id": "r1", "path": "/conversation/output/ai-act.md",
                                            "title": "EU AI Act", "summary": None}]
    runtime.apply_event(_card("RESEARCH_REPORT", researchId="r1", documentPath="/etc/passwd.md", status="done"))
    assert len(runtime.presented_artifacts) == 1
    # The events themselves stay in the answer (the card replays from them).
    assert [e["name"] for e in runtime.raw_events] == ["RESEARCH_PROGRESS"] * 2 + ["RESEARCH_REPORT"] * 2


# ---------------------------------------------------------------------------
# The pause limit
# ---------------------------------------------------------------------------
class _Agent:
    def __init__(self, hidden: bool) -> None:
        self.id, self.slug, self.hidden, self.owner_user_id = "a1", "deep-research-v1", hidden, None


RESEARCH = CommandOut(name="research", kind="agent", description="Research", agent="deep-research-v1",
                      runsPerHour=5, pauseSeconds=1800)


async def test_the_pause_limit_comes_from_a_hidden_agents_command(monkeypatch):
    async def row(db, user_id, agent):
        return RESEARCH

    monkeypatch.setattr(command_agents, "agent_command_row", row)
    assert await command_agents.pause_limit_seconds(None, "u", _Agent(hidden=True)) == 1800.0
    assert await command_agents.pause_limit_seconds(None, "u", _Agent(hidden=False)) is None


async def test_no_catalog_means_no_limit(monkeypatch):
    async def down(db, user_id, agent):
        raise HTTPException(status_code=503, detail="down")

    monkeypatch.setattr(command_agents, "agent_command_row", down)
    assert await command_agents.pause_limit_seconds(None, "u", _Agent(hidden=True)) is None


# ---------------------------------------------------------------------------
# The watchdog, on the real manager
# ---------------------------------------------------------------------------
@pytest_asyncio.fixture
async def paused_run(session_factory, seeded_user, seeded_agent, monkeypatch):
    """A queued run whose agent pauses on one question and never hears back."""
    async with session_factory() as session:
        conversation = ConversationTable(user_id=seeded_user.id, agent_id=seeded_agent.id,
                                         agent_name=seeded_agent.name, title="Research")
        session.add(conversation)
        await session.flush()
        question = MessageTable(conversation_id=conversation.id, sender="user", content="EU AI Act?")
        session.add(question)
        await session.flush()
        run = MessageTable(
            conversation_id=conversation.id, parent_message_id=question.id, sender="ai", content="",
            raw_events=[], agent_id=seeded_agent.id, agent_name=seeded_agent.name,
            streaming_status="queued", streaming_started_at=run_state._now(),
        )
        session.add(run)
        await session.flush()
        run.streaming_message_path = [question.id, run.id]
        conversation.active_assistant_message_id = run.id
        await session.commit()
        run_id = run.id

    for run_module in (run_finish, run_manager, run_legs, run_records, run_stream):
        monkeypatch.setattr(run_module, "SessionLocal", session_factory)

    async def _agent(agent_id):
        return seeded_agent

    async def _stream(self, run_id, run_meta, runtime, agent_url, request_payload):
        events = [
            _card("RESEARCH_PROGRESS", researchId=run_id, stage="waiting", waitingFor="plan"),
            _card("HITL_INTERRUPT", interrupt={"id": "int-plan", "value": {"type": "ask_user", "questions": []}}),
        ]
        applied = [e for e in (runtime.apply_event(event) for event in events) if e is not None]
        await self._publish_delta(run_id, run_meta, runtime, applied)
        return "completed"

    monkeypatch.setattr(run_manager, "get_agent_by_id", _agent)
    monkeypatch.setattr(run_manager, "build_agent_stream_url", lambda agent: "http://agents.test/stream")
    monkeypatch.setattr(run_manager, "build_agent_resume_url", lambda agent: "http://agents.test/resume")
    monkeypatch.setattr(run_manager.InferenceRunManager, "_do_stream", _stream)
    return run_id


def _with_limit(monkeypatch, seconds):
    async def limit(db, user_id, agent):
        return seconds

    monkeypatch.setattr(run_manager, "pause_limit_seconds", limit)


async def _until(predicate, timeout: float = 5.0) -> None:
    deadline = asyncio.get_running_loop().time() + timeout
    while not predicate():
        if asyncio.get_running_loop().time() > deadline:
            raise AssertionError("condition not reached")
        await asyncio.sleep(0.005)


async def test_a_pause_past_its_limit_cancels_the_run_and_says_why(paused_run, session_factory, monkeypatch):
    _with_limit(monkeypatch, 0.05)
    inference_run_manager.launch(paused_run)
    await asyncio.wait_for(inference_run_manager._tasks[paused_run], timeout=5)
    async with session_factory() as session:
        run = await session.get(MessageTable, paused_run)
    assert run.streaming_status == "cancelled"
    (expired,) = [e for e in run.raw_events if e.get("name") == "BRIDGE_RUN_EXPIRED"]
    assert expired["value"] == {"reason": "pause_timeout", "seconds": 0}


async def test_without_a_limit_the_run_keeps_waiting(paused_run, session_factory, monkeypatch):
    _with_limit(monkeypatch, None)
    inference_run_manager.launch(paused_run)
    await _until(lambda: (inference_run_manager._runtimes.get(paused_run) or InferenceRunRuntime()).pending_interrupts == 1)
    await asyncio.sleep(0.15)
    task = inference_run_manager._tasks[paused_run]
    assert not task.done()
    inference_run_manager._cancel_events[paused_run].set()
    await asyncio.wait_for(task, timeout=5)
    async with session_factory() as session:
        run = await session.get(MessageTable, paused_run)
    assert run.streaming_status == "cancelled"
    assert not [e for e in run.raw_events if e.get("name") == "BRIDGE_RUN_EXPIRED"]
