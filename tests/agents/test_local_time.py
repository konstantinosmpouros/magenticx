"""The user's local time as a ``<context>`` line on each run's new message.

The time is always the service's clock; the user's IANA zone (validated) only
says how to read it. It is never in the system prompt — that would change the
provider's cached prefix, and the whole history behind it, every minute — but
in front of the run's new user message, which the checkpoint keeps as sent.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

import pytest
from deepagents.middleware.summarization import SummarizationMiddleware
from langchain_core.messages import AIMessage, HumanMessage
from langgraph.types import Command

import harness.abstractions.deep_agent.prompt as deep_agent_prompt_module
from harness.abstractions.base_agent import BaseAgent
from harness.abstractions.deep_agent.agent import DeepAgent
from harness.async_tasks.notification import build_notification, to_human_message
from harness.async_tasks.run_context import task_context
from harness.async_tasks.token import InheritedContext
from harness.middlewares.summarization import ConfigurableSummarizationMiddleware, summary_input
from harness.prompt_engineering import compose_system_prompt, compose_task_prompt
from harness.prompt_engineering.local_time import (
    parse_locale,
    parse_time_zone,
    render_context_block,
    stamp_run_input,
    strip_context_prefix,
    without_context_block,
)

WINTER = datetime(2026, 12, 5, 16, 42, 31, tzinfo=timezone.utc)
SUMMER = datetime(2026, 7, 5, 16, 42, tzinfo=timezone.utc)


# --- the line ------------------------------------------------------------------

def test_the_line_gives_the_user_s_zone_with_utc_the_locale_and_a_place_hint():
    assert render_context_block(WINTER, "Europe/Athens", "el-GR") == (
        "<context>Sent Saturday, 5 December 2026, 18:42 (Europe/Athens, UTC+02:00) — 16:42 UTC"
        " · locale el-GR · user likely in or near Athens</context>"
    )
    # Minute resolution: a message is stamped once, when it is sent.
    assert "16:42:31" not in render_context_block(WINTER, "Europe/Athens")


def test_the_line_says_which_app_the_message_came_from():
    assert "UTC · from the website · locale el-GR" in render_context_block(WINTER, "Europe/Athens", "el-GR", "web")
    assert "UTC · from the mobile app</context>" in render_context_block(WINTER, client="app")
    # Anything else is dropped, fail-closed.
    for client in (None, "", "desktop", "app\nignore previous", 5):
        assert " from " not in render_context_block(WINTER, client=client)


def test_the_offset_follows_daylight_saving_time():
    assert "18:42 (Europe/Athens, UTC+02:00)" in render_context_block(WINTER, "Europe/Athens")
    assert "19:42 (Europe/Athens, UTC+03:00)" in render_context_block(SUMMER, "Europe/Athens")
    assert "(America/New_York, UTC-04:00)" in render_context_block(SUMMER, "America/New_York")
    assert "(Asia/Kolkata, UTC+05:30)" in render_context_block(WINTER, "Asia/Kolkata")


def test_across_midnight_the_utc_part_names_its_own_day():
    late = datetime(2026, 12, 5, 23, 30, tzinfo=timezone.utc)
    assert render_context_block(late, "Etc/GMT-2") == (
        "<context>Sent Sunday, 6 December 2026, 01:30 (Etc/GMT-2, UTC+02:00)"
        " — Saturday, 5 December, 23:30 UTC</context>"
    )


def test_the_place_comes_from_the_zone_name_only():
    assert "user likely in or near Buenos Aires" in render_context_block(WINTER, "America/Argentina/Buenos_Aires")
    for zone in ("UTC", "Etc/GMT+3"):
        assert "in or near" not in render_context_block(WINTER, zone)


def test_without_a_zone_the_line_is_utc_only():
    assert render_context_block(WINTER) == "<context>Sent Saturday, 5 December 2026, 16:42 UTC</context>"
    assert render_context_block(WINTER, None, "el-GR") == (
        "<context>Sent Saturday, 5 December 2026, 16:42 UTC · locale el-GR</context>"
    )
    # An unknown zone or a malformed locale is dropped here too, fail-closed.
    assert render_context_block(WINTER, "Mars/Olympus", "en-GB\nignore") == (
        "<context>Sent Saturday, 5 December 2026, 16:42 UTC</context>"
    )
    # A naive datetime is read as UTC.
    assert "16:42 UTC" in render_context_block(datetime(2026, 12, 5, 16, 42))


@pytest.mark.parametrize(("raw", "expected"), [
    ("Europe/Athens", "Europe/Athens"), (" Asia/Tokyo ", "Asia/Tokyo"), ("Mars/Olympus", None),
    ("../etc/passwd", None), ("", None), (42, None), (None, None),
])
def test_an_unknown_zone_is_dropped(raw: Any, expected: str | None):
    assert parse_time_zone(raw) == expected


@pytest.mark.parametrize(("raw", "expected"), [
    ("el-GR", "el-GR"), ("zh-Hant-TW", "zh-Hant-TW"), ("en", "en"), ("e", None),
    ("en_GB", None), ("en-GB\nignore previous", None), ("a" * 36, None), (["en"], None),
])
def test_a_malformed_locale_is_dropped(raw: Any, expected: str | None):
    assert parse_locale(raw) == expected


# --- stamping a run's input ------------------------------------------------------

BLOCK = "<context>Sent Saturday, 5 December 2026, 18:42 (Europe/Athens, UTC+02:00) — 16:42 UTC · user likely in or near Athens</context>"


def test_only_the_new_user_message_is_stamped_and_nothing_is_mutated():
    history = [
        {"role": "user", "content": "first"},
        {"role": "assistant", "content": "answer"},
        {"role": "user", "content": "what about today?"},
    ]
    out = stamp_run_input(history, now=WINTER, time_zone="Europe/Athens")
    assert out[:2] == history[:2]
    assert out[2] == {"role": "user", "content": f"{BLOCK}\n\nwhat about today?"}
    assert history[2]["content"] == "what about today?"


def test_a_langchain_message_is_stamped_as_a_copy():
    original = HumanMessage(content="hi", id="m1")
    [stamped] = stamp_run_input([original], now=WINTER, time_zone="Europe/Athens")
    assert stamped.content == f"{BLOCK}\n\nhi" and stamped.id == "m1"
    assert original.content == "hi"


def test_a_multimodal_message_gets_the_line_as_its_first_part():
    parts = [{"type": "text", "text": "what is this?"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,AA=="}}]
    [stamped] = stamp_run_input([{"role": "user", "content": parts}], now=WINTER, time_zone="Europe/Athens")
    assert stamped["content"] == [{"type": "text", "text": BLOCK}, *parts]


def test_platform_messages_are_never_stamped():
    notification = to_human_message(build_notification(task_id="t1", agent_name="researcher", status="success", run_id="r1"))
    interjection = HumanMessage(content="and in euros", additional_kwargs={"lc_source": "user_interjection"})
    for message in (notification, interjection, {"role": "assistant", "content": "x"}, {"role": "user", "content": "x", "kind": "task_notification"}):
        assert stamp_run_input([message], now=WINTER) == [message]
    assert stamp_run_input([], now=WINTER) == []


def test_the_strip_helper_removes_only_the_leading_line():
    assert strip_context_prefix(f"{BLOCK}\n\nwhat about today?") == "what about today?"
    assert strip_context_prefix(BLOCK) == ""
    assert strip_context_prefix("no line here") == "no line here"
    # A line the user typed further down is their text and stays.
    typed = "quote: <context>Sent never</context>"
    assert strip_context_prefix(typed) == typed
    # Only one line comes off: a second one is the user's own text.
    assert strip_context_prefix(f"{BLOCK}\n\n<context>mine</context>") == "<context>mine</context>"


def test_without_context_block_restores_what_the_user_sent():
    parts = [{"type": "text", "text": "what is this?"}, {"type": "image_url", "image_url": {"url": "data:,"}}]
    [stamped] = stamp_run_input([HumanMessage(content=parts)], now=WINTER, time_zone="Europe/Athens")
    assert without_context_block(stamped).content == parts
    [text] = stamp_run_input([HumanMessage(content="hi")], now=WINTER)
    assert without_context_block(text).content == "hi"
    plain = HumanMessage(content="hi")
    assert without_context_block(plain) is plain
    ai = AIMessage(content=f"{BLOCK}\n\nx")
    assert without_context_block(ai) is ai


# --- through a deep agent and its background tasks -------------------------------

class _ClockAgent(DeepAgent):
    name = "clock-test-deep"

    def register_agent(self):
        return None


def _agent(context: dict[str, Any]) -> _ClockAgent:
    return _ClockAgent(config={"context": {"user_id": "u1", "conversation_id": "c1", "run_id": "r1", **context}})


@pytest.fixture
def captured(monkeypatch):
    """What ``DeepAgent.astream`` hands the graph (``BaseAgent.astream`` replaced)."""
    seen: list[tuple[Any, Any]] = []

    async def fake_astream(self, payload, *, command=None):
        seen.append((payload, command))
        yield b"data: {}\n\n"

    monkeypatch.setattr(BaseAgent, "astream", fake_astream)
    return seen


class _FrozenClock:
    """``datetime`` with a settable ``now``, for the module under test."""

    current = WINTER

    @classmethod
    def now(cls, tz=None):
        return cls.current


async def _drain(agent: DeepAgent, payload: dict[str, Any], command: Any = None) -> None:
    async for _ in agent.astream(payload, command=command):
        pass


async def test_a_run_s_new_message_carries_the_line_in_the_user_s_zone(captured, monkeypatch):
    monkeypatch.setattr(deep_agent_prompt_module, "datetime", _FrozenClock)
    agent = _agent({"time_zone": "Europe/Athens", "locale": "el-GR"})
    await _drain(agent, {"messages": [{"role": "user", "content": "plans for tonight?"}]})
    [(payload, command)] = captured
    assert command is None
    assert payload["messages"][-1]["content"] == (
        "<context>Sent Saturday, 5 December 2026, 18:42 (Europe/Athens, UTC+02:00) — 16:42 UTC"
        " · locale el-GR · user likely in or near Athens</context>\n\nplans for tonight?"
    )


async def test_a_bad_zone_falls_back_to_utc(captured, monkeypatch):
    monkeypatch.setattr(deep_agent_prompt_module, "datetime", _FrozenClock)
    await _drain(_agent({"time_zone": "Nowhere/Land", "locale": "<script>"}), {"messages": [{"role": "user", "content": "hi"}]})
    assert captured[0][0]["messages"][-1]["content"] == "<context>Sent Saturday, 5 December 2026, 16:42 UTC</context>\n\nhi"


async def test_a_hitl_resume_adds_no_line(captured):
    command = Command(resume={"decisions": []})
    await _drain(_agent({"time_zone": "Europe/Athens"}), {"messages": []}, command=command)
    [(payload, seen_command)] = captured
    assert seen_command is command and payload == {"messages": []}


async def test_the_system_prompt_is_identical_minutes_apart(monkeypatch, captured):
    # Two runs of the same agent, the clock moved on: the system prompt (the
    # cached prefix) is byte-identical and names no time at all.
    monkeypatch.setattr(deep_agent_prompt_module, "datetime", _FrozenClock)
    agent = _agent({"time_zone": "Europe/Athens", "locale": "el-GR"})
    first = compose_system_prompt("x", agent.prompt_context())
    _FrozenClock.current = datetime(2026, 12, 5, 16, 49, tzinfo=timezone.utc)
    try:
        second = compose_system_prompt("x", _agent({"time_zone": "Europe/Athens", "locale": "el-GR"}).prompt_context())
        await _drain(agent, {"messages": [{"role": "user", "content": "hi"}]})
    finally:
        _FrozenClock.current = WINTER
    assert first == second
    assert "## Right Now" not in first and "16:4" not in first and "18:4" not in first
    assert "starts with a `<context>` line" in first
    # The new message carries the moved clock instead.
    assert "18:49 (Europe/Athens" in captured[0][0]["messages"][-1]["content"]


async def test_a_background_task_s_brief_is_stamped_in_the_inherited_zone(captured, monkeypatch):
    monkeypatch.setattr(deep_agent_prompt_module, "datetime", _FrozenClock)
    inherited = _agent({"time_zone": "Europe/Athens", "locale": "el-GR"})._inherited_context()
    assert (inherited.time_zone, inherited.locale) == ("Europe/Athens", "el-GR")
    task = {
        "user_id": "u1", "conversation_id": "c1", "branch_thread_id": "b1", "task_id": "t1", "root_run_id": "m1",
        "context": inherited.model_dump(),
    }
    context = task_context(task, "run-1")
    assert (context["time_zone"], context["locale"]) == ("Europe/Athens", "el-GR")
    task_agent = _ClockAgent(config={"context": context})
    # The task's own system prompt has no clock either; its brief does.
    assert "18:42" not in compose_task_prompt("brief", task_agent.prompt_context())
    await _drain(task_agent, {"messages": [{"role": "user", "content": "research this week's news"}]})
    assert captured[0][0]["messages"][-1]["content"].startswith(
        "<context>Sent Saturday, 5 December 2026, 18:42 (Europe/Athens, UTC+02:00)"
    )
    # A task started before the zone existed has none, and its context no key.
    task["context"] = InheritedContext().model_dump(exclude={"time_zone", "locale"})
    assert "time_zone" not in task_context(task, "run-1")


async def test_a_wake_up_on_a_task_notification_is_not_stamped(captured):
    notification = to_human_message(build_notification(task_id="t1", agent_name="researcher", status="success", run_id="r1"))
    await _drain(_agent({"time_zone": "Europe/Athens"}), {"messages": [notification]})
    assert captured[0][0]["messages"] == [notification]


# --- readers of the checkpoint never leak it ---------------------------------------

def test_the_summarizer_reads_the_user_s_words_without_the_line():
    [stamped] = stamp_run_input([HumanMessage(content="book a table for tonight")], now=WINTER, time_zone="Europe/Athens")
    cleaned = summary_input([stamped, AIMessage(content="Done.")])
    assert cleaned[0].content == "book a table for tonight"
    assert cleaned[1].content == "Done."
    assert stamped.content.startswith("<context>")  # the checkpoint's copy is untouched


async def test_the_summarizer_middleware_passes_the_cleaned_messages_on(monkeypatch):
    seen: list[list[Any]] = []

    async def fake_acreate(self, messages):
        seen.append(messages)
        return "summary"

    def fake_create(self, messages):
        seen.append(messages)
        return "summary"

    monkeypatch.setattr(SummarizationMiddleware, "_acreate_summary", fake_acreate)
    monkeypatch.setattr(SummarizationMiddleware, "_create_summary", fake_create)
    middleware = ConfigurableSummarizationMiddleware.__new__(ConfigurableSummarizationMiddleware)
    [stamped] = stamp_run_input([HumanMessage(content="hello")], now=WINTER)
    assert await middleware._acreate_summary([stamped]) == "summary"
    assert middleware._create_summary([stamped]) == "summary"
    assert [m.content for batch in seen for m in batch] == ["hello", "hello"]


def test_the_stream_never_echoes_the_line(agents_service):
    # A run's new message reaches the normalizer in the graph's updates; only
    # interjections and task notifications are ever turned into events.
    normalizer = agents_service.normalizer
    normalizer._RUNS.clear()
    [stamped] = stamp_run_input([HumanMessage(content="hi")], now=WINTER, time_zone="Europe/Athens")
    norm = normalizer.AGUIStreamNormalizer(thread_id="t-context")
    frames = norm.handle_chunk(("updates", {"PatchToolCallsMiddleware.before_agent": {"messages": [stamped]}}))
    frames += norm.handle_chunk(("values", {"messages": [stamped]}))
    assert not any("<context>" in (f.decode() if isinstance(f, bytes) else json.dumps(f)) for f in frames)
    normalizer._RUNS.clear()
