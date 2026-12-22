"""A background task's event stream is bounded in bytes, not only in entries.

Up to 16 tasks per user write to the one small Redis that also holds the
logouts and rate limits, and one event can carry a whole tool result.
"""
from __future__ import annotations

import json

from fakeredis import aioredis as fake_aioredis

import harness.async_tasks.events as events_mod


async def test_a_task_stream_keeps_only_the_newest_bytes(monkeypatch):
    monkeypatch.setattr(events_mod.settings.async_tasks, "events_max_bytes", 50_000)
    redis = fake_aioredis.FakeRedis(decode_responses=True)
    publisher = events_mod.TaskStreamPublisher(client=redis)

    for n in range(40):
        await publisher.task_event("t1", {"n": n, "text": "x" * 5_000})

    entries = await redis.xrange(events_mod.task_events_key("t1"))
    assert sum(len(fields["data"]) for _id, fields in entries) <= 50_000
    assert json.loads(entries[-1][1]["data"])["n"] == 39


async def test_a_reopened_task_keeps_its_earlier_events():
    redis = fake_aioredis.FakeRedis(decode_responses=True)
    publisher = events_mod.TaskStreamPublisher(client=redis)
    for n in range(5):
        await publisher.task_event("t1", {"n": n})
    await publisher.expire_events("t1")
    await publisher.persist_events("t1")

    await publisher.task_event("t1", {"n": 5})

    assert await redis.xlen(events_mod.task_events_key("t1")) == 6
