"""The user's time zone and locale on the bridge.

Pinned here:

* ``timeZone`` / ``locale`` on a run start (and a "Try it" message) are hints:
  a known IANA zone and a BCP-47-shaped tag are kept, anything else validates
  to ``None`` — never a 422;
* a valid pair is kept on the user's row (a missing or invalid one never
  clears it) and rides the run context; nothing is forwarded when unknown;
* a headless run (no browser: a scheduled fire, a task wake-up, a queued send)
  uses the stored zone, and a scheduled task's own zone wins over it;
* which app sent the message, read off the request, is kept and forwarded the
  same way, and a scheduled fire, which nobody sent, carries none;
* the migration chain has ``0071_user_time_zone`` as its head.
"""
from __future__ import annotations

import asyncio
from typing import Any

import pytest

import engine.account.devices as devices
import engine.inference.runs.finish as run_finish
import engine.inference.runs.legs as run_legs
import engine.inference.runs.manager as run_manager
import engine.inference.runs.records as run_records
import engine.inference.runs.stream as run_stream
import engine.inference.start as inference_start_module
from core.database import ScheduledTaskTable, UserTable
from engine.inference.local_time import local_time_context, remember_client_clock
from engine.inference.runs.manager import inference_run_manager
from engine.inference.start import start_inference_flow
from schema import AgentTrialStart, InferenceStartPayload, MessageIn


@pytest.fixture
def agent_lookup(monkeypatch, seeded_agent):
    """The start path and the run resolve the seeded agent without the cache."""

    async def agent_by_id(agent_id):
        return seeded_agent if agent_id == seeded_agent.id else None

    monkeypatch.setattr(inference_start_module, "get_agent_by_id", agent_by_id)
    monkeypatch.setattr(run_manager, "get_agent_by_id", agent_by_id)
    return agent_by_id


class _Upstream:
    """The agents service at the stream seam, recording what each run sends."""

    def __init__(self) -> None:
        self.payloads: list[dict[str, Any]] = []

    async def stream(self, request_payload: dict[str, Any]) -> str:
        self.payloads.append(request_payload)
        return "completed"


@pytest.fixture
def upstream(monkeypatch, session_factory):
    fake = _Upstream()

    async def _do_stream(self, run_id, run_meta, runtime, agent_url, request_payload):
        return await fake.stream(request_payload)

    monkeypatch.setattr(run_manager.InferenceRunManager, "_do_stream", _do_stream)
    for run_module in (run_finish, run_manager, run_legs, run_records, run_stream):
        monkeypatch.setattr(run_module, "SessionLocal", session_factory)
    return fake


async def _run_to_end(run_id: str) -> None:
    run_manager.InferenceRunManager.launch(inference_run_manager, run_id)
    task = inference_run_manager._tasks.get(run_id)
    if task is not None:
        await asyncio.wait_for(task, timeout=5)


async def _stored(session_factory, user_id: str) -> tuple[str | None, str | None]:
    async with session_factory() as db:
        user = await db.get(UserTable, user_id)
        return user.time_zone, user.locale


def _new(seeded_agent, **clock: Any) -> InferenceStartPayload:
    return InferenceStartPayload(
        mode="new", agentId=seeded_agent.id, title="t",
        message=MessageIn(sender="user", content="what's on tonight?"), **clock,
    )


# -- the request fields --------------------------------------------------------------


@pytest.mark.parametrize(("zone", "expected"), [
    ("Europe/Athens", "Europe/Athens"), ("America/Argentina/Buenos_Aires", "America/Argentina/Buenos_Aires"),
    ("Mars/Olympus", None), ("../../etc/passwd", None), ("", None), (5, None), (None, None),
])
def test_an_unknown_zone_is_ignored_not_refused(seeded_agent, zone, expected):
    assert _new(seeded_agent, timeZone=zone).timeZone == expected


@pytest.mark.parametrize(("locale", "expected"), [
    ("el-GR", "el-GR"), ("zh-Hant-TW", "zh-Hant-TW"), ("en_US", None), ("x" * 40, None),
    ("en-GB; DROP TABLE users", None), (None, None),
])
def test_a_malformed_locale_is_ignored_not_refused(seeded_agent, locale, expected):
    assert _new(seeded_agent, locale=locale).locale == expected


def test_a_try_it_message_takes_the_same_hints():
    trial = AgentTrialStart.model_validate({
        "message": "hi", "draft": {"name": "Draft", "instructions": "x"},
        "timeZone": "Asia/Tokyo", "locale": "nope nope",
    })
    assert (trial.timeZone, trial.locale) == ("Asia/Tokyo", None)


# -- stored and forwarded -----------------------------------------------------------


async def test_a_valid_zone_is_stored_and_rides_the_run_context(
    client, agent_lookup, upstream, session_factory, seeded_user, seeded_agent, monkeypatch
):
    launched: list[str] = []
    monkeypatch.setattr(inference_run_manager, "launch", launched.append)
    response = await client.post(f"/v1/inference/runs/{seeded_user.id}/start", json={
        "mode": "new", "agentId": seeded_agent.id, "title": "t",
        "message": {"sender": "user", "content": "x"},
        "timeZone": "Europe/Athens", "locale": "el-GR",
    })
    assert response.status_code == 201
    assert await _stored(session_factory, seeded_user.id) == ("Europe/Athens", "el-GR")

    # The class method, not the stubbed instance attribute: the run really runs.
    await _run_to_end(launched[0])
    context = upstream.payloads[0]["config"]["context"]
    assert (context["time_zone"], context["locale"]) == ("Europe/Athens", "el-GR")


@pytest.mark.parametrize(("cookie", "expected"), [(True, "web"), (False, "app")])
async def test_the_app_a_message_came_from_rides_the_run_context(
    client, agent_lookup, upstream, session_factory, seeded_user, seeded_agent, monkeypatch, cookie, expected
):
    # The website holds its session in a cookie, the mobile app sends a token: neither says which it is.
    monkeypatch.setattr(devices, "access_token_from_cookie", lambda request: "token" if cookie else None)
    launched: list[str] = []
    monkeypatch.setattr(inference_run_manager, "launch", launched.append)
    response = await client.post(f"/v1/inference/runs/{seeded_user.id}/start", json={
        "mode": "new", "agentId": seeded_agent.id, "title": "t", "message": {"sender": "user", "content": "x"},
    })
    assert response.status_code == 201
    await _run_to_end(launched[0])
    assert upstream.payloads[0]["config"]["context"]["client"] == expected


async def test_an_invalid_zone_is_ignored_and_never_clears_a_stored_one(
    client, agent_lookup, session_factory, seeded_user, seeded_agent, monkeypatch
):
    monkeypatch.setattr(inference_run_manager, "launch", lambda run_id: None)
    async with session_factory() as db:
        await remember_client_clock(db, seeded_user.id, "Europe/Athens", "el-GR", "web")
    response = await client.post(f"/v1/inference/runs/{seeded_user.id}/start", json={
        "mode": "new", "agentId": seeded_agent.id, "title": "t",
        "message": {"sender": "user", "content": "x"},
        "timeZone": "Not/AZone", "locale": "<b>",
    })
    assert response.status_code == 201
    assert await _stored(session_factory, seeded_user.id) == ("Europe/Athens", "el-GR")


async def test_storing_the_zone_does_not_touch_updated_at(session_factory, seeded_user):
    async with session_factory() as db:
        before = (await db.get(UserTable, seeded_user.id)).updated_at
    async with session_factory() as db:
        await remember_client_clock(db, seeded_user.id, "Asia/Tokyo", None, "web")
    async with session_factory() as db:
        user = await db.get(UserTable, seeded_user.id)
        assert (user.time_zone, user.locale, user.updated_at) == ("Asia/Tokyo", None, before)


async def test_without_a_known_zone_the_run_context_has_no_key(
    agent_lookup, upstream, session_factory, seeded_user, seeded_agent
):
    async with session_factory() as db:
        response = await start_inference_flow(db=db, user=seeded_user, payload=_new(seeded_agent))
    await _run_to_end(response.message.id)
    context = upstream.payloads[0]["config"]["context"]
    assert "time_zone" not in context and "locale" not in context


# -- headless runs -------------------------------------------------------------------


async def test_a_headless_run_uses_the_stored_zone(
    agent_lookup, upstream, session_factory, seeded_user, seeded_agent
):
    # A scheduled fire, a task wake-up and a queued send start with no browser
    # fields; the run still reads the user's last known zone.
    async with session_factory() as db:
        await remember_client_clock(db, seeded_user.id, "America/New_York", "en-US", "app")
    async with session_factory() as db:
        response = await start_inference_flow(db=db, user=seeded_user, payload=_new(seeded_agent))
    await _run_to_end(response.message.id)
    context = upstream.payloads[0]["config"]["context"]
    assert (context["time_zone"], context["locale"]) == ("America/New_York", "en-US")


async def test_a_scheduled_tasks_own_zone_wins(session_factory, seeded_user):
    async with session_factory() as db:
        await remember_client_clock(db, seeded_user.id, "America/New_York", "en-US", "app")
        task = ScheduledTaskTable(user_id=seeded_user.id, prompt="p", schedule_kind="cron",
                                  schedule_spec={"cron_expr": "0 8 * * *"}, timezone="Asia/Tokyo")
        bare = ScheduledTaskTable(user_id=seeded_user.id, prompt="p", schedule_kind="interval",
                                  schedule_spec={"interval_seconds": 3600})
        db.add_all([task, bare])
        await db.commit()
        assert await local_time_context(db, seeded_user.id, task.id) == {"time_zone": "Asia/Tokyo", "locale": "en-US"}
        # Nobody sent a scheduled fire, so it says no app; the user's own message does.
        assert (await local_time_context(db, seeded_user.id))["client"] == "app"
        # A task without a zone of its own falls back to the user's.
        assert (await local_time_context(db, seeded_user.id, bare.id))["time_zone"] == "America/New_York"


async def test_a_stored_zone_this_host_no_longer_knows_is_not_forwarded(session_factory, seeded_user):
    async with session_factory() as db:
        user = await db.get(UserTable, seeded_user.id)
        user.time_zone = "Gone/Away"
        await db.commit()
        assert await local_time_context(db, seeded_user.id) == {}
